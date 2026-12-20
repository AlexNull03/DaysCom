from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import Field, field_validator

from .database import Database
from .errors import ServiceError
from .ids import new_id, now_iso
from .models import CamelModel


class DiaryEntry(CamelModel):
    id: str = ""
    entry_date: str = Field(default_factory=lambda: date.today().isoformat())
    title: str = "未命名日记"
    content_markdown: str = ""
    author_type: Literal["user", "ai"] = "user"
    tags: list[str] = Field(default_factory=list)
    agent_access: Literal["inherit", "allow", "deny"] = "inherit"
    version: int = 1
    created_at: str = ""
    updated_at: str = ""
    deleted_at: str | None = None

    @field_validator("entry_date")
    @classmethod
    def valid_date(cls, value: str) -> str:
        date.fromisoformat(value)
        return value


class DiaryService:
    def __init__(self, db: Database):
        self.db = db

    async def create(self, payload: dict, actor: str = "user") -> dict:
        entry = DiaryEntry.model_validate(payload)
        now = now_iso()
        entry.id = new_id("dia")
        entry.author_type = "ai" if actor == "ai" else "user"
        entry.version = 1
        entry.created_at = now
        entry.updated_at = now
        await self.db.db.execute(
            "INSERT INTO diary_entries(id, data, entry_date, updated_at) VALUES(?, ?, ?, ?)",
            (entry.id, entry.model_dump_json(), entry.entry_date, now),
        )
        return entry.model_dump(by_alias=True)

    async def list(self, date_from: str | None = None, date_to: str | None = None, query: str = "", actor: str = "user") -> list[dict]:
        rows = await self.db.all("SELECT data FROM diary_entries ORDER BY entry_date DESC, updated_at DESC")
        results = []
        for row in rows:
            entry = DiaryEntry.model_validate_json(row["data"])
            if actor == "ai" and entry.agent_access == "deny":
                continue
            if date_from and entry.entry_date < date_from:
                continue
            if date_to and entry.entry_date > date_to:
                continue
            if query and query.lower() not in f"{entry.title} {entry.content_markdown} {' '.join(entry.tags)}".lower():
                continue
            results.append(entry.model_dump(by_alias=True))
        return results[:500]

    async def get(self, entry_id: str, actor: str = "user") -> DiaryEntry:
        row = await self.db.one("SELECT data FROM diary_entries WHERE id = ?", (entry_id,))
        if not row:
            raise ServiceError("not_found", "日记不存在")
        entry = DiaryEntry.model_validate_json(row["data"])
        if actor == "ai" and entry.agent_access == "deny":
            raise ServiceError("permission_denied", "该篇日记已禁止 AI 访问")
        return entry

    async def update(self, entry_id: str, expected_version: int, patch: dict, actor: str = "user") -> dict:
        current = await self.get(entry_id, actor)
        if current.version != expected_version:
            raise ServiceError("version_conflict", "日记已被修改，请刷新后重试", details={"currentVersion": current.version})
        values = current.model_dump(by_alias=True)
        values.update(patch)
        values["authorType"] = "ai" if actor == "ai" else current.author_type
        updated = DiaryEntry.model_validate(values)
        updated.version = current.version + 1
        updated.updated_at = now_iso()
        async with self.db.transaction() as connection:
            await connection.execute(
                "INSERT INTO diary_revisions VALUES(?, ?, ?, ?)",
                (new_id("rev"), current.id, current.model_dump_json(), now_iso()),
            )
            cursor = await connection.execute(
                "UPDATE diary_entries SET data = ?, entry_date = ?, updated_at = ? WHERE id = ? AND json_extract(data, '$.version') = ?",
                (updated.model_dump_json(), updated.entry_date, updated.updated_at, entry_id, expected_version),
            )
            if cursor.rowcount != 1:
                raise ServiceError("version_conflict", "日记版本发生冲突")
        return updated.model_dump(by_alias=True)

    async def delete(self, entry_id: str, expected_version: int, actor: str = "user") -> None:
        entry = await self.get(entry_id, actor)
        if entry.version != expected_version:
            raise ServiceError("version_conflict", "日记已被修改，请刷新后重试")
        async with self.db.transaction() as connection:
            await connection.execute("DELETE FROM diary_entries WHERE id = ?", (entry_id,))
            await connection.execute("DELETE FROM diary_revisions WHERE entry_id = ?", (entry_id,))

    async def revisions(self, entry_id: str) -> list[dict]:
        await self.get(entry_id)
        rows = await self.db.all("SELECT data FROM diary_revisions WHERE entry_id = ? ORDER BY created_at DESC", (entry_id,))
        return [DiaryEntry.model_validate_json(row["data"]).model_dump(by_alias=True) for row in rows]
