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
from dayscom.browser_vision import BrowserVision, Frame, image_message
from dayscom.timeline import Timeline
from dayscom.chat_runtime import WebFollowups, fit_dialogue, add_usage, after_tools, estimate_tokens, trim_tool_history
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

    async def test_large_declared_context_long_text_and_unlimited_rounds(self):
        with self.store.db as db:
            db.execute("UPDATE model SET context_limit=1005000 WHERE id='m'")
        self.app.advanced_save({"browser_turns":0,"model_idle_seconds":0})
        body="整段保留"*33000+"正文末尾"
        opts={"model_id":"m","max_tokens":64000}
        self.assertEqual(self.app.options(opts,{},body)[2]["max_tokens"],64000)
        with self.assertRaises(Failure):
            self.app.options({**opts,"max_tokens":1000000},{},body)
        self.app.conversation_draft({"id":self.cid,"revision":0,"body":body})
        self.assertEqual(self.app.conversation({"id":self.cid})["draft"],body)
        for web in (None,{"read":True,"chrome":True}):
            result,stream,_=await self.ask(Stream(body,partial=body),web=web)
            self.assertEqual(result["body"],body)
            self.assertIsNone(stream.call_args.kwargs["max_turns"])
            self.assertIsNone(stream.call_args.args[0].model_settings.max_tokens)
        self.assertIn(body,[m["content"] for m in stream.call_args.kwargs["input"]])

    def test_only_unknown_effects_end_tool_retries(self):
        context=ToolContext(self.app,"correction","free",False,{},None,"test",self.app.epoch,
                            browser_evidence=BrowserEvidence("网页","free"))
        wrapper=SimpleNamespace(context=context)
        for code in ["INVALID_ARGUMENT"]*5+["TARGET_FORMAT","TARGET_OBSCURED","RESULT_UNKNOWN"]:
            item=SimpleNamespace(tool=SimpleNamespace(name="browser_action"),
                                 output=json.dumps({"error":{"code":code}}))
            self.assertEqual(after_tools(wrapper,[item]).is_final_output,code=="RESULT_UNKNOWN")

    async def test_act_then_image_failure_cannot_replay_or_hide_input(self):
        evidence=BrowserEvidence("连续查看","free")
        ctx=ToolContext(self.app,"act","free",False,{},None,"model",self.app.epoch,web={"chrome":True},
                        browser_evidence=evidence)
        self.app.runs["act"]=asyncio.current_task(),self.cid
        self.addCleanup(self.app.runs.clear)
        tool=next(d for d in DEFINITIONS if d.name=="browser_act_view")
        args={"action":"visual_click","target":"frame","value":"130,220","settle_ms":0}
        with (patch.object(self.app.tools,"browser",new_callable=AsyncMock,return_value={"hit":"control"}) as send,
              patch.object(self.app.tools,"browser_view",new_callable=AsyncMock,
                           side_effect=Failure("MEDIA_UNAVAILABLE","页面已更新"))):
            unverified=await self.app.tools.invoke(ctx,tool,args)
            self.assertEqual(unverified["error"]["code"],"CAPABILITY_UNVERIFIED")
            send.assert_not_awaited()
            ctx.browser_vision=object()
            output=await self.app.tools.invoke(ctx,tool,args)
            self.assertTrue(output["data"]["observation_failed"] and output["data"]["sent"])
            self.assertFalse(output["error"]["retryable"])
            self.assertIn("不要重发",tool_detail(public_output(tool.name,output)))
            self.assertTrue(self.app.has_write_audit(ctx.run_id,include_browser=True))
            self.assertEqual(evidence.sent_inputs,1)
            self.assertFalse(evidence.reply_only)
            send.assert_awaited_once()

    async def test_batch_can_pass_eight_steps_and_recover_from_known_partial_error(self):
        ctx=ToolContext(self.app,"sequence","free",False,{},None,"test",self.app.epoch,
                        web={"chrome":True},browser_evidence=BrowserEvidence("操作","free"))
        self.app.runs["sequence"]=asyncio.current_task(),self.cid
        self.addCleanup(self.app.runs.clear)
        batch=self.app.tools.browser_tasks
        steps=[{"action":"scroll","value":200} for _ in range(12)]
        with (patch.object(batch,"step",new_callable=AsyncMock,return_value={"action":"scroll","sent":True}) as act,
              patch.object(batch,"host",new_callable=AsyncMock)):
            out=await batch.run(ctx,{"goal":"滚动","steps":steps},"trace")
            self.assertEqual(len(out["steps"]),12)
            self.assertEqual(act.await_count,12)
            with self.assertRaises(BrowserArgumentError):
                await batch.run(ctx,{"goal":"点按","steps":[{"action":"point","target":"same","value":"1,1"}]*2},"bad")
            self.assertEqual(act.await_count,12)
        ctx.browser_evidence.record("browser_task",{},"INVALID_ARGUMENT",{"state":"interrupted",
            "steps":[{"action":"key","sent":True}],"reason":"INVALID_ARGUMENT"})
        self.assertFalse(ctx.browser_evidence.reply_only)
        self.assertTrue(ctx.browser_evidence.dispatched)

    def test_request_usage_is_separate_from_total_and_old_observations_keep_text(self):
        usage=add_usage(None,SimpleNamespace(input_tokens=600,output_tokens=20,total_tokens=620,
                        request_usage_entries=[SimpleNamespace(input_tokens=250),SimpleNamespace(input_tokens=350)]))
        self.assertEqual((usage["input"],usage["last_input"]),(600,350))
        chain=[{"role":"user","content":"读完文章"}]
        for i in range(3):
            chain.extend([{"type":"function_call","name":"browser_action","call_id":str(i)},
                          {"type":"function_call_output","call_id":str(i),"output":json.dumps(
                              {"ok":True,"data":{"text":"第"+str(i)+"段","controls":["old"],"sent":True}})}])
        data=ModelInputData(input=chain,instructions="")
        trim_tool_history(data,5000)
        first=json.loads(data.input[2]["output"])["data"]
        self.assertNotIn("controls",first)
        self.assertTrue(first["sent"])
        self.assertEqual(first["text"],"第0段")
        self.assertEqual(data.input[3:],chain[3:])
        self.assertIn("controls",chain[2]["output"])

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
        self.assertLessEqual(estimate_tokens(json.dumps(data.input,ensure_ascii=False)),3500)
        self.assertGreater(len(data.input),64)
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

    async def test_duplicate_points_different_ids_and_after_partial_only_new_observation(self):
        ev=BrowserEvidence("连续操作","free")
        ctx=ToolContext(self.app,"trial","free",False,{},None,"fixture",self.app.epoch,
                        web={"chrome":True,"read":True},browser_evidence=ev)
        self.app.runs[ctx.run_id]=asyncio.current_task(),self.cid
        self.addCleanup(self.app.runs.clear)
        tools={d.name:d for d in DEFINITIONS}
        point={"action":"point","target":"first","value":"4,9"}
        args={"steps":[point,{**point,"target":"different"},{"action":"observe"}],"goal":"连续操作"}
        with patch.object(self.app.tools.browser_tasks,"step",new_callable=AsyncMock) as step:
            error=await self.app.tools.invoke(ctx,tools["browser_task"],args)
            self.assertEqual(error["error"]["rule"],"point_once")
            self.assertEqual(error["error"]["step"],2)
            step.assert_not_awaited()
        ev.record("browser_task",{},"VISUAL_TARGET_STALE",{
            "state":"interrupted","failed_step":2,"steps":[{"action":"point","sent":True}]})
        self.assertEqual(ev.sent_inputs,1)
        self.assertFalse(ev.reply_only)
        click={"action":"visual_click","target":"old","value":"4,9"}
        with patch.object(self.app.tools,"browser_rpc",new_callable=AsyncMock) as send:
            prohibited=await self.app.tools.invoke(ctx,tools["browser_action"],click)
            self.assertEqual(prohibited["error"]["code"],"OBSERVATION_REQUIRED")
            send.assert_not_awaited()
            send.return_value={"tab_id":"t","title":"新状态","page":"current"}
            self.assertTrue((await self.app.tools.invoke(ctx,tools["browser_action"],
                              {"action":"observe","target":"","value":""}))["ok"])
            self.assertFalse(ev.needs_observation)
            self.assertEqual(ev.sent_inputs,1)
            self.assertEqual(send.await_count,1)

    async def test_refresh_of_human_input_and_changed_target_never_replays(self):
        page={"tab_id":"tab","sequence":1,"document_id":"same","input_sequence":2}
        def snapshot(p):
            return Frame("data:image/png;base64,eA==",p,{"id":"replacement"},(12,20),
                         {"frame_trace":"check-"+str(p["input_sequence"]),"preview":True},("key",))
        for change,expected in [({"input_sequence":3},True),({"sequence":2},False),
                                ({"document_id":"other"},False),({"tab_id":"new"},False)]:
            evidence=BrowserEvidence("一起操作","free",dispatched=True,sent_inputs=1)
            vision=BrowserVision(self.app.tools,evidence)
            ctx=ToolContext(self.app,"refresh","free",False,{},None,"fixture",self.app.epoch,
                web={"chrome":True,"read":True},browser_evidence=evidence,browser_vision=vision,timeline=Timeline())
            new={**page,**change}
            vision.failed(snapshot(page),"STALE_TARGET")
            async def read_only(context,operation,params):
                self.assertEqual(operation,"browser_view")
                vision.pending=snapshot(new)
                return {"ok":True}
            with (patch.object(self.app.tools,"browser_checkpoint",new=AsyncMock(return_value={"page":new})),
                  patch.object(self.app,"page_tool",new=AsyncMock(side_effect=read_only)) as read):
                self.assertIs(await self.app.refresh_browser_frame(ctx),expected)
                self.assertEqual(read.await_count,int(expected))
                self.assertEqual(evidence.sent_inputs,1)
                if expected:
                    self.assertFalse(evidence.reply_only)
                    self.assertTrue(vision.refreshing)
                    for n in range(4,9):
                        vision.changed(ctx,snapshot(new),Failure("STALE_TARGET","新输入",stage="browser.human_input"),120)
                        self.assertIsNotNone(vision.stale_page)
                        self.assertEqual(ctx.timeline.blocks[-1]["status"],"superseded")
                        self.assertEqual(ctx.timeline.blocks[-1]["inputs"]["width"],12)
                        new["input_sequence"]=n
                        self.assertTrue(await self.app.refresh_browser_frame(ctx))
                        self.assertEqual(evidence.sent_inputs,1)
                    vision.failed(snapshot(new),"STALE_TARGET","browser.document")
                    self.assertIsNone(vision.stale_page)
                else:
                    self.assertFalse(vision.pending)
                    self.assertIn("画面已经失效",evidence.recovery_summary())

    async def test_followup_during_wait_is_single_owner_persistent_and_never_sent_twice(self):
        with self.store.db as db:
            db.execute("INSERT INTO message VALUES(?,?,?,?,?,?,?)",("pending",self.cid,1,"assistant","","streaming",now()))
        inbox=WebFollowups("pending","m",9000)
        self.app.web_followups["follow"]=inbox
        self.app.runs["follow"]=(asyncio.current_task(),self.cid)
        ctx=ToolContext(self.app,"follow","free",False,{},None,"model",self.app.epoch,web={"read":True,"chrome":True},
                        followups=inbox,browser_evidence=BrowserEvidence("陪我","free"),conversation=self.cid)
        waiter=asyncio.create_task(self.app.tools.scene_wait(ctx,{"kind":"browser_input","value":0,"seconds":600},"wait"))
        await asyncio.sleep(0)
        params=dict(id=self.cid,model_id="m",client_id="send1",continue_run="follow",body="先聊一会儿")
        first=self.app.chat_send(params)
        self.assertEqual(first,self.app.chat_send(params))
        self.assertEqual((await asyncio.wait_for(waiter,2))["status"],"message")
        self.assertFalse(self.app.browser_requests)
        self.assertFalse(self.app.scene_waits.pending)
        self.assertEqual(len(self.app.runs),1)
        with self.assertRaises(Failure):
            self.app.chat_send({**params,"body":"换内容"})
        with self.assertRaises(Failure):
            self.app.chat_send({**params,"model_id":"other","client_id":"wrong"})
        with self.assertRaises(Failure):
            self.app.chat_send({**params,"id":self.app.conversation_new({})["id"]})
        action=next(d for d in DEFINITIONS if d.name=="browser_act_view")
        with patch.object(self.app.tools,"browser",new_callable=AsyncMock) as click:
            reply=await self.app.tools.invoke(ctx,action,dict(action="visual_click",target="x",value="1,1",settle_ms=0))
            click.assert_not_awaited()
            self.assertEqual(reply["error"]["code"],"FOLLOWUP_PENDING")
        data=ModelInputData(input=[{"role":"user","content":"陪我"}],instructions="")
        for _ in range(2):
            self.assertEqual([i["content"] for i in inbox.include(data).input],["陪我","先聊一会儿"])
        self.assertFalse(inbox.pending.is_set())
        history=[{"role":"assistant","content":"已确认的事实。"*30},*data.input]
        self.assertEqual(fit_dialogue(history,40),data.input)
        self.assertEqual(fit_dialogue(history,10000),history)
        pair=[{"type":"function_call","name":"browser_view","call_id":"v"},
              {"type":"function_call_output","output":"ok","call_id":"v"}]
        next_data=ModelInputData(input=[*data.input,*pair],instructions="")
        continued=inbox.include(next_data)
        self.assertEqual(continued.input[1]["content"],"先聊一会儿")
        self.assertEqual(continued.input[2:],pair)
        self.assertEqual(next_data.input,[*data.input,*pair])
        self.assertEqual([m["body"] for m in self.app.conversation_messages({"id":self.cid})["messages"]],["先聊一会儿",""])

    async def test_visual_action_waits_for_human_without_replaying_input_on_capture_race(self):
        ev=BrowserEvidence("轮流操作","free")
        ev.latest={"tab_id":"t","document_id":"d","sequence":4,"input_sequence":8}
        seen=[]
        ctx=ToolContext(self.app,"together","free",False,{},None,"model",self.app.epoch,web={"read":True,"chrome":True},
                        browser_vision=BrowserVision(self.app.tools,ev),browser_evidence=ev,publish_text=seen.append)
        self.app.runs["together"]=asyncio.current_task(),self.cid
        action=next(d for d in DEFINITIONS if d.name=="browser_act_view")
        args=dict(action="visual_click",target="frame",value="1,2",settle_ms=0,wait_for_user=120,say="到你啦。")
        with (patch.object(self.app.tools,"browser",new_callable=AsyncMock,return_value={"hit":"canvas"}) as click,
              patch.object(self.app.tools,"scene_wait",new_callable=AsyncMock,return_value={"status":"ready"}) as wait,
              patch.object(self.app.tools,"browser_checkpoint",new_callable=AsyncMock) as check,
              patch.object(self.app.tools,"scene_capture",new_callable=AsyncMock,side_effect=[
                  Failure("VISUAL_TARGET_STALE","用户输入",stage="browser.human_input"),
                  Failure("STALE_TARGET","用户输入",stage="browser.human_input"),{"preview":True}]) as capture):
            wrong=await self.app.tools.invoke(ctx,action,{**args,"wait_for_user":-1})
            self.assertFalse(wrong["ok"])
            click.assert_not_awaited()
            output=await self.app.tools.invoke(ctx,action,args)
            self.assertTrue(output["ok"])
            self.assertEqual(output["data"]["wait_status"],"ready")
            click.assert_awaited_once()
            wait.assert_awaited_once()
            self.assertEqual((capture.await_count,check.await_count,ev.sent_inputs),(3,2,1))
            self.assertEqual(seen,["到你啦。"])

    def test_remote_addresses_cannot_be_used_as_browser_image_input(self):
        with self.assertRaises(Failure):
            image_message("网页","https://example.com/members?test=1")

    async def test_crash_reopen_keeps_partial_body_and_interrupted_tools_once(self):
        partial="已经收到的文字。"
        with self.store.db as db:
            for i,text in enumerate(("",partial),1):
                key="lost"+str(i)
                db.execute("INSERT INTO message VALUES(?,?,?,?,?,?,?)",(key,self.cid,i,"assistant",text,"streaming",now()))
                db.execute("INSERT INTO chat_timeline VALUES(?,?)",(key,json.dumps([{"kind":"tool","status":"running"}])))
        old=self.store.current
        self.store.activate(old)
        self.store.activate(old)
        for row in self.store.db.execute("SELECT * FROM message m JOIN chat_timeline t ON m.id=t.message_id"):
            self.assertEqual(row["status"],"interrupted")
            blocks=json.loads(row["blocks"])
            self.assertEqual(blocks[0]["status"],"interrupted")
            self.assertEqual(row["body"].count("不会自动重发"),1)
            self.assertEqual(row["body"],"".join(b["text"] for b in blocks if b["kind"]=="text"))
            if row["id"]=="lost2":
                self.assertTrue(row["body"].startswith(partial))
        self.addCleanup(lambda:self.store.db.close())
        followup,_,_=await self.ask(Stream("可以继续。"))
        self.assertEqual(followup["body"],"可以继续。")

    async def test_stop_before_first_await_does_not_lock_conversation(self):
        item=self.app.chat_send(dict(id=self.cid,client_id="immediate-stop",model_id="m",body="先等等"))
        await self.app.chat_stop({"run_id":item["id"]})
        self.assertNotIn(item["id"],self.app.runs)
        self.assertEqual(self.events[-1]["event"],"chat.finished")
        self.assertEqual(self.events[-1]["status"],"cancelled")
        last=self.app.conversation_messages({"id":self.cid})["messages"][-1]
        self.assertTrue(last["body"])
        result,_,_=await self.ask(Stream("恢复聊天。"))
        self.assertEqual(result["body"],"恢复聊天。")

    def test_retired_credentials_and_superseded_controls_keep_action_receipts(self):
        items=[{"role":"user","content":"按图操作"}]
        for i in range(2):
            for tool,payload in [("browser_act_view",{"sent":True,"vision":{"id":str(i)},"control_changes":{"total":2}}),
                                 ("browser_action",{"controls_limited":False,"controls_total":1,"controls":[str(i)]})]:
                key=tool+str(i)
                items.extend([{"type":"function_call","name":tool,"call_id":key},
                              {"type":"function_call_output","call_id":key,"output":json.dumps({"data":payload})}])
        data=ModelInputData(input=items,instructions="")
        trim_tool_history(data,10000)
        a,b,c,d=[json.loads(row["output"])["data"] for row in data.input if "output" in row]
        self.assertNotIn("vision",a)
        self.assertTrue(a["sent"] and a["control_changes"]["total"]==2)
        self.assertNotIn("controls",b)
        self.assertEqual(c["vision"]["id"],"1")
        self.assertEqual(d["controls"],["1"])
        d["controls_filtered"]=True
        items[-1]["output"]=json.dumps({"data":d})
        data=ModelInputData(input=items,instructions="")
        trim_tool_history(data,10000)
        self.assertEqual(json.loads(data.input[4]["output"])["data"]["controls"],["0"])

    def test_scroll_and_key_contract(self):
        for value in ("down","up","+300","-1800","1800","1801","-60000","400px",300):
            self.assertTrue(validated_step(dict(action="scroll",target="",value=value),1))
        for value in ("0","100000000","-100000000","","1.5"):
            with self.assertRaises(BrowserArgumentError):
                validated_step(dict(action="scroll",target="",value=value),1)
        for key,hold in (("F11",""),("constructor",""),("ArrowLeft","60001")):
            with self.assertRaises(BrowserArgumentError):
                validated_step(dict(action="key",target=key,value=hold),1)
        self.assertEqual(validated_step(dict(action="key",target="pagedown",value="50"),1)["target"],"PageDown")
