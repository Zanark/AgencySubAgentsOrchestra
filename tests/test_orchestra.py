import json
from pathlib import Path
import tempfile
import unittest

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
