from __future__ import annotations

import json

from .database import Database
from .errors import ServiceError
from .ids import new_id, now_iso


class AnnotationService:
    def __init__(self, db: Database):
        self.db = db

    async def state(self, document_id: str, page_number: int | None = None) -> dict:
        query = "SELECT data FROM reader_annotations WHERE document_id = ?"
        params: list = [document_id]
        if page_number is not None:
            query += " AND page_number = ?"
            params.append(page_number)
        query += " ORDER BY updated_at"
        rows = await self.db.all(query, tuple(params))
        meta = await self._meta(document_id)
        redo = await self.db.one(
            "SELECT sequence FROM reader_annotation_commands WHERE document_id = ? AND sequence > ? LIMIT 1",
            (document_id, meta["cursor"]),
        )
        return {
            "annotations": [json.loads(row["data"]) for row in rows],
            "version": meta["version"], "cursor": meta["cursor"],
            "canUndo": meta["cursor"] > 0, "canRedo": redo is not None,
        }

    async def apply(self, document_id: str, operation: str, annotation: dict, expected_version: int) -> dict:
        self._validate(annotation)
        annotation_id = annotation["id"]
        async with self.db.transaction() as connection:
            meta = await self._meta(document_id, connection)
            if meta["version"] != expected_version:
                raise ServiceError("version_conflict", "批注已被修改，请刷新后重试", details={"currentVersion": meta["version"]})
            before_row = await connection.execute_fetchall("SELECT data FROM reader_annotations WHERE id = ? AND document_id = ?", (annotation_id, document_id))
            before = json.loads(before_row[0]["data"]) if before_row else None
            if operation == "delete" and before is None:
                raise ServiceError("not_found", "要擦除的批注不存在")
            if operation not in {"upsert", "delete"}:
                raise ServiceError("invalid_input", "批注操作必须是 upsert 或 delete")
            sequence = meta["cursor"] + 1
            await connection.execute("DELETE FROM reader_annotation_commands WHERE document_id = ? AND sequence > ?", (document_id, meta["cursor"]))
            after = annotation if operation == "upsert" else None
            await self._write(connection, document_id, before, after)
            await connection.execute(
                "INSERT INTO reader_annotation_commands(id, document_id, sequence, before_json, after_json, created_at) VALUES(?, ?, ?, ?, ?, ?)",
                (new_id("cmd"), document_id, sequence, json.dumps(before, ensure_ascii=False) if before else None, json.dumps(after, ensure_ascii=False) if after else None, now_iso()),
            )
            await connection.execute(
                "INSERT INTO reader_annotation_meta(document_id, cursor, version) VALUES(?, ?, ?) "
                "ON CONFLICT(document_id) DO UPDATE SET cursor = excluded.cursor, version = excluded.version",
                (document_id, sequence, meta["version"] + 1),
            )
        return await self.state(document_id)

    async def undo(self, document_id: str) -> dict:
        async with self.db.transaction() as connection:
            meta = await self._meta(document_id, connection)
            if meta["cursor"] <= 0:
                raise ServiceError("nothing_to_undo", "没有可撤回的批注操作")
            rows = await connection.execute_fetchall(
                "SELECT before_json, after_json FROM reader_annotation_commands WHERE document_id = ? AND sequence = ?",
                (document_id, meta["cursor"]),
            )
            if not rows:
                raise ServiceError("nothing_to_undo", "撤回历史已损坏或不存在")
            before = json.loads(rows[0]["before_json"]) if rows[0]["before_json"] else None
            after = json.loads(rows[0]["after_json"]) if rows[0]["after_json"] else None
            await self._write(connection, document_id, after, before)
            await self._set_meta(connection, document_id, meta["cursor"] - 1, meta["version"] + 1)
        return await self.state(document_id)

    async def redo(self, document_id: str) -> dict:
        async with self.db.transaction() as connection:
            meta = await self._meta(document_id, connection)
            rows = await connection.execute_fetchall(
                "SELECT before_json, after_json FROM reader_annotation_commands WHERE document_id = ? AND sequence = ?",
                (document_id, meta["cursor"] + 1),
            )
            if not rows:
                raise ServiceError("nothing_to_redo", "没有可反撤回的批注操作")
            before = json.loads(rows[0]["before_json"]) if rows[0]["before_json"] else None
            after = json.loads(rows[0]["after_json"]) if rows[0]["after_json"] else None
            await self._write(connection, document_id, before, after)
            await self._set_meta(connection, document_id, meta["cursor"] + 1, meta["version"] + 1)
        return await self.state(document_id)

    async def _meta(self, document_id: str, connection=None) -> dict:
        if connection:
            rows = await connection.execute_fetchall("SELECT cursor, version FROM reader_annotation_meta WHERE document_id = ?", (document_id,))
            row = rows[0] if rows else None
        else:
            row = await self.db.one("SELECT cursor, version FROM reader_annotation_meta WHERE document_id = ?", (document_id,))
        return {"cursor": row["cursor"], "version": row["version"]} if row else {"cursor": 0, "version": 0}

    @staticmethod
    async def _set_meta(connection, document_id: str, cursor: int, version: int) -> None:
        await connection.execute(
            "INSERT INTO reader_annotation_meta(document_id, cursor, version) VALUES(?, ?, ?) "
            "ON CONFLICT(document_id) DO UPDATE SET cursor = excluded.cursor, version = excluded.version",
            (document_id, cursor, version),
        )

    @staticmethod
    async def _write(connection, document_id: str, _before: dict | None, target: dict | None) -> None:
        if target is None:
            annotation_id = _before["id"] if _before else None
            if annotation_id:
                await connection.execute("DELETE FROM reader_annotations WHERE id = ? AND document_id = ?", (annotation_id, document_id))
            return
        await connection.execute(
            "INSERT INTO reader_annotations(id, document_id, page_number, data, updated_at) VALUES(?, ?, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET page_number = excluded.page_number, data = excluded.data, updated_at = excluded.updated_at",
            (target["id"], document_id, target["pageNumber"], json.dumps(target, ensure_ascii=False), now_iso()),
        )

    @staticmethod
    def _validate(annotation: dict) -> None:
        if not isinstance(annotation, dict) or not annotation.get("id") or annotation.get("type") not in {"ink", "text", "image"}:
            raise ServiceError("invalid_input", "批注需要 id 和 ink/text/image 类型")
        if not isinstance(annotation.get("pageNumber"), int) or annotation["pageNumber"] < 1:
            raise ServiceError("invalid_input", "批注页码无效")
        if not isinstance(annotation.get("data"), dict):
            raise ServiceError("invalid_input", "批注 data 必须是对象")
        if len(json.dumps(annotation, ensure_ascii=False).encode("utf-8")) > 6 * 1024 * 1024:
            raise ServiceError("invalid_input", "单个批注不能超过 6 MB")
