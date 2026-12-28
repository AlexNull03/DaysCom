import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from dayscom.application import Application
from dayscom.browser_vision import vision_signature
from dayscom.configuration import PURPOSES
from dayscom.errors import Failure
from dayscom.tools import ToolContext, build_tools


class ConfigurationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.app = Application(self.root, lambda _: None, None)
        self.storage = self.app.storage
        self.profile = self.storage.create_profile("当前用户")
        self.storage.activate(self.profile)
        self.addCleanup(self.storage.profiles.close)
        self.addCleanup(lambda: self.storage.db and self.storage.db.close())

    def provider(self, name, protocol="chat_completions"):
        key = self.profile + "/" + name + "/test-reference"
        self.storage.db.execute("INSERT INTO provider VALUES(?,?,?,?,?,?,0)",
                                (name, name, protocol, "https://example.com/v1", "", key))
        self.storage.db.commit()
        return key

    def model(self, provider, code, name=""):
        return self.app.model_save({"provider_id": provider, "remote_id": code, "display_name": name, "favorite": True})

    async def test_rename_and_delete_isolate_profile(self):
        credential = self.provider("provider")
        foreign = self.storage.create_profile("另一用户")
        self.app.profile_rename({"id": foreign, "name": "另一名称"})
        self.app.profile_rename({"id": self.profile, "name": "新名称"})
        self.assertEqual([row["name"] for row in self.storage.list_profiles()], ["新名称", "另一名称"])
        preserved = self.root / foreign
        preserved.mkdir()
        (preserved / "keep.txt").write_text("unchanged")
        with self.assertRaises(Failure):
            await self.app.profile_delete({"id": self.profile, "confirmed": False})
        self.assertTrue((self.root / self.profile).exists())
        with patch("dayscom.configuration.vault_delete", return_value=True) as vault:
            deletion = await self.app.profile_delete({"id": self.profile, "confirmed": True})
            vault.assert_called_once_with(credential)
        self.assertIsNone(deletion["profile"])
        self.assertFalse(deletion["cleanup_pending"])
        self.assertEqual(deletion["profiles"], [{"id": foreign, "name": "另一名称"}])
        self.assertFalse((self.root / self.profile).exists())
        self.assertEqual((preserved / "keep.txt").read_text(), "unchanged")

    async def test_default_and_quick_model_survive_reopen_then_clear_references(self):
        reference = self.provider("original", "responses")
        self.provider("next")
        primary = self.model("original", "primary-api", "默认展示")
        other = self.model("next", "alternate-api", "切换展示")
        self.app.model_purpose({"kind": "chat", "id": primary["id"]})
        self.app.model_purpose({"kind": "search", "id": primary["id"], "declared": True})
        self.app.model_select({"id": other["id"]})
        with self.storage.db as db:
            db.execute("INSERT INTO proactive VALUES(?,NULL,?,?,?)",
                       ("chat", json.dumps({"provider": "original"}), "", "test"))
        self.storage.activate(self.profile)
        data = self.app.state({})
        self.assertEqual(data["selected_model"], other["id"])
        self.assertEqual(data["purposes"]["chat"], primary["id"])
        self.assertEqual(next(m for m in data["models"] if m["id"] == other["id"])["display_name"], "切换展示")
        with patch("dayscom.configuration.vault_delete", return_value=True) as vault:
            self.app.provider_delete({"id": "original", "confirmed": True})
            vault.assert_called_once_with(reference)
        result = self.app.state({})
        self.assertNotIn("search", result["purposes"])
        self.assertIsNone(result["purposes"]["chat"])
        self.assertEqual(result["selected_model"], other["id"])
        self.assertEqual(self.storage.rows("SELECT kind FROM proactive"), [])

    async def test_catalog_purpose_and_transport_gate(self):
        self.provider("json", "responses")
        self.provider("media")
        primary = self.model("json", "responses-test")
        media = self.model("media", "media-test")
        for purpose in PURPOSES:
            model = media if purpose in ("audio", "video") else primary
            with self.assertRaises(Failure) as problem:
                self.app.model_purpose({"kind": purpose, "id": model["id"]})
            self.assertEqual(problem.exception.code, "CAPABILITY_UNVERIFIED")
            self.app.model_purpose({"kind": purpose, "id": model["id"], "declared": True})
            self.assertEqual(self.app.resolve_purpose(purpose)[0]["remote_id"], model["remote_id"])
        with self.assertRaises(Failure) as problem:
            self.app.model_purpose({"kind": "video", "id": primary["id"], "declared": True})
        self.assertEqual(problem.exception.code, "PROTOCOL_UNSUPPORTED")

    async def test_image_capability_is_enough_for_direct_read_and_does_not_delegate(self):
        self.provider("vision")
        model=self.model("vision","image-model")
        other=self.model("vision","text-only")
        provider=self.storage.one("SELECT * FROM provider WHERE id=?","vision")
        self.assertFalse(self.app.browser_vision_ready(model,provider))
        self.app.model_purpose({"kind":"image","id":model["id"],"declared":True})
        self.assertTrue(self.app.browser_vision_ready(model,provider))
        self.assertFalse(self.app.browser_vision_ready(other,provider))
        self.app.model_purpose({"kind":"image","id":None})
        self.assertTrue(self.app.browser_vision_ready(model,provider))
        self.assertTrue(next(v for v in self.app.state({})["models"] if v["id"]==model["id"])["browser_vision"])
        self.app.model_save({**model,"capabilities":[]})
        self.assertFalse(self.app.browser_vision_ready(model,provider))

    async def test_old_image_probes_migrate_only_matching_routes_once(self):
        self.provider("vision")
        model=self.model("vision","image-model")
        other=self.model("vision","other-model")
        provider=self.storage.one("SELECT * FROM provider WHERE id=?","vision")
        self.storage.pref("browser.vision."+model["id"],vision_signature(model,provider))
        self.storage.pref("browser.vision."+other["id"],vision_signature(other,{**provider,"region":"elsewhere"}))
        self.storage.activate(self.profile)
        self.assertTrue(self.app.browser_vision_ready(model,provider))
        self.assertFalse(self.app.browser_vision_ready(other,provider))
        self.assertFalse(self.storage.rows("SELECT * FROM model_purpose"))
        self.app.model_save({**model,"capabilities":[]})
        self.storage.activate(self.profile)
        self.assertFalse(self.app.browser_vision_ready(model,provider))

    async def test_edit_model_code_and_delete(self):
        self.provider("provider", "responses")
        model = self.model("provider", "first-code")
        other = self.model("provider", "another-code")
        model_id = model["id"]
        self.app.model_purpose({"kind": "chat", "id": model_id})
        self.app.model_purpose({"kind": "file", "id": model_id, "declared": True})
        self.app.model_select({"id": model_id})
        with self.assertRaises(Failure) as collision:
            self.app.model_save({**model, "remote_id": other["remote_id"]})
        self.assertEqual(collision.exception.code, "CONFLICT")
        changed = self.app.model_save({**model, "remote_id": "new-code", "display_name": "新展示名", "capabilities": ["file"]})
        self.assertEqual(changed["id"], model_id)
        self.assertFalse(changed["capabilities"])
        self.storage.activate(self.profile)
        state = self.app.state({})
        self.assertEqual(state["purposes"]["chat"], model_id)
        self.assertNotIn("file", state["purposes"])
        with self.assertRaises(Failure):
            self.app.model_delete({"id": model_id})
        self.app.model_delete({"id": model_id, "confirmed": True})
        state = self.app.state({})
        self.assertIsNone(state["purposes"]["chat"])
        self.assertNotEqual(state["selected_model"], model_id)
        self.assertEqual([m["id"] for m in state["models"]], [other["id"]])

    async def test_delegate_executes_within_role_and_audits_each_result(self):
        self.app.runs["run"] = (None, "conv")
        context = ToolContext(self.app, "run", "execute", True, {}, None, "main", self.app.epoch)
        context.conversation = "conv"
        tools = {t.name: t for t in build_tools({"memory_search"}, role="记忆秘书")}
        wrapper = SimpleNamespace(context=context)
        denied = json.loads(await tools["workspace_list"].on_invoke_tool(wrapper, '{"path":"."}'))
        self.assertEqual(denied["error"]["code"], "PERMISSION_DENIED")
        with patch.object(self.app, "recall", return_value={"entries": []}):
            valid = json.loads(await tools["memory_search"].on_invoke_tool(wrapper, '{"query":"测试"}'))
        self.assertTrue(valid["ok"])
        self.assertEqual(context.role, "主智能体")
        self.assertEqual(self.storage.rows("SELECT role,tool,code FROM audit ORDER BY rowid"), [
            {"role":"记忆秘书","tool":"workspace_list","code":"PERMISSION_DENIED"},
            {"role":"记忆秘书","tool":"memory_search","code":"OK"},
        ])

    async def test_search_and_media_send_the_configured_api_code(self):
        self.provider("chat")
        self.provider("search", "responses")
        chat = self.model("chat", "chat-code")
        video = self.model("chat", "video-code", "展示视频名")
        search = self.model("search", "search-code", "展示搜索名")
        self.app.model_purpose({"kind": "search", "id": search["id"], "declared": True})
        self.app.model_purpose({"kind": "video", "id": video["id"], "declared": True})
        self.app.runs["test"] = (None, "fixture")
        scope = ToolContext(self.app, "test", "ask", True, {"id": "chat"}, None, chat["remote_id"], self.app.epoch)
        with patch.object(self.app.tools, "emit_approval", new_callable=AsyncMock), \
             patch("dayscom.tools.client_for", return_value=AsyncMock()) as factory, \
             patch("dayscom.tools.provider_search", new_callable=AsyncMock, return_value={"answer": "result"} ) as send:
            self.assertEqual(await self.app.tools.search(scope, {"query": "测试"}, "test"), {"answer": "result"})
            self.assertEqual(factory.call_args.args[0]["id"], "search")
            self.assertEqual(send.await_args.args[2], "search-code")

        source = self.root / "test.mp4"
        source.write_bytes(b"fixture")
        scope = AsyncMock()
        client = scope.__aenter__.return_value
        send_media = client.chat.completions.create
        message = MagicMock(content="视频概要"*6000+"最后一句")
        send_media.return_value = MagicMock(choices=[MagicMock(message=message)])
        with patch("dayscom.extensions.client_for", return_value=scope):
            answer = await self.app.extensions_media({"kind": "video", "path": str(source),
                "endpoint": "https://example.com/v1", "question": "这个视频讲了什么？"*600})
        self.assertEqual(answer["text"],message.content)
        self.assertNotIn("max_tokens",send_media.await_args.kwargs)
        self.assertEqual(send_media.await_args.kwargs["model"], "video-code")
        self.assertEqual(send_media.await_args.kwargs["messages"][1]["content"][1]["type"], "video_url")
