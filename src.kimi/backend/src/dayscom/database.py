from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
import asyncio

import aiosqlite


SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    archived_at TEXT,
    active_run_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    assistant_message_id TEXT NOT NULL,
    status TEXT NOT NULL,
    provider_id TEXT,
    model_id TEXT,
    reasoning_effort TEXT,
    created_at TEXT NOT NULL,
    ended_at TEXT
);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    run_id TEXT,
    role TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    content_markdown TEXT NOT NULL,
    status TEXT NOT NULL,
    error_code TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(session_id, sequence)
);
CREATE INDEX IF NOT EXISTS messages_session_sequence ON messages(session_id, sequence);
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tool_calls (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    run_id TEXT,
    tool_name TEXT NOT NULL,
    status TEXT NOT NULL,
    arguments_json TEXT NOT NULL,
    error_code TEXT,
    duration_ms INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schedule_events (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    start_at_utc TEXT,
    end_at_utc TEXT,
    start_date TEXT,
    end_date TEXT,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS schedule_timed_range ON schedule_events(start_at_utc, end_at_utc);
CREATE INDEX IF NOT EXISTS schedule_date_range ON schedule_events(start_date, end_date);
CREATE TABLE IF NOT EXISTS diary_entries (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    entry_date TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS diary_entry_date ON diary_entries(entry_date);
CREATE TABLE IF NOT EXISTS reader_documents (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    original_hash TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reader_original_hash ON reader_documents(original_hash);
CREATE TABLE IF NOT EXISTS reader_annotations (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    page_number INTEGER NOT NULL,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS annotations_document_page ON reader_annotations(document_id, page_number);
CREATE TABLE IF NOT EXISTS reader_annotation_commands (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    before_json TEXT,
    after_json TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(document_id, sequence)
);
CREATE TABLE IF NOT EXISTS reader_annotation_meta (
    document_id TEXT PRIMARY KEY,
    cursor INTEGER NOT NULL,
    version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS video_instances (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    original_hash TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_items (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS diary_revisions (
    id TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""


class Database:
    def __init__(self, path: Path):
        self.path = path
        self.connection: aiosqlite.Connection | None = None
        self._transaction_lock = asyncio.Lock()

    async def connect(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = await aiosqlite.connect(self.path, isolation_level=None)
        self.connection.row_factory = aiosqlite.Row
        await self.connection.execute("PRAGMA journal_mode = WAL")
        await self.connection.execute("PRAGMA foreign_keys = ON")
        await self.connection.executescript(SCHEMA)

    async def close(self) -> None:
        if self.connection:
            await self.connection.close()
            self.connection = None

    @property
    def db(self) -> aiosqlite.Connection:
        if not self.connection:
            raise RuntimeError("Database is not connected")
        return self.connection

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[aiosqlite.Connection]:
        async with self._transaction_lock:
            await self.db.execute("BEGIN IMMEDIATE")
            try:
                yield self.db
            except BaseException:
                await self.db.rollback()
                raise
            else:
                await self.db.commit()

    async def one(self, query: str, params: tuple = ()) -> aiosqlite.Row | None:
        cursor = await self.db.execute(query, params)
        return await cursor.fetchone()

    async def all(self, query: str, params: tuple = ()) -> list[aiosqlite.Row]:
        cursor = await self.db.execute(query, params)
        return list(await cursor.fetchall())
