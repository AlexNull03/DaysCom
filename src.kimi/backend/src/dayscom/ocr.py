from __future__ import annotations

import asyncio
import json
import os
import time
import urllib.request
import zipfile
from pathlib import Path

import pymupdf
import requests

from .credentials import CredentialStore
from .database import Database
from .errors import ServiceError
from .ids import now_iso


class OcrService:
    def __init__(self, db: Database, credentials: CredentialStore):
        self.db = db
        self.credentials = credentials
        self.reference = "service:mineru"

    async def get_config(self) -> dict:
        row = await self.db.one("SELECT value FROM app_settings WHERE key = 'ocr.mineru'")
        values = json.loads(row["value"]) if row else {}
        return {"baseUrl": values.get("baseUrl", "https://mineru.net/api/v4"), "tokenSet": bool(self.credentials.get(self.reference))}

    async def save_config(self, base_url: str, token: str | None) -> dict:
        if not base_url.startswith(("https://", "http://")):
            raise ServiceError("invalid_input", "MinerU Base URL 必须是 HTTP/HTTPS 地址")
        if token and token != "********":
            self.credentials.set(self.reference, token)
        await self.db.db.execute(
            "INSERT INTO app_settings(key, value, updated_at) VALUES('ocr.mineru', ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            (json.dumps({"baseUrl": base_url.rstrip('/')}), now_iso()),
        )
        return await self.get_config()

    async def make_searchable(self, source: Path, output: Path) -> dict:
        config = await self.get_config()
        token = self.credentials.get(self.reference)
        if not token:
            raise ServiceError("not_configured", "请先在设置中配置 MinerU Token")
        base = config["baseUrl"]
        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        try:
            submission = await self._json("POST", f"{base}/file-urls/batch", headers, {
                "enable_formula": True, "enable_table": True, "language": "ch",
                "files": [{"name": source.name, "is_ocr": True, "data_id": source.stem}],
            })
            data = submission.get("data") or {}
            batch_id = data.get("batch_id")
            upload_url = (data.get("file_urls") or [None])[0]
            if not batch_id or not upload_url:
                raise ServiceError("ocr_failed", f"MinerU 未返回批次或上传地址：{submission}")
            await self._upload(upload_url, source)
            result = None
            for _ in range(120):
                await asyncio.sleep(2)
                result = await self._json("GET", f"{base}/extract-results/batch/{batch_id}", headers)
                items = (result.get("data") or {}).get("extract_result") or []
                if items and all(item.get("state") in {"done", "failed"} for item in items):
                    break
            item = (result.get("data") or {}).get("extract_result", [{}])[0]
            if item.get("state") != "done" or not item.get("full_zip_url"):
                raise ServiceError("ocr_failed", f"MinerU 解析未完成：{item.get('err_msg') or item.get('state')}")
            archive = await self._download(item["full_zip_url"])
            spans = self._read_archive(archive, output.parent)
            count = self._overlay(source, output, spans)
            if not count:
                raise ServiceError("ocr_failed", "MinerU 结果不含可写入 PDF 的文字坐标")
            return {"path": str(output), "textBlocks": count, "batchId": batch_id}
        except ServiceError:
            raise
        except Exception as error:
            raise ServiceError("ocr_failed", f"MinerU 调用失败：{type(error).__name__}: {error}", retryable=True) from error

    async def _json(self, method: str, url: str, headers: dict, payload: dict | None = None) -> dict:
        def call():
            request = urllib.request.Request(url, data=json.dumps(payload).encode() if payload is not None else None, headers=headers, method=method)
            with urllib.request.urlopen(request, timeout=40) as response:
                return json.loads(response.read().decode())
        return await asyncio.to_thread(call)

    async def _upload(self, url: str, source: Path) -> None:
        def call():
            response = requests.put(url, data=source.read_bytes(), timeout=90)
            response.raise_for_status()
        await asyncio.to_thread(call)

    async def _download(self, url: str) -> bytes:
        def call():
            with urllib.request.urlopen(url, timeout=90) as response:
                return response.read()
        return await asyncio.to_thread(call)

    @staticmethod
    def _read_archive(data: bytes, directory: Path) -> list[dict]:
        archive_path = directory / "mineru-result.zip"
        archive_path.write_bytes(data)
        with zipfile.ZipFile(archive_path) as archive:
            names = [name for name in archive.namelist() if name.endswith(("middle.json", "model.json", "content_list.json"))]
            for name in names:
                value = json.loads(archive.read(name).decode("utf-8"))
                spans = []
                def walk(node, page=0):
                    if isinstance(node, dict):
                        page = node.get("page_idx", node.get("page_no", page))
                        text_value = node.get("content") if isinstance(node.get("content"), str) else node.get("text")
                        if isinstance(text_value, str) and isinstance(node.get("bbox"), list) and len(node["bbox"]) == 4:
                            spans.append({"page": int(page), "text": text_value, "bbox": node["bbox"]})
                        for child in node.values():
                            walk(child, page)
                    elif isinstance(node, list):
                        for child in node:
                            walk(child, page)
                walk(value)
                if spans:
                    return spans
        return []

    @staticmethod
    def _overlay(source: Path, output: Path, spans: list[dict]) -> int:
        count = 0
        with pymupdf.open(source) as pdf:
            for span in spans:
                index = span["page"]
                if index >= len(pdf):
                    continue
                rect = pymupdf.Rect(span["bbox"])
                text = span["text"].strip()
                if not text or rect.is_empty:
                    continue
                fontsize = max(4, min(24, rect.height * 0.8))
                page = pdf[index]
                x = max(1, min(page.rect.width - 1, rect.x0))
                y = max(fontsize + 1, min(page.rect.height - 1, rect.y1))
                page.insert_text((x, y), text, fontname="china-s", fontsize=fontsize, render_mode=3)
                count += 1
            pdf.save(str(output))
        return count
