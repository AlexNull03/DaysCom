from __future__ import annotations

import asyncio
import hashlib
import os
import shutil
from pathlib import Path

from .database import Database
from .errors import ServiceError
from .ids import new_id, now_iso
from .models import CamelModel
from .workspace import WorkspaceService


class VideoRecord(CamelModel):
    id: str
    name: str
    source_path: str
    original_hash: str
    duration_ms: int = 0
    position_ms: int = 0
    playback_state: str = "paused"
    volume: float = 1
    playback_rate: float = 1
    created_at: str
    updated_at: str


class VideoService:
    def __init__(self, db: Database, data_dir: Path, workspace: WorkspaceService):
        self.db = db
        self.root = data_dir / "videos"
        self.workspace = workspace

    async def list(self) -> list[dict]:
        rows = await self.db.all("SELECT data FROM video_instances ORDER BY updated_at DESC")
        return [VideoRecord.model_validate_json(row["data"]).model_dump(by_alias=True) for row in rows]

    async def get(self, video_id: str) -> VideoRecord:
        row = await self.db.one("SELECT data FROM video_instances WHERE id = ?", (video_id,))
        if not row:
            raise ServiceError("resource_closed", "视频不存在或已关闭")
        return VideoRecord.model_validate_json(row["data"])

    async def import_video(self, path: str) -> dict:
        source = Path(path).expanduser().resolve()
        if not source.is_file():
            raise ServiceError("not_found", "视频文件不存在")
        if source.stat().st_size > 20 * 1024**3:
            raise ServiceError("invalid_input", "视频文件不能超过 20 GB")
        digest = hashlib.sha256()
        with source.open("rb") as handle:
            for chunk in iter(lambda: handle.read(4 * 1024 * 1024), b""):
                digest.update(chunk)
        rows = await self.db.all("SELECT data FROM video_instances WHERE original_hash = ?", (digest.hexdigest(),))
        if rows:
            return VideoRecord.model_validate_json(rows[0]["data"]).model_dump(by_alias=True)
        video_id = new_id("vid")
        directory = self.root / video_id
        directory.mkdir(parents=True, exist_ok=True)
        target = directory / f"source{source.suffix.lower()}"
        await asyncio.to_thread(shutil.copy2, source, target)
        now = now_iso()
        record = VideoRecord(id=video_id, name=source.name, source_path=str(target), original_hash=digest.hexdigest(), created_at=now, updated_at=now)
        await self._put(record)
        return record.model_dump(by_alias=True)

    async def set_state(self, video_id: str, position_ms: int, duration_ms: int, playback_state: str, volume: float, playback_rate: float) -> dict:
        record = await self.get(video_id)
        record.position_ms = max(0, int(position_ms))
        record.duration_ms = max(0, int(duration_ms))
        record.playback_state = playback_state
        record.volume = max(0, min(1, volume))
        record.playback_rate = max(0.25, min(4, playback_rate))
        record.updated_at = now_iso()
        await self._put(record)
        return record.model_dump(by_alias=True)

    async def current(self, video_id: str) -> dict:
        record = await self.get(video_id)
        return {"videoId": video_id, "positionMs": record.position_ms, "durationMs": record.duration_ms, "playbackState": record.playback_state, "observedAt": record.updated_at}

    async def capture(self, video_id: str, position_ms: int) -> dict:
        record = await self.get(video_id)
        output = f".dayscom/videos/{video_id}/frame-{position_ms}.jpg"
        target = await self.workspace.resolve(output)
        target.parent.mkdir(parents=True, exist_ok=True)
        await self._ffmpeg(["-ss", f"{position_ms / 1000:.3f}", "-i", record.source_path, "-frames:v", "1", "-q:v", "2", "-y", str(target)])
        return {"path": output, "positionMs": position_ms, "videoId": video_id}

    async def clip(self, video_id: str, start_ms: int, end_ms: int) -> dict:
        if start_ms < 0 or end_ms <= start_ms:
            raise ServiceError("invalid_time_range", "视频裁剪结束时间必须晚于开始时间")
        record = await self.get(video_id)
        output = f".dayscom/videos/{video_id}/clip-{start_ms}-{end_ms}.mp4"
        target = await self.workspace.resolve(output)
        target.parent.mkdir(parents=True, exist_ok=True)
        await self._ffmpeg(["-ss", f"{start_ms / 1000:.3f}", "-i", record.source_path, "-t", f"{(end_ms-start_ms)/1000:.3f}", "-c:v", "libx264", "-c:a", "aac", "-y", str(target)])
        return {"path": output, "startMs": start_ms, "endMs": end_ms, "videoId": video_id}

    async def _ffmpeg(self, arguments: list[str]) -> None:
        executable = os.environ.get("DAYS_COM_FFMPEG") or shutil.which("ffmpeg") or "ffmpeg"
        try:
            process = await asyncio.create_subprocess_exec(executable, *arguments, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        except FileNotFoundError as error:
            raise ServiceError("capability_unsupported", "未找到 FFmpeg") from error
        try:
            _, stderr = await asyncio.wait_for(process.communicate(), timeout=180)
        except (TimeoutError, FileNotFoundError) as error:
            if process.returncode is None:
                process.kill()
            raise ServiceError("capability_unsupported", "FFmpeg 不可用或处理超时") from error
        if process.returncode != 0:
            raise ServiceError("conversion_failed", f"FFmpeg 处理失败：{stderr.decode(errors='replace')[-1200:]}")

    async def _put(self, record: VideoRecord) -> None:
        await self.db.db.execute(
            "INSERT INTO video_instances(id, data, original_hash, updated_at) VALUES(?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at",
            (record.id, record.model_dump_json(), record.original_hash, record.updated_at),
        )
