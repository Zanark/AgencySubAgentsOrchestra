import argparse
from collections import deque
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import threading
from time import monotonic
from uuid import UUID, uuid4


ROOT = Path(__file__).resolve().parent
WINDOW = 512 * 1024
CHUNK = 64 * 1024
MAX_RECORD = 128 * 1024
MAX_NODES = 200
MAX_COMMANDS = 100
MAX_SESSIONS = 4
ID = re.compile(r"[A-Za-z0-9_-]{1,120}", re.ASCII)
SHELLS = {"powershell": "PowerShell", "bash": "Bash"}
SHELL_ACTIONS = {"read_powershell": "read", "read_bash": "read",
                 "stop_powershell": "stop", "stop_bash": "stop"}
EVENTS = {
    "subagent.started": "Started",
    "subagent.completed": "Completed",
    "subagent.failed": "Failed",
    "subagent.cancelled": "Cancelled",
    "tool.execution_start": "Tool started",
    "tool.execution_complete": "Tool finished",
}


def identifier(value):
    return value if isinstance(value, str) and ID.fullmatch(value) else None


def timestamp(value):
    if not isinstance(value, str) or len(value) > 40:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed.isoformat() if parsed.tzinfo else None


class EventView:
    def __init__(self):
        self.agents = {}
        self.commands = {}
        self.handles = {}
        self.command_handles = {}
        self.command_sequence = 0
        self.operations = {}
        self.layout_id = uuid4().hex
        self.recent = deque(maxlen=50)
        self.root = "Waiting"
        self.omitted = False
        self.commands_omitted = False

    def shell_event(self, kind, data, owner, when):
        call = identifier(data.get("toolCallId"))
        if not call:
            return
        name = data.get("toolName")
        if kind == "tool.execution_start":
            if not isinstance(name, str):
                return
            if name in SHELLS and call not in self.commands:
                if len(self.commands) >= MAX_COMMANDS:
                    self.commands_omitted = True
                    oldest = next((key for key, cmd in self.commands.items()
                                   if cmd["status"] in {"Completed", "Failed", "Stopped",
                                                        "Launch failed", "Exit unknown"}),
                                  next(iter(self.commands)))
                    del self.commands[oldest]
                    handle = self.command_handles.pop(oldest, None)
                    if handle and self.handles.get(handle) == oldest:
                        del self.handles[handle]
                self.command_sequence += 1
                self.commands[call] = {"key": f"s{self.command_sequence}", "parent": owner,
                                       "shell": SHELLS[name], "status": "Started",
                                       "started": when, "lastActivity": when, "exitCode": None}
                self.record_shell(self.commands[call], when)
                return True
            elif name in SHELL_ACTIONS:
                args = data.get("arguments")
                handle = identifier(args.get("shellId")) if isinstance(args, dict) else None
                original = self.handles.get(handle)
                if original:
                    if len(self.operations) >= MAX_COMMANDS:
                        self.operations.pop(next(iter(self.operations)))
                    self.operations[call] = (original, SHELL_ACTIONS[name])
                    return True
            return

        original, action = self.operations.pop(call, (call, "launch"))
        command = self.commands.get(original)
        if not command:
            return
        if command["status"] in {"Completed", "Failed", "Stopped"}:
            return True
        execution = data.get("shellExecution")
        code = execution.get("exitCode") if isinstance(execution, dict) else None
        if type(code) is int and -(2**31) <= code < 2**32 and action != "stop":
            command.update(status="Completed" if code == 0 else "Failed", exitCode=code)
        elif action == "stop" and data.get("success") is True:
            command["status"] = "Stopped"
        elif action == "launch":
            result = data.get("result")
            structured = result.get("structuredContent") if isinstance(result, dict) else None
            handle = identifier(structured.get("shellId")) if isinstance(structured, dict) else None
            if data.get("success") is False:
                command["status"] = "Launch failed"
            elif handle:
                self.handles[handle] = call
                self.command_handles[call] = handle
                command["status"] = "Exit pending"
            else:
                command["status"] = "Exit unknown"
        else:
            return True
        self.record_shell(command, when)
        return True

    def record_shell(self, command, when):
        command["lastActivity"] = when or command["lastActivity"]
        self.recent.append({"node": command["key"], "activity": f"Shell: {command['status']}", "time": when})

    def accept(self, event):
        if not isinstance(event, dict):
            return
        kind = event.get("type")
        if not isinstance(kind, str):
            return
        data = event.get("data")
        data = data if isinstance(data, dict) else {}
        when = timestamp(event.get("timestamp"))
        agent = identifier(event.get("agentId")) or identifier(data.get("agentId"))
        if agent and kind not in EVENTS:
            return
        if kind == "assistant.turn_start":
            self.root = "Active"
        elif kind == "assistant.turn_end":
            self.root = "Turn ended"
        elif kind in {"session.start", "session.resume"}:
            self.root = "Session observed"
        elif kind in {"session.shutdown", "session.end"}:
            self.root = "Ended"
        elif kind not in EVENTS:
            return

        if agent:
            if agent not in self.agents and len(self.agents) >= MAX_NODES:
                self.omitted = True
                if kind.startswith("tool."):
                    self.shell_event(kind, data, None, when)
                return
            parent = identifier(event.get("parentAgentId")) or identifier(data.get("parentAgentId"))
            node = self.agents.setdefault(agent, {
                "key": len(self.agents) + 1, "parent": None, "status": "Observed",
                "lastActivity": None,
            })
            if parent and parent != agent:
                node["parent"] = parent
            label = EVENTS[kind]
            if kind.startswith("subagent."):
                node["status"] = "Running" if kind.endswith(".started") else label
            node["lastActivity"] = when or node["lastActivity"]
            if not kind.startswith("tool.") or not self.shell_event(kind, data, node["key"], when):
                self.recent.append({"node": node["key"], "activity": label, "time": when})
        elif kind.startswith("tool.") and not self.shell_event(kind, data, 0, when):
            self.recent.append({"node": 0, "activity": EVENTS[kind], "time": when})

    def snapshot(self):
        nodes = []
        for node in self.agents.values():
            parent = self.agents.get(node["parent"])
            nodes.append({**node, "parent": parent["key"] if parent else None})
        return {"root": self.root, "nodes": nodes, "commands": [cmd.copy() for cmd in self.commands.values()],
                "layoutId": self.layout_id, "recent": list(reversed(self.recent)),
                "nodeLimitReached": self.omitted, "commandLimitReached": self.commands_omitted}


class Tail:
    def __init__(self, path, demo=False):
        self.path = path
        self.demo = demo
        self.lock = threading.Lock()
        self.identity = None
        self.position = 0
        self.partial = b""
        self.discard = False
        self.limited = False
        self.view = EventView()
        self.checked = float("-inf")
        self.cached = {"source": "Waiting", "demo": self.demo, **self.view.snapshot()}

    def snapshot(self):
        with self.lock:
            now = monotonic()
            if now - self.checked < 0.75:
                return self.cached
            self.checked = now
            try:
                source = self.read()
            except OSError:
                source = "Unavailable"
            self.cached = {**self.view.snapshot(), "source": source, "demo": self.demo,
                           "limitedHistory": self.limited}
            return self.cached

    def read(self):
        with self.path.open("rb") as stream:
            stat = os.fstat(stream.fileno())
            identity = (stat.st_dev, stat.st_ino)
            if self.identity != identity or stat.st_size < self.position:
                self.identity = identity
                self.position = 0
                self.partial = b""
                self.discard = False
                self.limited = False
                self.view = EventView()
            if stat.st_size - self.position > WINDOW:
                self.position = stat.st_size - WINDOW
                self.partial = b""
                self.discard = True
                self.limited = True
            stream.seek(self.position)
            block = stream.read(min(CHUNK, max(0, stat.st_size - self.position)))
            self.position += len(block)
        *lines, remainder = block.split(b"\n")
        for line in lines:
            if not self.discard and len(self.partial) + len(line) <= MAX_RECORD:
                try:
                    self.view.accept(json.loads(self.partial + line))
                except (ValueError, RecursionError):
                    self.limited = True
            elif not self.discard:
                self.limited = True
            self.partial = b""
            self.discard = False
        if not self.discard:
            if len(self.partial) + len(remainder) <= MAX_RECORD:
                self.partial += remainder
            else:
                self.partial = b""
                self.discard = self.limited = True
        return "Catching up" if self.position < stat.st_size else "Watching"


class Canvas:
    def __init__(self, sources):
        self.sources = sources

    def snapshot(self):
        sessions = [source.snapshot() for source in self.sources]
        return sessions[0] if len(sessions) == 1 else {"sessions": sessions}


def handler(tail):
    assets = {
        "/": ("text/html; charset=utf-8", (ROOT / "web" / "index.html").read_bytes()),
        "/app.js": ("text/javascript; charset=utf-8", (ROOT / "web" / "app.js").read_bytes()),
        "/style.css": ("text/css; charset=utf-8", (ROOT / "web" / "style.css").read_bytes()),
    }

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.headers.get("Host") not in {f"127.0.0.1:{self.server.server_port}"}:
                self.send_error(403)
                return
            if self.path == "/state":
                mime, body = "application/json", json.dumps(tail.snapshot()).encode()
            elif self.path in assets:
                mime, body = assets[self.path]
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy",
                             "default-src 'self'; frame-ancestors 'none'; base-uri 'none'")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    return Handler


def main():
    parser = argparse.ArgumentParser(description="Read-only live canvas for local Agency sessions.")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--session", type=UUID, action="append",
                        help=f"Local Agency session UUID; repeat for up to {MAX_SESSIONS} sessions")
    source.add_argument("--demo", action="store_true", help="Use the synthetic example")
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    home = Path(os.environ.get("COPILOT_HOME", Path.home() / ".copilot"))
    if args.demo:
        paths = [ROOT / "examples" / name for name in ("orchestra.jsonl", "second-session.jsonl")]
    else:
        sessions = list(dict.fromkeys(args.session))
        if len(sessions) > MAX_SESSIONS:
            parser.error(f"Choose at most {MAX_SESSIONS} local sessions.")
        paths = [home / "session-state" / str(session) / "events.jsonl" for session in sessions]
    for index, path in enumerate(paths, 1):
        if not path.is_file():
            parser.error(f"No local event log for source {index}.")
    canvas = Canvas([Tail(path, demo=args.demo) for path in paths])
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler(canvas)) as server:
        print(f"Agency Subagents Orchestra: http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
