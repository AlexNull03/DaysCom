from __future__ import annotations

import json
import re

from .database import Database
from .errors import ServiceError
from .ids import new_id, now_iso


class MemoryService:
    def __init__(self, db: Database):
        self.db = db

    async def save(self, summary: str, session_id: str, layer: str = "latest", importance: float = 0.7, source_message_ids: list[str] | None = None) -> dict:
        summary = summary.strip()
        if not summary or len(summary) > 4000:
            raise ServiceError("invalid_input", "记忆摘要不能为空且不能超过 4000 字")
        if layer not in {"latest", "former1", "former2"}:
            raise ServiceError("invalid_input", "记忆层级无效")
        now = now_iso()
        item = {"id": new_id("mem"), "summary": summary, "sessionId": session_id, "layer": layer, "importance": max(0, min(1, importance)), "sourceMessageIds": source_message_ids or [], "createdAt": now, "updatedAt": now}
        await self.db.db.execute("INSERT INTO memory_items(id,data,updated_at) VALUES(?,?,?)", (item["id"], json.dumps(item, ensure_ascii=False), now))
        return item

    async def search(self, query: str, session_id: str, limit: int = 5) -> list[dict]:
        rows = await self.db.all("SELECT data FROM memory_items ORDER BY updated_at DESC")
        terms = set(re.findall(r"[\w\u4e00-\u9fff]{2,}", query.lower()))
        results = []
        for row in rows:
            item = json.loads(row["data"])
            if item["sessionId"] not in {session_id, "global"}:
                continue
            text = item["summary"].lower()
            score = sum(2 if term in text else 0 for term in terms) + item["importance"]
            if not query or any(term in text for term in terms):
                results.append({**item, "score": score})
        return sorted(results, key=lambda item: item["score"], reverse=True)[:limit]

    async def list(self, session_id: str | None = None) -> list[dict]:
        rows = await self.db.all("SELECT data FROM memory_items ORDER BY updated_at DESC")
        return [json.loads(row["data"]) for row in rows if not session_id or json.loads(row["data"])["sessionId"] in {session_id, "global"}]

    async def delete(self, memory_id: str) -> None:
        await self.db.db.execute("DELETE FROM memory_items WHERE id=?", (memory_id,))
