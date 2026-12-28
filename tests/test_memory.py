import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from dayscom.application import Application
from dayscom.errors import Failure
from dayscom.storage import now
from dayscom.memory import layer


class MemoryTest(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.app=Application(Path(temp.name),lambda e:None,None)
        self.store=self.app.storage
        self.store.activate(self.store.create_profile('记忆测试'))
        self.addCleanup(self.store.profiles.close)
        self.addCleanup(self.store.db.close)
        self.cid=self.app.conversation_new({})['id']
        self.other=self.app.conversation_new({})['id']
        with self.store.db as db:
            for i,body in enumerate(['散步偏好'*1000,'今天很忙'],1):
                db.execute('INSERT INTO message VALUES(?,?,?,?,?,?,?)',(str(i),self.cid,i,'user',body,'completed',now()))

    def test_consent_scope_expiry_and_cascade(self):
        args=dict(id=self.cid,position=0,sources=['1','2'],selected={'1':{'summary':'喜欢散步'},'2':{'summary':'今天很忙','short':True}})
        self.app.memory_commit(args)
        with self.assertRaises(Failure):
            self.app.memory_commit(args)
        row=self.app.recall(self.cid,'散步')[0]
        self.assertFalse(self.app.recall(self.other,'散步'))
        self.assertEqual(self.app.fragment(self.cid,row['id'],0)['next'],3000)
        self.assertEqual(len(self.app.recall(self.cid,'',recent=True)),1)
        with self.store.db as db:
            db.execute("UPDATE short_state SET expires='2020-01-01'")
        self.assertFalse(self.app.recall(self.cid,'',recent=True))
        self.app.memory_edit(dict(id=self.cid,memory_id=row['id'],action='save',version=1,summary='散步',global_scope=True,pinned=True))
        self.assertTrue(self.app.recall(self.other,'散步'))
        with self.store.db as db:
            db.execute('DELETE FROM conversation WHERE id=?',(self.cid,))
        self.assertFalse(self.app.recall(self.other,'散步'))

    def test_layer_age(self):
        t=datetime.now(timezone.utc)
        for days,expected in ((0,'latest'),(22,'former1'),(90,'former2')):
            self.assertEqual(layer({'pinned':0,'hits':0,'updated':(t-timedelta(days=days)).isoformat()},t),expected)

    def test_full_search_beyond_pages_and_layer_priority(self):
        t=datetime.now(timezone.utc)
        with self.store.db as db:
            for i in range(3,267):
                source=str(i)
                text='香草兰花' if i==3 else '无关香草'
                db.execute('INSERT INTO message VALUES(?,?,?,?,?,?,?)',(source,self.cid,i,'user',text,'completed',now()))
                db.execute('INSERT INTO memory(id,source,summary,updated) VALUES(?,?,?,?)',
                           (source,source,text,(t-timedelta(days=90 if i==3 else 0)).isoformat()))
        self.assertTrue(self.app.memory_list({'id':self.cid})['more'])
        oldest=self.app.memory_list({'id':self.cid,'offset':240})
        self.assertFalse(oldest['more'])
        self.assertEqual(len(oldest['items']),24)
        best=self.app.recall(self.cid,'香草兰花')
        self.assertEqual((best[0]['id'],best[0]['layer'],len(best)),('3','former2',8))
        self.assertEqual(self.store.one('SELECT sum(hits) n FROM memory')['n'],8)
        self.assertEqual(self.app.recall(self.other,'香草兰花'),[])
        with self.store.db as db:
            db.execute("UPDATE memory SET updated=?,hits=0 WHERE id='4'",((t-timedelta(days=18)).isoformat(),))
            db.execute("UPDATE memory SET updated=?,hits=6 WHERE id='5'",((t-timedelta(days=20)).isoformat(),))
            db.execute("UPDATE memory SET summary='占位' WHERE id NOT IN ('4','5')")
        self.assertEqual([v['id'] for v in self.app.recall(self.cid,'香草')],['5','4'])
        self.app.memory_edit(dict(id=self.cid,memory_id='3',action='save',version=1,summary='修正后的兰花',global_scope=True,pinned=True))
        self.assertEqual(self.app.recall(self.other,'兰花')[0]['layer'],'latest')
        self.assertFalse(self.app.recall(self.other,'无关'))
        with self.store.db as db:
            db.execute("DELETE FROM message WHERE id='3'")
        self.assertFalse(self.app.recall(self.other,'兰花'))
