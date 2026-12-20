from dataclasses import dataclass

import pytest_asyncio

from dayscom.approvals import ApprovalService
from dayscom.annotations import AnnotationService
from dayscom.browser import BrowserAgentService
from dayscom.chat import ChatService
from dayscom.credentials import MemoryCredentialStore
from dayscom.database import Database
from dayscom.diary import DiaryService
from dayscom.documents import DocumentService
from dayscom.ocr import OcrService
from dayscom.memory import MemoryService
from dayscom.permissions import PermissionService
from dayscom.processes import ProcessService
from dayscom.reader import ReaderService
from dayscom.providers import ProviderService
from dayscom.schedule import ScheduleService
from dayscom.sessions import SessionService
from dayscom.tool_factory import build_tool_registry
from dayscom.video import VideoService
from dayscom.workspace import WorkspaceService


@dataclass
class ServiceBundle:
    db: Database
    credentials: MemoryCredentialStore
    providers: ProviderService
    sessions: SessionService
    chat: ChatService
    events: list
    permissions: PermissionService
    approvals: ApprovalService
    workspace: WorkspaceService
    documents: DocumentService
    processes: ProcessService
    schedule: ScheduleService
    diary: DiaryService
    reader: ReaderService
    annotations: AnnotationService
    video: VideoService
    registry: object

    def __iter__(self):
        yield self.db
        yield self.credentials
        yield self.providers
        yield self.sessions
        yield self.chat
        yield self.events


@pytest_asyncio.fixture
async def services(tmp_path):
    db = Database(tmp_path / "test.sqlite3")
    await db.connect()
    credentials = MemoryCredentialStore()
    events = []

    async def emit(event):
        events.append(event)

    providers = ProviderService(db, credentials)
    sessions = SessionService(db)
    permissions = PermissionService(db)
    approvals = ApprovalService(emit)
    workspace = WorkspaceService(db, tmp_path)
    await workspace.initialize()
    documents = DocumentService(workspace)
    processes = ProcessService(workspace)
    schedule = ScheduleService(db)
    diary = DiaryService(db)
    annotations = AnnotationService(db)
    ocr = OcrService(db, credentials)
    reader = ReaderService(db, tmp_path, workspace, annotations, ocr)
    video = VideoService(db, tmp_path, workspace)
    async def unavailable_browser(_action, _payload):
        raise RuntimeError("Browser UI unavailable in backend unit tests")
    browser = BrowserAgentService(unavailable_browser)
    memory = MemoryService(db)
    registry = build_tool_registry(db, permissions, approvals, workspace, documents, processes, schedule, diary, reader, video, browser, memory)
    chat = ChatService(sessions, providers, registry, memory, emit)
    bundle = ServiceBundle(
        db, credentials, providers, sessions, chat, events, permissions, approvals,
        workspace, documents, processes, schedule, diary, reader, annotations, video, registry,
    )
    yield bundle
    await chat.close()
    await db.close()
