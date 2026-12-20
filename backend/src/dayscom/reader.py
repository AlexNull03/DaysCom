from __future__ import annotations

import asyncio
import base64
import hashlib
import html
import os
import shutil
import tempfile
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path

import pymupdf

from .database import Database
from .annotations import AnnotationService
from .errors import ServiceError
from .ids import new_id, now_iso
from .models import CamelModel
from .ocr import OcrService
from .workspace import WorkspaceService


class ReaderDocument(CamelModel):
    id: str
    name: str
    origin_path: str
    source_path: str
    normalized_pdf_path: str
    original_hash: str
    source_format: str
    converter: str
    converter_version: str
    page_count: int
    current_page: int = 1
    zoom: float = 1.0
    view_mode: str = "single"
    ocr_status: str = "not_requested"
    created_at: str
    updated_at: str


@dataclass
class ReaderInstance:
    id: str
    document_id: str
    current_page: int
    zoom: float
    view_mode: str
    visible_pages: list[dict]


class _HtmlText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts: list[str] = []

    def handle_data(self, data: str) -> None:
        if data.strip():
            self.parts.append(data.strip())


class ReaderService:
    OFFICE_FORMATS = {".doc", ".docx", ".ppt", ".pptx", ".odt", ".odp", ".rtf"}
    TEXT_FORMATS = {".txt", ".md", ".markdown", ".html", ".htm"}
    IMAGE_FORMATS = {".png", ".jpg", ".jpeg", ".bmp", ".gif", ".tif", ".tiff", ".webp"}

    def __init__(self, db: Database, data_dir: Path, workspace: WorkspaceService, annotations: AnnotationService, ocr: OcrService):
        self.db = db
        self.root = data_dir / "reader"
        self.workspace = workspace
        self.annotations = annotations
        self.ocr = ocr
        self.instances: dict[str, ReaderInstance] = {}

    async def list(self) -> list[dict]:
        rows = await self.db.all("SELECT data FROM reader_documents ORDER BY updated_at DESC")
        return [ReaderDocument.model_validate_json(row["data"]).model_dump(by_alias=True) for row in rows]

    async def get(self, document_id: str) -> ReaderDocument:
        row = await self.db.one("SELECT data FROM reader_documents WHERE id = ?", (document_id,))
        if not row:
            raise ServiceError("not_found", "阅读文档不存在")
        return ReaderDocument.model_validate_json(row["data"])

    async def import_document(self, path: str) -> dict:
        source = Path(path).expanduser().resolve()
        if not source.exists() or not source.is_file():
            raise ServiceError("not_found", f"文件不存在：{source.name}")
        suffix = source.suffix.lower()
        if suffix not in {".pdf", *self.OFFICE_FORMATS, *self.TEXT_FORMATS, *self.IMAGE_FORMATS}:
            raise ServiceError("capability_unsupported", f"阅读界面暂不支持 {suffix or '无扩展名'} 文件")
        if source.stat().st_size > 200 * 1024 * 1024:
            raise ServiceError("invalid_input", "单个阅读文件不能超过 200 MB")
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        rows = await self.db.all("SELECT data FROM reader_documents WHERE original_hash = ?", (digest,))
        for row in rows:
            existing = ReaderDocument.model_validate_json(row["data"])
            if Path(existing.normalized_pdf_path).exists():
                return existing.model_dump(by_alias=True)

        document_id = new_id("doc")
        directory = self.root / document_id
        directory.mkdir(parents=True, exist_ok=True)
        copied_source = directory / f"source{suffix}"
        shutil.copy2(source, copied_source)
        normalized = directory / "normalized.pdf"
        converter = "original"
        version = "1"
        try:
            if suffix == ".pdf":
                shutil.copy2(copied_source, normalized)
            elif suffix in self.OFFICE_FORMATS:
                converter = "LibreOffice headless"
                version = await self._convert_office(copied_source, directory)
                produced = directory / f"{copied_source.stem}.pdf"
                if not produced.exists():
                    raise ServiceError("conversion_failed", "LibreOffice 返回成功但未生成 PDF")
                produced.replace(normalized)
            elif suffix in self.TEXT_FORMATS:
                converter = "DaysCom text layout"
                await asyncio.to_thread(self._convert_text, copied_source, normalized, suffix)
            else:
                converter = "PyMuPDF image conversion"
                version = pymupdf.VersionBind
                image = pymupdf.open(str(copied_source))
                normalized.write_bytes(image.convert_to_pdf())
                image.close()
            with pymupdf.open(str(normalized)) as pdf:
                if pdf.needs_pass:
                    raise ServiceError("conversion_failed", "加密 PDF 需要先由用户解除密码")
                page_count = len(pdf)
                if page_count < 1:
                    raise ServiceError("conversion_failed", "转换结果没有页面")
        except ServiceError:
            raise
        except Exception as error:
            raise ServiceError("conversion_failed", f"文档转 PDF 失败：{type(error).__name__}: {error}") from error
        now = now_iso()
        document = ReaderDocument(
            id=document_id, name=source.name, origin_path=str(source), source_path=str(copied_source),
            normalized_pdf_path=str(normalized), original_hash=digest, source_format=suffix[1:],
            converter=converter, converter_version=version, page_count=page_count,
            created_at=now, updated_at=now,
        )
        await self._put(document)
        return document.model_dump(by_alias=True)

    async def open_document(self, document_id: str) -> dict:
        document = await self.get(document_id)
        instance = ReaderInstance(new_id("rdr"), document_id, document.current_page, document.zoom, document.view_mode, [{"page": document.current_page, "visibleRatio": 1.0}])
        self.instances[instance.id] = instance
        return {"instanceId": instance.id, "document": document.model_dump(by_alias=True)}

    async def close(self, instance_id: str) -> None:
        self.instances.pop(instance_id, None)

    async def set_state(self, instance_id: str, current_page: int, zoom: float, view_mode: str | None = None, visible_pages: list[dict] | None = None) -> dict:
        instance = self._instance(instance_id)
        document = await self.get(instance.document_id)
        if not 1 <= current_page <= document.page_count:
            raise ServiceError("invalid_input", f"页码必须位于 1-{document.page_count}")
        if not 0.5 <= zoom <= 3:
            raise ServiceError("invalid_input", "缩放必须在 0.5 到 3 之间")
        instance.current_page = current_page
        instance.zoom = zoom
        if view_mode is not None:
            if view_mode not in {"single", "continuous"}:
                raise ServiceError("invalid_input", "阅读模式必须是 single 或 continuous")
            instance.view_mode = view_mode
        if visible_pages:
            instance.visible_pages = [
                {"page": item["page"], "visibleRatio": max(0.0, min(1.0, float(item["visibleRatio"])))}
                for item in visible_pages if 1 <= item.get("page", 0) <= document.page_count
            ]
        elif instance.view_mode == "single":
            instance.visible_pages = [{"page": current_page, "visibleRatio": 1.0}]
        document.current_page = current_page
        document.zoom = zoom
        document.view_mode = instance.view_mode
        document.updated_at = now_iso()
        await self._put(document)
        return document.model_dump(by_alias=True)

    async def pdf_base64(self, document_id: str) -> dict:
        document = await self.get(document_id)
        data = Path(document.normalized_pdf_path).read_bytes()
        return {"base64": base64.b64encode(data).decode("ascii"), "bytes": len(data)}

    async def current_page(self, instance_id: str) -> dict:
        instance = self._instance(instance_id)
        return {
            "documentId": instance.document_id, "currentPage": instance.current_page,
            "visiblePages": instance.visible_pages,
            "zoom": instance.zoom, "viewMode": instance.view_mode, "observedAt": now_iso(),
        }

    async def read(self, instance_id: str, page_range: str | None = None) -> dict:
        instance = self._instance(instance_id)
        document = await self.get(instance.document_id)
        with pymupdf.open(document.normalized_pdf_path) as pdf:
            pages = self._page_numbers(page_range, instance.current_page, len(pdf))
            return {
                "documentId": document.id, "pageCount": len(pdf),
                "pages": [{"page": number, "content": pdf[number - 1].get_text("text")} for number in pages],
            }

    async def capture_page(self, instance_id: str) -> dict:
        instance = self._instance(instance_id)
        rendered = await self.render_combined(instance.document_id)
        with pymupdf.open(rendered["path"]) as pdf:
            page = pdf[instance.current_page - 1]
            pixmap = page.get_pixmap(matrix=pymupdf.Matrix(1.5, 1.5), alpha=False)
            data = pixmap.tobytes("png")
        relative = f".dayscom/reader/{instance.document_id}/page-{instance.current_page}.png"
        await self.workspace.write_bytes(relative, data)
        return {
            "documentId": instance.document_id, "page": instance.current_page, "path": relative,
            "width": pixmap.width, "height": pixmap.height, "captures": "combined_pdf_page",
        }

    async def render_combined(self, document_id: str) -> dict:
        document = await self.get(document_id)
        state = await self.annotations.state(document_id)
        output = Path(document.normalized_pdf_path).with_name("combined.pdf")
        temporary = Path(document.normalized_pdf_path).with_name(".combined.partial.pdf")
        warnings = []
        with pymupdf.open(document.normalized_pdf_path) as pdf:
            for annotation in state["annotations"]:
                page_number = annotation["pageNumber"]
                if page_number > len(pdf):
                    warnings.append(f"批注 {annotation['id']} 页码超出文档")
                    continue
                page = pdf[page_number - 1]
                data = annotation["data"]
                try:
                    if annotation["type"] == "ink":
                        points = [pymupdf.Point(point[0], page.rect.height - point[1]) for point in data.get("points", [])]
                        if len(points) >= 2:
                            shape = page.new_shape()
                            shape.draw_polyline(points)
                            shape.finish(color=_color(data.get("color", "#4f46e5")), width=float(data.get("width", 2)), stroke_opacity=float(data.get("opacity", 1)))
                            shape.commit()
                    else:
                        rect = _annotation_rect(page, data)
                        if annotation["type"] == "text":
                            if data.get("background"):
                                page.draw_rect(rect, fill=_color(data["background"]), color=None, overlay=True)
                            result = page.insert_textbox(rect, str(data.get("text", "")), fontname="china-s", fontsize=float(data.get("fontSize", 16)), color=_color(data.get("color", "#111111")), rotate=int(data.get("rotation", 0)) % 360)
                            if result < 0:
                                warnings.append(f"文本批注 {annotation['id']} 可能未完全显示")
                        else:
                            encoded = str(data.get("base64", ""))
                            if not encoded:
                                warnings.append(f"图片批注 {annotation['id']} 缺少图像数据")
                                continue
                            page.insert_image(rect, stream=base64.b64decode(encoded), rotate=int(data.get("rotation", 0)))
                except Exception as error:
                    warnings.append(f"批注 {annotation['id']} 渲染失败：{error}")
            pdf.save(str(temporary))
        temporary.replace(output)
        return {"path": str(output), "pageCount": document.page_count, "version": state["version"], "warnings": warnings}

    async def make_searchable(self, document_id: str) -> dict:
        document = await self.get(document_id)
        source = Path(document.normalized_pdf_path)
        backup = source.with_name("pre-ocr.pdf")
        if not backup.exists():
            shutil.copy2(source, backup)
        output = source.with_name("searchable.pdf")
        result = await self.ocr.make_searchable(backup, output)
        document.normalized_pdf_path = str(output)
        document.ocr_status = "done"
        document.updated_at = now_iso()
        await self._put(document)
        return {**result, "document": document.model_dump(by_alias=True)}

    async def _convert_office(self, source: Path, directory: Path) -> str:
        executable = os.environ.get("DAYS_COM_LIBREOFFICE") or shutil.which("soffice")
        common = Path("C:/Program Files/LibreOffice/program/soffice.exe")
        if not executable and common.exists():
            executable = str(common)
        if not executable or not Path(executable).exists():
            raise ServiceError("conversion_failed", "未找到 LibreOffice，请安装或配置 DAYS_COM_LIBREOFFICE")
        profile = Path(tempfile.gettempdir()) / "dayscom-lo-profiles" / directory.name
        profile.parent.mkdir(parents=True, exist_ok=True)
        command = [
            executable, "--headless", f"-env:UserInstallation={profile.as_uri()}",
            "--convert-to", "pdf", "--outdir", str(directory), str(source),
        ]
        process = await asyncio.create_subprocess_exec(*command, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        try:
            stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=120)
        except TimeoutError as error:
            process.kill()
            await process.communicate()
            raise ServiceError("conversion_failed", "LibreOffice 转换超过 120 秒") from error
        output = (stdout + stderr).decode("utf-8", errors="replace")
        if process.returncode != 0:
            raise ServiceError("conversion_failed", f"LibreOffice 退出码 {process.returncode}：{output[-1500:]}")
        version_process = await asyncio.create_subprocess_exec(
            executable, "--headless", f"-env:UserInstallation={profile.as_uri()}", "--version",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        try:
            version_output, _ = await asyncio.wait_for(version_process.communicate(), timeout=10)
        except TimeoutError:
            version_process.kill()
            await version_process.communicate()
            return "unknown"
        return version_output.decode("utf-8", errors="replace").strip() or "unknown"

    @staticmethod
    def _convert_text(source: Path, target: Path, suffix: str) -> None:
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.cidfonts import UnicodeCIDFont
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer
        text = source.read_text(encoding="utf-8", errors="replace")
        if suffix in {".html", ".htm"}:
            parser = _HtmlText()
            parser.feed(text)
            text = "\n".join(parser.parts)
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
        style = getSampleStyleSheet()["BodyText"].clone("ReaderText")
        style.fontName = "STSong-Light"
        style.fontSize = 11
        style.leading = 20
        story = []
        for line in text.splitlines():
            story.append(Paragraph(html.escape(line) or "&nbsp;", style))
            story.append(Spacer(1, 6))
        SimpleDocTemplate(str(target), title=source.name).build(story)

    async def _put(self, document: ReaderDocument) -> None:
        await self.db.db.execute(
            "INSERT INTO reader_documents(id, data, original_hash, updated_at) VALUES(?, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET data = excluded.data, original_hash = excluded.original_hash, updated_at = excluded.updated_at",
            (document.id, document.model_dump_json(), document.original_hash, document.updated_at),
        )

    def _instance(self, instance_id: str) -> ReaderInstance:
        instance = self.instances.get(instance_id)
        if not instance:
            raise ServiceError("resource_closed", "阅读实例不存在或已关闭")
        return instance

    @staticmethod
    def _page_numbers(page_range: str | None, current: int, total: int) -> list[int]:
        if not page_range:
            return [current]
        try:
            parts = page_range.split("-", 1)
            start = int(parts[0])
            end = int(parts[-1])
        except ValueError as error:
            raise ServiceError("invalid_input", "页码范围格式应为 1-5") from error
        if start < 1 or end < start or end > total or end - start >= 20:
            raise ServiceError("invalid_input", f"页码范围必须位于 1-{total}，且单次最多 20 页")
        return list(range(start, end + 1))


def _color(value: str) -> tuple[float, float, float]:
    text = value.lstrip("#")
    if len(text) == 3:
        text = "".join(character * 2 for character in text)
    try:
        return tuple(int(text[index:index + 2], 16) / 255 for index in (0, 2, 4))
    except (ValueError, IndexError):
        return (0.1, 0.1, 0.1)


def _annotation_rect(page, data: dict) -> pymupdf.Rect:
    x = float(data.get("x", 50))
    y = float(data.get("y", 50))
    width = max(1.0, float(data.get("width", 200)))
    height = max(1.0, float(data.get("height", 100)))
    return pymupdf.Rect(x, page.rect.height - y - height, x + width, page.rect.height - y)
