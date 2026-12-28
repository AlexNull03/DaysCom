import asyncio
import json
from types import SimpleNamespace
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch
import httpx2
from openai import AsyncOpenAI
from agents import Agent, OpenAIChatCompletionsModel, OpenAIResponsesModel, RunConfig, Runner
from PIL import Image
from pypdf import PdfReader, PdfWriter
from dayscom.application import Application
from dayscom.browser_evidence import BrowserEvidence, browser_history
from dayscom.browser_vision import BrowserChatModel, BrowserResponsesModel, BrowserVision, Frame, vision_sample
from dayscom.pdf_slice import slice_pages
from dayscom.timeline import Timeline
from dayscom.tools import DEFINITIONS, ToolContext, page_selection, build_tools, DELEGATES
from dayscom.errors import Failure
from dayscom.pdf_text import suspect_text


class SceneTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        parent=tempfile.TemporaryDirectory()
        self.addCleanup(parent.cleanup)
        self.root=Path(parent.name)
        self.events=[]
        self.app=Application(self.root,self.events.append,None)
        store=self.app.storage
        store.activate(store.create_profile('场景'))
        self.addCleanup(store.profiles.close)
        self.addCleanup(store.db.close)
        self.cid=self.app.conversation_new({})['id']

    def test_browser_history_and_reply_require_current_evidence(self):
        history = [
            dict(role="user", body="陪我一起玩五子棋", config=None),
            dict(role="assistant", body="已经落子 H8", config='{"web":{"read":true}}'),
            dict(role="user", body="你继续", config=None),
        ]
        self.assertEqual([m["content"] for m in browser_history(history)], [history[0]["body"], history[2]["body"]])
        evidence = BrowserEvidence("继续打开游戏", "free")
        self.assertIn("没有可核实的点击记录", evidence.answer("我点进去了"))
        self.assertIn("没有取得当前页面", evidence.answer("我看到棋盘显示六颗棋子"))
        evidence.record("browser", {"action":"canvas_click"}, "OK", {"hit":"canvas"})
        self.assertIn("无法确认结果", evidence.answer("我点进去了"))

    def test_browser_guides_duplicate_observations_and_keeps_partial_progress(self):
        evidence=BrowserEvidence("核查网页","free")
        selection={"action":"observe","target":"","value":""}
        evidence.record("browser",selection,"OK",{"tab_id":"tab","title":"页面"})
        for _ in range(3):
            response={"reused":True}
            evidence.record("browser",selection,"OK",response)
            self.assertIn("换关键词",response["guidance"])
        self.assertFalse(evidence.reply_only)
        self.assertEqual(evidence.answer("继续读取"),"继续读取")
        evidence=BrowserEvidence("点击入口","free")
        evidence.record("browser",{"action":"click"},"OK")
        self.assertIn("已发出的网页操作保留",evidence.interrupted("本轮已停止"))
        evidence.record("browser",{"action":"visual_click"},"RESULT_UNKNOWN")
        self.assertTrue(evidence.stop_reason)
        self.assertTrue(evidence.retry_blocked)

    def test_browser_recovery_distinguishes_rejection_from_possible_input(self):
        evidence = BrowserEvidence("请点击入口", "free")
        evidence.record("browser", {"action":"click_at"}, "INVALID_ARGUMENT")
        evidence.record("browser", {"action":"observe"}, "OK", {"tab_id":"a"})
        self.assertEqual(evidence.recovery, "INVALID_ARGUMENT")
        self.assertFalse(evidence.retry_blocked)
        evidence.record("browser", {"action":"canvas_click"}, "BROWSER_PAUSED")
        self.assertTrue(evidence.retry_blocked)
        self.assertEqual(evidence.recovery, "")
        self.assertIn("已暂停", evidence.answer("已经点了"))

    def test_browser_task_preserves_completed_steps_and_current_result(self):
        evidence=BrowserEvidence("点击开始","free")
        evidence.record("browser_task",{},"OK",{"steps":[
            {"action":"click","sent":True},{"action":"observe","observed":True,"page":{"tab_id":"same"}}
        ]})
        self.assertEqual(evidence.answer("我点进去了"),"我点进去了")
        self.assertTrue(evidence.observed)
        evidence.record("browser_task",{},"OK",{"steps":[{"action":"key","sent":True}],"reason":"RESULT_UNKNOWN"})
        self.assertTrue(evidence.retry_blocked)
        self.assertFalse(evidence.observed)
        self.assertTrue(evidence.stop_reason)

    async def test_browser_task_rejects_malformed_steps_before_dispatch(self):
        context=SimpleNamespace(web={"chrome":True},mode="free",run_id="fixture")
        run=self.app.tools.browser_tasks.run
        for steps in ([],[{"action":"execute","target":"","value":""}],[{"action":"observe","target":1,"value":""}]):
            with self.assertRaises(Failure) as error:
                await run(context,{"steps":steps,"goal":"浏览器任务"},"trace")
            self.assertEqual(error.exception.code,"INVALID_ARGUMENT")
        self.assertEqual(self.events,[])

    async def test_identical_browser_pixels_reuse_only_the_same_question(self):
        media={"model":"fixture"}
        context=SimpleNamespace(run_id="browser")
        with patch.object(self.app,"extensions_media",new_callable=AsyncMock) as analyze:
            analyze.return_value={"text":"看到了按钮"}
            one=await self.app.tools.analyze_browser_image(context,media,"pixels","按钮在哪里")
            self.assertIn("analysis_ms",one)
            two=await self.app.tools.analyze_browser_image(context,media,"pixels","按钮在哪里")
            self.assertEqual(two["analysis_ms"],0)
            self.assertTrue(two["reused"])
            await self.app.tools.analyze_browser_image(context,media,"pixels","标题是什么")
            for n in range(6):
                await self.app.tools.analyze_browser_image(context,media,"pixels",f"细节{n}")
            await self.app.tools.analyze_browser_image(context,media,"changed-pixels","背景是什么")
            self.assertEqual(analyze.await_count,9)

    async def test_specialist_timeout_retains_frame_and_refuses_replaying_browser_input(self):
        evidence=BrowserEvidence("陪我玩","free")
        evidence.record("browser",{"action":"visual_click"},"OK",{"verified":False})
        context=ToolContext(self.app,"trial","free",False,{},None,"chat",self.app.epoch,
            web={"id":"tab","read":True,"chrome":True},conversation=self.cid,timeline=Timeline(),browser_evidence=evidence)
        image="e"*32+".png"
        context.timeline.append("evidence",key=image,text="网页 · 可见截图")
        artifact={"path":"browser.png","digest":"pixels"}
        tools=self.app.tools
        specialist=next(item for item in DEFINITIONS if item.name=="browser_analyze_image")
        action=next(item for item in DEFINITIONS if item.name=="browser_action")
        with (patch.object(self.app,"tool_run_active",return_value=True),
              patch.object(self.app,"resolve_purpose",return_value=({"id":"vision"},{"base_url":"https://example.com/v1"})),
              patch.object(tools,"prepared",new=AsyncMock(return_value=artifact)),
              patch.object(tools,"browser_checkpoint",new=AsyncMock()) as host,
              patch.object(self.app,"extensions_media",new=AsyncMock(side_effect=TimeoutError)),
              patch.object(tools,"browser_rpc",new=AsyncMock()) as rpc):
            result=await tools.invoke(context,specialist,{"image_id":image,"question":"确认截图上的文字"})
            self.assertFalse(result["ok"])
            self.assertEqual(result["error"]["code"],"VISION_TIMEOUT")
            self.assertEqual(result["data"]["image_id"],image)
            self.assertEqual(result["data"]["vision_route"],"specialist_timeout")
            self.assertNotIn("vision",result["data"])
            self.assertEqual(evidence.reply_only,"VISION_TIMEOUT")
            self.assertIn("已发送 1 次网页输入",evidence.recovery_summary())
            self.assertTrue(any(block["kind"]=="evidence" for block in context.timeline.blocks))
            host.assert_awaited_once()
            replay=await tools.invoke(context,action,{"action":"visual_click","target":"old","value":"40,40"})
            self.assertEqual(replay["error"]["code"],"PERMISSION_DENIED")
            rpc.assert_not_awaited()

    async def test_browser_visual_tools_keep_capture_local_and_require_explicit_analysis(self):
        evidence=BrowserEvidence("看网页", "free")
        context=ToolContext(self.app,"trial","free",False,{},None,"chat",self.app.epoch,
            web={"id":"tab","read":True},conversation=self.cid,timeline=Timeline(),browser_evidence=evidence)
        image="f"*32+".png"
        page={"tab_id":"tab","sequence":1,"captured_at":"time"}
        artifact={"page":page,"path":"frame.png","evidence":image,"digest":"pixels"}
        tools=self.app.tools
        definitions={item.name:item for item in DEFINITIONS}
        settings=({"id":"vision"},{"base_url":"https://example.com/v1"})
        other=self.app.conversation_new({})["id"]
        foreign_image="a"*32+".png"
        foreign=Timeline()
        foreign.append("evidence",key=foreign_image,text="网页 · 可见截图")
        with self.app.storage.db as db:
            db.execute("INSERT INTO message VALUES(?,?,?,?,?,?,?)",
                       ("other-answer",other,1,"assistant","", "completed","time"))
            foreign.save(db,"other-answer")
        self.assertIsNone(tools.saved_browser_image(context,"latest"))
        with (patch.object(self.app,"tool_run_active",return_value=True),
              patch.object(self.app,"resolve_purpose",return_value=settings) as purpose,
              patch.object(tools,"prepared",new=AsyncMock(return_value=artifact)) as prepare,
              patch.object(tools,"browser_checkpoint",new=AsyncMock()),
              patch.object(self.app,"extensions_media",new=AsyncMock(return_value={"text":"独立分析"})) as model):
            invalid=await tools.invoke(context,definitions["scene_capture"],
                                       {"source":"browser","format":"png","start":-1,"end":-1,"question":"描述画面"})
            self.assertEqual(invalid["error"]["code"],"INVALID_ARGUMENT")
            unavailable=await tools.invoke(context,definitions["browser_view"],{})
            self.assertEqual(unavailable["error"]["code"],"CAPABILITY_UNVERIFIED")
            self.assertFalse(evidence.reply_only)
            prepare.assert_not_awaited()
            evidence.record("browser",{"action":"observe"},"OK",{"title":"当前网页"})
            self.assertEqual(evidence.answer("当前网页可读。"),"当前网页可读。")
            shot=await tools.invoke(context,definitions["scene_capture"],
                                    {"source":"browser","format":"png","start":-1,"end":-1,"question":""})
            self.assertEqual(shot["data"]["image_id"],image)
            self.assertEqual(shot["data"]["vision_route"],"local")
            self.assertNotIn("vision",shot["data"])
            purpose.assert_not_called()
            model.assert_not_awaited()
            without_model=ToolContext(self.app,"unconfigured","free",False,{},None,"chat",self.app.epoch,
                web=context.web,conversation=self.cid,timeline=context.timeline)
            purpose.side_effect=Failure("CONFIG_REQUIRED","请配置图片理解。")
            unconfigured=await tools.invoke(without_model,definitions["browser_analyze_image"],
                                            {"image_id":"latest","question":"读标题"})
            self.assertEqual(unconfigured["error"]["code"],"CONFIG_REQUIRED")
            self.assertEqual(unconfigured["data"]["image_id"],image)
            model.assert_not_awaited()
            purpose.side_effect=None
            result=await tools.invoke(context,definitions["browser_analyze_image"],{"image_id":image,"question":"读标题"})
            self.assertEqual(result["data"]["text"],"独立分析")
            self.assertEqual(result["data"]["image_requests"],1)
            self.assertNotIn("vision",result["data"])
            self.assertFalse(evidence.analyzed)
            denied=await tools.invoke(context,definitions["browser_analyze_image"],
                                      {"image_id":foreign_image,"question":"读标题"})
            self.assertEqual(denied["error"]["code"],"MEDIA_UNAVAILABLE")
            model.assert_awaited_once_with({"kind":"image","model":"vision","endpoint":"https://example.com/v1",
                                            "path":"frame.png","question":"读标题"})
            media=[event for event in self.events if event.get("event")=="media.request"]
            self.assertEqual([event["source"] for event in media],["browser","browser_image"])
            self.assertFalse(media[0]["visual"])

    async def test_browser_recovery_keeps_local_progress_when_main_model_fails(self):
        evidence=BrowserEvidence("继续共同游戏","free")
        evidence.dispatched=True
        evidence.prepare_reply("VISION_TIMEOUT",preview=True)
        context=ToolContext(self.app,"recovery","free",False,{},None,"chat",self.app.epoch,
            web={"read":True},browser_evidence=evidence,timeline=Timeline())
        with (patch.object(self.app,"page_tool",new=AsyncMock(return_value={"data":{"text":"当前可读资料"}})) as observe,
              patch("dayscom.application.Runner.run",new=AsyncMock(side_effect=TimeoutError)) as request):
            body,usage,error=await self.app.browser_recovery_reply(context,"fixture",False)
        self.assertIn("网页截图已保存",body)
        self.assertIn("结果仍待核对",body)
        self.assertEqual(error.stage,"reply")
        self.assertEqual(error.code,"TIMEOUT")
        self.assertIsNone(usage)
        observe.assert_awaited_once_with(context,"browser",{"action":"observe","target":"","value":""})
        self.assertFalse(request.call_args.args[0].tools)

    async def test_mounted_image_deadline_only_applies_to_images_and_respects_stop(self):
        for adapter, base in ((BrowserChatModel, OpenAIChatCompletionsModel),
                              (BrowserResponsesModel, OpenAIResponsesModel)):
            with self.subTest(adapter=adapter.__name__):
                remote=adapter("fixture",None)
                evidence=BrowserEvidence("看网页","free")
                vision=remote.browser_vision=BrowserVision(self.app.tools,evidence)
                waiting=asyncio.Event()

                async def stream(_):
                    if vision.in_flight:
                        waiting.set()
                        await asyncio.Future()
                    yield SimpleNamespace(type="response.completed")

                async def consume():
                    return [event.type async for event in remote.stream_response()]

                with (patch.object(base,"stream_response",stream),
                      patch("dayscom.browser_vision.asyncio.timeout",wraps=asyncio.timeout) as deadline,
                      patch.object(vision,"record") as record):
                    self.assertEqual(await consume(),["response.completed"])
                    deadline.assert_not_called()
                    vision.in_flight=(Frame("",{},None,(1,1),{"preview":True},("sample",)),None)
                    pending=asyncio.create_task(consume())
                    await asyncio.wait_for(waiting.wait(),1)
                    pending.cancel()
                    with self.assertRaises(asyncio.CancelledError):
                        await pending
                    deadline.assert_called_once_with(300)
                    self.assertIsNone(vision.in_flight)
                    self.assertFalse(evidence.reply_only)
                    record.assert_not_called()

    async def test_cancel_pending_read_on_input_for_both_adapters_and_keep_context(self):
        from contextvars import ContextVar
        for adapter,base in ((BrowserChatModel,OpenAIChatCompletionsModel),
                             (BrowserResponsesModel,OpenAIResponsesModel)):
            for cause in ("user_input","message","BROWSER_PAUSED","finished","stop"):
                with self.subTest(adapter=adapter.__name__,cause=cause):
                    ev=BrowserEvidence("一起玩","free",dispatched=True,sent_inputs=1)
                    remote=adapter("fixture",None)
                    vision=remote.browser_vision=BrowserVision(self.app.tools,ev)
                    page={"tab_id":"t","sequence":4,"document_id":"same","input_sequence":1}
                    frame=Frame("",page,None,(40,30),{"preview":True},("a",))
                    ctx=ToolContext(self.app,"read","free",False,{},None,"test",self.app.epoch,web={"read":True})
                    vision.in_flight=(frame,ctx)
                    vision.refreshing=True
                    started=asyncio.Event()
                    closed=asyncio.Event()
                    watching=asyncio.Event()
                    token=ContextVar("span")
                    async def stream(_):
                        span=token.set("image")
                        try:
                            yield SimpleNamespace(type="response.output_item.added")
                            started.set()
                            if cause!="finished":
                                await asyncio.Future()
                            yield SimpleNamespace(type="response.completed")
                        finally:
                            token.reset(span)
                            closed.set()
                    async def watch(*args):
                        try:
                            await started.wait()
                            if cause=="BROWSER_PAUSED":
                                raise Failure("BROWSER_PAUSED","已暂停")
                            if cause in ("stop","finished"):
                                await asyncio.Future()
                            return {"event":cause}
                        finally:
                            watching.set()
                    async def consume():
                        return [x.type async for x in remote.stream_response()]
                    with (patch.object(base,"stream_response",stream),
                          patch.object(self.app.tools,"browser_rpc",side_effect=watch),
                          patch.object(self.app.tools,"browser_checkpoint",new_callable=AsyncMock) as check,
                          patch.object(vision,"record") as record):
                        task=asyncio.create_task(consume())
                        await asyncio.wait_for(started.wait(),2)
                        if cause=="stop":
                            task.cancel()
                            with self.assertRaises(asyncio.CancelledError):
                                await task
                            record.assert_not_called()
                        elif cause=="finished":
                            self.assertEqual((await task)[-1],"response.completed")
                            check.assert_awaited_once()
                        else:
                            with self.assertRaises(Failure) as err:
                                await asyncio.wait_for(task,2)
                            check.assert_not_awaited()
                            if cause=="BROWSER_PAUSED":
                                self.assertEqual(err.exception.code,cause)
                                self.assertIsNone(vision.stale_page)
                            else:
                                self.assertEqual(vision.stale_page,page)
                                self.assertEqual(record.call_args.args[2],"superseded")
                        self.assertTrue(closed.is_set() and watching.is_set())
                        self.assertIsNone(vision.in_flight)
                        self.assertEqual(ev.sent_inputs,1)

    async def test_responses_request_carries_one_ephemeral_browser_image_and_tool_result(self):
        path=self.root/"large.png"
        Image.new("RGB",(1920,1080),"blue").save(path)
        url,size=vision_sample(path)
        self.assertEqual(size,(1600,900))
        evidence=BrowserEvidence("看网页","free")
        vision=BrowserVision(self.app.tools,evidence)
        part={"tab_id":"tab","sequence":1}
        sample={"id":"frame","width":size[0],"height":size[1]}
        vision.pending=Frame(url,part,sample,size,{"frame_trace":"fixture","preview":True},("frame",))
        context=ToolContext(self.app,"response-trial","free",False,{},None,"response",self.app.epoch,
                            browser_evidence=evidence,timeline=Timeline())
        initial=[
            {"type":"function_call","call_id":"call_fixture","name":"browser_view","arguments":"{}"},
            {"type":"function_call_output","call_id":"call_fixture","output":"图已准备"},
        ]
        requests=[]
        async def respond(request):
            requests.append(json.loads(request.content))
            return httpx2.Response(400,json={"error":{"message":"Fixture terminates after receiving the request."}})

        async with AsyncOpenAI(base_url="https://example.com/v1",api_key="placeholder",max_retries=0,
                               http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(respond))) as client:
            remote=BrowserResponsesModel("fixture",client)
            remote.browser_vision=vision
            agent=Agent(name="网页测试",model=remote)
            with (patch.object(self.app,"tool_run_active",return_value=True),
                  patch.object(self.app.tools,"browser_checkpoint",new=AsyncMock()) as checkpoint):
                run=Runner.run_streamed(agent,input=initial,context=context,
                    run_config=RunConfig(tracing_disabled=True,call_model_input_filter=vision.model_input))
                with self.assertRaises(Failure):
                    async for _ in run.stream_events():
                        pass
                checkpoint.assert_awaited_once_with(context,expected=part)
                model_data=SimpleNamespace(input=initial,instructions=None)
                next_request=await vision.model_input(SimpleNamespace(model_data=model_data,context=context))
                self.assertEqual(next_request.input,initial)
        self.assertEqual(len(requests),1)
        self.assertTrue(any(item.get("type")=="function_call_output" and item["call_id"]=="call_fixture"
                            for item in requests[0]["input"]))
        self.assertEqual(sum(part.get("image_url")==url for item in requests[0]["input"]
                             for part in item.get("content",[]) if isinstance(part,dict)),1)
        self.assertNotIn(url,json.dumps(context.timeline.blocks))

    def test_pdf_page_bounds_and_order(self):
        source=self.root/'source.pdf'
        output=self.root/'range.pdf'
        pdf=PdfWriter()
        for width in (300,310,320):
            pdf.add_blank_page(width=width,height=400)
        with source.open('wb') as out:
            pdf.write(out)
        slice_pages(source,output,2,3)
        self.assertEqual([p.mediabox.width for p in PdfReader(output).pages],[310,320])
        with self.assertRaises(ValueError):
            slice_pages(source,self.root/'invalid.pdf',0,5)
        picked=self.root/'picked.pdf'
        slice_pages(source,picked,-1,-1,page_selection('3,1-2,3',3))
        self.assertEqual([p.mediabox.width for p in PdfReader(picked).pages],[320,300,310])
        many=PdfWriter()
        for i in range(300):
            many.add_blank_page(width=300+i,height=400)
        source_many=self.root/'many.pdf'
        many.write(source_many)
        sliced=self.root/'long-selection.pdf'
        slice_pages(source_many,sliced,-1,-1,page_selection('300,1-299',300))
        pages=PdfReader(sliced).pages
        self.assertEqual((len(pages),pages[0].mediabox.width,pages[-1].mediabox.width),(300,599,598))
        with self.assertRaises(Failure):
            page_selection('1-301',300)

    def test_broken_text_and_settings_limits(self):
        for value in ('','a\ufffd\ufffd','(cid:15)(cid:89)','\ue121\ue122'):
            self.assertTrue(suspect_text(value))
        self.assertFalse(suspect_text('决策树：分类规则 abc 概率 32%。'))
        self.assertEqual(self.app.advanced(),{'browser_turns':2000,'model_idle_seconds':300})
        self.app.storage.pref("browser.max_turns","12")
        self.assertEqual(self.app.advanced(),{'browser_turns':12,'model_idle_seconds':300})
        self.app.advanced_save({'browser_turns':2000})
        self.assertEqual(self.app.advanced(),{'browser_turns':2000,'model_idle_seconds':300})
        for value in (0,1,2001,100000):
            saved=self.app.advanced_save({'browser_turns':value,'model_idle_seconds':0})
            self.assertEqual(saved,{'browser_turns':value,'model_idle_seconds':0})
        self.assertEqual(self.app.advanced_save({'browser_turns':8})['model_idle_seconds'],0)
        for value in (-1,10**9, True, '14'):
            with self.assertRaises(Failure):
                self.app.advanced_save({'browser_turns':value})

    def test_activity_rules_discard_unneeded_fields(self):
        params={'kind':'diary','id':self.cid,'event':{'action':'保存日记','body':'private'}}
        self.assertFalse(self.app.scene_update(params))
        self.app.planner_permission({'key':'diary.read','enabled':True})
        self.assertTrue(self.app.scene_update(params))
        self.assertNotIn('private',self.app.scene_prompt(self.cid))
        self.assertEqual(self.app.scene_events('elsewhere'),[])
        self.app.scene_update({**params,'clear':True})
        self.assertEqual(self.app.scene_events(self.cid),[])

    async def test_capture_timeline_and_private_path(self):
        self.app.runs['r']=(asyncio.current_task(),self.cid)
        self.app.reading_contexts['r']={'id':'book','page':2,'pages':3}
        self.app.planner_permission({'key':'reader.read','enabled':True})
        timeline=Timeline()
        scope=ToolContext(self.app,'r','ask',False,{},None,'fixture',self.app.epoch,conversation=self.cid,timeline=timeline)
        def deliver(event):
            self.events.append(event)
            if event['event']=='media.request':
                self.app.media_complete({'trace':event['trace'],'data':{'path':'private-path','evidence':'key.pdf'}})
        self.app.broadcast=deliver
        with patch.object(self.app.tools,'emit_approval',new=AsyncMock()):
            output=await self.app.tools.scene_capture(scope,{'source':'reader','format':'pdf','start':2,'end':3,'question':''},'test')
        self.assertEqual(output,{'range':'PDF · 第 2–3 页','preview':True})
        self.assertEqual(timeline.blocks[0]['kind'],'evidence')
        self.assertNotIn('private-path',str(timeline.blocks))
        self.assertEqual(self.events[-1]['event'],'media.release')

    async def test_state_role_position_and_video_approval_scope(self):
        self.app.runs['r']=(asyncio.current_task(),self.cid)
        scope=ToolContext(self.app,'r','free',False,{},None,'fixture',self.app.epoch,conversation=self.cid,timeline=Timeline())
        allowed=next(allowed for name,_,_,allowed in DELEGATES if name=='recent_state')
        tools={t.name:t for t in build_tools(allowed,role='状态管家')}
        wrapper=SimpleNamespace(context=scope)
        stale=json.loads(await tools['video_position'].on_invoke_tool(wrapper,'{}'))
        self.assertEqual(stale['error']['code'],'CONTEXT_REQUIRED')
        self.app.video_contexts['r']={'id':'test','name':'video','time_ms':400,'duration_ms':1000,'captured_at':'now'}
        ok=json.loads(await tools['video_position'].on_invoke_tool(wrapper,'{}'))
        self.assertEqual(ok['data']['time_ms'],400)
        rejected=json.loads(await tools['video_analyze'].on_invoke_tool(wrapper,'{}'))
        self.assertEqual(rejected['error']['code'],'PERMISSION_DENIED')
        with patch.object(self.app.tools,'emit_approval',new_callable=AsyncMock) as approve:
            await self.app.tools.authorize(scope,'a','发送素材',{'query':'片段'})
            approve.assert_not_awaited()
            scope.mode='execute'
            await self.app.tools.authorize(scope,'b','发送素材',{})
            await self.app.tools.authorize(scope,'c','发送素材',{})
            self.assertEqual(approve.await_count,2)

    async def test_browser_modes_and_blank_tab_capture(self):
        self.app.runs['r']=(asyncio.current_task(),self.cid)
        grant={'chrome':True,'read':False,'id':'blank'}
        ctx=ToolContext(self.app,'r','ask',False,{},None,'fixture',self.app.epoch,web=grant,conversation=self.cid)
        def deliver(event):
            self.events.append(event)
            if event["event"]=='browser.action':
                self.app.browser_complete({'trace':event["trace"],'data':{'ok':True}})
            if event["event"]=='media.request':
                self.app.media_complete({'trace':event["trace"],'data':{'path':'fixture','evidence':'a.png'}})
        self.app.broadcast=deliver
        action=dict(action='chrome_address',target='',value='https://example.org/')
        with patch.object(self.app.tools,'emit_approval',new_callable=AsyncMock) as confirm:
            with self.assertRaises(Failure) as err:
                await self.app.tools.browser(ctx,action,'1')
            self.assertEqual(err.exception.code,'PERMISSION_DENIED')
            self.assertEqual(self.events,[])
            ctx.mode='execute'
            await self.app.tools.browser(ctx,action,'2')
            confirm.assert_awaited_once()
            ctx.mode='free'
            await self.app.tools.browser(ctx,action,'3')
            await self.app.tools.scene_capture(ctx,dict(source='browser',format='png',start=-1,end=-1,question=''),'4')
            confirm.assert_awaited_once()
            ctx.web=None
            with self.assertRaises(Failure):
                await self.app.tools.browser(ctx,action,'5')

    def test_click_evidence_is_current_and_ordered(self):
        from dayscom.browser_evidence import BrowserEvidence
        proof=BrowserEvidence("请点一下试试","free")
        self.assertIn("没有可核实",proof.answer("点进去了！"))
        proof.record("browser",{"action":"observe"},"OK")
        proof.record("browser",{"action":"visual_click"},"VISUAL_TARGET_MISS")
        self.assertNotIn("Flash",proof.answer("Flash 无法运行"))
        proof.record("browser",{"action":"visual_click"},"OK",{"hit":"canvas"})
        self.assertIn("无法确认结果",proof.answer("已落子"))
        proof.record("browser",{"action":"observe"},"OK")
        self.assertEqual(proof.answer("按钮已点击"),"按钮已点击")
        proof.record("browser",{"action":"visual_click"},"VISUAL_TARGET_MISS")
        self.assertIn("后续步骤未完成",proof.answer("已经打开页面"))

    def test_navigation_and_capture_require_their_own_evidence(self):
        from dayscom.browser_evidence import BrowserEvidence
        proof=BrowserEvidence("帮我打开测试网页","free")
        proof.record("browser",{"action":"chrome_address"},"OK")
        proof.record("browser",{"action":"observe"},"OK",{"tab_id":"b","sequence":4})
        response="已打开网页，接下来你想点开什么？"
        self.assertEqual(proof.answer(response),response)
        shot=BrowserEvidence("你现在截屏","free")
        self.assertEqual(shot.intent,"capture")
        self.assertIn("没有取得",shot.answer("我截了当前可见画面。"))
        shot.record("scene_capture",{"source":"browser","format":"png","question":""},"OK",{"preview":True})
        self.assertIn("没有分析",shot.answer("我截了当前可见画面。"))
        self.assertEqual(BrowserEvidence("你再看看","free").intent,"observe")

    def test_different_tabs_and_late_events_cannot_inherit_evidence(self):
        def update(tab, sequence):
            return self.app.scene_update({"id":self.cid,"kind":"browser","event":{
                "title":"相同标题","tab_id":tab,"sequence":sequence}})
        update("a",20)
        key=(self.cid,"browser")
        self.app.scenes[key]["last_capture"]={"range":"截图"}
        update("a",20)
        self.assertIn("last_capture",self.app.scenes[key])
        update("b",21)
        self.assertNotIn("last_capture",self.app.scenes[key])
        self.assertFalse(update("a",20))
        self.assertEqual(self.app.scenes[key]["data"]["tab_id"],"b")
        self.assertEqual(self.app.scene_prompt(self.cid),"")

    async def test_status_defaults_to_local_for_unverified_provider(self):
        from dayscom.providers import status_thinking_settings
        from dayscom.tools import delegate_tools
        provider=dict(base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",protocol="chat_completions")
        self.assertEqual(status_thinking_settings(provider,"qwen4-35b-a3b"),{"enable_thinking":False})
        self.assertIsNone(status_thinking_settings(provider,"unknown"))
        ctx=ToolContext(self.app,"local","ask",False,{},None,"fixture",self.app.epoch,
                        conversation=self.cid,timeline=Timeline())
        tool,=delegate_tools("unused",{"recent_state"})
        data=json.loads(await tool.on_invoke_tool(SimpleNamespace(context=ctx),'"fake request"'))
        self.assertTrue(data["ok"])
        self.assertEqual(data["data"]["requests"],0)
        self.assertEqual(ctx.timeline.blocks[-1]["role"],"状态管家")
        self.assertGreaterEqual(ctx.timeline.blocks[-1]["elapsed_ms"],0)

    async def test_scene_waits_are_one_shot_and_tied_to_asset(self):
        timeline=Timeline()
        context=ToolContext(self.app,"wait","free",False,{},None,"fixture",self.app.epoch,
                            conversation=self.cid,timeline=timeline)
        self.app.runs["wait"]=(asyncio.current_task(),self.cid)
        app=self.app
        def report(kind, **event):
            app.scene_update({"id":self.cid,"kind":kind,"event":event})
        app.storage.pref("reader.read","on")
        app.reading_contexts["wait"]={"id":"book","page":1}
        report("reader",id="book",page=1,pages=5)
        waiting=asyncio.create_task(app.tools.scene_wait(context,{"kind":"reader_page","seconds":5,"value":0},"reader"))
        await asyncio.sleep(0)
        self.assertFalse(waiting.done())
        report("reader",id="book",page=2,pages=5)
        self.assertEqual(await waiting,{"status":"ready","event":"reader_page","page":2})
        app.video_contexts["wait"]={"id":"movie","duration_ms":20000}
        report("video",id="movie",time_ms=0,duration_ms=20000)
        waiting=asyncio.create_task(app.tools.scene_wait(context,{"kind":"video_position","seconds":5,"value":2000},"video"))
        await asyncio.sleep(0)
        report("video",id="movie",time_ms=2100,duration_ms=20000)
        self.assertEqual((await waiting)["time_ms"],2100)
        report("reader",id="book",page=2,pages=5)
        waiting=asyncio.create_task(app.tools.scene_wait(context,{"kind":"reader_page","seconds":5,"value":0},"stale"))
        await asyncio.sleep(0)
        report("reader",id="another",page=2,pages=5)
        with self.assertRaises(Failure) as error:
            await waiting
        self.assertEqual(error.exception.code,"STALE_TARGET")
        self.assertEqual(app.scene_waits.pending,{})
        for i in range(5):
            result=await app.tools.scene_wait(context,{"kind":"video_position","seconds":3600,"value":0},"more")
            self.assertEqual(result["status"],"ready")
        waiting=asyncio.create_task(app.tools.scene_wait(context,{"kind":"video_position","seconds":3600,"value":5000},"long"))
        await asyncio.sleep(0)
        with self.assertRaises(Failure):
            await app.tools.scene_wait(context,{"kind":"video_position","seconds":10,"value":5},"duplicate")
        waiting.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await waiting
        self.assertEqual(app.scene_waits.pending,{})
