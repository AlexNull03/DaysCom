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
        self.app.proactive_set(self.args)
        with self.store.db as db:
            db.execute('UPDATE proactive SET next_at=?',((datetime.now(timezone.utc)-timedelta(seconds=3)).isoformat(),))
        with patch('dayscom.proactive.client_for',return_value=AsyncMock()), patch('dayscom.proactive.Runner.run',return_value=SimpleNamespace(final_output='日记测试')):
            await self.app.proactive_tick({})
            await self.app.proactive_tick({})
        self.assertEqual(self.store.rows('SELECT author FROM journal'),[{'author':'ai'}])
        self.assertEqual(self.app.proactive_list({})['history'][0]['status'],'done')
        self.app.proactive_set({**self.args,'enabled':False})
        self.assertEqual(self.app.proactive_list({})['jobs'],[])
