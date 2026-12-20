import unittest
from unittest.mock import patch

import httpx2
from openai import APIConnectionError

from dayscom.errors import Failure
from dayscom.providers import TEMPLATES, VAULT, client_for, model_code, remote_error, vault_write


class ProviderCredentialsTest(unittest.IsolatedAsyncioTestCase):
    async def test_legacy_credentials_normalized_for_all_templates(self):
        for provider in TEMPLATES:
            with self.subTest(provider=provider["name"]):
                with patch("dayscom.providers.keyring.get_password", return_value=" \r\n test-placeholder\t"):
                    async with client_for({**provider, "credential_id": "test-ref"}) as client:
                        self.assertEqual(client.auth_headers["Authorization"], "Bearer test-placeholder")

    def test_only_clean_credentials_are_written(self):
        with patch("dayscom.providers.keyring.set_password") as save:
            ref = vault_write("profile", "provider", " test-placeholder\r\n")
            save.assert_called_once_with(VAULT, ref, "test-placeholder")
            for token in ("\n", "two parts", "test\r\nplaceholder", "示例"):
                with self.subTest(token=token), self.assertRaises(Failure) as caught:
                    vault_write("profile", "provider", token)
                self.assertEqual(caught.exception.code, "INVALID_API_KEY_FORMAT")
        with patch("dayscom.providers.keyring.get_password", return_value="two parts"):
            with self.assertRaises(Failure) as caught:
                client_for({"credential_id": "test-ref", "base_url": "https://example.com/v1"})
            self.assertEqual(caught.exception.code, "INVALID_API_KEY_FORMAT")

    def test_protocol_error_is_distinct_from_network_failure(self):
        failure = APIConnectionError(request=httpx2.Request("GET", "https://example.com/v1/models"))
        failure.__cause__ = httpx2.LocalProtocolError("raw diagnostic must stay private")
        mapped = remote_error(failure)
        self.assertEqual(mapped.code, "REQUEST_FORMAT")
        self.assertNotIn("raw diagnostic", str(mapped))
        failure.__cause__ = httpx2.ConnectError("unable to connect")
        self.assertEqual(remote_error(failure).code, "OFFLINE")

    def test_model_code_only_changes_known_official_spelling(self):
        self.assertEqual(model_code("https://dashscope.aliyuncs.com/compatible-mode/v1", "Qwen4-Max"), "qwen4-max")
        self.assertEqual(model_code("https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", "Qwen4-Max"), "qwen4-max")
        self.assertEqual(model_code("https://example.com/v1", "Qwen4-Max"), "Qwen4-Max")
