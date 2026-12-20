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
