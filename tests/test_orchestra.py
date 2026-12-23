import json
from pathlib import Path
import tempfile
import unittest

from orchestra import CHUNK, MAX_COMMANDS, MAX_RECORD, WINDOW, Canvas, EventView, Tail


def event(kind, **fields):
    return (json.dumps({"type": kind, **fields}) + "\n").encode()


class EventViewTests(unittest.TestCase):
    def test_explicit_parent_only_and_observed_completion(self):
        view = EventView()
        view.accept({"type": "subagent.completed", "agentId": "child", "parentId": "event-id",
                     "data": {"agentDisplayName": "private name", "toolCallId": "private-id"}})
        self.assertIsNone(view.snapshot()["nodes"][0]["parent"])
        view.accept({"type": "tool.execution_start", "agentId": "parent",
                     "data": {"arguments": {"secret": "private text"}}})
        view.accept({"type": "tool.execution_start", "agentId": "child", "data": {"parentAgentId": "parent"}})
        snapshot = view.snapshot()
        self.assertEqual(snapshot["nodes"][0]["status"], "Completed")
        self.assertEqual(snapshot["nodes"][0]["parent"], 2)
        encoded = json.dumps(snapshot)
        for value in ("private", "child", "event-id"):
            self.assertNotIn(value, encoded)

    def test_child_turn_does_not_change_parent_state(self):
        view = EventView()
        view.accept({"type": "assistant.turn_start"})
        view.accept({"type": "assistant.turn_end", "agentId": "child"})
        self.assertEqual(view.snapshot()["root"], "Active")
        self.assertEqual(view.snapshot()["nodes"], [])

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


if __name__ == "__main__":
    unittest.main()
