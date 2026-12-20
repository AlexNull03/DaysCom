from __future__ import annotations

from .database import Database
from .errors import ServiceError
from .ids import new_id, now_iso
from .models import ChatMessage, SessionView


class SessionService:
    def __init__(self, db: Database):
        self.db = db

    async def list(self, include_archived: bool = False) -> list[dict]:
        condition = "1 = 1" if include_archived else "s.archived_at IS NULL"
        rows = await self.db.all(f"""
            SELECT s.*, COALESCE((
                SELECT m.content_markdown FROM messages m
                WHERE m.session_id = s.id ORDER BY m.sequence DESC LIMIT 1
            ), '') AS last_message
            FROM sessions s WHERE {condition} ORDER BY s.updated_at DESC
        """)
        return [self._session(row) for row in rows]

    async def create(self, title: str = "新会话") -> dict:
        session_id = new_id("ses")
        now = now_iso()
        title = title.strip() or "新会话"
        await self.db.db.execute(
            "INSERT INTO sessions(id, title, archived_at, active_run_id, created_at, updated_at) VALUES(?, ?, NULL, NULL, ?, ?)",
            (session_id, title[:120], now, now),
        )
        row = await self.db.one("SELECT *, '' AS last_message FROM sessions WHERE id = ?", (session_id,))
        return self._session(row)

    async def rename(self, session_id: str, title: str) -> None:
        title = title.strip()
        if not title:
            raise ServiceError("invalid_input", "会话标题不能为空")
        await self._require(session_id)
        await self.db.db.execute("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?", (title[:120], now_iso(), session_id))

    async def archive(self, session_id: str, archived: bool) -> None:
        await self._require(session_id)
        row = await self.db.one("SELECT active_run_id FROM sessions WHERE id = ?", (session_id,))
        if archived and row["active_run_id"]:
            raise ServiceError("session_locked", "请先结束当前生成再归档会话")
        await self.db.db.execute(
            "UPDATE sessions SET archived_at = ?, updated_at = ? WHERE id = ?",
            (now_iso() if archived else None, now_iso(), session_id),
        )

    async def delete(self, session_id: str) -> None:
        row = await self._require(session_id)
        if row["active_run_id"]:
            raise ServiceError("session_locked", "请先结束当前生成再删除会话")
        await self.db.db.execute("DELETE FROM sessions WHERE id = ?", (session_id,))

    async def messages(self, session_id: str) -> list[dict]:
        await self._require(session_id)
        rows = await self.db.all("SELECT * FROM messages WHERE session_id = ? ORDER BY sequence", (session_id,))
        return [self._message(row) for row in rows]

    async def begin_turn(self, session_id: str, text: str) -> dict:
        text = text.strip()
        if not text:
            raise ServiceError("invalid_input", "消息不能为空")
        async with self.db.transaction() as connection:
            row = await connection.execute_fetchall("SELECT title, active_run_id FROM sessions WHERE id = ?", (session_id,))
            if not row:
                raise ServiceError("not_found", "会话不存在")
            if row[0]["active_run_id"]:
                raise ServiceError("session_locked", "该会话正在生成中")
            sequence_row = await connection.execute_fetchall(
                "SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence FROM messages WHERE session_id = ?", (session_id,),
            )
            sequence = sequence_row[0]["next_sequence"]
            run_id = new_id("run")
            user_id = new_id("msg")
            assistant_id = new_id("msg")
            now = now_iso()
            await connection.execute(
                "INSERT INTO messages VALUES(?, ?, ?, 'user', ?, ?, 'complete', NULL, ?)",
                (user_id, session_id, run_id, sequence, text, now),
            )
            await connection.execute(
                "INSERT INTO messages VALUES(?, ?, ?, 'assistant', ?, '', 'streaming', NULL, ?)",
                (assistant_id, session_id, run_id, sequence + 1, now),
            )
            await connection.execute(
                "INSERT INTO runs(id, session_id, assistant_message_id, status, created_at) VALUES(?, ?, ?, 'running', ?)",
                (run_id, session_id, assistant_id, now),
            )
            await connection.execute(
                "UPDATE sessions SET active_run_id = ?, updated_at = ? WHERE id = ?",
                (run_id, now, session_id),
            )
            if row[0]["title"] == "新会话":
                await connection.execute("UPDATE sessions SET title = ? WHERE id = ?", (text[:40], session_id))
        return {"runId": run_id, "assistantMessageId": assistant_id}

    async def history_for_run(self, session_id: str, current_run_id: str, limit: int = 40) -> list[dict]:
        rows = await self.db.all("""
            SELECT role, content_markdown FROM messages
            WHERE session_id = ? AND status = 'complete'
              AND (run_id != ? OR role = 'user')
            ORDER BY sequence DESC LIMIT ?
        """, (session_id, current_run_id, limit))
        return [{"role": row["role"], "content": row["content_markdown"]} for row in reversed(rows)]

    async def update_assistant(self, message_id: str, content: str, status: str = "streaming", error_code: str | None = None) -> None:
        await self.db.db.execute(
            "UPDATE messages SET content_markdown = ?, status = ?, error_code = ? WHERE id = ?",
            (content, status, error_code, message_id),
        )

    async def finish_turn(self, session_id: str, run_id: str, assistant_id: str, content: str, status: str, error_code: str | None = None) -> None:
        async with self.db.transaction() as connection:
            await connection.execute(
                "UPDATE messages SET content_markdown = ?, status = ?, error_code = ? WHERE id = ?",
                (content, status, error_code, assistant_id),
            )
            await connection.execute("UPDATE runs SET status = ?, ended_at = ? WHERE id = ?", (status, now_iso(), run_id))
            await connection.execute(
                "UPDATE sessions SET active_run_id = NULL, updated_at = ? WHERE id = ? AND active_run_id = ?",
                (now_iso(), session_id, run_id),
            )

    async def recover_interrupted(self) -> None:
        async with self.db.transaction() as connection:
            await connection.execute("""
                UPDATE messages SET status = 'interrupted', error_code = 'interrupted',
                    content_markdown = CASE WHEN content_markdown = '' THEN '应用退出，生成已中断。' ELSE content_markdown END
                WHERE status = 'streaming'
            """)
            await connection.execute("UPDATE runs SET status = 'interrupted', ended_at = ? WHERE status = 'running'", (now_iso(),))
            await connection.execute("UPDATE sessions SET active_run_id = NULL WHERE active_run_id IS NOT NULL")

    async def active_run(self, session_id: str) -> str | None:
        row = await self._require(session_id)
        return row["active_run_id"]

    async def _require(self, session_id: str):
        row = await self.db.one("SELECT * FROM sessions WHERE id = ?", (session_id,))
        if not row:
            raise ServiceError("not_found", "会话不存在")
        return row

    @staticmethod
    def _session(row) -> dict:
        return SessionView(
            id=row["id"], title=row["title"], archived_at=row["archived_at"],
            active_run_id=row["active_run_id"], created_at=row["created_at"],
            updated_at=row["updated_at"], last_message=row["last_message"],
        ).model_dump(by_alias=True)

    @staticmethod
    def _message(row) -> dict:
        return ChatMessage(
            id=row["id"], session_id=row["session_id"], run_id=row["run_id"], role=row["role"],
            sequence=row["sequence"], content_markdown=row["content_markdown"], status=row["status"],
            error_code=row["error_code"], created_at=row["created_at"],
        ).model_dump(by_alias=True)
