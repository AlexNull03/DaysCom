import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from agents.run_config import ModelInputData

from dayscom.application import Application
from dayscom.browser_evidence import BrowserEvidence
from dayscom.browser_tasks import BrowserArgumentError, validated_step
from dayscom.chat_runtime import trim_tool_history
from dayscom.errors import Failure
from dayscom.storage import now
from dayscom.tool_records import public_args, public_output, tool_detail
from dayscom.tools import ToolContext, DEFINITIONS


class Stream:
    run_loop_task=None
    is_complete=True
    context_wrapper=SimpleNamespace(usage=SimpleNamespace(requests=1,total_tokens=0))

    def __init__(self, final="", error=None, partial=""):
        self.final_output=final
        self.error=error
        self.partial=partial

    async def stream_events(self):
        if self.partial:
            yield SimpleNamespace(type="raw_response_event",data=SimpleNamespace(
                type="response.output_text.delta",delta=self.partial))
        if self.error:
            raise self.error


class RecoveryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.events=[]
        self.app=Application(Path(folder.name),self.events.append,None)
        self.store=self.app.storage
        self.store.activate(self.store.create_profile("回归"))
        self.addCleanup(self.store.profiles.close)
        self.addCleanup(self.store.db.close)
        self.cid=self.app.conversation_new({})["id"]
        with self.store.db as db:
            db.execute("INSERT INTO provider VALUES('p','fixture','chat_completions','https://example.com/v1','','local',0)")
            db.execute("INSERT INTO model(id,provider_id,remote_id,source) VALUES('m','p','test','manual')")

    async def ask(self, *streams, web=None):
        with (patch("dayscom.providers.vault_read",return_value="placeholder"),
              patch("dayscom.application.Runner.run_streamed",side_effect=streams) as stream,
              patch("dayscom.application.Runner.run",new=AsyncMock(side_effect=TimeoutError)) as finish):
            row=self.app.chat_send(dict(id=self.cid,client_id=now()+str(len(self.events)),model_id="m",
                                        mode="free",body="接着聊一会",web=web))
            await self.app.runs[row["id"]][0]
        result=self.app.conversation_messages({"id":self.cid})["messages"][-1]
        self.assertEqual(self.events[-1]["event"],"chat.finished")
        self.assertEqual(result["body"],self.events[-1]["body"])
        self.assertEqual(result["body"],"".join(b["text"] for b in result["blocks"] if b["kind"]=="text"))
        return result,stream,finish

    async def test_default_budget_and_history_over_500_messages(self):
        with self.store.db as db:
            db.executemany("INSERT INTO message VALUES(?,?,?,?,?,?,?)",(
                (str(i),self.cid,i,"assistant" if i%2==0 else "user","历史"*80+str(i),"completed",now())
                for i in range(1,602)))
        for web in (None,{"read":True,"chrome":True}):
            result,stream,_=await self.ask(Stream("继续。"),web=web)
            self.assertEqual(result["body"],"继续。")
            self.assertEqual(stream.call_args.kwargs["max_turns"],2000)
            history=stream.call_args.kwargs["input"]
            self.assertLess(len(history),500)
            self.assertEqual(history[-1]["content"],"接着聊一会")
        self.assertEqual(self.store.one("SELECT COUNT(*) AS n FROM message")["n"],605)

    async def test_retry_costs_a_turn_and_stays_with_selected_limit(self):
        self.app.advanced_save({"browser_turns":19})
        for first in (Stream(error=TimeoutError()),Stream()):
            result,stream,finish=await self.ask(first,Stream("恢复了。"))
            self.assertEqual(result["body"],"恢复了。")
            self.assertEqual(result["status"],"completed")
            self.assertEqual([call.kwargs["max_turns"] for call in stream.call_args_list],[19,18])
            finish.assert_not_awaited()

    async def test_failed_explanation_keeps_partial_response_and_does_not_restart(self):
        result,stream,finish=await self.ask(Stream(error=TimeoutError(),partial="先留住这段话。"))
        self.assertEqual(stream.call_count,1)
        self.assertEqual(result["status"],"failed")
        self.assertIn("先留住这段话。",result["body"])
        self.assertIn("超时",result["body"])
        self.assertFalse(finish.call_args.args[0].tools)

    async def test_empty_response_and_internal_cancellation_explain_then_chat_continues(self):
        for error in (None,asyncio.CancelledError()):
            result,stream,_=await self.ask(Stream(error=error),Stream(error=error))
            self.assertEqual(stream.call_count,2)
            self.assertEqual(result["status"],"failed")
            self.assertIn("继续聊",result["body"])
        result,_,_=await self.ask(Stream("在的。"))
        self.assertEqual(result["body"],"在的。")

    def test_2000_tool_exchanges_stay_paired_and_keep_latest_request(self):
        entries=[{"role":"user","content":"读当前页面"}]
        for i in range(2000):
            entries.extend([{"type":"function_call","call_id":str(i),"name":"browser_task"},
                            {"type":"function_call_output","call_id":str(i),"output":"结果"*20}])
        data=ModelInputData(input=entries,instructions="核对后再回答。")
        trim_tool_history(data,3500)
        self.assertEqual(data.input[0],entries[0])
        self.assertEqual(data.input[-1],entries[-1])
        self.assertLess(len(data.input),64)
        self.assertIn("禁止",data.instructions)
        for call,reply in zip(data.input[1::2],data.input[2::2],strict=True):
            self.assertEqual(call["call_id"],reply["call_id"])
        self.assertEqual(len(entries),4001)

    async def test_static_errors_precede_dispatch_and_partial_batches_are_not_successes(self):
        context=ToolContext(self.app,"batch","free",False,{},None,"test",self.app.epoch,
                            web={"chrome":True},browser_evidence=BrowserEvidence("试试","free"))
        self.app.runs["batch"]=asyncio.current_task(),self.cid
        self.addCleanup(self.app.runs.clear)
        definition=next(d for d in DEFINITIONS if d.name=="browser_task")
        batch=self.app.tools.browser_tasks
        key={"action":"key","target":"PageDown","value":""}
        invalid={"action":"scroll","target":"","value":"private-text"}
        args={"goal":"不要记录原始内容","steps":[key,invalid]}
        with patch.object(batch,"step",new_callable=AsyncMock) as step:
            failure=await self.app.tools.invoke(context,definition,args)
            step.assert_not_awaited()
        public=public_output("browser_task",failure)
        self.assertTrue(public["error"]["retryable"])
        self.assertIn("第 2 步 value",tool_detail(public))
        self.assertNotIn("private-text",str(public_args("browser_task",args))+str(public))
        with (patch.object(batch,"step",side_effect=[{"action":"key","sent":True},Failure("RESULT_UNKNOWN","未知")]),
              patch.object(batch,"host",new_callable=AsyncMock)):
            result=await self.app.tools.invoke(context,definition,{"goal":"步骤","steps":[key,key]})
        self.assertFalse(result["ok"])
        self.assertEqual(result["data"]["failed_step"],2)
        self.assertEqual(len(result["data"]["steps"]),1)
        self.assertTrue(context.browser_evidence.dispatched)
        self.assertTrue(context.browser_evidence.retry_blocked)
        self.assertIn("不要重放",tool_detail(public_output("browser_task",result)))

    def test_scroll_and_key_contract(self):
        for value in ("down","up","+300","-1800","1800"):
            self.assertTrue(validated_step(dict(action="scroll",target="",value=value),1))
        for value in ("0","1801","-1801","","1.5"):
            with self.assertRaises(BrowserArgumentError):
                validated_step(dict(action="scroll",target="",value=value),1)
        for key,hold in (("F11",""),("constructor",""),("ArrowLeft","1001")):
            with self.assertRaises(BrowserArgumentError):
                validated_step(dict(action="key",target=key,value=hold),1)
        self.assertEqual(validated_step(dict(action="key",target="pagedown",value="50"),1)["target"],"PageDown")
