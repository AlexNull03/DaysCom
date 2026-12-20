import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch,AsyncMock
from dayscom.application import Application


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
