import asyncio
import json
from types import SimpleNamespace
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch
from pypdf import PdfReader, PdfWriter
from dayscom.application import Application
from dayscom.board_play import choose_cell, requested_play, store_board, load_board
from dayscom.browser_evidence import BrowserEvidence, browser_history
from dayscom.pdf_slice import slice_pages
from dayscom.timeline import Timeline
from dayscom.tools import ToolContext, page_selection, build_tools, DELEGATES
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
        evidence = BrowserEvidence("你继续", "free")
        self.assertIn("没有可核实的落子", evidence.answer("黑棋已落子 H7"))
        self.assertIn("没有取得当前页面", evidence.answer("我看到棋盘显示六颗棋子"))
        evidence.record("browser", {"action":"canvas_click"}, "OK", {"hit":"canvas"})
        evidence.record("browser", {"action":"observe"}, "OK", {"tab_id":"a"})
        self.assertIn("没有核实", evidence.answer("黑棋已落子 H7"))

    def test_browser_stops_duplicate_observations_and_keeps_partial_progress(self):
        evidence=BrowserEvidence("核查网页","free")
        selection={"action":"observe","target":"","value":""}
        evidence.record("browser",selection,"OK",{"tab_id":"tab","title":"页面"})
        for _ in range(3):
            evidence.record("browser",selection,"OK",{"reused":True})
        self.assertIn("已停止重复操作",evidence.answer("继续读取"))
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
        evidence.record("browser", {"action":"canvas_click"}, "USER_TURN_REQUIRED")
        self.assertTrue(evidence.retry_blocked)
        self.assertEqual(evidence.recovery, "")
        self.assertIn("等用户", evidence.answer("已经点了"))

    def test_board_invitation_and_chosen_cell(self):
        self.assertTrue(requested_play("你继续", ["陪我一起玩五子棋吧"]))
        self.assertFalse(requested_play("你继续", ["陪我一起玩五子棋吧", "先不玩"]))
        self.assertFalse(requested_play("为什么不继续下？", ["陪我一起玩五子棋吧"]))
        self.assertEqual(choose_cell({"black":[], "white":[], "next":"black"}), "H8")
        board={"black":["A1","B1","C1","D1"], "white":["A4","B4","C4","D4"], "next":"black"}
        self.assertEqual(choose_cell(board), "E1")

    def test_board_session_store_is_per_conversation_and_can_reopen(self):
        board={"tab_id":"tab", "document_id":"document", "black":["H8"], "white":["I9"]}
        store_board(self.app.storage,self.cid,board,"black",pending="H7")
        expected={**board,"side":"black","pending":"H7"}
        profile=self.app.storage.current
        self.app.storage.activate(profile)
        self.addCleanup(self.app.storage.db.close)
        self.assertEqual(load_board(self.app.storage,self.cid),expected)
        self.assertIsNone(load_board(self.app.storage,self.app.conversation_new({})["id"]))
        self.assertTrue(requested_play("我点完啦",[],active=True))
        self.assertTrue(requested_play("就在我打开的这个界面下",["找一个我们两个可以下五子棋的网站"]))
        self.assertFalse(requested_play("陪我一起玩数独",[],title="数独"))

    async def test_identical_browser_pixels_reuse_only_the_same_question(self):
        media={"model":"fixture"}
        page={"tab_id":"test","sequence":1}
        context=SimpleNamespace(run_id="browser")
        with patch.object(self.app,"extensions_media",new_callable=AsyncMock) as analyze:
            analyze.return_value={"text":"看到了按钮"}
            one=await self.app.tools.analyze_browser_image(context,media,page,"pixels","按钮在哪里")
            self.assertIn("analysis_ms",one)
            two=await self.app.tools.analyze_browser_image(context,media,page,"pixels","按钮在哪里")
            self.assertEqual(two["analysis_ms"],0)
            self.assertTrue(two["reused"])
            await self.app.tools.analyze_browser_image(context,media,page,"pixels","标题是什么")
            with self.assertRaises(Failure) as error:
                await self.app.tools.analyze_browser_image(context,media,page,"pixels","背景是什么")
            self.assertEqual(error.exception.code,"IMAGE_UNCHANGED")
            await self.app.tools.analyze_browser_image(context,media,{**page,"sequence":2},"pixels","背景是什么")
            self.assertEqual(analyze.await_count,3)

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
        with self.assertRaises(Failure):
            page_selection('1-300',300)

    def test_broken_text_and_settings_limits(self):
        for value in ('','a\ufffd\ufffd','(cid:15)(cid:89)','\ue121\ue122'):
            self.assertTrue(suspect_text(value))
        self.assertFalse(suspect_text('决策树：分类规则 abc 概率 32%。'))
        self.assertEqual(self.app.advanced(),{'browser_turns':12})
        self.app.advanced_save({'browser_turns':2000})
        self.assertEqual(self.app.advanced(),{'browser_turns':2000})
        for value in (2001, 7, True, '14'):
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
        self.assertIn("没有核实",proof.answer("已落子"))
        proof.record("browser",{"action":"observe"},"OK")
        self.assertIn("没有核实",proof.answer("已落子"))
        proof.record("scene_capture",{"source":"browser","format":"png","question":"结果"},"OK",{"text":"棋盘","preview":True})
        self.assertIn("没有核实",proof.answer("已落子"))
        proof.record("browser",{"action":"board_play"},"OK",{"verified":True})
        self.assertEqual(proof.answer("已落子"),"已落子")
        proof.record("browser",{"action":"visual_click"},"VISUAL_TARGET_MISS")
        self.assertIn("最后一次点击未完成",proof.answer("已经打开并落子"))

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
        with self.assertRaises(Failure):
            await app.tools.scene_wait(context,{"kind":"reader_page","seconds":5,"value":0},"limit")
