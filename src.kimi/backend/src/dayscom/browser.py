from __future__ import annotations

from collections.abc import Awaitable, Callable


class BrowserAgentService:
    def __init__(self, caller: Callable[[str, dict], Awaitable[dict]]):
        self.caller = caller

    def call(self, action: str, payload: dict):
        return self.caller(action, payload)
