from __future__ import annotations

import hashlib
import json
import os
import shutil
from datetime import UTC, datetime
from pathlib import Path

from .database import Database
from .errors import ServiceError
from .ids import now_iso


class WorkspaceService:
    def __init__(self, db: Database, data_dir: Path):
        self.db = db
        self.default_root = data_dir / "workspace"

    async def initialize(self) -> None:
        root = await self.root()
        root.mkdir(parents=True, exist_ok=True)

    async def get_config(self) -> dict:
        root = await self.root()
        return {"root": str(root), "defaultRoot": str(self.default_root.resolve())}

    async def set_root(self, path: str) -> dict:
        if not path.strip():
            raise ServiceError("invalid_input", "工作目录不能为空")
        root = Path(os.path.expandvars(path)).expanduser().resolve()
        try:
            root.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            raise ServiceError("invalid_input", f"无法创建工作目录：{error}") from error
        if not root.is_dir():
            raise ServiceError("invalid_input", "工作目录路径不是文件夹")
        await self.db.db.execute(
            "INSERT INTO app_settings(key, value, updated_at) VALUES('workspace.root', ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (json.dumps(str(root)), now_iso()),
        )
        return await self.get_config()

    async def root(self) -> Path:
        row = await self.db.one("SELECT value FROM app_settings WHERE key = 'workspace.root'")
        return Path(json.loads(row["value"])).resolve() if row else self.default_root.resolve()

    async def resolve(self, relative_path: str = ".") -> Path:
        if not relative_path or "\x00" in relative_path:
            raise ServiceError("invalid_input", "文件路径无效")
        candidate = Path(relative_path)
        if candidate.is_absolute():
            raise ServiceError("workspace_escape", "Agent 工具必须使用工作区内的相对路径")
        root = await self.root()
        resolved = (root / candidate).resolve()
        try:
            resolved.relative_to(root)
        except ValueError as error:
            raise ServiceError("workspace_escape", "目标路径离开 Agent 工作目录") from error
        return resolved

    async def list(self, relative_path: str = ".") -> dict:
        target = await self.resolve(relative_path)
        if not target.exists():
            raise ServiceError("not_found", f"目录不存在：{relative_path}")
        if not target.is_dir():
            raise ServiceError("invalid_input", f"不是目录：{relative_path}")
        entries = []
        for item in sorted(target.iterdir(), key=lambda value: (not value.is_dir(), value.name.lower()))[:200]:
            stat = item.stat()
            entries.append({"name": item.name, "type": "directory" if item.is_dir() else "file", "size": stat.st_size, "modifiedAt": datetime.fromtimestamp(stat.st_mtime, UTC).isoformat()})
        return {"path": relative_path, "entries": entries, "truncated": len(list(target.iterdir())) > 200}

    async def read(self, relative_path: str, cursor: int = 0, max_chars: int = 4000) -> dict:
        target = await self._file(relative_path)
        if target.stat().st_size > 20 * 1024 * 1024:
            raise ServiceError("invalid_input", "单个文本读取文件不能超过 20 MB")
        if cursor < 0 or not 1 <= max_chars <= 20000:
            raise ServiceError("invalid_input", "读取游标或长度无效")
        text = target.read_text(encoding="utf-8", errors="replace")
        chunk = text[cursor:cursor + max_chars]
        next_cursor = cursor + len(chunk) if cursor + len(chunk) < len(text) else None
        return {
            "path": relative_path, "content": chunk, "start": cursor, "end": cursor + len(chunk),
            "nextCursor": next_cursor, "totalLength": len(text), "sha256": self.hash_file(target),
        }

    async def write(self, relative_path: str, content: str, expected_hash: str | None = None) -> dict:
        target = await self.resolve(relative_path)
        if len(content.encode("utf-8")) > 5 * 1024 * 1024:
            raise ServiceError("invalid_input", "单次文本写入不能超过 5 MB")
        if target.exists():
            if not target.is_file():
                raise ServiceError("invalid_input", "目标不是文件")
            actual = self.hash_file(target)
            if expected_hash and expected_hash != actual:
                raise ServiceError("version_conflict", "文件在读取后已改变", details={"actualHash": actual})
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(f".{target.name}.partial")
        partial.write_text(content, encoding="utf-8")
        partial.replace(target)
        return {"path": relative_path, "bytes": target.stat().st_size, "sha256": self.hash_file(target)}

    async def append(self, relative_path: str, content: str) -> dict:
        target = await self.resolve(relative_path)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("a", encoding="utf-8") as handle:
            handle.write(content)
        return {"path": relative_path, "bytes": target.stat().st_size, "sha256": self.hash_file(target)}

    async def write_bytes(self, relative_path: str, content: bytes) -> dict:
        if len(content) > 50 * 1024 * 1024:
            raise ServiceError("invalid_input", "单个二进制写入不能超过 50 MB")
        target = await self.resolve(relative_path)
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(f".{target.name}.partial")
        partial.write_bytes(content)
        partial.replace(target)
        return {"path": relative_path, "bytes": len(content), "sha256": self.hash_file(target)}

    async def move(self, source: str, destination: str) -> dict:
        source_path = await self.resolve(source)
        destination_path = await self.resolve(destination)
        if not source_path.exists():
            raise ServiceError("not_found", f"源路径不存在：{source}")
        if destination_path.exists():
            raise ServiceError("invalid_input", "目标路径已存在，未覆盖")
        destination_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(source_path), str(destination_path))
        return {"source": source, "destination": destination}

    async def delete(self, relative_path: str) -> dict:
        target = await self.resolve(relative_path)
        if target == await self.root():
            raise ServiceError("invalid_input", "不能删除整个工作目录")
        if not target.exists():
            raise ServiceError("not_found", f"路径不存在：{relative_path}")
        if target.is_dir():
            shutil.rmtree(target)
        else:
            target.unlink()
        return {"path": relative_path, "deleted": True}

    async def _file(self, relative_path: str) -> Path:
        target = await self.resolve(relative_path)
        if not target.exists() or not target.is_file():
            raise ServiceError("not_found", f"文件不存在：{relative_path}")
        return target

    @staticmethod
    def hash_file(path: Path) -> str:
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()
