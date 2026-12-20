import asyncio
import json
import os
import sys
from pathlib import Path

from pydantic import ValidationError

from ..chat import ChatService
from ..credentials import CredentialStore, MemoryCredentialStore
from ..database import Database
from ..errors import ServiceError
from ..providers import ProviderService
from ..sessions import SessionService


class RpcServer:
    def __init__(self):
        data_dir = Path(os.environ.get("DAYS_COM_DATA_DIR", Path.home() / ".dayscom"))
        self.db = Database(data_dir / "dayscom.sqlite3")
        credentials = MemoryCredentialStore() if os.environ.get("DAYS_COM_CREDENTIAL_STORE") == "memory" else CredentialStore()
        self.providers = ProviderService(self.db, credentials)
        self.sessions = SessionService(self.db)
        self.chat = ChatService(self.sessions, self.providers, self.emit)
        self.write_lock = asyncio.Lock()
        self.pending: set[asyncio.Task] = set()

    async def start(self) -> None:
        await self.db.connect()
        await self.sessions.recover_interrupted()
        while True:
            line = await asyncio.to_thread(sys.stdin.buffer.readline)
            if not line:
                break
            try:
                request = json.loads(line)
            except (json.JSONDecodeError, UnicodeDecodeError):
                await self.write({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "无效的 JSON 请求"}})
                continue
            task = asyncio.create_task(self._handle(request))
            self.pending.add(task)
            task.add_done_callback(self.pending.discard)
        await self.chat.close()
        if self.pending:
            await asyncio.gather(*self.pending, return_exceptions=True)
        await self.db.close()

    async def _handle(self, request: dict) -> None:
        request_id = request.get("id")
        try:
            result = await self.dispatch(request.get("method"), request.get("params") or {})
            await self.write({"jsonrpc": "2.0", "id": request_id, "result": result})
        except ServiceError as error:
            await self.write({"jsonrpc": "2.0", "id": request_id, "error": {"code": -32000, "message": error.message, "data": error.to_dict()}})
        except ValidationError as error:
            await self.write({"jsonrpc": "2.0", "id": request_id, "error": {"code": -32602, "message": "参数校验失败", "data": {"errors": error.errors(include_url=False, include_context=False)}}})
        except Exception as error:
            print(f"RPC failure: {error!r}", file=sys.stderr, flush=True)
            await self.write({"jsonrpc": "2.0", "id": request_id, "error": {"code": -32603, "message": "后端内部错误"}})

    async def dispatch(self, method: str, params: dict):
        handlers = {
            "app.ping": lambda: {"status": "ok", "version": "0.1.0"},
            "provider.templates": lambda: self.providers.templates(),
            "provider.list": self.providers.list,
            "provider.save": lambda: self.providers.save(params),
            "provider.set_active": lambda: self.providers.set_active(params["providerId"]),
            "provider.select_model": lambda: self.providers.select_model(params["providerId"], params["modelId"], params["reasoning"]),
            "provider.discover_models": lambda: self.providers.discover_models(params["providerId"]),
            "session.list": lambda: self.sessions.list(params.get("includeArchived", False)),
            "session.create": lambda: self.sessions.create(params.get("title", "新会话")),
            "session.rename": lambda: self.sessions.rename(params["sessionId"], params["title"]),
            "session.archive": lambda: self.sessions.archive(params["sessionId"], params["archived"]),
            "session.delete": lambda: self.sessions.delete(params["sessionId"]),
            "session.messages": lambda: self.sessions.messages(params["sessionId"]),
            "chat.send": lambda: self.chat.send(params["sessionId"], params["text"]),
            "chat.cancel": lambda: self.chat.cancel(params["sessionId"]),
        }
        handler = handlers.get(method)
        if not handler:
            raise ServiceError("not_found", f"未知 RPC 方法：{method}")
        result = handler()
        if hasattr(result, "__await__"):
            return await result
        return result

    async def emit(self, event: dict) -> None:
        await self.write({"jsonrpc": "2.0", "method": "chat.event", "params": event})

    async def write(self, message: dict) -> None:
        payload = (json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        async with self.write_lock:
            await asyncio.to_thread(sys.stdout.buffer.write, payload)
            await asyncio.to_thread(sys.stdout.buffer.flush)


def main() -> None:
    try:
        asyncio.run(RpcServer().start())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
