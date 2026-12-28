import tempfile
import unittest
from datetime import datetime, timezone, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from dayscom.application import Application
from dayscom.proactive import in_quiet, next_time
from dayscom.storage import now
from dayscom.errors import Failure


class ScheduleTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        root=tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.app=Application(Path(root.name),lambda e:None,None)
        self.store=self.app.storage
        self.store.activate(self.store.create_profile('任务'))
        self.addCleanup(self.store.profiles.close)
        self.addCleanup(self.store.db.close)
        self.cid=self.app.conversation_new({})['id']
        with self.store.db as db:
            db.execute("INSERT INTO provider VALUES('one','fixture','responses','https://example.com/v1','','fixture-ref',0)")
            db.execute("INSERT INTO model(id,provider_id,remote_id,source) VALUES('m','one','fixture','manual')")
            db.execute('INSERT INTO message VALUES(?,?,?,?,?,?,?)',('test',self.cid,1,'user','工作结束了','completed',now()))
        self.store.pref('model','m')
        self.args=dict(kind='diary_write',enabled=True,id=self.cid,minutes=30,limit=1,start=0,end=0,mode='interval',zone='UTC',time='18:00')

    def test_quiet(self):
        self.assertTrue(in_quiet(23,22,8))
        self.assertTrue(in_quiet(6,22,8))
        self.assertFalse(in_quiet(12,22,8))
        instant=datetime(2026,12,20,21,55,tzinfo=timezone.utc)
        self.assertEqual(next_time({**self.args,'start':22,'end':8},instant),'2026-12-21T08:00:00+00:00')

    def test_one_minute_and_global_output_guard(self):
        cfg={**self.args,'kind':'chat','minutes':1,'limit':180}
        self.app.proactive_set(cfg)
        job=self.store.one('SELECT * FROM proactive')
        options=self.app.proactive_list({})['jobs'][0]['options']
        options['binding']='fixture-ref'
        instant=datetime(2026,12,21,0,0,tzinfo=timezone.utc)
        contexts={'chat':self.cid}
        self.app.runs['other']=(None,'other-conversation')
        self.assertEqual(self.app.eligible(job,options,contexts,instant),'模型正在回复')
        self.app.runs.clear()
        self.app.last_output_at=(instant-timedelta(seconds=59,microseconds=999999)).isoformat()
        self.assertEqual(self.app.eligible(job,options,contexts,instant),'回复结束后冷却中')
        self.app.last_output_at=(instant-timedelta(seconds=60)).isoformat()
        self.assertIsNone(self.app.eligible(job,options,contexts,instant))
        with self.assertRaises(Failure):
            self.app.proactive_set({**cfg,'limit':241})

    async def test_proactive_timeline_marker_and_cooldown_stamp(self):
        cfg={**self.args,'kind':'chat','minutes':1,'limit':180}
        self.app.proactive_set(cfg)
        with self.store.db as db:
            db.execute('UPDATE proactive SET next_at=?',((datetime.now(timezone.utc)-timedelta(seconds=2)).isoformat(),))
        with patch('dayscom.proactive.client_for',return_value=AsyncMock()), patch('dayscom.proactive.Runner.run',return_value=SimpleNamespace(final_output='主动交流')):
            self.assertTrue(await self.app.proactive_tick({'contexts':{'chat':self.cid}}))
        rows=self.app.conversation_messages({'id':self.cid})['messages']
        self.assertEqual(rows[-1]['blocks'],[{'kind':'proactive','text':'','name':'','key':None}])
        self.assertIsNotNone(self.store.pref('chat.last_output_at'))

    async def test_consent_and_slot(self):
        with self.assertRaises(Failure):
            self.app.proactive_set(self.args)
        self.app.planner_permission({'key':'diary.write','enabled':True})
        with self.assertRaises(Failure):
            self.app.proactive_set(self.args)
        self.app.planner_bind(dict(kind='diary',id=self.cid))
        self.app.proactive_set(self.args)
        with self.store.db as db:
            db.execute('UPDATE proactive SET next_at=?',((datetime.now(timezone.utc)-timedelta(seconds=3)).isoformat(),))
        with patch('dayscom.proactive.client_for',return_value=AsyncMock()), patch('dayscom.proactive.Runner.run',return_value=SimpleNamespace(final_output='日记测试')):
            await self.app.proactive_tick({'contexts':{'diary':self.cid}})
            await self.app.proactive_tick({'contexts':{'diary':self.cid}})
        self.assertEqual(self.store.rows('SELECT author FROM journal'),[{'author':'ai'}])
        self.assertEqual(self.app.proactive_list({})['history'][0]['status'],'done')
        self.app.proactive_set({**self.args,'enabled':False})
        self.assertEqual(self.app.proactive_list({})['jobs'],[])

    def reminder(self,**overrides):
        self.app.planner_permission(dict(key='calendar.read',enabled=True))
        self.app.planner_bind(dict(kind='calendar',id=self.cid))
        return self.app.proactive_set({**self.args,'kind':'calendar_reminder',**overrides})['jobs'][0]

    def event(self,days=0,**extra):
        day=(datetime.now(timezone.utc).date()+timedelta(days=days)).isoformat()
        return self.app.calendar_change(dict(title='日程'+str(days),start=day+'T09:00',end=day+'T10:00',
                                             zone='UTC',notes='不发送备注',**extra))['id']

    async def test_offsets_dedupe_no_chat_needed_and_minimal_material(self):
        for invalid in ('','-1','3,,0','0.2','abc','3,', '999999'):
            with self.assertRaises(Failure):
                self.reminder(days=invalid)
        self.assertEqual(self.reminder()['options']['days'],[3,0])
        self.assertEqual(self.reminder(days='0， 3,0, 7')['options']['days'],[7,3,0])
        self.event(0,all_day=True)
        self.event(3)
        self.event(7,completed=True)
        self.event(5)
        with self.store.db as db:
            db.execute('DELETE FROM message')
        contexts={'contexts':{'calendar':self.cid}}
        with patch('dayscom.proactive.client_for',return_value=AsyncMock()), patch('dayscom.proactive.Runner.run',return_value=SimpleNamespace(final_output='提前准备。')) as model:
            self.assertTrue(await self.app.proactive_tick(contexts))
            material=model.call_args.kwargs['input']
            self.assertIn('全天',material)
            self.assertIn('还有 3 天',material)
            for word in ('备注','日程7','日程5'):
                self.assertNotIn(word,material)
            self.assertEqual(self.store.one('SELECT count(*) n FROM calendar_delivery WHERE delivered=1')['n'],2)
            self.assertIn('提前准备。',self.store.one('SELECT body FROM message')['body'])
            self.app.last_output_at=''
            self.store.pref('chat.last_output_at','')
            with self.store.db as db:
                db.execute("UPDATE activity SET stamp='2020-01-01T00:00:00+00:00'")
            self.reminder(limit=10)
            self.assertFalse(await self.app.proactive_tick(contexts))
            model.assert_awaited_once()

    async def test_detach_or_mutate_while_generating(self):
        key=self.event()
        self.reminder()
        contexts={'contexts':{'calendar':self.cid}}
        async def detach(*args,**kwargs):
            self.app.planner_bind(dict(kind='calendar',id=None))
            return SimpleNamespace(final_output='不应投递')
        with patch('dayscom.proactive.client_for',return_value=AsyncMock()),patch('dayscom.proactive.Runner.run',side_effect=detach) as model:
            await self.app.proactive_tick(contexts)
            self.assertFalse(self.store.rows("SELECT * FROM message WHERE role='assistant'"))
            self.app.last_output_at=''
            self.store.pref('chat.last_output_at','')
            self.reminder()
            await self.app.proactive_tick(contexts)
            model.assert_awaited_once()
            body=self.store.one("SELECT body FROM message WHERE role='assistant'")['body']
            self.assertNotIn('不应投递',body)
            self.assertIn('日程0',body)
        self.app.calendar_change(dict(id=key,scope='series',revision=1,delete=True))
        self.assertFalse(self.store.rows('SELECT * FROM calendar_delivery'))

    async def test_occurrences_and_exceptions(self):
        key=self.event(0,repeat='day')
        day=datetime.now(timezone.utc).date()
        when=(day+timedelta(days=3)).isoformat()+'T09:00'
        self.app.calendar_change(dict(id=key,revision=1,scope='one',delete=True,occurrence=when))
        job=self.reminder()
        self.assertEqual(len(self.app.reminder_batch(job['options'],day)),1)
        self.app.planner_permission(dict(key='calendar.read',enabled=False))
        self.assertFalse(await self.app.proactive_tick({'contexts':{'calendar':self.cid}}))
        self.assertFalse(self.store.rows('SELECT * FROM calendar_delivery'))

    async def test_changed_event_late_output_and_offline_fallback(self):
        key=self.event()
        self.reminder()
        contexts={'contexts':{'calendar':self.cid}}
        async def move(*args,**kwargs):
            self.app.calendar_change(dict(id=key,revision=1,title='新标题',scope='series'))
            return SimpleNamespace(final_output='过时的建议')
        with patch('dayscom.proactive.client_for',return_value=AsyncMock()), patch('dayscom.proactive.Runner.run',side_effect=move):
            await self.app.proactive_tick(contexts)
        self.assertFalse(self.store.rows("SELECT * FROM message WHERE role='assistant'"))
        self.app.last_output_at=''
        self.store.pref('chat.last_output_at','')
        self.reminder()
        await self.app.proactive_tick(contexts)
        body=self.store.one("SELECT body FROM message WHERE role='assistant'")['body']
        self.assertIn('新标题',body)
        self.assertNotIn('过时',body)

    async def test_failed_model_still_delivers_calendar_list(self):
        self.event(3)
        self.reminder()
        with patch('dayscom.proactive.client_for',side_effect=OSError('offline')):
            await self.app.proactive_tick({'contexts':{'calendar':self.cid}})
        row=self.store.one("SELECT body FROM message WHERE role='assistant'")
        self.assertIn('日程3',row['body'])
        self.assertIn('仅本机清单',self.app.proactive_list({})['history'][0]['detail'])

    async def test_revoke_and_restore_does_not_resurrect_diary_read(self):
        self.app.planner_permission(dict(key='diary.read',enabled=True))
        self.app.planner_bind(dict(kind='diary',id=self.cid))
        self.app.diary_change(dict(day=str(datetime.now(timezone.utc).date()),body='测试日记'))
        self.app.proactive_set({**self.args,'kind':'diary_read','mode':'trigger'})
        async def revoke(*args,**kwargs):
            self.app.planner_permission(dict(key='diary.read',enabled=False))
            self.app.planner_permission(dict(key='diary.read',enabled=True))
            return SimpleNamespace(final_output='旧请求')
        with patch('dayscom.proactive.client_for',return_value=AsyncMock()),patch('dayscom.proactive.Runner.run',side_effect=revoke) as model:
            await self.app.proactive_tick({'contexts':{'diary':self.cid},'trigger':True})
            model.assert_awaited_once()
        self.assertFalse(self.store.rows("SELECT * FROM message WHERE role='assistant'"))

    async def test_no_diary_trigger_without_live_binding(self):
        self.app.planner_permission(dict(key='diary.read',enabled=True))
        self.app.planner_bind(dict(kind='diary',id=self.cid))
        self.app.proactive_set({**self.args,'kind':'diary_read','mode':'trigger'})
        self.app.planner_bind(dict(kind='diary',id=None))
        with patch.object(self.app,'diary_query') as read:
            self.assertFalse(await self.app.proactive_tick({'contexts':{'diary':self.cid},'trigger':True}))
            read.assert_not_called()
