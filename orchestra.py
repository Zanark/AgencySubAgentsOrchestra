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
from unicodedata import category
from uuid import UUID, uuid4


ROOT = Path(__file__).resolve().parent
WINDOW = 512 * 1024
CHUNK = 64 * 1024
MAX_RECORD = 128 * 1024
MAX_NODES = 200
MAX_COMMANDS = 100
MAX_SESSIONS = 4
MAX_TRACKED_CALLS = 256
MAX_WORKSPACE = 16 * 1024
ID = re.compile(r"[A-Za-z0-9_-]{1,120}", re.ASCII)
SHELLS = {"powershell": "PowerShell", "bash": "Bash"}
SHELL_ACTIONS = {"read_powershell": "read", "read_bash": "read",
                 "stop_powershell": "stop", "stop_bash": "stop"}
DISPATCH_TOOLS = {"task", "functions.task"}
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


def display_name(value):
    if not isinstance(value, str):
        return None
    clean = "".join(ch for ch in value[:512] if not category(ch).startswith("C") or ch.isspace())
    return " ".join(clean.split())[:96] or None


def workspace_name(path):
    try:
        with path.open("rb") as stream:
            data = stream.read(MAX_WORKSPACE + 1)
        if len(data) > MAX_WORKSPACE:
            return None
        text = data.decode("utf-8-sig")
    except (OSError, UnicodeError):
        return None
    match = re.search(r"^name:[ \t]+([^\r\n]+)", text, re.MULTILINE)
    if not match:
        return None
    value = match[1].strip()
    if value.startswith('"'):
        try:
            value, _ = json.JSONDecoder().raw_decode(value)
        except ValueError:
            return None
        if not isinstance(value, str):
            return None
    elif value.startswith("'"):
        quoted = re.match(r"'((?:[^']|'')*)'(?:[ \t]+#.*)?$", value)
        if not quoted:
            return None
        value = quoted[1].replace("''", "'")
    elif value.startswith((">", "|", "!", "{", "[", "&", "*")) or value in {"null", "~"}:
        return None
    else:
        value = re.split(r"[ \t]+#", value, maxsplit=1)[0]
    return display_name(value)


class EventView:
    def __init__(self):
        self.agents = {}
        self.commands = {}
        self.handles = {}
        self.command_handles = {}
        self.command_sequence = 0
        self.operations = {}
        self.call_owners = {}
        self.dispatch_owners = {}
        self.waits = {}
        self.layout_id = uuid4().hex
        self.recent = deque(maxlen=50)
        self.root = "Observed"
        self.session_name = None
        self.root_name = None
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

    def remember(self, mapping, key, value):
        if key not in mapping and len(mapping) >= MAX_TRACKED_CALLS:
            mapping.pop(next(iter(mapping)))
        mapping[key] = value

    def wait_event(self, kind, data, owner, when):
        call = identifier(data.get("toolCallId"))
        if kind.startswith("permission."):
            request = identifier(data.get("requestId"))
            if not request:
                return
            key = ("permission", request)
            if kind == "permission.requested":
                for field in ("permissionRequest", "promptRequest"):
                    detail = data.get(field)
                    if not call and isinstance(detail, dict):
                        call = identifier(detail.get("toolCallId"))
                owner = self.call_owners.get(call, owner)
            else:
                old = self.waits.pop(key, None)
                if old:
                    self.note_attention(old[0], old[1], "Console approval answered", when)
                return
        elif kind == "tool.execution_start" and call and data.get("toolName") == "ask_user":
            key = ("input", call)
        else:
            if kind == "tool.execution_complete" and call:
                old = self.waits.pop(("input", call), None)
                if old:
                    self.note_attention(old[0], old[1], "Console input answered", when)
                self.call_owners.pop(call, None)
            return
        label = "Console approval" if key[0] == "permission" else "Console input"
        self.remember(self.waits, key, (owner, call, label))
        self.note_attention(owner, call, f"Waiting: {label.lower()}", when)

    def note_attention(self, owner, call, label, when):
        command = self.commands.get(call)
        self.recent.append({"node": command["key"] if command else owner, "activity": label, "time": when})

    def clear_waits(self, owner):
        for key in [key for key, wait in self.waits.items() if wait[0] == owner]:
            del self.waits[key]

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
        if kind not in EVENTS and kind not in {"assistant.turn_start", "assistant.turn_end", "session.start",
                                                "session.resume", "session.shutdown", "session.end",
                                                "permission.requested", "permission.completed", "abort"}:
            return
        name = display_name(data.get("agentDisplayName")) or display_name(data.get("agentName"))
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
            elif node["parent"] is None:
                dispatch = identifier(data.get("parentToolCallId"))
                if not dispatch and kind.startswith("subagent."):
                    dispatch = identifier(data.get("toolCallId"))
                if dispatch in self.dispatch_owners and self.dispatch_owners[dispatch] != node["key"]:
                    node["dispatchParent"] = self.dispatch_owners[dispatch]
            if name:
                node["name"] = name
            label = EVENTS.get(kind)
            if kind.startswith("subagent."):
                if label == "Completed" and data.get("success") is False:
                    label = "Failed"
                node["status"] = "Running" if kind.endswith(".started") else label
                if label != "Started":
                    self.clear_waits(node["key"])
            elif kind in {"assistant.turn_start", "assistant.turn_end", "abort"} and node["status"] not in {
                "Completed", "Failed", "Cancelled", "Stopped",
            }:
                node["status"] = {"assistant.turn_start": "Running", "assistant.turn_end": "Turn ended",
                                  "abort": "Stopped"}[kind]
                if kind != "assistant.turn_start":
                    self.clear_waits(node["key"])
            node["lastActivity"] = when or node["lastActivity"]
            owner = node["key"]
        else:
            owner = 0
            if name and kind in {"session.start", "session.resume", "assistant.turn_start"}:
                self.root_name = name
            if kind in {"session.start", "session.resume"}:
                self.session_name = display_name(data.get("sessionName")) or self.session_name
                self.root = "Session observed"
            elif kind == "assistant.turn_start":
                self.root = "Active"
            elif kind in {"assistant.turn_end", "abort"}:
                self.root = "Turn ended" if kind == "assistant.turn_end" else "Stopped"
                self.clear_waits(0)
            elif kind in {"session.shutdown", "session.end"}:
                self.root = "Ended"
                self.waits.clear()
                for cmd in self.commands.values():
                    if cmd["status"] == "Started":
                        cmd["status"] = "Exit unknown"
                for child in self.agents.values():
                    if child["status"] == "Running":
                        child["status"] = "Outcome unknown"
        if kind.startswith("tool."):
            call = identifier(data.get("toolCallId"))
            if call and kind == "tool.execution_start":
                self.remember(self.call_owners, call, owner)
                if isinstance(data.get("toolName"), str) and data["toolName"] in DISPATCH_TOOLS:
                    self.remember(self.dispatch_owners, call, owner)
            self.wait_event(kind, data, owner, when)
            if not self.shell_event(kind, data, owner, when) and data.get("toolName") != "ask_user":
                self.recent.append({"node": owner, "activity": EVENTS[kind], "time": when})
        elif kind.startswith("permission."):
            self.wait_event(kind, data, owner, when)
        elif agent and kind in EVENTS:
            self.recent.append({"node": owner, "activity": EVENTS[kind], "time": when})

    def snapshot(self):
        owners, calls = {}, {}
        for owner, call, label in self.waits.values():
            owners[owner] = label
            if call:
                calls[call] = label
        nodes = []
        for node in self.agents.values():
            parent = self.agents.get(node["parent"])
            linked = parent["key"] if parent else node.get("dispatchParent") if node["parent"] is None else None
            nodes.append({**{k: v for k, v in node.items() if k != "dispatchParent"},
                          "parent": linked, "attention": owners.get(node["key"])})
        commands = [{**cmd, "attention": calls.get(call)} for call, cmd in self.commands.items()]
        return {"root": self.root, "rootName": self.root_name, "rootAttention": owners.get(0),
                "sessionName": self.session_name, "nodes": nodes, "commands": commands,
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
        self.name_checked = float("-inf")
        self.name = None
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
            if not self.demo and now - self.name_checked >= 5:
                self.name_checked = now
                self.name = workspace_name(self.path.with_name("workspace.yaml"))
            self.cached["sessionName"] = self.name or self.cached["sessionName"]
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
