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
    await services.reader.set_state(instance_id, 2, 1.25)
    context = ToolContext("ses_test", "run_test")
    state = await services.registry.execute("reader_get_current_page", {"surfaceInstanceId": instance_id}, context)
    assert state["data"]["currentPage"] == 2
    assert state["data"]["zoom"] == 1.25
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
