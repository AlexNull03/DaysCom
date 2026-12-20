import shutil
from pathlib import Path

import pymupdf
import pytest

from dayscom.tool_registry import ToolContext


def make_pdf(path: Path) -> None:
    with pymupdf.open() as pdf:
        for number in range(1, 3):
            page = pdf.new_page()
            page.insert_text((72, 100), f"M3 Reader Sample page {number}", fontsize=16)
        pdf.save(str(path))


@pytest.mark.asyncio
async def test_pdf_import_state_read_and_capture(services, tmp_path):
    source = tmp_path / "sample.pdf"
    make_pdf(source)
    imported = await services.reader.import_document(str(source))
    assert imported["pageCount"] == 2
    assert imported["converter"] == "original"
    duplicate = await services.reader.import_document(str(source))
    assert duplicate["id"] == imported["id"]
    opened = await services.reader.open_document(imported["id"])
    instance_id = opened["instanceId"]
    await services.reader.set_state(instance_id, 2, 1.25, "continuous", [{"page": 1, "visibleRatio": 0.2}, {"page": 2, "visibleRatio": 0.8}])
    context = ToolContext("ses_test", "run_test")
    state = await services.registry.execute("reader_get_current_page", {"surfaceInstanceId": instance_id}, context)
    assert state["data"]["currentPage"] == 2
    assert state["data"]["zoom"] == 1.25
    assert state["data"]["viewMode"] == "continuous"
    assert len(state["data"]["visiblePages"]) == 2
    read = await services.registry.execute("reader_read", {"surfaceInstanceId": instance_id}, context)
    assert "page 2" in read["data"]["pages"][0]["content"]
    captured = await services.registry.execute("reader_capture_view", {"surfaceInstanceId": instance_id}, context)
    assert captured["ok"] is True
    image = await services.workspace.resolve(captured["data"]["path"])
    assert image.read_bytes().startswith(b"\x89PNG")
    payload = await services.reader.pdf_base64(imported["id"])
    assert payload["bytes"] > 500
    await services.reader.close(instance_id)
    closed = await services.registry.execute("reader_get_current_page", {"surfaceInstanceId": instance_id}, context)
    assert closed["error"]["code"] == "resource_closed"


@pytest.mark.asyncio
async def test_text_to_pdf_conversion(services, tmp_path):
    source = tmp_path / "notes.md"
    source.write_text("# M3 文本转换\n\n这是用于阅读的正文。", encoding="utf-8")
    imported = await services.reader.import_document(str(source))
    assert imported["pageCount"] >= 1
    assert imported["converter"] == "DaysCom text layout"
    assert Path(imported["sourcePath"]).exists()


@pytest.mark.asyncio
async def test_real_libreoffice_docx_conversion(services, tmp_path):
    executable = shutil.which("soffice") or ("C:/Program Files/LibreOffice/program/soffice.exe" if Path("C:/Program Files/LibreOffice/program/soffice.exe").exists() else None)
    if not executable:
        pytest.skip("LibreOffice is not installed")
    from docx import Document
    source = tmp_path / "office.docx"
    document = Document()
    document.add_heading("M3 Office Conversion", level=1)
    document.add_paragraph("LibreOffice 转换验收")
    document.save(str(source))
    imported = await services.reader.import_document(str(source))
    assert imported["converter"] == "LibreOffice headless"
    assert "LibreOffice" in imported["converterVersion"]
    opened = await services.reader.open_document(imported["id"])
    content = await services.reader.read(opened["instanceId"])
    assert "M3 Office Conversion" in content["pages"][0]["content"]


@pytest.mark.asyncio
async def test_annotations_undo_redo_and_combined_render(services, tmp_path):
    source = tmp_path / "annotated.pdf"
    make_pdf(source)
    imported = await services.reader.import_document(str(source))
    document_id = imported["id"]
    ink = {
        "id": "ann_ink", "documentId": document_id, "pageNumber": 1, "type": "ink",
        "data": {"points": [[40, 500], [80, 520], [120, 490]], "color": "#ff0000", "width": 3},
    }
    state = await services.annotations.apply(document_id, "upsert", ink, 0)
    assert state["version"] == 1 and state["canUndo"] is True
    text = {
        "id": "ann_text", "documentId": document_id, "pageNumber": 1, "type": "text",
        "data": {"x": 60, "y": 400, "width": 240, "height": 60, "text": "Batch note", "fontSize": 16},
    }
    state = await services.annotations.apply(document_id, "upsert", text, 1)
    assert len(state["annotations"]) == 2
    undone = await services.annotations.undo(document_id)
    assert [item["id"] for item in undone["annotations"]] == ["ann_ink"]
    redone = await services.annotations.redo(document_id)
    assert len(redone["annotations"]) == 2
    image = {
        "id": "ann_image", "documentId": document_id, "pageNumber": 1, "type": "image",
        "data": {
            "x": 300, "y": 300, "width": 80, "height": 80,
            "base64": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        },
    }
    state = await services.annotations.apply(document_id, "upsert", image, redone["version"])
    rendered = await services.reader.render_combined(document_id)
    assert Path(rendered["path"]).exists()
    assert rendered["pageCount"] == 2
    with pymupdf.open(rendered["path"]) as pdf:
        assert "Batch note" in pdf[0].get_text()
    opened = await services.reader.open_document(document_id)
    captured = await services.reader.capture_page(opened["instanceId"])
    assert captured["captures"] == "combined_pdf_page"
    undone = await services.annotations.undo(document_id)
    assert len(undone["annotations"]) == 2
    branched = await services.annotations.apply(document_id, "upsert", {**ink, "id": "ann_new"}, undone["version"])
    assert branched["canRedo"] is False
    with pytest.raises(Exception) as conflict:
        await services.annotations.apply(document_id, "upsert", ink, 0)
    assert getattr(conflict.value, "code", None) == "version_conflict"


@pytest.mark.asyncio
async def test_real_libreoffice_pptx_conversion(services, tmp_path):
    executable = shutil.which("soffice") or ("C:/Program Files/LibreOffice/program/soffice.exe" if Path("C:/Program Files/LibreOffice/program/soffice.exe").exists() else None)
    if not executable:
        pytest.skip("LibreOffice is not installed")
    from pptx import Presentation
    source = tmp_path / "slides.pptx"
    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[0])
    slide.shapes.title.text = "M3 PPT Conversion"
    presentation.save(str(source))
    imported = await services.reader.import_document(str(source))
    assert imported["pageCount"] == 1
    opened = await services.reader.open_document(imported["id"])
    content = await services.reader.read(opened["instanceId"])
    assert "M3 PPT Conversion" in content["pages"][0]["content"]
