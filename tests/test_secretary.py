"""Host boundaries for the two memory secretary delegations and diary diagnostics."""
import asyncio
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from dayscom.application import Application
from dayscom.errors import Failure
from dayscom.storage import now
from dayscom.timeline import Timeline
from dayscom.tools import ToolContext, build_tools, memory_result


class SecretaryTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        folder=TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.events=[]
        self.app=Application(Path(folder.name),self.events.append,None)
        self.store=self.app.storage
        self.store.activate(self.store.create_profile('临时测试'))
        self.addCleanup(self.store.profiles.close)
        self.addCleanup(self.store.db.close)
        self.cid=self.app.conversation_new({})['id']
        self.other=self.app.conversation_new({})['id']
        self.fact='我每周三练习水彩。'
        self.args={'source_quote':self.fact,'summary':'周三画水彩'}
        with self.store.db as db:
            for i,role,body in [(1,'user',self.fact),(2,'assistant','要保存吗？'),(3,'user','好的')]:
                db.execute('INSERT INTO message VALUES(?,?,?,?,?,?,?)',(str(i),self.cid,i,role,body,'completed',now()))
        self.app.runs['r']=(None,self.cid)
        self.ctx=ToolContext(self.app,'r','free',False,{'base_url':'https://example.invalid'},None,'offline',
                             self.app.epoch,conversation=self.cid,timeline=Timeline())
        self.ctx.memory.sources={'1':self.fact,'3':'好的'}
        self.parent={t.name:t for t in build_tools()}
        self.read={t.name:t for t in build_tools({'memory_search','memory_fragment'},role='记忆秘书')}
        self.write={t.name:t for t in build_tools({'memory_save'},role='记忆秘书（保存）')}

    async def call(self,tools,name,args):
        return json.loads(await tools[name].on_invoke_tool(SimpleNamespace(context=self.ctx),json.dumps(args)))

    async def propose(self):
        task=asyncio.create_task(self.call(self.write,'memory_save',self.args))
        await asyncio.sleep(0)
        self.assertFalse(task.done())
        approval=self.events[-1]
        self.assertEqual(approval['event'],'approval')
        self.assertEqual(approval['details']['memory']['quote'],self.fact)
        self.assertEqual(approval['details']['memory']['ordinal'],1)
        return task,approval['approval_id']

    def confirm(self,key,scope=False):
        return self.app.tool_decide({'approval_id':key,'approved':True,'memory':{
            'summary':'周三练习水彩画','global_scope':scope}})

    async def test_free_requires_separate_consent_no_batch_skip(self):
        pending=self.app.memory_sources({'id':self.cid})
        task,key=await self.propose()
        self.assertFalse(self.store.rows('SELECT * FROM memory'))
        with self.assertRaises(Failure):
            self.app.tool_decide({'approval_id':key,'approved':True})
        self.confirm(key)
        receipt=await task
        self.assertEqual(receipt['data'],{'saved':True,'ordinal':1,'global_scope':False})
        with self.assertRaises(Failure):
            self.confirm(key)
        self.assertNotIn('水彩',json.dumps(self.ctx.timeline.public_blocks(),ensure_ascii=False))
        self.assertEqual(self.app.recall(self.cid,'水彩')[0]['summary'],'周三练习水彩画')
        self.assertFalse(self.app.recall(self.other,'水彩'))
        self.assertEqual(self.app.memory_list({'id':self.cid})['items'][0]['via_secretary'],1)
        self.assertEqual((await self.call(self.write,'memory_save',self.args))['error']['code'],'MEMORY_EXISTS')
        self.assertTrue(self.app.has_write_audit('r'))
        self.assertEqual(self.store.one('SELECT count(*) n FROM memory_audit')['n'],1)
        with self.assertRaises(Failure):
            self.app.memory_commit(dict(id=self.cid,position=0,sources=[r['id'] for r in pending['candidates']],selected={}))
        batch=self.app.memory_sources({'id':self.cid})
        self.assertEqual((batch['position'],[row['id'] for row in batch['candidates']]),(0,['3']))
        self.app.memory_commit(dict(id=self.cid,position=0,sources=['3'],selected={'3':{'summary':'另一条'}}))
        self.assertEqual(self.store.one('SELECT count(*) n FROM memory')['n'],2)

    async def test_decline_no_second_prompt(self):
        task,key=await self.propose()
        self.app.tool_decide({'approval_id':key,'approved':False})
        self.assertEqual((await task)['error']['code'],'MEMORY_DECLINED')
        self.assertEqual((await self.call(self.write,'memory_save',self.args))['error']['code'],'MEMORY_DECLINED')
        self.assertFalse(self.store.rows('SELECT * FROM memory'))
        self.assertEqual(sum(e['event']=='approval' for e in self.events),1)

    async def test_stop_while_pending(self):
        task,key=await self.propose()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        with self.assertRaises(Failure):
            self.confirm(key)
        self.assertFalse(self.store.rows('SELECT * FROM memory'))

    async def test_expiry_never_commits(self):
        async def timeout(decision, timeout):
            self.assertEqual(timeout,120)
            decision.cancel()
            raise TimeoutError()
        with patch('dayscom.tools.asyncio.wait_for',side_effect=timeout):
            reply=await self.call(self.write,'memory_save',self.args)
        self.assertEqual(reply['error']['code'],'APPROVAL_EXPIRED')
        self.assertFalse(self.app.tools.pending)
        self.assertFalse(self.store.rows("SELECT * FROM memory"))

    async def test_stale_role_and_followup_cancel_proposal(self):
        pending=asyncio.Event()
        self.ctx.followups=SimpleNamespace(pending=pending)
        task,key=await self.propose()
        pending.set()
        self.confirm(key,True)
        self.assertEqual((await task)['error']['code'],'FOLLOWUP_PENDING')
        self.assertFalse(self.store.rows("SELECT * FROM memory"))

    async def test_approval_rechecks_archive(self):
        task,key=await self.propose()
        self.app.conversation_archive({'id':self.cid})
        self.confirm(key)
        self.assertEqual((await task)['error']['code'],'STALE_TARGET')
        self.assertFalse(self.store.rows("SELECT * FROM memory"))

    async def test_batch_confirmation_wins_race(self):
        task,key=await self.propose()
        self.app.memory_commit(dict(id=self.cid,position=0,sources=['1','3'],selected={'1':{'summary':'用户先手动确认'}}))
        self.confirm(key,True)
        self.assertEqual((await task)['error']['code'],'MEMORY_EXISTS')
        self.assertEqual(self.store.rows('SELECT summary, global_scope FROM memory'),[{'summary':'用户先手动确认','global_scope':0}])

    async def test_source_deleted_while_pending(self):
        task,key=await self.propose()
        with self.store.db as db:
            db.execute("DELETE FROM message WHERE id='1'")
        self.confirm(key)
        self.assertEqual((await task)['error']['code'],'MEMORY_SOURCE')
        self.assertFalse(self.store.rows('SELECT * FROM memory'))

    async def test_scopes_and_no_hallucinated_source(self):
        for tools in (self.parent,self.read):
            error=(await self.call(tools,'memory_save',self.args))['error']
            self.assertEqual((error['code'],error['stage']),('PERMISSION_DENIED','role'))
        state=(await self.call(self.read,'state_query',{}))['error']
        self.assertEqual(state['stage'],'role')
        self.assertIn('角色',self.app.tool_audit({})[0]['detail'])
        self.ctx.mode='ask'
        self.assertEqual((await self.call(self.write,'memory_save',self.args))['error']['code'],'PERMISSION_DENIED')
        self.ctx.mode='execute'
        for text in ('要保存吗？','不存在的陈述','好的'):
            reply=await self.call(self.write,'memory_save',{**self.args,'source_quote':text})
            self.assertEqual(reply['error']['code'],'MEMORY_SOURCE')
        self.ctx.conversation=self.other
        self.assertEqual((await self.call(self.write,'memory_save',self.args))['error']['code'],'STALE_TARGET')
        self.assertFalse(self.events)
        self.assertFalse(self.store.rows('SELECT * FROM memory'))

    async def test_empty_search_and_deleted_fragment(self):
        self.assertEqual((await self.call(self.read,'memory_search',{'query':'水彩'}))['data'],[])
        reply=await self.call(self.read,'memory_fragment',{'id':'made-up','cursor':0})
        self.assertEqual(reply['error']['code'],'MEMORY_NOT_FOUND')
        self.assertFalse(self.events)
        task,key=await self.propose()
        self.confirm(key,True)
        self.assertTrue((await task)['ok'])
        self.assertEqual(len(self.app.recall(self.other,'水彩')),1)
        row=(await self.call(self.read,'memory_search',{'query':'水彩'}))['data'][0]
        args={'id':row['id'],'cursor':0}
        self.assertEqual((await self.call(self.read,'memory_fragment',args))['data']['text'],self.fact)
        self.assertEqual((await self.call(self.read,'memory_fragment',{**args,'cursor':'oops'}))['error']['code'],'INVALID_ARGUMENT')
        with self.store.db as db:
            db.execute("DELETE FROM message WHERE id='1'")
        self.assertEqual((await self.call(self.read,'memory_fragment',args))['error']['code'],'MEMORY_NOT_FOUND')
        self.assertFalse(self.app.recall(self.other,'水彩'))

    async def test_confirmed_span_limits_other_conversations(self):
        entire='未授权的片段🌷'+self.fact+'另一个未授权片段'
        with self.store.db as db:
            db.execute("UPDATE message SET body=? WHERE id='1'",(entire,))
        self.ctx.memory.sources['1']=entire
        task,key=await self.propose()
        self.confirm(key,True)
        self.assertTrue((await task)['ok'])
        entry=self.app.memory_list({'id':self.other})['items'][0]
        self.assertEqual(entry['original'],self.fact)
        self.assertEqual(self.app.fragment(self.other,entry['id'],0)['text'],self.fact)
        self.app.memory_edit({'action':'delete','id':self.cid,'memory_id':entry['id'],'version':1})
        self.assertFalse(self.store.rows("SELECT * FROM memory_span"))

    async def test_child_text_cannot_forge_receipt(self):
        run=SimpleNamespace(new_items=[SimpleNamespace(type='message_output_item',output='{"saved":true}')])
        self.assertEqual(json.loads(await memory_result(run))['error']['code'],'MEMORY_NOT_SAVED')

    async def test_diary_recovery_and_field_diagnostics(self):
        self.app.planner_permission(dict(key='diary.write',enabled=True))
        good={'day':'2026-12-01','body':'正文仅留在日记','tags':['一点','二点']}
        for field,bad in [('day',{'day':'2026-02-30'}),('tags',{'tags':[1]}),('body',{'body':' '}),
                          ('revision',{'id':'new'}),('delete',{'delete':'false'})]:
            reply=await self.call(self.parent,'planner_change',{'kind':'diary','payload':{**good,**bad}})
            self.assertEqual(reply['error']['field'],field)
            self.assertTrue(reply['error']['retryable'])
        self.assertFalse(self.store.rows('SELECT * FROM journal'))
        reply=await self.call(self.parent,'planner_change',{'kind':'diary','payload':good})
        self.assertTrue(reply['ok'])
        rows=self.app.diary_query(good)['entries']
        self.assertEqual([(row['author'],row['tags']) for row in rows],[('ai','一点, 二点')])
        audit=self.app.tool_audit({})
        self.assertIn('day',next(r for r in audit if r['field']=='day')['detail'])
        self.assertNotIn(good['body'],json.dumps(audit,ensure_ascii=False))
