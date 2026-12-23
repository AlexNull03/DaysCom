import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from dayscom.application import Application
from dayscom.errors import Failure
from dayscom.storage import now


class ExchangeTest(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.app=Application(self.root,lambda e:None,None)
        self.store=self.app.storage
        self.store.activate(self.store.create_profile('数据测试'))
        self.addCleanup(self.store.profiles.close)
        self.addCleanup(self.store.db.close)
        self.cid=self.app.conversation_new({})['id']
        with self.store.db as db:
            db.execute('UPDATE conversation SET title=? WHERE id=?',('未勾选文字',self.cid))
            for i,body in enumerate(['未勾选文字','=example,中文\n第二行'],1):
                db.execute('INSERT INTO message VALUES(?,?,?,?,?,?,?)',(str(i),self.cid,i,'user',body,'completed',now()))

    def test_exports(self):
        for fmt in ('json','md','txt','xlsx','csv'):
            path=self.root/('selected.'+fmt)
            self.app.exchange_save({'selection':{self.cid:['2']},'path':str(path),'format':fmt})
            if fmt=='xlsx':
                with zipfile.ZipFile(path) as package:
                    self.assertNotIn(b'<f>',package.read('xl/worksheets/sheet1.xml'))
                    text=package.read('xl/sharedStrings.xml').decode()
            else:
                text=path.read_text(encoding='utf-8-sig')
            self.assertIn('中文',text)
            self.assertNotIn('未勾选文字',text)
            if fmt=='csv':
                self.assertIn("'=example",text)
        path=self.root/'selected.json'
        args={'path':str(path)}
        args.update(self.app.exchange_inspect(args))
        self.app.exchange_import(args)
        with self.assertRaises(Failure):
            self.app.exchange_import(args)
        path.write_text('{}',encoding='utf8')
        with self.assertRaises(Failure):
            self.app.exchange_import(args)

    def test_settings_mask_and_rollback(self):
        with self.store.db as db:
            db.execute("INSERT INTO provider VALUES('custom','测试','responses','https://example.com/v1','','test-ref',0)")
        path=self.root/'settings.json'
        self.app.exchange_save({'kind':'settings','format':'json','path':str(path)})
        text=path.read_text(encoding='utf8')
        self.assertNotIn('test-ref',text)
        self.assertEqual(json.loads(text)['providers'][0]['api_key'],'********')
        args={'path':str(path)}
        args.update(self.app.exchange_inspect(args))
        self.assertEqual(self.app.exchange_import(args)['ids'],[])
        self.assertEqual(self.store.one('SELECT credential_id FROM provider')['credential_id'],'test-ref')

    def test_export_public_process_all_formats(self):
        from dayscom.timeline import Timeline
        from dayscom.tool_records import public_args, public_output
        timeline=Timeline()
        timeline.append('summary',text='公开摘要测试\nAuthorization: bearer secret-sentinel')
        timeline.append('tool',name='video_analyze',status='failed',code='RESOURCE_LIMIT',
                        inputs=public_args('video_analyze',{'start_ms':0,'end_ms':12000,'question':'secret-sentinel'}),
                        output=public_output('video_analyze',{'error':{'code':'RESOURCE_LIMIT','stage':'prepare','message':'secret-sentinel'}}))
        with self.store.db as db:
            timeline.save(db,'2')
        for fmt in ('json','md','txt','csv','xlsx'):
            path=self.root/('process.'+fmt)
            self.app.exchange_save({'selection':{self.cid:['2']},'path':str(path),'format':fmt})
            if fmt=='xlsx':
                with zipfile.ZipFile(path) as package:
                    text=package.read('xl/sharedStrings.xml').decode()
            else:
                text=path.read_text(encoding='utf-8-sig')
            self.assertIn('公开摘要测试',text)
            self.assertIn('12000',text)
            self.assertIn('RESOURCE_LIMIT',text)
            self.assertNotIn('secret-sentinel',text)
            self.assertNotIn('未勾选文字',text)
