"""Local identities and model choices managed from Settings."""

import asyncio
import json
import re
import shutil
import sqlite3
from contextlib import closing
from urllib.parse import urlsplit

from agents import Agent, ModelSettings, OpenAIChatCompletionsModel, OpenAIResponsesModel, RunConfig, Runner

from .browser_vision import verification_image, vision_signature
from .errors import Failure
from .providers import client_for, model_code, remote_error, validate_text, vault_delete

PURPOSES = {
    "search": "联网搜索", "image": "图片理解", "file": "原生文件理解",
    "video": "视频理解",
}


def transport_supports(kind, provider, model_code=""):
    host = urlsplit(provider["base_url"]).hostname or ""
    protocol = provider["protocol"]
    bailian = host in ("dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com") or host.endswith(".maas.aliyuncs.com")
    if kind == "search":
        return protocol == "responses" or (protocol == "chat_completions" and (bailian or host == "openrouter.ai"))
    if kind == "file":
        return protocol == "responses" or (protocol == "chat_completions" and (
            host == "openrouter.ai" or bailian))
    if kind == "video":
        return protocol == "chat_completions"
    return kind in PURPOSES


class Configuration:
    def browser_vision_ready(self, model, provider):
        return self.storage.pref("browser.vision."+model["id"])==vision_signature(model,provider)

    async def model_browser_vision(self, params):
        if type(params.get("enabled")) is not bool:
            raise ValueError()
        model = self.storage.one("SELECT * FROM model WHERE id=?", params["id"])
        provider = self.storage.one("SELECT * FROM provider WHERE id=?", model["provider_id"])
        key="browser.vision."+model["id"]
        if not params["enabled"]:
            with self.storage.db as db:
                db.execute("DELETE FROM preference WHERE key=?",(key,))
            return {"verified":False}
        if params.get("confirmed") is not True:
            raise Failure("APPROVAL_REQUIRED","请确认向当前模型发一张测试图片。")
        epoch=self.epoch
        expected,item=verification_image()
        responses=provider["protocol"]=="responses"
        adapter=OpenAIResponsesModel if responses else OpenAIChatCompletionsModel
        try:
            async with client_for(provider) as client, asyncio.timeout(35):
                agent=Agent(name="网页图片能力验证",model=adapter(model_code(provider["base_url"],model["remote_id"]),client),
                            model_settings=ModelSettings(max_tokens=800,store=False if responses else None))
                run=await Runner.run(agent,input=[item],max_turns=1,run_config=RunConfig(tracing_disabled=True))
        except TimeoutError:
            raise Failure("VISION_TIMEOUT","测试图片未及时返回结果。") from None
        except Failure:
            raise
        except Exception as error:
            raise remote_error(error) from None
        if self.epoch!=epoch or model!=self.storage.one("SELECT * FROM model WHERE id=?",model["id"]) or (
                provider!=self.storage.one("SELECT * FROM provider WHERE id=?",provider["id"])):
            raise Failure("STALE_TARGET","模型配置已改变，请重新验证。")
        if not isinstance(run.final_output,str) or run.final_output.strip()!=expected:
            raise Failure("CAPABILITY_UNVERIFIED","模型未正确读出测试图片中的数字。")
        self.storage.pref(key,vision_signature(model,provider))
        return {"verified":True}

    def profile_rename(self, params):
        name = validate_text(params.get("name"), "用户名", 40).strip()
        with self.storage.profiles as db:
            if not db.execute("UPDATE profile SET name=? WHERE id=?", (name, params["id"])).rowcount:
                raise LookupError()
        return self.hello({})

    async def profile_delete(self, params):
        if params.get("confirmed") is not True:
            raise Failure("APPROVAL_REQUIRED", "请先确认删除本机用户。")
        profile_id = params["id"]
        if not isinstance(profile_id, str) or not re.fullmatch("[0-9a-f]{32}", profile_id):
            raise LookupError()
        if not any(row["id"] == profile_id for row in self.storage.list_profiles()):
            raise LookupError()

        root = self.storage.home.resolve()
        folder = root / profile_id
        trash = root / (".deleting-" + profile_id)
        if any(path.is_symlink() or path.is_junction() for path in (folder, trash)):
            raise Failure("PATH_OUTSIDE_SCOPE", "用户目录不是普通本地文件夹，已停止删除。")
        if trash.exists():
            raise Failure("FILE_IO", "已有待清理的用户目录，请先处理旧目录。")
        references = []
        database = folder / "workspace.sqlite3"
        if database.is_symlink() or database.is_junction():
            raise Failure("PATH_OUTSIDE_SCOPE", "用户数据库路径异常，已停止删除。")
        if database.exists():
            with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
                tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                for table, column in (("provider", "credential_id"), ("integration", "ref")):
                    if table in tables:
                        references.extend(row[0] for row in db.execute(f"SELECT {column} FROM {table}") if row[0])
        active = profile_id == self.storage.current
        if active:
            self.switching = True
        try:
            if active:
                await self.stop_all()
                self.storage.db.close()
                self.storage.db = None
            try:
                if folder.exists():
                    folder.rename(trash)
                with self.storage.profiles as db:
                    db.execute("DELETE FROM profile WHERE id=?", (profile_id,))
            except (OSError, sqlite3.Error):
                if trash.exists():
                    trash.rename(folder)
                if active:
                    self.storage.activate(profile_id)
                raise Failure("FILE_IO", "用户数据当前无法删除，请关闭正在占用的窗口后重试。") from None
            if active:
                self.storage.current = None
                self.active_contexts = {}
                self.epoch += 1
        finally:
            if active:
                self.switching = False

        clean = True
        for ref in set(references):
            if ref.startswith(profile_id + "/") and not vault_delete(ref):
                clean = False
        try:
            if trash.exists():
                shutil.rmtree(trash)
        except OSError:
            clean = False
        return {**self.hello({}), "deleted": profile_id, "cleanup_pending": not clean}

    def provider_delete(self, params):
        if params.get("confirmed") is not True:
            raise Failure("APPROVAL_REQUIRED", "请先确认删除供应商。")
        if self.runs or self.background or self.provider_requests:
            raise Failure("RUN_BUSY", "请等待聊天、模型刷新及媒体任务结束后再删除供应商。", retryable=True)
        provider = self.storage.one("SELECT * FROM provider WHERE id=?", params["id"])
        with self.storage.db as db:
            db.execute("DELETE FROM provider WHERE id=?", (provider["id"],))
            db.execute("""DELETE FROM preference WHERE key IN ('model','chat_active_model')
                       AND NOT EXISTS (SELECT 1 FROM model WHERE model.id=preference.value)""")
            plans = self.storage.rows("SELECT kind,options FROM proactive")
            db.executemany("DELETE FROM proactive WHERE kind=?", (
                (plan["kind"],) for plan in plans if json.loads(plan["options"]).get("provider") == provider["id"]
            ))
        return {"deleted": provider["id"], "cleanup_pending": not vault_delete(provider["credential_id"])}

    def chat_model(self):
        active = self.storage.pref("chat_active_model")
        default = self.storage.pref("model")
        for identifier in (active, default):
            if identifier and self.storage.rows("SELECT id FROM model WHERE id=?", identifier):
                return identifier
        return None

    def model_quick(self, params):
        if type(params.get("enabled")) is not bool:
            raise ValueError()
        with self.storage.db as db:
            if not db.execute("UPDATE model SET favorite=? WHERE id=?", (params["enabled"], params["id"])).rowcount:
                raise LookupError()
        return True

    def model_delete(self, params):
        if params.get("confirmed") is not True:
            raise Failure("APPROVAL_REQUIRED", "请先确认删除模型。")
        if self.runs or self.background or self.provider_requests:
            raise Failure("RUN_BUSY", "请等待正在运行的任务结束。", retryable=True)
        model = self.storage.one("SELECT id FROM model WHERE id=?", params["id"])
        model_id = model["id"]
        with self.storage.db as db:
            db.execute("DELETE FROM model WHERE id=?", (model_id,))
            db.execute("DELETE FROM preference WHERE key IN ('model','chat_active_model') AND value=?", (model_id,))
            for plan in self.storage.rows("SELECT kind,options FROM proactive"):
                if json.loads(plan["options"]).get("model") == model_id:
                    db.execute("DELETE FROM proactive WHERE kind=?", (plan["kind"],))
        return {"id": model_id}

    def model_purpose(self, params):
        kind, model_id = params["kind"], params.get("id")
        if kind not in PURPOSES and kind != "chat":
            raise ValueError()
        if model_id:
            model = self.storage.one("SELECT * FROM model WHERE id=?", model_id)
            provider = self.storage.one("SELECT * FROM provider WHERE id=?", model["provider_id"])
            if kind != "chat":
                if not transport_supports(kind, provider, model["remote_id"]):
                    raise Failure("PROTOCOL_UNSUPPORTED", "当前供应商的接口尚未接入这项用途。")
                if kind not in self.capabilities(model_id) and params.get("declared") is not True:
                    raise Failure("CAPABILITY_UNVERIFIED", "请先确认该模型支持这项用途。")
        with self.storage.db as db:
            if kind == "chat":
                db.execute("DELETE FROM preference WHERE key IN ('model', 'chat_active_model')")
                if model_id:
                    db.execute("INSERT INTO preference VALUES('model',?)", (model_id,))
            elif model_id:
                db.execute("INSERT OR IGNORE INTO capability VALUES(?,?)", (model_id, kind))
                db.execute("INSERT OR REPLACE INTO model_purpose VALUES(?,?)", (kind, model_id))
            else:
                db.execute("DELETE FROM model_purpose WHERE kind=?", (kind,))
        return {"kind": kind, "id": model_id}

    def resolve_purpose(self, kind, override=None):
        model_id = override
        if not model_id:
            selected = self.storage.rows("SELECT model_id FROM model_purpose WHERE kind=?", kind)
            model_id = selected[0]["model_id"] if selected else None
        if not model_id:
            raise Failure("CONFIG_REQUIRED", f"请在设置 → 模型与用途中选择{PURPOSES[kind]}模型。")
        model = self.storage.one("SELECT * FROM model WHERE id=?", model_id)
        provider = self.storage.one("SELECT * FROM provider WHERE id=?", model["provider_id"])
        if kind not in self.capabilities(model_id):
            raise Failure("CAPABILITY_UNVERIFIED", "模型能力已变更，请在设置 → 模型与用途中重新选择。")
        if not transport_supports(kind, provider, model["remote_id"]):
            raise Failure("PROTOCOL_UNSUPPORTED", "当前供应商的接口尚未接入这项用途。")
        return model, provider
