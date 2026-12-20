from __future__ import annotations

import html
import json
from pathlib import Path

from .errors import ServiceError
from .workspace import WorkspaceService


class DocumentService:
    def __init__(self, workspace: WorkspaceService):
        self.workspace = workspace

    async def read(self, relative_path: str, page_range: str | None = None) -> dict:
        path = await self.workspace._file(relative_path)
        suffix = path.suffix.lower()
        if suffix in {".txt", ".md", ".json", ".csv", ".py", ".html"}:
            result = await self.workspace.read(relative_path, max_chars=20000)
            return {"format": suffix[1:], "content": result["content"], "nextCursor": result["nextCursor"], "sha256": result["sha256"]}
        if suffix == ".docx":
            from docx import Document
            document = Document(str(path))
            parts = [paragraph.text for paragraph in document.paragraphs if paragraph.text]
            for table in document.tables:
                for row in table.rows:
                    parts.append("\t".join(cell.text for cell in row.cells))
            return {"format": "docx", "content": "\n".join(parts), "paragraphCount": len(document.paragraphs)}
        if suffix == ".pptx":
            from pptx import Presentation
            presentation = Presentation(str(path))
            slides = []
            for index, slide in enumerate(presentation.slides, 1):
                text = "\n".join(shape.text for shape in slide.shapes if hasattr(shape, "text_frame") and shape.text)
                slides.append({"slide": index, "content": text})
            return {"format": "pptx", "slides": slides, "slideCount": len(slides)}
        if suffix == ".pdf":
            from pypdf import PdfReader
            reader = PdfReader(str(path))
            selected = self._pages(page_range, len(reader.pages))
            return {
                "format": "pdf", "pageCount": len(reader.pages),
                "pages": [{"page": number + 1, "content": reader.pages[number].extract_text() or ""} for number in selected],
            }
        if suffix == ".doc":
            raise ServiceError("capability_unsupported", "旧版 DOC 将在 M3 通过 LibreOffice 转换后读取")
        raise ServiceError("capability_unsupported", f"暂不支持读取 {suffix or '无扩展名'} 格式")

    async def write(self, relative_path: str, content: str) -> dict:
        path = await self.workspace.resolve(relative_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        suffix = path.suffix.lower()
        if suffix in {".txt", ".md", ".json", ".csv", ".html"}:
            if suffix == ".json":
                try:
                    content = json.dumps(json.loads(content), ensure_ascii=False, indent=2)
                except json.JSONDecodeError as error:
                    raise ServiceError("invalid_input", f"JSON 正文无效：{error}") from error
            return await self.workspace.write(relative_path, content)
        if suffix == ".docx":
            from docx import Document
            document = Document()
            for line in content.splitlines():
                if line.startswith("# "):
                    document.add_heading(line[2:], level=1)
                elif line.startswith("## "):
                    document.add_heading(line[3:], level=2)
                elif line:
                    document.add_paragraph(line)
            document.save(str(path))
        elif suffix == ".pptx":
            from pptx import Presentation
            presentation = Presentation()
            sections = content.split("\n---\n")
            for section in sections:
                slide = presentation.slides.add_slide(presentation.slide_layouts[1])
                lines = section.splitlines()
                slide.shapes.title.text = lines[0] if lines else "新幻灯片"
                slide.placeholders[1].text = "\n".join(lines[1:])
            presentation.save(str(path))
        elif suffix == ".pdf":
            from reportlab.lib.styles import getSampleStyleSheet
            from reportlab.pdfbase import pdfmetrics
            from reportlab.pdfbase.cidfonts import UnicodeCIDFont
            from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer
            pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
            styles = getSampleStyleSheet()
            style = styles["BodyText"].clone("ChineseBody")
            style.fontName = "STSong-Light"
            style.leading = 18
            story = []
            for line in content.splitlines():
                story.append(Paragraph(html.escape(line) or "&nbsp;", style))
                story.append(Spacer(1, 7))
            SimpleDocTemplate(str(path)).build(story)
        else:
            raise ServiceError("capability_unsupported", f"暂不支持写入 {suffix or '无扩展名'} 格式")
        return {"path": relative_path, "bytes": path.stat().st_size, "sha256": self.workspace.hash_file(path), "format": suffix[1:]}

    @staticmethod
    def _pages(page_range: str | None, total: int) -> list[int]:
        if not page_range:
            return list(range(min(total, 20)))
        try:
            start_text, end_text = (page_range.split("-", 1) + [page_range])[:2]
            start, end = int(start_text), int(end_text)
        except ValueError as error:
            raise ServiceError("invalid_input", "页码范围格式应为 1-5") from error
        if start < 1 or end < start or end > total:
            raise ServiceError("invalid_input", f"页码范围必须位于 1-{total}")
        if end - start >= 50:
            raise ServiceError("invalid_input", "单次最多读取 50 页")
        return list(range(start - 1, end))
