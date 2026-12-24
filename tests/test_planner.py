import asyncio
import unittest
from tempfile import TemporaryDirectory
from pathlib import Path

from dayscom.application import Application
from dayscom.errors import Failure
from dayscom.tools import ToolContext, DEFINITIONS


class PlannerTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.events = []
        self.app = Application(Path(tmp.name), self.events.append, None)
        self.db = self.app.storage
        self.db.activate(self.db.create_profile('测试'))
        self.addCleanup(self.db.profiles.close)
        self.addCleanup(self.db.db.close)

    def test_series_and_exception(self):
        item = dict(title='本地时间',zone='Asia/Shanghai',start='2026-12-20T09:00',end='2026-12-20T10:00',repeat='day',count=3)
        self.app.calendar_change(item)
        query = {'from':'2026-12-20','to':'2026-12-24','zone':'UTC'}
        rows = self.app.calendar_query(query)
        self.assertEqual(len(rows),3)
        self.assertEqual(rows[0]['local_start'],'2026-12-20T01:00')
        self.app.calendar_change({**rows[1], 'scope':'one','delete':True})
        self.assertEqual([r['occurrence'] for r in self.app.calendar_query(query)], ['2026-12-20T09:00','2026-12-22T09:00'])
        with self.assertRaises(Failure):
            self.app.calendar_change({**rows[2], 'scope':'future','delete':True})
        with self.assertRaises(Failure):
            self.app.calendar_change({**item,'zone':'America/New_York','start':'2026-03-08T02:30','end':'2026-03-08T03:40'})

    def test_journal_revisions(self):
        record = dict(day='2026-12-20',body='正文')
        created = self.app.diary_change(record)
        change = {**record,'id':created['id'],'revision':1,'body':'修改'}
        with self.assertRaises(Failure):
            self.app.diary_change(change,actor='ai')
        self.app.diary_change(change)
        with self.assertRaises(Failure):
            self.app.diary_change(change)
        self.assertEqual(len(self.app.diary_query(created)),2)
        self.app.diary_change(record,actor='ai')
        self.assertEqual({r['author'] for r in self.app.diary_query(record)['entries']},{'ai','user'})

    async def test_revoke_during_approval(self):
        cid=self.app.conversation_new({})['id']
        self.app.planner_bind({'kind':'diary','id':cid})
        self.app.runs['run'] = (asyncio.current_task(),cid)
        context = ToolContext(self.app,'run','ask',False,{'base_url':'https://example.com'},None,'fixture',0,conversation=cid)
        tool = next(d for d in DEFINITIONS if d.name == 'planner_query')
        self.app.planner_permission({'key':'diary.read','enabled':True})
        task = asyncio.create_task(self.app.tools.invoke(context,tool,dict(day='2026-12-20',kind='diary',zone='UTC')))
        await asyncio.sleep(0)
        self.app.planner_permission({'key':'diary.read','enabled':False})
        self.app.tools.decide(self.events[-1]['approval_id'],True)
        self.assertEqual((await task)['error']['code'],'PERMISSION_DENIED')

    async def test_free_mode_in_bound_main_chat_without_per_write_approval(self):
        import json
        cid=self.app.conversation_new({})['id']
        self.app.runs['run']=(asyncio.current_task(),cid)
        context=ToolContext(self.app,'run','free',False,{},None,'fixture',0,conversation=cid)
        tool=next(item for item in DEFINITIONS if item.name=='planner_change')
        async def change(kind,**payload):
            return await self.app.tools.invoke(context,tool,{'kind':kind,'payload':json.dumps(payload)})
        self.assertEqual((await change('diary',day='2026-12-24',body='test'))['error']['code'],'CONTEXT_REQUIRED')
        for kind in ('diary','calendar'):
            self.app.planner_bind({'kind':kind,'id':cid})
            self.app.planner_permission({'key':kind+'.write','enabled':True})
        human=self.app.diary_change({'day':'2026-12-24','body':'user text'})['id']
        self.assertEqual((await change('diary',id=human,revision=1,day='2026-12-24',body='overwrite'))['error']['code'],'PERMISSION_DENIED')
        ai=await change('diary',day='2026-12-24',body='AI entry')
        self.assertTrue(ai['ok'])
        calendar=await change('calendar',title='Test',zone='UTC',start='2026-12-24T09:00',end='2026-12-24T10:00')
        self.assertTrue(calendar['ok'])
        self.assertTrue((await change('calendar',id=calendar['data']['id'],scope='series',revision=1,title='Renamed'))['ok'])
        rows=self.app.calendar_query({'from':'2026-12-24','to':'2026-12-25','zone':'UTC'})
        self.assertEqual(rows[0]['title'],'Renamed')
        self.assertEqual(rows[0]['start'],'2026-12-24T09:00')
        self.assertFalse(any(e['event']=='approval' for e in self.events))
        self.app.planner_bind({'kind':'diary','id':None})
        self.assertEqual((await change('diary',day='2026-12-24',body='test'))['error']['code'],'CONTEXT_REQUIRED')
