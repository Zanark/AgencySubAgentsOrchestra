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
NAME_LOOKBACK = 192 * 1024 * 1024
NAME_CHUNK = 8 * 1024 * 1024
LIFECYCLE_RECORD = re.compile(rb'"type"\s*:\s*"subagent\.(?:started|completed|failed|cancelled)"')
TASK_TOOL_RECORD = re.compile(rb'"toolName"\s*:\s*"(?:functions\.)?task"')
ID = re.compile(r"[A-Za-z0-9_-]{1,120}", re.ASCII)
SHELLS = {"powershell": "PowerShell", "bash": "Bash"}
SHELL_ACTIONS = {"read_powershell": "read", "read_bash": "read",
                 "stop_powershell": "stop", "stop_bash": "stop"}
DISPATCH_TOOLS = {"task", "functions.task"}
TOOL_ACTIONS = {
    "apply_patch": ("Edit files", False),
    "view": ("Inspect a file or directory", True),
    "rg": ("Search file contents", True),
    "glob": ("Find files", True),
    "lsp": ("Inspect code symbols", True),
    "web_fetch": ("Fetch a web page", True),
    "web_search": ("Search the web", True),
    "read_agent": ("Check a subagent's work", True),
    "write_agent": ("Send a subagent a message", False),
    "sql": ("Query session data", True),
}
AGENT_EVENTS = {
    "subagent.started": "Started",
    "subagent.completed": "Completed",
    "subagent.failed": "Failed",
    "subagent.cancelled": "Cancelled",
}
EVENTS = {
    **AGENT_EVENTS,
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


def agent_identity(event, data):
    return identifier(event.get("agentId")) or identifier(data.get("agentId"))


def recorded_agent_name(data):
    return display_name(data.get("agentDisplayName")) or display_name(data.get("agentName"))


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
    def __init__(self, shell_labels=False):
        self.agents = {}
        self.older_names = {}
        self.task_dispatches = {}
        self.task_starts = {}
        self.task_titles = {}
        self.task_outcomes = {}
        self.task_sequence = MAX_NODES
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
        self.activity_calls = {}
        self.root = "Observed"
        self.session_name = None
        self.root_name = None
        self.omitted = False
        self.commands_omitted = False
        self.shell_labels = shell_labels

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
                args = data.get("arguments")
                if self.shell_labels and isinstance(args, dict):
                    label = display_name(args.get("description"))
                    if label:
                        self.commands[call]["label"] = label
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
        outcome = {
            "Started": "Running",
            "Completed": "Succeeded",
            "Failed": f"Failed · exit code {command['exitCode']}",
            "Stopped": "Stopped",
            "Launch failed": "Could not start",
            "Exit pending": "Launch returned · exit unconfirmed",
            "Exit unknown": "No exit status recorded",
        }[command["status"]]
        self.record_activity(("shell", command["key"]), command["key"], command.get("label") or
                             f"Run {command['shell']} task", outcome, when, actor=command["parent"])

    def record_activity(self, key, node, action, outcome, when, routine=False, *, actor=None):
        for row in self.recent:
            if row["_key"] == key:
                self.recent.remove(row)
                break
        if len(self.recent) == self.recent.maxlen:
            evict = next((row for row in self.recent if row["routine"]), None)
            if evict is None and not routine:
                evict = next((row for row in self.recent if not row["outcome"].startswith("Waiting")), None)
            if evict is not None:
                self.recent.remove(evict)
            elif routine:
                return
        self.recent.append({"_key": key, "node": node, "owner": node if actor is None else actor,
                            "activity": action, "outcome": outcome,
                            "time": when, "routine": routine})

    def tool_activity(self, kind, data, owner, when):
        call = identifier(data.get("toolCallId"))
        raw_name = data.get("toolName")
        name = raw_name.removeprefix("functions.") if isinstance(raw_name, str) else None
        if name in {"task", "ask_user", *SHELL_ACTIONS}:
            return
        if kind == "tool.execution_start":
            action, routine = TOOL_ACTIONS.get(name, ("Use another tool", True))
            if call:
                self.remember(self.activity_calls, call, (owner, action, routine))
            self.record_activity(("tool", call or uuid4()), owner, action, "Running", when, routine)
        else:
            started = self.activity_calls.pop(call, None)
            if not started:
                return
            owner, action, routine = started
            result = data.get("success")
            outcome = "Succeeded" if result is True else "Failed" if result is False else "Finished · result unknown"
            self.record_activity(("tool", call), owner, action, outcome, when, routine)

    def remember(self, mapping, key, value):
        if key not in mapping and len(mapping) >= MAX_TRACKED_CALLS:
            mapping.pop(next(iter(mapping)))
        mapping[key] = value

    def task_metadata(self, kind, data, agent, *, when=None, root_dispatch=False, historical=False):
        call = identifier(data.get("toolCallId"))
        if not call:
            return
        if kind == "tool.execution_start":
            tool = data.get("toolName")
            args = data.get("arguments")
            if not isinstance(tool, str) or tool not in DISPATCH_TOOLS or not isinstance(args, dict):
                return
            title = args.get("description")
            if not isinstance(title, str) or not 0 < len(title) <= 512:
                return
            if not historical or call not in self.task_dispatches:
                self.remember(self.task_dispatches, call, (title, 0 if root_dispatch else agent))
        elif kind == "subagent.started" and agent:
            interaction = identifier(data.get("interactionId"))
            title = data.get("agentDescription")
            if not interaction or not isinstance(title, str) or not 0 < len(title) <= 512:
                return
            if not historical or call not in self.task_starts:
                self.remember(self.task_starts, call, (agent, interaction, title, historical, when))
        elif kind in AGENT_EVENTS and agent:
            correlation = (call, agent)
            if not historical or correlation not in self.task_outcomes:
                status = AGENT_EVENTS[kind]
                if status == "Completed" and data.get("success") is False:
                    status = "Failed"
                self.remember(self.task_outcomes, correlation, status)
            return
        else:
            return

        started = self.task_starts.get(call)
        if not started:
            return
        agent, interaction, title, historical, start_time = started
        dispatched = self.task_dispatches.get(call)
        if not dispatched or dispatched[0] != title or not (label := display_name(title)):
            return
        existing = self.task_titles.get(agent)
        if existing and historical:
            return
        if existing:
            key = existing[3]
        else:
            self.task_sequence += 1
            key = self.task_sequence
        self.remember(self.task_titles, agent, (label, interaction, historical, key, call, dispatched[1], start_time))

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
                    self.note_attention(key, old[0], old[1], "Console approval", "Request closed", when)
                return
        elif kind == "tool.execution_start" and call and data.get("toolName") == "ask_user":
            key = ("input", call)
        else:
            if kind == "tool.execution_complete" and call:
                old = self.waits.pop(("input", call), None)
                if old:
                    self.note_attention(("input", call), old[0], old[1], "Console input", "Request closed", when)
                self.call_owners.pop(call, None)
            return
        label = "Console approval" if key[0] == "permission" else "Console input"
        self.remember(self.waits, key, (owner, call, label))
        self.note_attention(key, owner, call, label, "Waiting · respond in Agency", when)

    def note_attention(self, key, owner, call, label, outcome, when):
        command = self.commands.get(call)
        self.record_activity(key, command["key"] if command else owner, label, outcome, when, actor=owner)

    def clear_waits(self, owner, when):
        for key in [key for key, wait in self.waits.items() if wait[0] == owner]:
            _, call, label = self.waits.pop(key)
            self.note_attention(key, owner, call, label, "Turn ended · response not observed", when)

    def accept(self, event):
        if not isinstance(event, dict):
            return
        kind = event.get("type")
        if not isinstance(kind, str):
            return
        data = event.get("data")
        data = data if isinstance(data, dict) else {}
        when = timestamp(event.get("timestamp"))
        agent = agent_identity(event, data)
        if kind not in EVENTS and kind not in {"assistant.turn_start", "assistant.turn_end", "session.start",
                                                "session.resume", "session.shutdown", "session.end",
                                                "permission.requested", "permission.completed", "abort"}:
            return
        self.task_metadata(kind, data, agent, when=when,
                           root_dispatch=event.get("agentId") is None and data.get("agentId") is None)
        name = recorded_agent_name(data)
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
                    self.clear_waits(node["key"], when)
                self.record_activity(("agent", node["key"]), node["key"], "Subagent",
                                     node["status"], when)
            elif kind in {"assistant.turn_start", "assistant.turn_end", "abort"} and node["status"] not in {
                "Completed", "Failed", "Cancelled", "Stopped",
            }:
                node["status"] = {"assistant.turn_start": "Running", "assistant.turn_end": "Turn ended",
                                  "abort": "Stopped"}[kind]
                if kind != "assistant.turn_start":
                    self.clear_waits(node["key"], when)
                self.record_activity(("agent", node["key"]), node["key"], "Subagent",
                                     node["status"], when)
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
                self.clear_waits(0, when)
            elif kind in {"session.shutdown", "session.end"}:
                self.root = "Ended"
                for owner in {wait[0] for wait in self.waits.values()}:
                    self.clear_waits(owner, when)
                for cmd in self.commands.values():
                    if cmd["status"] == "Started":
                        cmd["status"] = "Exit unknown"
                        self.record_shell(cmd, when)
                for child in self.agents.values():
                    if child["status"] == "Running":
                        child["status"] = "Outcome unknown"
                        self.record_activity(("agent", child["key"]), child["key"], "Subagent",
                                             "Session ended · outcome unknown", when)
        if kind.startswith("tool."):
            call = identifier(data.get("toolCallId"))
            if call and kind == "tool.execution_start":
                self.remember(self.call_owners, call, owner)
                if isinstance(data.get("toolName"), str) and data["toolName"] in DISPATCH_TOOLS:
                    self.remember(self.dispatch_owners, call, owner)
            self.wait_event(kind, data, owner, when)
            if not self.shell_event(kind, data, owner, when) and data.get("toolName") != "ask_user":
                self.tool_activity(kind, data, owner, when)
        elif kind.startswith("permission."):
            self.wait_event(kind, data, owner, when)

    def snapshot(self):
        owners, calls = {}, {}
        for owner, call, label in self.waits.values():
            owners[owner] = label
            if call:
                calls[call] = label
        nodes = []
        task_interactions = {self.task_titles[agent][1] for agent in self.agents if agent in self.task_titles}
        if not task_interactions:
            latest = max((task for task in self.task_titles.values() if task[2]),
                         key=lambda task: task[6] or "", default=None)
            if latest:
                task_interactions.add(latest[1])
        historical = [(agent, task) for agent, task in self.task_titles.items()
                      if agent not in self.agents and task[2] and task[1] in task_interactions]
        room = MAX_NODES - len(self.agents)
        keys = {agent: node["key"] for agent, node in self.agents.items()}
        keys.update((agent, task[3]) for agent, task in historical[:room])

        def dispatch_parent(agent, owner):
            return 0 if owner == 0 else keys.get(owner) if owner != agent else None

        for agent, node in self.agents.items():
            task = self.task_titles.get(agent)
            if node["parent"] is not None:
                linked = keys.get(node["parent"])
            elif "dispatchParent" in node:
                linked = node["dispatchParent"]
            else:
                linked = dispatch_parent(agent, task[5]) if task else None
            public = {**{k: v for k, v in node.items() if k != "dispatchParent"},
                      "parent": linked, "attention": owners.get(node["key"])}
            if task:
                public["name"] = task[0]
            elif "name" not in public and agent in self.older_names:
                public["name"] = self.older_names[agent]
            nodes.append(public)
        for agent, (title, _, _, key, call, owner, _) in historical[:room]:
            status = self.task_outcomes.get((call, agent), "outcome unknown").lower()
            nodes.append({"key": key, "name": title, "parent": dispatch_parent(agent, owner), "attention": None,
                          "lastActivity": None, "status": f"Historical · {status}"})
        commands = [{**cmd, "attention": calls.get(call)} for call, cmd in self.commands.items()]
        return {"root": self.root, "rootName": self.root_name, "rootAttention": owners.get(0),
                "sessionName": self.session_name, "nodes": nodes, "commands": commands,
                "layoutId": self.layout_id, "recent": [
                    {k: v for k, v in row.items() if k != "_key"} for row in reversed(self.recent)],
                "nodeLimitReached": self.omitted or len(historical) > room, "commandLimitReached": self.commands_omitted}


class Tail:
    def __init__(self, path, demo=False, shell_labels=False):
        self.path = path
        self.demo = demo
        self.shell_labels = demo or shell_labels
        self.lock = threading.Lock()
        self.identity = None
        self.position = 0
        self.partial = b""
        self.discard = False
        self.limited = False
        self.name_position = self.name_floor = self.name_anchor = 0
        self.name_partial = None
        self.view = EventView(shell_labels=self.shell_labels)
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
                self.name_position = self.name_floor = self.name_anchor = 0
                self.name_partial = None
                self.view = EventView(shell_labels=self.shell_labels)
            if stat.st_size - self.position > WINDOW:
                self.position = stat.st_size - WINDOW
                self.partial = b""
                self.discard = True
                self.limited = True
                if self.name_position <= self.name_floor:
                    self.name_floor = max(self.name_anchor, self.position - NAME_LOOKBACK)
                    self.name_position = self.name_anchor = self.position
                    self.name_partial = None
            stream.seek(self.position)
            block = stream.read(min(CHUNK, max(0, stat.st_size - self.position)))
            self.position += len(block)
            self.consume(block)
            self.read_older_metadata(stream)
        reading_names = self.name_position > self.name_floor
        return "Catching up" if self.position < stat.st_size or reading_names else "Watching"

    def consume(self, block):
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

    def read_older_metadata(self, stream):
        names = self.view.older_names
        agents = self.view.agents
        if self.name_position <= self.name_floor:
            return
        start = max(self.name_floor, self.name_position - NAME_CHUNK)
        stream.seek(start)
        block = stream.read(self.name_position - start)
        if len(block) != self.name_position - start:
            return
        self.name_position = start
        # Walk newest first; only reassemble a bounded line across chunk boundaries.
        first, *rest = block.split(b"\n")
        previous = self.name_partial
        if rest:
            last = rest.pop()
            if previous is not None and len(last) + len(previous) <= MAX_RECORD:
                rest.append(last + previous)
            self.name_partial = first if len(first) <= MAX_RECORD else None
        else:
            self.name_partial = (first + previous if previous is not None
                                 and len(first) + len(previous) <= MAX_RECORD else None)
        if start == 0 and self.name_partial is not None:
            rest.insert(0, self.name_partial)
        for line in reversed(rest):
            if len(line) > MAX_RECORD or not (LIFECYCLE_RECORD.search(line) or TASK_TOOL_RECORD.search(line)):
                continue
            try:
                event = json.loads(line)
                data = event.get("data")
                kind = event.get("type")
                if not isinstance(kind, str) or not isinstance(data, dict):
                    continue
            except (ValueError, RecursionError, AttributeError):
                continue
            agent = agent_identity(event, data)
            self.view.task_metadata(kind, data, agent, historical=True, when=timestamp(event.get("timestamp")),
                                    root_dispatch=event.get("agentId") is None and data.get("agentId") is None)
            if kind not in AGENT_EVENTS:
                continue
            name = recorded_agent_name(data)
            if not agent or not name or agent in names:
                continue
            if len(names) >= MAX_NODES:
                if agent not in agents:
                    continue
                victim = next((key for key in names if key not in agents), None)
                if victim is None:
                    continue
                del names[victim]
            names[agent] = name


class Canvas:
    def __init__(self, sources):
        self.sources = sources

    def snapshot(self):
        sessions = [source.snapshot() for source in self.sources]
        return sessions[0] if len(sessions) == 1 else {"sessions": sessions}


def handler(tail):
    assets = {
        "/": ("text/html; charset=utf-8", (ROOT / "web" / "index.html").read_bytes()),
        "/orchestra-mark.svg": ("image/svg+xml", (ROOT / "web" / "orchestra-mark.svg").read_bytes()),
        "/card-filters.js": ("text/javascript; charset=utf-8", (ROOT / "web" / "card-filters.js").read_bytes()),
        "/card-filters.css": ("text/css; charset=utf-8", (ROOT / "web" / "card-filters.css").read_bytes()),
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
    parser.add_argument("--shell-labels", action="store_true",
                        help="Show recorded shell descriptions on this local viewer")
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
    canvas = Canvas([Tail(path, demo=args.demo, shell_labels=args.shell_labels) for path in paths])
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler(canvas)) as server:
        print(f"Agency Subagents Orchestra: http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
