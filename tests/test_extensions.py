import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch,AsyncMock
from dayscom.application import Application
from dayscom.configuration import transport_supports
from dayscom.extensions import parse_media
from dayscom.errors import Failure


class ExtensionTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.app=Application(Path(temp.name),lambda _:None, AsyncMock(return_value='placeholder'))
        self.s=self.app.storage
        self.s.activate(self.s.create_profile('测试'))
        self.addCleanup(self.s.profiles.close)
        self.addCleanup(self.s.db.close)

    async def test_separate_connection(self):
        with patch('dayscom.extensions.vault_write',return_value='private-reference'),patch('dayscom.extensions.vault_delete'):
            rows=await self.app.extensions_save({'name':'MinerU','url':'https://example.com/api/v4'})
            self.assertTrue(rows[0]['configured'])
            self.assertNotIn('private-reference',str(rows))
            rows=await self.app.extensions_save({'name':'MinerU','url':'https://example.com/api/v4','remove':True})
            self.assertFalse(rows[0]['configured'])

    async def test_changed_endpoint(self):
        data={'name':'fixture','base_url':'https://example.com/v1','protocol':'responses'}
        profile=await self.app.provider_save(data)
        model=self.app.model_save({'provider_id':profile['id'],'remote_id':'fixture','capabilities':['video','image']})
        self.assertIn('image',self.app.capabilities(model['id']))
        await self.app.provider_save({**data,'id':profile['id'],'base_url':'https://other.example.com/v1'})
        self.assertEqual(self.app.capabilities(model['id']),[])
        denied=await self.app.dispatch('extensions.media',{'kind':'video','model':model['id']},0)
        self.assertEqual(denied['error']['code'],'CAPABILITY_UNVERIFIED')

    async def test_bailian_pdf_upload_reference_and_cleanup(self):
        provider = {'base_url': 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'protocol': 'chat_completions'}
        self.assertTrue(transport_supports('file', provider, 'qwen-long'))
        self.assertTrue(transport_supports('file', provider, 'manual-model-id'))
        client = AsyncMock()
        client.files.create.return_value = SimpleNamespace(id='file-fixture')
        reply = SimpleNamespace(message=SimpleNamespace(content='测试 PDF'))
        client.chat.completions.create.return_value = SimpleNamespace(choices=[reply])
        result = await parse_media(client, provider, 'qwen-long', 'file', 'example.pdf', 'application/pdf', b'%PDF', '总结')
        self.assertEqual(result, '测试 PDF')
        client.files.create.assert_awaited_once_with(file=('example.pdf', b'%PDF', 'application/pdf'), purpose='file-extract')
        self.assertIn({'role': 'system', 'content': 'fileid://file-fixture'}, client.chat.completions.create.call_args.kwargs['messages'])
        client.files.delete.assert_awaited_once_with('file-fixture', timeout=8)
        with self.assertRaises(Failure) as refusal:
            await self.app.extensions_media({'kind': 'audio'})
        self.assertEqual(refusal.exception.code, 'FEATURE_DISABLED')

    async def test_bailian_manual_model_rejection_has_actionable_error_and_cleans_file(self):
        provider={'base_url':'https://dashscope.aliyuncs.com/compatible-mode/v1','protocol':'chat_completions'}
        remote=AsyncMock()
        remote.files.create.return_value=SimpleNamespace(id='fixture-doc')
        rejected=RuntimeError("remote payload should not surface")
        rejected.status_code=400
        remote.chat.completions.create.side_effect=rejected
        with self.assertRaises(Failure) as thrown:
            await parse_media(remote,provider,'manual-pdf-model','file','test.pdf','application/pdf',b'%PDF','test')
        self.assertEqual(thrown.exception.code,'PDF_MODEL_REJECTED')
        self.assertEqual(remote.chat.completions.create.await_args.kwargs['model'],'manual-pdf-model')
        remote.files.delete.assert_awaited_once_with('fixture-doc',timeout=8)
