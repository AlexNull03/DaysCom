from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from .errors import ServiceError
from .ids import new_id


class ApprovalService:
    def __init__(self, emit: Callable[[dict], Awaitable[None]]):
        self.emit = emit
        self.pending: dict[str, list] = {}

    async def request(self, session_id: str, run_id: str, tool_name: str, arguments: dict) -> bool:
        approval_id = new_id("apr")
        event = asyncio.Event()
        self.pending[approval_id] = [event, False]
        await self.emit({
            "type": "approval.requested", "approvalId": approval_id, "sessionId": session_id,
            "runId": run_id, "toolName": tool_name, "arguments": arguments,
        })
        try:
            await asyncio.wait_for(event.wait(), timeout=300)
            return self.pending[approval_id][1]
        except TimeoutError as error:
            raise ServiceError("approval_expired", "人工确认已超时，请重新执行操作") from error
        finally:
            self.pending.pop(approval_id, None)

    async def resolve(self, approval_id: str, approved: bool) -> None:
        pending = self.pending.get(approval_id)
        if not pending:
            raise ServiceError("not_found", "确认请求不存在或已结束")
        pending[1] = bool(approved)
        pending[0].set()
