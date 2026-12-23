import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from orchestra import CHUNK, MAX_COMMANDS, MAX_RECORD, WINDOW, Canvas, EventView, Tail, workspace_name


def event(kind, **fields):
    return (json.dumps({"type": kind, **fields}) + "\n").encode()


class EventViewTests(unittest.TestCase):
    def test_explicit_parent_only_and_observed_completion(self):
        view = EventView()
        view.accept({"type": "subagent.completed", "agentId": "child", "parentId": "event-id",
                     "data": {"agentDisplayName": "Smoke Test Runner", "toolCallId": "private-id"}})
        self.assertIsNone(view.snapshot()["nodes"][0]["parent"])
        view.accept({"type": "tool.execution_start", "agentId": "parent",
                     "data": {"arguments": {"secret": "private text"}}})
        view.accept({"type": "tool.execution_start", "agentId": "child", "data": {"parentAgentId": "parent"}})
        snapshot = view.snapshot()
        self.assertEqual(snapshot["nodes"][0]["status"], "Completed")
        self.assertEqual(snapshot["nodes"][0]["parent"], 2)
        self.assertEqual(snapshot["nodes"][0]["name"], "Smoke Test Runner")
        encoded = json.dumps(snapshot)
        for value in ("private", "child", "event-id"):
            self.assertNotIn(value, encoded)

    def test_child_turn_does_not_change_parent_state(self):
        view = EventView()
        view.accept({"type": "assistant.turn_start"})
        view.accept({"type": "assistant.turn_end", "agentId": "child"})
        self.assertEqual(view.snapshot()["root"], "Active")
        self.assertEqual(view.snapshot()["nodes"][0]["status"], "Turn ended")

    def test_explicit_console_wait_is_scoped_and_resolved_without_exposing_payload(self):
        view = EventView()
        view.accept({"type": "tool.execution_start", "agentId": "child",
                     "data": {"toolName": "powershell", "toolCallId": "call"}})
        view.accept({"type": "permission.requested", "data": {"requestId": "wait",
                     "permissionRequest": {"toolCallId": "call", "fullCommandText": "private text"}}})
        view.accept({"type": "tool.execution_start", "data": {"toolName": "ask_user",
                     "toolCallId": "ask", "arguments": {"message": "private prompt"}}})
        snapshot = view.snapshot()
        self.assertEqual(snapshot["rootAttention"], "Console input")
        self.assertEqual(snapshot["nodes"][0]["attention"], "Console approval")
        self.assertEqual(snapshot["commands"][0]["attention"], "Console approval")
        self.assertNotIn("private", json.dumps(snapshot))
        view.accept({"type": "permission.completed", "data": {"requestId": "wait"}})
        view.accept({"type": "tool.execution_complete", "data": {"toolCallId": "ask", "success": True}})
        snapshot = view.snapshot()
        self.assertIsNone(snapshot["rootAttention"])
        self.assertIsNone(snapshot["nodes"][0]["attention"])
        self.assertIsNone(snapshot["commands"][0]["attention"])
        self.assertEqual(snapshot["commands"][0]["status"], "Started")

    def test_named_agents_and_exact_dispatch_correlation(self):
        view = EventView()
        view.accept({"type": "session.start", "data": {"sessionName": "Release band", "agentName": "Conductor"}})
        view.accept({"type": "tool.execution_start", "data": {"toolName": "task", "toolCallId": "dispatch"}})
        view.accept({"type": "subagent.started", "agentId": "child",
                     "data": {"parentToolCallId": "dispatch", "agentDisplayName": "Build\u202e Captain"}})
        view.accept({"type": "subagent.completed", "agentId": "child", "data": {"success": False}})
        view.accept({"type": "assistant.turn_end", "agentId": "child"})
        result = view.snapshot()
        self.assertEqual((result["sessionName"], result["rootName"]), ("Release band", "Conductor"))
        self.assertEqual((result["nodes"][0]["parent"], result["nodes"][0]["name"],
                          result["nodes"][0]["status"]), (0, "Build Captain", "Failed"))
        self.assertNotIn("dispatch", json.dumps(result))

    def test_title_requires_matching_recorded_task_description_and_exact_call(self):
        view = EventView()
        for call, title in (("private-match", "Build the demo"), ("private-other", "Wrong title")):
            view.accept({"type": "tool.execution_start", "data": {"toolName": "task", "toolCallId": call,
                         "arguments": {"description": title, "name": "private-name", "prompt": "private-prompt"}}})
        for agent, call in (("private-a", "private-match"), ("private-b", "private-other"),
                            ("private-c", "private-unknown")):
            view.accept({"type": "subagent.started", "agentId": agent, "data": {
                "toolCallId": call, "interactionId": "private-interaction",
                "agentName": "Engineer", "agentDescription": "Build the demo"}})
        snapshot = view.snapshot()
        self.assertEqual([n["name"] for n in snapshot["nodes"]], ["Build the demo", "Engineer", "Engineer"])
        self.assertNotIn("private-", json.dumps(snapshot))
        self.assertNotIn("Wrong title", json.dumps(snapshot))

    def test_shell_launch_and_followup_are_one_owned_node_without_payload(self):
        view = EventView()
        view.accept({"type": "tool.execution_start", "agentId": "private-agent",
                     "data": {"toolName": "powershell", "toolCallId": "private-call",
                              "arguments": {"command": "private-command"}}})
        view.accept({"type": "tool.execution_complete", "data": {"toolCallId": "private-call",
                     "success": True, "result": {"content": "private-output",
                                                 "structuredContent": {"shellId": "private-shell"}}}})
        pending = view.snapshot()["commands"][0]
        self.assertEqual((pending["parent"], pending["status"], pending["exitCode"]), (1, "Exit pending", None))
        view.accept({"type": "tool.execution_start", "data": {"toolCallId": "private-read",
                     "toolName": "read_powershell", "arguments": {"shellId": "private-shell"}}})
        view.accept({"type": "tool.execution_complete", "data": {"toolCallId": "private-read",
                     "success": True, "shellExecution": {"exitCode": 7}}})
        snapshot = view.snapshot()
        self.assertEqual(len(snapshot["commands"]), 1)
        self.assertEqual(snapshot["commands"][0]["status"], "Failed")
        self.assertEqual(snapshot["commands"][0]["exitCode"], 7)
        self.assertNotIn("private", json.dumps(snapshot))

    def test_shell_labels_are_opt_in_and_never_fall_back_to_command_text(self):
        start = {"type": "tool.execution_start", "data": {"toolName": "powershell",
                 "toolCallId": "test", "arguments": {
                     "description": "  Verify\u202e\n rehearsal ", "command": "private-command"}}}
        default, opted_in = EventView(), EventView(shell_labels=True)
        for view in (default, opted_in):
            view.accept(start)
            self.assertNotIn("private-command", json.dumps(view.snapshot()))
        self.assertNotIn("label", default.snapshot()["commands"][0])
        self.assertEqual(opted_in.snapshot()["commands"][0]["label"], "Verify rehearsal")
        start["data"]["toolCallId"] = "untitled"
        del start["data"]["arguments"]["description"]
        opted_in.accept(start)
        self.assertNotIn("label", opted_in.snapshot()["commands"][1])

    def test_activity_correlates_tool_results_to_the_original_actor(self):
        view = EventView()
        for owner in ("alpha", "beta"):
            view.accept({"type": "tool.execution_start", "agentId": owner, "data": {
                "toolName": "rg", "toolCallId": owner, "arguments": {"query": "private-query"}}})
        for call, success in (("beta", True), ("alpha", False)):
            view.accept({"type": "tool.execution_complete", "data": {
                "toolCallId": call, "success": success, "result": "private-output"}})
        rows = view.snapshot()["recent"]
        self.assertEqual([(r["owner"], r["activity"], r["outcome"]) for r in rows],
                         [(1, "Search file contents", "Failed"), (2, "Search file contents", "Succeeded")])
        self.assertNotIn("private", json.dumps(rows))

    def test_activity_keeps_console_requests_distinct_from_shell_outcomes(self):
        view = EventView(shell_labels=True)
        view.accept({"type": "tool.execution_start", "data": {
            "toolName": "powershell", "toolCallId": "shell", "arguments": {"description": "Check inventory"}}})
        view.accept({"type": "permission.requested", "data": {"requestId": "req", "toolCallId": "shell"}})
        view.accept({"type": "tool.execution_complete", "data": {"toolCallId": "shell", "success": True,
                     "result": {"structuredContent": {"shellId": "private-handle"}}}})
        self.assertEqual([(r["activity"], r["outcome"]) for r in view.snapshot()["recent"]],
                         [("Check inventory", "Launch returned · exit unconfirmed"),
                          ("Console approval", "Waiting · respond in Agency")])
        view.accept({"type": "assistant.turn_end"})
        self.assertEqual(view.snapshot()["recent"][0]["outcome"], "Turn ended · response not observed")

    def test_routine_activity_does_not_evict_an_open_console_wait(self):
        view = EventView()
        view.accept({"type": "tool.execution_start", "data": {"toolName": "ask_user", "toolCallId": "ask"}})
        for i in range(60):
            view.accept({"type": "tool.execution_start", "data": {"toolName": "view", "toolCallId": str(i)}})
        self.assertEqual(len(view.snapshot()["recent"]), 50)
        self.assertTrue(any(r["activity"] == "Console input" and r["outcome"].startswith("Waiting")
                            for r in view.snapshot()["recent"]))

    def test_shells_ignore_unmatched_completions_and_bound_inventory(self):
        view = EventView()
        view.accept({"type": "tool.execution_complete", "data": {"toolCallId": "missing",
                     "shellExecution": {"exitCode": 0}}})
        self.assertFalse(view.snapshot()["commands"])
        for i in range(MAX_COMMANDS + 2):
            view.accept({"type": "tool.execution_start", "data": {"toolName": "powershell", "toolCallId": str(i)}})
        snapshot = view.snapshot()
        self.assertEqual(len(snapshot["commands"]), MAX_COMMANDS)
        self.assertEqual(snapshot["commands"][0]["parent"], 0)
        self.assertEqual(snapshot["commands"][-1]["key"], f"s{MAX_COMMANDS + 2}")
        self.assertTrue(snapshot["commandLimitReached"])


class TailTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "events.jsonl"
        self.path.touch()
        self.tail = Tail(self.path)

    def append(self, data):
        with self.path.open("ab") as stream:
            stream.write(data)

    def test_partial_utf8_lines_are_only_emitted_after_lf(self):
        self.append(b'{"type":"tool.execution_start","data":{"private":"\xc3')
        self.tail.read()
        self.assertFalse(self.tail.view.recent)
        self.append(b'\xa9"}}\r\n')
        self.tail.read()
        self.assertEqual(len(self.tail.view.recent), 1)
        self.tail.read()
        self.assertEqual(len(self.tail.view.recent), 1)

    def test_tail_bounds_and_recovers_after_oversized_record(self):
        self.append(b"x" * (WINDOW + MAX_RECORD))
        self.append(b"\n" + event("assistant.turn_start"))
        self.assertEqual(self.tail.read(), "Catching up")
        self.assertLessEqual(len(self.tail.partial), CHUNK)
        while self.tail.read() == "Catching up":
            pass
        self.assertTrue(self.tail.limited)
        self.assertEqual(self.tail.view.root, "Active")

    def test_late_attach_recovers_only_recorded_names_for_visible_agents(self):
        self.append(
            event("subagent.started", agentId="private-child", data={"agentName": "Older name"}) +
            event("subagent.completed", agentId="private-child", data={
                "agentDisplayName": "Build\u202e Captain", "parentAgentId": "private-parent",
                "agentDescription": "private-description"}) +
            event("subagent.started", agentId="private-history", data={"agentName": "Historical only"}) +
            event("assistant.message", agentId="private-child", data={"agentName": "Not lifecycle"}) +
            event("tool.execution_start", data={"toolCallId": "private-old-shell", "toolName": "powershell"}) +
            b" " * WINDOW + b"\n" +
            event("assistant.turn_start", agentId="private-child") +
            event("tool.execution_start", agentId="private-child", data={
                "toolCallId": "private-shell", "toolName": "powershell", "arguments": {
                    "description": "Check build", "command": "private-command"}}))
        tail = Tail(self.path, shell_labels=True)
        with patch("orchestra.NAME_CHUNK", 127):
            for _ in range(16):
                tail.read()
        snapshot = tail.view.snapshot()
        self.assertTrue(tail.limited)
        self.assertEqual([(n["name"], n["status"], n["parent"]) for n in snapshot["nodes"]],
                         [("Build Captain", "Running", None)])
        self.assertEqual([(c["label"], c["parent"]) for c in snapshot["commands"]],
                         [("Check build", 1)])
        self.assertNotIn("private-", json.dumps(snapshot))
        self.assertNotIn("Historical only", json.dumps(snapshot))

        self.append(event("subagent.started", agentId="private-child",
                          data={"agentName": "New recorded name"}))
        tail.read()
        self.assertEqual(tail.view.snapshot()["nodes"][0]["name"], "New recorded name")

    def test_late_attach_does_not_read_names_past_lookback_or_reuse_them_after_reset(self):
        self.append(
            event("subagent.started", agentId="old", data={"agentName": "Too far"}) +
            b" " * 2048 + b"\n" +
            event("subagent.started", agentId="near", data={"agentName": "Within bounds"}) +
            b" " * WINDOW + b"\n" +
            event("assistant.turn_start", agentId="old") +
            event("assistant.turn_start", agentId="near"))
        with patch("orchestra.NAME_LOOKBACK", 512):
            while self.tail.read() == "Catching up":
                pass
        self.assertEqual([n.get("name") for n in self.tail.view.snapshot()["nodes"]],
                         [None, "Within bounds"])

        self.path.write_bytes(event("assistant.turn_start", agentId="near"))
        self.tail.read()
        self.assertNotIn("name", self.tail.view.snapshot()["nodes"][0])

    def test_late_attach_shows_only_correlated_historical_siblings_as_unknown(self):
        for agent, interaction, title in (("live", "cohort", "Check the build"),
                                          ("older", "cohort", "Design the build"),
                                          ("finished", "cohort", "Prepare the build"),
                                          ("unrelated", "other", "Other work")):
            owner = {"agentId": "live"} if agent == "older" else {}
            self.append(event("tool.execution_start", **owner, data={"toolCallId": agent,
                              "toolName": "functions.task",
                              "arguments": {"description": title, "prompt": "private-prompt"}}))
            self.append(event("subagent.started", agentId=agent, data={
                "toolCallId": agent, "interactionId": interaction, "agentDescription": title,
                "agentDisplayName": "Engineer"}))
        self.append(event("subagent.completed", agentId="finished",
                          data={"toolCallId": "finished"}))
        self.append(event("subagent.completed", agentId="unrelated",
                          data={"toolCallId": "older"}))
        self.append(b" " * WINDOW + b"\n" + event("subagent.completed", agentId="live",
                    data={"agentDisplayName": "Engineer"}))
        for _ in range(10):
            self.tail.read()
        snapshot = self.tail.view.snapshot()
        self.assertEqual([(n["name"], n["status"], n["parent"]) for n in snapshot["nodes"]],
                         [("Check the build", "Completed", 0),
                          ("Prepare the build", "Historical · completed", 0),
                          ("Design the build", "Historical · outcome unknown", 1)])
        self.assertEqual([r["outcome"] for r in snapshot["recent"]], ["Completed"])
        self.assertNotIn("private-prompt", json.dumps(snapshot))

        self.append(event("assistant.turn_start", agentId="older"))
        self.tail.read()
        self.assertEqual([(n["name"], n["status"]) for n in self.tail.view.snapshot()["nodes"]],
                         [("Check the build", "Completed"), ("Design the build", "Running"),
                          ("Prepare the build", "Historical · completed")])

    def test_hot_log_does_not_restart_the_in_progress_metadata_scan(self):
        self.append(event("subagent.started", agentId="agent", data={"agentDisplayName": "Rehearsal scout"}))
        with patch("orchestra.WINDOW", 256), patch("orchestra.NAME_CHUNK", 128):
            for _ in range(10):
                self.append(b" " * 750 + b"\n" + event("assistant.turn_start", agentId="agent"))
                self.tail.read()
        self.assertEqual(self.tail.view.snapshot()["nodes"][0]["name"], "Rehearsal scout")

    def test_late_attach_can_recover_the_latest_confirmed_cohort_without_live_agent_rows(self):
        for agent, second in (("earlier", "01"), ("later", "02")):
            title = f"Demo {agent}"
            self.append(event("tool.execution_start", data={"toolCallId": agent, "toolName": "task",
                              "arguments": {"description": title}}))
            self.append(event("subagent.started", agentId=agent, timestamp=f"2026-01-01T10:00:{second}Z",
                              data={"toolCallId": agent, "interactionId": agent, "agentDescription": title}))
        self.append(b" " * WINDOW + b"\n" + event("assistant.turn_start"))
        for _ in range(10):
            self.tail.read()
        nodes = self.tail.view.snapshot()["nodes"]
        self.assertEqual([(n["name"], n["parent"], n["status"]) for n in nodes],
                         [("Demo later", 0, "Historical · outcome unknown")])

    def test_truncation_resets_state_and_does_not_write_to_log(self):
        self.append(event("subagent.completed", agentId="test"))
        self.tail.read()
        self.path.write_bytes(event("session.start"))
        expected = self.path.read_bytes()
        self.tail.read()
        self.assertFalse(self.tail.view.agents)
        self.assertEqual(self.path.read_bytes(), expected)

    def test_shared_canvas_keeps_same_local_ids_from_separate_logs_independent(self):
        second = self.path.with_name("second.jsonl")
        for i, source in enumerate((self.path, second)):
            source.write_bytes(event("tool.execution_start", agentId="same",
                                     data={"toolCallId": "same", "toolName": "powershell"}) +
                               event("tool.execution_complete",
                                     data={"toolCallId": "same", "shellExecution": {"exitCode": i}}))
        sessions = Canvas([self.tail, Tail(second)]).snapshot()["sessions"]
        self.assertNotEqual(sessions[0]["layoutId"], sessions[1]["layoutId"])
        self.assertEqual([s["commands"][0]["key"] for s in sessions], ["s1", "s1"])
        self.assertEqual([s["commands"][0]["exitCode"] for s in sessions], [0, 1])
        self.assertNotIn(str(second), json.dumps(sessions))

    def test_workspace_title_reads_only_bounded_top_level_name(self):
        workspace = self.path.with_name("workspace.yaml")
        workspace.write_text("cwd: private-path\nname: 'Pilot''s run' # comment\nnested:\n  name: private\n",
                             encoding="utf-8")
        self.assertEqual(workspace_name(workspace), "Pilot's run")
        self.assertEqual(self.tail.snapshot()["sessionName"], "Pilot's run")
        self.assertNotIn("private", json.dumps(self.tail.snapshot()))
        workspace.write_text("nested:\n  name: private\n", encoding="utf-8")
        self.assertIsNone(workspace_name(workspace))


if __name__ == "__main__":
    unittest.main()
