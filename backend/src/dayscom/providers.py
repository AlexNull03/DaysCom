from __future__ import annotations

from openai import AsyncOpenAI

from .credentials import CredentialStore
from .database import Database
from .errors import ServiceError
from .ids import new_id, now_iso
from .models import ModelConfig, ProviderConfig, SaveProviderInput
from .provider_templates import PROVIDER_TEMPLATES


class ProviderService:
    def __init__(self, db: Database, credentials: CredentialStore):
        self.db = db
        self.credentials = credentials

    @staticmethod
    def templates() -> list[dict]:
        return PROVIDER_TEMPLATES

    async def list(self) -> list[dict]:
        rows = await self.db.all("SELECT data FROM providers ORDER BY is_active DESC, updated_at DESC")
        return [self._public(ProviderConfig.model_validate_json(row["data"])) for row in rows]

    async def get(self, provider_id: str) -> ProviderConfig:
        row = await self.db.one("SELECT data FROM providers WHERE id = ?", (provider_id,))
        if not row:
            raise ServiceError("not_found", "模型供应商不存在")
        return ProviderConfig.model_validate_json(row["data"])

    async def active(self) -> ProviderConfig:
        row = await self.db.one("SELECT data FROM providers WHERE is_active = 1")
        if not row:
            raise ServiceError("not_configured", "请先在设置中配置模型供应商")
        return ProviderConfig.model_validate_json(row["data"])

    async def save(self, payload: dict) -> list[dict]:
        data = SaveProviderInput.model_validate(payload)
        existing = await self.get(data.id) if data.id else None
        provider_id = data.id or new_id("prv")
        credential_ref = existing.credential_ref if existing else f"provider:{provider_id}"
        if data.api_key and data.api_key != "********":
            self.credentials.set(credential_ref, data.api_key)
        models = list(existing.models) if existing else []
        if data.model_id not in {model.external_model_id for model in models}:
            models.append(ModelConfig(
                id=new_id("mdl"), external_model_id=data.model_id, display_name=data.model_id,
                reasoning_options=data.reasoning_options, default_reasoning=data.selected_reasoning,
            ))
        else:
            models = [model.model_copy(update={
                "reasoning_options": data.reasoning_options,
                "default_reasoning": data.selected_reasoning,
            }) if model.external_model_id == data.model_id else model for model in models]
        provider = ProviderConfig(
            id=provider_id, name=data.name, protocol=data.protocol, base_url=data.base_url.rstrip("/"),
            credential_ref=credential_ref, models=models, selected_model_id=data.model_id,
            selected_reasoning=data.selected_reasoning,
            is_active=data.is_active or not existing or not await self.list(),
        )
        await self._put(provider)
        if provider.is_active:
            await self.set_active(provider_id)
        return await self.list()

    async def set_active(self, provider_id: str) -> list[dict]:
        await self.get(provider_id)
        rows = await self.db.all("SELECT id, data FROM providers")
        async with self.db.transaction() as connection:
            for row in rows:
                provider = ProviderConfig.model_validate_json(row["data"])
                provider.is_active = provider.id == provider_id
                await connection.execute(
                    "UPDATE providers SET data = ?, is_active = ?, updated_at = ? WHERE id = ?",
                    (provider.model_dump_json(), int(provider.is_active), now_iso(), provider.id),
                )
        return await self.list()

    async def select_model(self, provider_id: str, model_id: str, reasoning: str) -> list[dict]:
        provider = await self.get(provider_id)
        model = next((item for item in provider.models if item.external_model_id == model_id), None)
        if not model:
            raise ServiceError("not_found", "所选模型不在供应商模型列表中")
        if reasoning not in model.reasoning_options:
            raise ServiceError("invalid_input", "所选思考强度不在此模型的候选列表中")
        provider.selected_model_id = model_id
        provider.selected_reasoning = reasoning
        await self._put(provider)
        return await self.list()

    async def discover_models(self, provider_id: str) -> list[dict]:
        provider = await self.get(provider_id)
        api_key = self.credentials.get(provider.credential_ref)
        if not api_key:
            raise ServiceError("not_configured", "请先保存此供应商的 API Key")
        client = AsyncOpenAI(api_key=api_key, base_url=provider.base_url, timeout=20)
        try:
            response = await client.models.list()
            discovered = list(response.data)[:200]
        except Exception as error:
            raise ServiceError("provider_discovery_failed", f"获取模型列表失败：{error}", retryable=True) from error
        known = {model.external_model_id: model for model in provider.models}
        for item in discovered:
            if item.id not in known:
                known[item.id] = ModelConfig(
                    id=new_id("mdl"), external_model_id=item.id, display_name=item.id,
                    source="discovered", favorite=False,
                )
        provider.models = sorted(known.values(), key=lambda model: model.external_model_id)
        await self._put(provider)
        return await self.list()

    async def client_for(self, provider: ProviderConfig) -> AsyncOpenAI:
        api_key = self.credentials.get(provider.credential_ref)
        if not api_key:
            raise ServiceError("not_configured", "当前供应商尚未配置 API Key")
        if not provider.selected_model_id:
            raise ServiceError("not_configured", "当前供应商尚未选择模型")
        return AsyncOpenAI(api_key=api_key, base_url=provider.base_url, timeout=120)

    async def _put(self, provider: ProviderConfig) -> None:
        await self.db.db.execute(
            "INSERT INTO providers(id, data, is_active, updated_at) VALUES(?, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET data = excluded.data, is_active = excluded.is_active, updated_at = excluded.updated_at",
            (provider.id, provider.model_dump_json(), int(provider.is_active), now_iso()),
        )

    def _public(self, provider: ProviderConfig) -> dict:
        result = provider.model_dump(by_alias=True)
        result["apiKeySet"] = bool(self.credentials.get(provider.credential_ref))
        return result
