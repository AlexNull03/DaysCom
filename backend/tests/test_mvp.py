import csv
import json
import shutil
from pathlib import Path

import pymupdf
import pytest

from dayscom.exporting import ExportService
from dayscom.memory import MemoryService
from dayscom.ocr import OcrService


@pytest.mark.asyncio
async def test_memory_layers_and_recall(services):
    memory = MemoryService(services.db)
    await memory.save("用户偏好安静的工作环境", "global", "latest", 0.9)
    await memory.save("曾经一起讨论长期项目", "ses_other", "former1", 0.5)
    hits = await memory.search("安静 工作环境", "ses_current")
    assert len(hits) == 1
    assert hits[0]["layer"] == "latest"
    assert "安静" in hits[0]["summary"]


@pytest.mark.asyncio
@pytest.mark.parametrize("format", ["json", "txt", "markdown", "xlsx", "csv"])
async def test_session_export_formats(services, tmp_path, format):
    session = await services.sessions.create()
    turn = await services.sessions.begin_turn(session["id"], "导出这条消息")
    await services.sessions.finish_turn(session["id"], turn["runId"], turn["assistantMessageId"], "导出回复", "complete")
    messages = await services.sessions.messages(session["id"])
    target = tmp_path / f"export.{format if format != 'markdown' else 'md'}"
    result = await ExportService(services.sessions).export_session(session["id"], [message["id"] for message in messages], format, str(target))
    assert result["count"] == 2
    assert target.stat().st_size > 20
    if format == "json":
        assert len(json.loads(target.read_text(encoding="utf-8"))["messages"]) == 2
    elif format == "csv":
        with target.open(encoding="utf-8-sig") as handle:
            assert len(list(csv.DictReader(handle))) == 2


@pytest.mark.asyncio
async def test_ocr_overlay_creates_searchable_text(services, tmp_path):
    source = tmp_path / "scan.pdf"
    with pymupdf.open() as pdf:
        page = pdf.new_page(width=300, height=200)
        page.draw_rect(pymupdf.Rect(20, 20, 250, 70), fill=(0.8, 0.8, 0.8))
        pdf.save(source)
    output = tmp_path / "searchable.pdf"
    count = OcrService._overlay(source, output, [{"page": 0, "text": "扫描文字层", "bbox": [20, 20, 250, 70]}])
    assert count == 1
    with pymupdf.open(output) as pdf:
        assert "扫描文字层" in pdf[0].get_text()


@pytest.mark.asyncio
async def test_video_state_and_real_ffmpeg(services, tmp_path):
    if not shutil.which("ffmpeg"):
        pytest.skip("FFmpeg is not installed")
    source = tmp_path / "source.mp4"
    import asyncio
    process = await asyncio.create_subprocess_exec("ffmpeg", "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=1", "-pix_fmt", "yuv420p", "-y", str(source), stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
    assert await process.wait() == 0
    record = await services.video.import_video(str(source))
    await services.video.set_state(record["id"], 400, 1000, "paused", 0.8, 1)
    current = await services.video.current(record["id"])
    assert current["positionMs"] == 400
    frame = await services.video.capture(record["id"], 100)
    assert (await services.workspace.resolve(frame["path"])).stat().st_size > 100
    clip = await services.video.clip(record["id"], 0, 500)
    assert (await services.workspace.resolve(clip["path"])).stat().st_size > 100
