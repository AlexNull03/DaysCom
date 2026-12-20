import asyncio
import json
import os
import sys
from pathlib import Path

from pydantic import ValidationError

from ..approvals import ApprovalService
from ..annotations import AnnotationService
from ..chat import ChatService
from ..credentials import CredentialStore, MemoryCredentialStore
from ..database import Database
from ..diary import DiaryService
from ..documents import DocumentService
from ..errors import ServiceError
from ..permissions import PermissionService
from ..processes import ProcessService
from ..reader import ReaderService
from ..providers import ProviderService
from ..schedule import ScheduleService
from ..sessions import SessionService
from ..tool_factory import build_tool_registry
from ..workspace import WorkspaceService


class RpcServer:
    def __init__(self):
        data_dir = Path(os.environ.get("DAYS_COM_DATA_DIR", Path.home() / ".dayscom"))
        self.db = Database(data_dir / "dayscom.sqlite3")
        credentials = MemoryCredentialStore() if os.environ.get("DAYS_COM_CREDENTIAL_STORE") == "memory" else CredentialStore()
        self.providers = ProviderService(self.db, credentials)
        self.sessions = SessionService(self.db)
        self.permissions = PermissionService(self.db)
        self.approvals = ApprovalService(self.emit)
        self.workspace = WorkspaceService(self.db, data_dir)
        self.documents = DocumentService(self.workspace)
        self.processes = ProcessService(self.workspace)
        self.schedule = ScheduleService(self.db)
        self.diary = DiaryService(self.db)
        self.annotations = AnnotationService(self.db)
        self.reader = ReaderService(self.db, data_dir, self.workspace, self.annotations)
        self.registry = build_tool_registry(
            self.db, self.permissions, self.approvals, self.workspace,
            self.documents, self.processes, self.schedule, self.diary, self.reader,
        )
        self.chat = ChatService(self.sessions, self.providers, self.registry, self.emit)
        self.write_lock = asyncio.Lock()
        self.pending: set[asyncio.Task] = set()

    async def start(self) -> None:
        await self.db.connect()
        await self.sessions.recover_interrupted()
        await self.workspace.initialize()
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
            "tool.definitions": lambda: self.registry.public_definitions(),
            "tool.permissions": self.permissions.list,
            "tool.set_permission": lambda: self.permissions.set(params["permission"], params["enabled"]),
            "tool.resolve_approval": lambda: self.approvals.resolve(params["approvalId"], params["approved"]),
            "workspace.get_config": self.workspace.get_config,
            "workspace.set_root": lambda: self.workspace.set_root(params["path"]),
            "schedule.list": lambda: self.schedule.list(params["rangeStart"], params["rangeEnd"], params.get("query", "")),
            "schedule.get": lambda: self._read_schedule(params["eventId"]),
            "schedule.create": lambda: self.schedule.create(params["event"]),
            "schedule.update": lambda: self.schedule.update(params["eventId"], params["expectedVersion"], params["patch"], params.get("recurrenceScope", "series")),
            "schedule.delete": lambda: self.schedule.delete(params["eventId"], params["expectedVersion"], params.get("recurrenceScope", "series")),
            "diary.list": lambda: self.diary.list(params.get("dateFrom"), params.get("dateTo"), params.get("query", "")),
            "diary.read": lambda: self._read_diary(params["entryId"]),
            "diary.create": lambda: self.diary.create(params["entry"]),
            "diary.update": lambda: self.diary.update(params["entryId"], params["expectedVersion"], params["patch"]),
            "diary.delete": lambda: self.diary.delete(params["entryId"], params["expectedVersion"]),
            "diary.revisions": lambda: self.diary.revisions(params["entryId"]),
            "reader.list": self.reader.list,
            "reader.import": lambda: self.reader.import_document(params["path"]),
            "reader.open": lambda: self.reader.open_document(params["documentId"]),
            "reader.close": lambda: self.reader.close(params["instanceId"]),
            "reader.set_state": lambda: self.reader.set_state(params["instanceId"], params["currentPage"], params["zoom"], params.get("viewMode"), params.get("visiblePages")),
            "reader.pdf": lambda: self.reader.pdf_base64(params["documentId"]),
            "reader.annotations": lambda: self.annotations.state(params["documentId"], params.get("pageNumber")),
            "reader.apply_annotation": lambda: self.annotations.apply(params["documentId"], params["operation"], params["annotation"], params["expectedVersion"]),
            "reader.undo": lambda: self.annotations.undo(params["documentId"]),
            "reader.redo": lambda: self.annotations.redo(params["documentId"]),
            "reader.render_combined": lambda: self.reader.render_combined(params["documentId"]),
        }
        handler = handlers.get(method)
        if not handler:
            raise ServiceError("not_found", f"未知 RPC 方法：{method}")
        result = handler()
        if hasattr(result, "__await__"):
            return await result
        return result

    async def _read_schedule(self, event_id: str) -> dict:
        event = await self.schedule.get(event_id)
        return event.model_dump(by_alias=True)

    async def _read_diary(self, entry_id: str) -> dict:
        entry = await self.diary.get(entry_id)
        return entry.model_dump(by_alias=True)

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
