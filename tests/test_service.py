import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from dayscom.application import Application
from dayscom.errors import Failure
from dayscom.providers import base_url
from dayscom.tools import DEFINITIONS, ToolContext, build_tools
from dayscom.workspace import checked_execute, preview, target, workspace_root


async def no_secret(_):
    raise AssertionError("This test must not ask for a credential.")


class ApplicationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="dayscom-test-")
        self.addCleanup(self.tmp.cleanup)
        self.events = []
        self.folder = Path(self.tmp.name).resolve()
        self.files = self.folder / "files"
        self.files.mkdir()
        self.app = Application(self.folder / "profiles", self.events.append, no_secret)
        self.addCleanup(self.app.storage.profiles.close)
        self.addCleanup(lambda: self.app.storage.db.close() if self.app.storage.db else None)
        self.first = (await self.call("profile.create", name="甲"))["data"]["id"]
        self.second = (await self.call("profile.create", name="乙"))["data"]["id"]
        await self.call("profile.activate", id=self.first)

    async def call(self, method, **params):
        return await self.app.dispatch(method, params, self.app.epoch)

    async def test_drafts_and_isolation(self):
        convo = (await self.call("conversation.new"))["data"]
        first = await self.call("conversation.draft", id=convo["id"], body="未发送的草稿", revision=0)
        self.assertEqual(first["data"]["revision"], 1)
        wrong_revision = await self.call("conversation.draft", id=convo["id"], body="其它草稿", revision=0)
        self.assertEqual(wrong_revision["error"]["code"], "CONFLICT")
        old_epoch = self.app.epoch
        await self.call("profile.activate", id=self.second)
        wrong_scope = await self.call("conversation.messages", id=convo["id"])
        self.assertEqual(wrong_scope["error"]["code"], "NOT_FOUND")
        previous = await self.app.dispatch("state", {}, old_epoch)
        self.assertEqual(previous["error"]["code"], "STALE_PROFILE")
        await self.call("profile.activate", id=self.first)
        convo_data = (await self.call("conversation.messages", id=convo["id"]))["data"]["conversation"]
        self.assertEqual(convo_data["draft"], "未发送的草稿")
        await self.call("conversation.archive", id=convo["id"])
        self.assertTrue((await self.call("state"))["data"]["conversations"][0]["archived"])
        refused = await self.call("conversation.delete", id=convo["id"])
        self.assertEqual(refused["error"]["code"], "APPROVAL_REQUIRED")
        self.assertTrue((await self.call("conversation.delete", id=convo["id"], confirmed=True))["ok"])

    async def test_provider_change_clears_secret_binding_and_capabilities(self):
        args = dict(name="Test", protocol="responses", base_url="https://first.example/v1", region="")
        with patch.object(self.app, "credential_dialog", return_value=None) as dialog:
            async def fake(_):
                return "placeholder-secret-fixture"
            dialog.side_effect = fake
            with patch("dayscom.application.vault_write", return_value="test-ref"), patch("dayscom.application.vault_delete") as delete:
                saved = (await self.call("provider.save", **args, new_credential=True))["data"]
                model = (await self.call("model.save", provider_id=saved["id"], remote_id="model", efforts=["low"], effort="low"))["data"]
                await self.call("model.select", id=model["id"])
                update = await self.call("provider.save", **{**args, "base_url": "https://second.example/v1"}, id=saved["id"])
                self.assertFalse(update["data"]["has_key"])
                delete.assert_called_once_with("test-ref")
                state = (await self.call("state"))["data"]
                self.assertEqual(state["models"][0]["efforts"], [])
                self.assertNotIn("test-ref", json.dumps(state))

    async def test_not_configured_preserves_draft(self):
        convo = (await self.call("conversation.new"))["data"]
        await self.call("conversation.draft", id=convo["id"], body="保留", revision=0)
        value = await self.call("chat.send", id=convo["id"], body="保留", client_id="1")
        self.assertEqual(value["error"]["code"], "CONFIG_REQUIRED")
        data = (await self.call("conversation.messages", id=convo["id"]))["data"]
        self.assertEqual(data["conversation"]["draft"], "保留")
        self.assertEqual(data["messages"], [])

    async def test_approval_binding_and_registry(self):
        self.assertEqual([x.name for x in build_tools()], [d.name for d in DEFINITIONS])
        await self.call("workspace.select", root=str(self.files))
        file = self.files / "sample.txt"
        file.write_text("original", encoding="utf8")
        write = next(item for item in DEFINITIONS if item.operation == "write")
        current = asyncio.current_task()
        self.app.runs["run"] = current, "test"
        self.addCleanup(self.app.runs.clear)
        options = (self.app, "run", "execute", False, {"base_url": "https://fixture.example"}, None, "test", self.app.epoch)
        limited = ToolContext(*options, role="只读", allow_files=False)
        denied = await self.app.tools.invoke(limited, write, {"path": "sample.txt", "overwrite": True, "text": "bad"})
        self.assertEqual(denied["error"]["code"], "PERMISSION_DENIED")
        agent = ToolContext(*options)
        task = asyncio.create_task(self.app.tools.invoke(agent, write, {"path": "sample.txt", "overwrite": True, "text": "updated"}))
        await asyncio.sleep(0)
        approval = self.events[-1]["approval_id"]
        file.write_text("externally changed", encoding="utf8")
        self.app.tools.decide(approval, True)
        self.assertEqual((await task)["error"]["code"], "STALE_TARGET")
        with self.assertRaises(Failure):
            self.app.tools.decide(approval, True)
        self.assertEqual(file.read_text(encoding="utf8"), "externally changed")
        logs = json.dumps((await self.call("tool.audit"))["data"])
        self.assertNotIn("sample.txt", logs)
        self.assertNotIn("externally changed", logs)

    async def test_authorized_workspace_modes_and_isolation(self):
        await self.call("workspace.select", root=str(self.files))
        self.app.runs["run"] = asyncio.current_task(), "test"
        self.addCleanup(self.app.runs.clear)
        ctx = ToolContext(self.app, "run", "ask", False, {"base_url":"https://fixture.example"},
                          None, "test", self.app.epoch)
        tools = {t.operation:t for t in DEFINITIONS}
        async def invoke(action, **args):
            return await asyncio.wait_for(self.app.tools.invoke(ctx, tools[action], args), 5)

        sample = self.files / "mode-test.txt"
        sample.write_text("original", encoding="utf8")
        denied = await invoke("delete", path=sample.name)
        self.assertEqual(denied["error"]["code"], "PERMISSION_DENIED")
        self.assertTrue(sample.exists())
        ctx.mode = "free"
        self.assertTrue((await invoke("write", path=sample.name, overwrite=True, text="changed"))["ok"])
        self.assertEqual((await invoke("read", path=sample.name))["data"]["text"], "changed")
        self.assertTrue((await invoke("move", path=sample.name, destination="moved.txt"))["ok"])
        self.assertTrue((await invoke("delete", path="moved.txt"))["ok"])
        self.assertFalse((self.files / "moved.txt").exists())
        self.assertFalse((await invoke("read", path="../other.txt"))["ok"])
        ctx.allow_files = False
        self.assertEqual((await invoke("list",path="."))["error"]["code"], "PERMISSION_DENIED")
        self.assertFalse(any(event["event"]=="approval" for event in self.events))

    def test_conversations_do_not_share_the_model_turn_limit(self):
        with self.app.storage.db as db:
            db.executemany("INSERT INTO conversation(id,title,updated) VALUES(?,?,?)",
                           ((f"old{i}","聊天","2026-01-01") for i in range(2000)))
        latest=self.app.conversation_new({})["id"]
        ids={conv["id"] for conv in self.app.state({})["conversations"]}
        self.assertTrue({"old0","old1999",latest}<=ids)

    def test_workspace_continuation_does_not_drop_files_or_text(self):
        root=workspace_root(str(self.files),self.app.storage.home)
        def execute(action,**args):
            return checked_execute(root,action,args,preview(root,action,args))
        expected="长文本文字🙂"*25000+"最后一行"
        execute("write",path="long.txt",text=expected,overwrite=False)
        chunks=[]
        cursor=0
        while cursor is not None:
            result=execute("read",path="long.txt",cursor=cursor)
            chunks.append(result["text"])
            cursor=result["next_cursor"]
            self.assertEqual(result["truncated"],cursor is not None)
        self.assertGreater(len(chunks),1)
        self.assertEqual("".join(chunks),expected)
        with self.assertRaises(Failure):
            execute("read",path="long.txt",cursor=-1)
        names={f"item-{i}.txt" for i in range(310)}
        for item in names:
            (root/item).touch()
        first=execute("list",path=".")
        second=execute("list",path=".",cursor=first["next_cursor"])
        self.assertIsNone(second["next_cursor"])
        all_names=[entry["name"] for entry in first["entries"]+second["entries"]]
        self.assertCountEqual(all_names,names|{"long.txt"})
        execute("write",path="pages.pptx",text="\f".join(f"title-{i}\nbody" for i in range(45)),overwrite=False)
        self.assertIn("title-44",execute("read",path="pages.pptx")["text"])

    async def test_rich_outputs_reopen_and_private_paths_are_excluded(self):
        root = workspace_root(str(self.files), self.app.storage.home)
        for name in ("../a.txt", "src.kimi/test.txt", "key/test.txt", ".env", "nul.txt", "dir/a.txt:stream", "roaming//notes"):
            with self.subTest(name=name), self.assertRaises(Failure):
                target(root, name)
        for ext in (".docx", ".pptx", ".pdf", ".txt"):
            args = {"path": "sample" + ext, "text": "test title\nLine of text", "overwrite": False}
            checked_execute(root, "write", args, preview(root, "write", args))
            data = checked_execute(root, "read", args, preview(root, "read", args))
            self.assertIn("test title", data["text"])
        move = {"path": "sample.txt", "destination": "moved.txt"}
        checked_execute(root, "move", move, preview(root, "move", move))
        self.assertFalse((root / "sample.txt").exists())
        self.assertTrue((root / "moved.txt").is_file())


class AddressTests(unittest.TestCase):
    def test_origin(self):
        self.assertEqual(base_url("https://Example.COM/v1/"), "https://example.com/v1")
        self.assertEqual(base_url("http://127.0.0.1:39221/v1"), "http://127.0.0.1:39221/v1")
        for name in ("http://example.com", "https://host/user?token=value", "https://a@host", "file:///test",
                     "https://host/v1/..", "https://host/%2e", "https://host/#alt"):
            with self.subTest(name=name), self.assertRaises(Failure):
                base_url(name)


if __name__ == "__main__":
    unittest.main()
