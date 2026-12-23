import unittest
from types import SimpleNamespace as Obj

from dayscom.timeline import Timeline


class TimelineTest(unittest.TestCase):
    def test_inline_order_and_sanitized_tool_status(self):
        timeline = Timeline(summaries=True)
        timeline.append("text", text="开头")
        timeline.accept(Obj(type="raw_response_event", data=Obj(type="response.reasoning_summary_text.delta", delta="摘要")))
        timeline.accept(Obj(type="run_item_stream_event", name="tool_called",
                            item=Obj(raw_item={"name": "video_analyze", "call_id": "c1", "arguments": "private"})))
        timeline.accept(Obj(type="run_item_stream_event", name="tool_output",
                            item=Obj(raw_item={"call_id": "c1"}, output='{"error":{"code":"STALE_TARGET","message":"private"}}')))
        timeline.append("text", text="结尾")
        self.assertEqual([b["kind"] for b in timeline.blocks], ["text", "summary", "tool", "text"])
        self.assertEqual(timeline.blocks[2]["code"], "STALE_TARGET")
        self.assertEqual(timeline.blocks[2]["status"], "failed")
        self.assertNotIn("private", repr(timeline.blocks))
        timeline.accept(Obj(type="raw_response_event", data=Obj(type="response.reasoning_text.delta", delta="private")))
        self.assertNotIn("private", repr(timeline.blocks))

    def test_chat_completions_summaries_ignored_and_answer_not_truncated_by_tools(self):
        timeline = Timeline()
        timeline.accept(Obj(type="raw_response_event", data=Obj(type="response.reasoning_summary_text.delta", delta="private")))
        self.assertEqual(timeline.blocks, [])
        for i in range(240):
            timeline.append("tool", name="step", key=str(i), status="completed")
        timeline.append("text", text="结尾")
        self.assertEqual(timeline.blocks[-2]["key"],"239")
        self.assertEqual(timeline.blocks[-1]["text"], "结尾")
