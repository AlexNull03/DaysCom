from __future__ import annotations

import inspect
import json
import time
import asyncio
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

from agents import FunctionTool

from .approvals import ApprovalService
from .database import Database
from .errors import ServiceError
from .ids import new_id, now_iso
from .permissions import PermissionService


@dataclass(frozen=True)
class ToolContext:
    session_id: str
    run_id: str


@dataclass(frozen=True)
class ToolDefinition:
    name: str
    description: str
    permission: str
    schema: dict
    handler: Callable[[dict, ToolContext], Awaitable[Any] | Any]
    approval: bool = False
    version: int = 1


class ToolRegistry:
    def __init__(self, db: Database, permissions: PermissionService, approvals: ApprovalService):
        self.db = db
        self.permissions = permissions
        self.approvals = approvals
        self.definitions: dict[str, ToolDefinition] = {}

    def register(self, definition: ToolDefinition) -> None:
        if definition.name in self.definitions:
            raise ValueError(f"Duplicate tool: {definition.name}")
        self.definitions[definition.name] = definition

    def sdk_tools(self, context: ToolContext) -> list[FunctionTool]:
        return [self._sdk_tool(definition, context) for definition in self.definitions.values()]

    def public_definitions(self) -> list[dict]:
        return [{
            "name": item.name, "description": item.description, "permission": item.permission,
            "schema": item.schema, "approval": item.approval, "version": item.version,
        } for item in self.definitions.values()]

    async def execute(self, name: str, arguments: dict, context: ToolContext) -> dict:
        definition = self.definitions.get(name)
        if not definition:
            return self._error(name, 1, 0, ServiceError("not_found", f"工具 {name} 不存在"))
        started = time.monotonic()
        status = "success"
        error_code = None
        try:
            if not await self.permissions.allowed(definition.permission):
                raise ServiceError(
                    "permission_denied", f"当前未开启“{definition.permission}”权限",
                    details={"requiredPermission": definition.permission, "settingsPath": "设置 > 工具权限"},
                )
            if definition.approval:
                approved = await self.approvals.request(context.session_id, context.run_id, name, arguments)
                if not approved:
                    raise ServiceError("permission_denied", "用户拒绝了本次操作")
            value = definition.handler(arguments, context)
            if inspect.isawaitable(value):
                value = await value
            result = {
                "ok": True, "data": value, "error": None,
                "meta": {"tool": name, "toolVersion": definition.version, "durationMs": round((time.monotonic() - started) * 1000)},
            }
            return result
        except ServiceError as error:
            status = "denied" if error.code == "permission_denied" else "error"
            error_code = error.code
            return self._error(name, definition.version, round((time.monotonic() - started) * 1000), error)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            status = "error"
            error_code = "tool_failure"
            wrapped = ServiceError("tool_failure", f"{name} 执行失败：{type(error).__name__}: {error}")
            return self._error(name, definition.version, round((time.monotonic() - started) * 1000), wrapped)
        finally:
            await self._audit(definition, arguments, context, status, error_code, round((time.monotonic() - started) * 1000))

    def _sdk_tool(self, definition: ToolDefinition, context: ToolContext) -> FunctionTool:
        async def invoke(_tool_context, arguments_json: str) -> str:
            try:
                arguments = json.loads(arguments_json or "{}")
            except json.JSONDecodeError:
                arguments = None
            if not isinstance(arguments, dict):
                return json.dumps(self._error(definition.name, definition.version, 0, ServiceError("invalid_input", "工具参数必须是 JSON 对象")), ensure_ascii=False)
            result = await self.execute(definition.name, arguments, context)
            return json.dumps(result, ensure_ascii=False)

        return FunctionTool(
            name=definition.name, description=definition.description,
            params_json_schema=definition.schema, on_invoke_tool=invoke,
            strict_json_schema=False, timeout_seconds=310,
        )

    @staticmethod
    def _error(name: str, version: int, duration_ms: int, error: ServiceError) -> dict:
        return {
            "ok": False, "data": None,
            "error": {"code": error.code, "message": error.message, "retryable": error.retryable, "details": error.details},
            "meta": {"tool": name, "toolVersion": version, "durationMs": duration_ms},
        }

    async def _audit(self, definition: ToolDefinition, arguments: dict, context: ToolContext, status: str, error_code: str | None, duration_ms: int) -> None:
        safe_arguments = json.dumps(arguments, ensure_ascii=False)[:4000]
        await self.db.db.execute(
            "INSERT INTO tool_calls VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (new_id("call"), context.session_id, context.run_id, definition.name, status, safe_arguments, error_code, duration_ms, now_iso()),
        )
