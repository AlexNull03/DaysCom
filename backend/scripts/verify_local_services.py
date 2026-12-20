from __future__ import annotations

import asyncio
import os
import tempfile
from pathlib import Path

import pymupdf

from dayscom.credentials import MemoryCredentialStore
from dayscom.database import Database
from dayscom.local_keys import load_local_profile
from dayscom.ocr import OcrService
from dayscom.video import VideoService
from dayscom.workspace import WorkspaceService


async def main() -> None:
    root = Path(__file__).parents[2]
    for name in ("MinerU", "OXR"):
        profile = load_local_profile(name, root / "key")
        print(f"{name}: fields={profile['fields']}, customBaseUrl={bool(profile['baseUrl'])}, secretLoaded={bool(profile['secret'])}")
    os.environ["DAYS_COM_FFMPEG"] = str(root / "ffmpeg" / "bin" / "ffmpeg.exe")
    with tempfile.TemporaryDirectory(prefix="dayscom-verify-") as temporary:
        directory = Path(temporary)
        db = Database(directory / "verify.sqlite3")
        await db.connect()
        workspace = WorkspaceService(db, directory)
        await workspace.initialize()
        video = VideoService(db, directory, workspace)
        source = directory / "source.mp4"
        process = await asyncio.create_subprocess_exec(
            os.environ["DAYS_COM_FFMPEG"], "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=1",
            "-pix_fmt", "yuv420p", "-y", str(source), stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        )
        if await process.wait() != 0:
            raise RuntimeError("Bundled FFmpeg failed to create sample")
        record = await video.import_video(str(source))
        frame = await video.capture(record["id"], 100)
        clip = await video.clip(record["id"], 0, 500)
        print(f"FFmpeg: frame={bool((await workspace.resolve(frame['path'])).stat().st_size)}, clip={bool((await workspace.resolve(clip['path'])).stat().st_size)}")

        profile = load_local_profile("MinerU", root / "key")
        credentials = MemoryCredentialStore()
        credentials.set("service:mineru", profile["secret"])
        ocr = OcrService(db, credentials)
        if profile["baseUrl"]:
            await ocr.save_config(profile["baseUrl"], None)
        scan = directory / "scan.pdf"
        with pymupdf.open() as pdf:
            page = pdf.new_page(width=500, height=180)
            page.insert_text((40, 90), "DaysCom MinerU verification", fontsize=24)
            pixmap = page.get_pixmap()
            image_pdf = pymupdf.open()
            image_page = image_pdf.new_page(width=500, height=180)
            image_page.insert_image(image_page.rect, stream=pixmap.tobytes("png"))
            image_pdf.save(scan)
            image_pdf.close()
        try:
            result = await ocr.make_searchable(scan, directory / "searchable.pdf")
        except BaseException:
            await db.close()
            raise
        with pymupdf.open(result["path"]) as pdf:
            extracted = "".join(page.get_text() for page in pdf)
        print(f"MinerU: textBlocks={result['textBlocks']}, searchableText={bool(extracted.strip())}")
        await db.close()


if __name__ == "__main__":
    asyncio.run(main())
