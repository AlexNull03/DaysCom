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

    async def test_free_mode_in_unbound_main_chat_without_per_write_approval(self):
        import json
        cid=self.app.conversation_new({})['id']
        self.app.runs['run']=(asyncio.current_task(),cid)
        context=ToolContext(self.app,'run','free',False,{},None,'fixture',0,conversation=cid)
        tool=next(item for item in DEFINITIONS if item.name=='planner_change')
        async def change(kind,**payload):
            return await self.app.tools.invoke(context,tool,{'kind':kind,'payload':json.dumps(payload)})
        self.assertEqual((await change('diary',day='2026-12-24',body='test'))['error']['code'],'PERMISSION_DENIED')
        for kind in ('diary','calendar'):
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
        self.app.planner_bind({'kind':'diary','id':self.app.conversation_new({})['id']})
        self.assertTrue((await change('diary',day='2026-12-24',body='test'))['ok'])
        self.app.planner_bind({'kind':'diary','id':None})
        self.assertTrue((await change('diary',day='2026-12-24',body='test'))['ok'])

    def unbound(self):
        cid=self.app.conversation_new({})['id']
        self.app.runs['run']=(asyncio.current_task(),cid)
        return ToolContext(self.app,'run','free',False,{'base_url':'https://example.com'},None,'fixture',0,conversation=cid)

    async def test_unbound_reads_with_actual_tools(self):
        import json
        from types import SimpleNamespace
        from dayscom.tools import build_tools
        context = self.unbound()
        tools={t.name:t for t in build_tools()}
        async def query(name,**args):
            return json.loads(await tools[name].on_invoke_tool(SimpleNamespace(context=context),json.dumps(args)))
        result=await query('planner_context',zone='UTC')
        self.assertEqual(set(result['data']['scopes']),{'calendar','diary'})
        self.assertFalse(result['data']['mounted'])
        self.assertEqual((await query('calendar_all',cursor=0))['error']['code'],'PERMISSION_DENIED')
        for kind in ('calendar','diary'):
            self.app.planner_permission(dict(key=kind+'.read',enabled=True))
        self.app.diary_change(dict(day='2026-12-20',body='单独授权'))
        diary=await query('planner_query',kind='diary',day='2026-12-20',zone='UTC')
        self.assertEqual(diary['data']['entries'][0]['body'],'单独授权')
        item=dict(title='跨天事项',zone='Asia/Shanghai',start='2026-12-20T23:00',end='2026-12-21T02:00',
                  notes='详情',location='地点',repeat='day')
        key=self.app.calendar_change(item)['id']
        one=await query('planner_query',kind='calendar',day='2026-12-20',zone='Asia/Shanghai')
        self.assertEqual(one['data']['entries'][0]['id'],key)
        self.app.calendar_change(dict(id=key,revision=1,scope='one',delete=True,occurrence='2026-12-21T23:00'))
        async def window(start,end,zone='Asia/Shanghai',cursor=0):
            return await query('calendar_range',start=start,end=end,zone=zone,cursor=cursor)
        result=await window('2026-12-21','2026-12-21')
        self.assertEqual([e['occurrence'] for e in result['data']['entries']],[item['start']])
        self.assertFalse((await window('2026-12-21T02:00','2026-12-21T23:00'))['data']['entries'])
        utc=await window('2026-12-20T15:00','2026-12-20T16:00','UTC')
        self.assertEqual(utc['data']['entries'][0]['local_start'],'2026-12-20T15:00')
        self.assertEqual(tools['calendar_range'].params_json_schema['required'],['start','end'])
        self.assertEqual(tools['calendar_all'].params_json_schema['required'],[])
        local=await query('calendar_range',start='2026-12-19',end='2026-12-22')
        self.assertEqual(local['data']['zone'],'local')
        self.assertIn(item['start'],[r['occurrence'] for r in local['data']['entries']])
        all_events=(await query('calendar_all'))['data']['entries']
        self.assertEqual(len(all_events),1)
        self.assertEqual(all_events[0]['excluded_occurrences'],['2026-12-21T23:00'])
        self.assertEqual(all_events[0]['notes'],'详情')
        self.assertEqual(all_events[0]['revision'],2)
        for start,end in [('2026-12-20','2026-01-01'),('2026-12-01T11:00','2026-12-02'),('20261201','20261202')]:
            self.assertEqual((await window(start,end))['error']['code'],'INVALID_ARGUMENT')
        self.assertEqual((await window('2026-12-20','2026-12-22','bad'))['error']['code'],'INVALID_TIMEZONE')
        cursor,items=0,[]
        while cursor is not None:
            page=(await window('2026-12-20','2029-12-19',cursor=cursor))['data']
            items.extend(e['occurrence'] for e in page['entries'])
            cursor=page['next_cursor']
        self.assertEqual(len(items),1095)
        self.assertEqual(sorted(set(items)),items)
        for i in range(41):
            self.app.calendar_change({**item,'title':str(i),'all_day':True,'repeat':''})
        page=(await query('calendar_all',cursor=0))['data']
        self.assertEqual(page['next_cursor'],40)
        tail=(await query('calendar_all',cursor=40))['data']
        self.assertIsNone(tail['next_cursor'])
        self.assertEqual(len({e['id'] for e in page['entries']+tail['entries']}),42)

    async def test_range_rechecks_permission_after_confirm(self):
        context=self.unbound()
        context.mode='ask'
        self.app.planner_permission(dict(key='calendar.read',enabled=True))
        definition=next(t for t in DEFINITIONS if t.name=='calendar_range')
        args=dict(start='2026-12-01',end='2026-12-30',zone='UTC',cursor=0)
        task=asyncio.create_task(self.app.tools.invoke(context,definition,args))
        await asyncio.sleep(0)
        self.app.planner_permission(dict(key='calendar.read',enabled=False))
        self.app.tools.decide(self.events[-1]['approval_id'],True)
        self.assertEqual((await task)['error']['code'],'PERMISSION_DENIED')
