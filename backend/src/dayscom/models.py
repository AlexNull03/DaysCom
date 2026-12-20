from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator
from pydantic.alias_generators import to_camel


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class ModelConfig(CamelModel):
    id: str
    external_model_id: str
    display_name: str
    reasoning_options: list[str] = Field(default_factory=lambda: ["default"])
    default_reasoning: str = "default"
    favorite: bool = True
    enabled: bool = True
    source: Literal["manual", "discovered"] = "manual"


class ProviderConfig(CamelModel):
    id: str
    name: str
    protocol: Literal["openai-chat", "openai-responses"] = "openai-chat"
    base_url: str
    credential_ref: str
    models: list[ModelConfig] = Field(default_factory=list)
    selected_model_id: str | None = None
    selected_reasoning: str = "default"
    is_active: bool = False


class SaveProviderInput(CamelModel):
    id: str | None = None
    name: str
    protocol: Literal["openai-chat", "openai-responses"] = "openai-chat"
    base_url: str
    api_key: str | None = None
    model_id: str
    reasoning_options: list[str] = Field(default_factory=lambda: ["default"])
    selected_reasoning: str = "default"
    is_active: bool = True

    @field_validator("name", "base_url", "model_id")
    @classmethod
    def required_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("不能为空")
        return value

    @field_validator("reasoning_options")
    @classmethod
    def valid_reasoning(cls, values: list[str]) -> list[str]:
        result = list(dict.fromkeys(value.strip() for value in values if value.strip()))
        if "default" not in result:
            result.insert(0, "default")
        if not result:
            raise ValueError("至少需要一个思考强度")
        return result


class SessionView(CamelModel):
    id: str
    title: str
    archived_at: str | None
    active_run_id: str | None
    created_at: str
    updated_at: str
    last_message: str = ""


class ChatMessage(CamelModel):
    id: str
    session_id: str
    run_id: str | None
    role: Literal["user", "assistant"]
    sequence: int
    content_markdown: str
    status: Literal["streaming", "complete", "interrupted", "error"]
    error_code: str | None
    created_at: str
