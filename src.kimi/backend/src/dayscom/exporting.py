from __future__ import annotations

import csv
import json
from pathlib import Path

import xlsxwriter

from .errors import ServiceError
from .sessions import SessionService


class ExportService:
    def __init__(self, sessions: SessionService):
        self.sessions = sessions

    async def export_session(self, session_id: str, message_ids: list[str], format: str, path: str) -> dict:
        messages = [message for message in await self.sessions.messages(session_id) if message["id"] in set(message_ids)]
        if not messages:
            raise ServiceError("invalid_export_selection", "至少选择一条消息")
        target = Path(path).expanduser().resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        if format == "json":
            target.write_text(json.dumps({"version": 1, "sessionId": session_id, "messages": messages}, ensure_ascii=False, indent=2), encoding="utf-8")
        elif format in {"txt", "markdown"}:
            text = "\n\n".join(f"## {message['role']} · {message['createdAt']}\n\n{message['contentMarkdown']}" if format == "markdown" else f"{message['role']} · {message['createdAt']}\n{message['contentMarkdown']}" for message in messages)
            target.write_text(text, encoding="utf-8")
        elif format == "csv":
            with target.open("w", encoding="utf-8-sig", newline="") as handle:
                writer = csv.DictWriter(handle, fieldnames=["sessionId", "id", "sequence", "role", "createdAt", "contentMarkdown"])
                writer.writeheader()
                for message in messages:
                    writer.writerow({key: self._cell(message[key]) for key in writer.fieldnames})
        elif format == "xlsx":
            book = xlsxwriter.Workbook(str(target))
            sheet = book.add_worksheet("Messages")
            headers = ["sessionId", "id", "sequence", "role", "createdAt", "contentMarkdown"]
            sheet.write_row(0, 0, headers)
            for row, message in enumerate(messages, 1):
                sheet.write_row(row, 0, [self._cell(message[key]) for key in headers])
            book.close()
        else:
            raise ServiceError("invalid_input", "导出格式必须是 json/txt/markdown/xlsx/csv")
        return {"path": str(target), "count": len(messages), "format": format}

    @staticmethod
    def _cell(value):
        if isinstance(value, str) and value.startswith(("=", "+", "-", "@")):
            return "'" + value
        return value
