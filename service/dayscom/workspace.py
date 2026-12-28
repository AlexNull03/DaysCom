import hashlib
import os
import re
import stat
import tempfile
from pathlib import Path

from .errors import Failure

MAX_READ_BYTES = 32 * 1024 * 1024
MAX_TEXT = 4_000_000
READ_CHARS = 64000
LIST_ITEMS = 256
TEXT = {".txt", ".md", ".csv", ".json", ".xml", ".html", ".css", ".py", ".js", ".ts", ".sh", ".ps1", ".bat", ".cmd"}
RICH = {".docx", ".pptx", ".pdf"}
PRIVATE = {".git", "key", "keys", "dev_prompts", "src.kimi", "user-data", "profiles-v1", "node_modules",
           "credentials.json", "secrets.json", ".ssh", ".aws", ".codex"}
CERTIFICATES = {".pem", ".key", ".pfx", ".p12", ".cer", ".crt", ".jks", ".sqlite", ".sqlite3", ".db"}
DEVICE = re.compile(r"^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)", re.I)


def denied():
    return Failure("PATH_OUTSIDE_SCOPE", "仅可访问选定目录中的常规文件。")


def private(name):
    return name.casefold() in PRIVATE or name.startswith(".") or Path(name).suffix.lower() in CERTIFICATES


def entry(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    reparse = getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    if reparse or stat.S_ISLNK(info.st_mode):
        raise denied()
    if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
        raise denied()
    if stat.S_ISREG(info.st_mode) and info.st_nlink > 1:
        raise denied()
    return info


def workspace_root(raw, app_home):
    path = Path(raw)
    if not path.is_absolute() or path.anchor == str(path) or str(path).startswith("\\\\"):
        raise denied()
    if any(private(name) or name in ('.', '..') for name in path.parts[1:]):
        raise denied()
    for node in (*reversed(path.parents), path):
        if entry(node) is None:
            raise denied()
    if (not path.is_dir() or Path.home().is_relative_to(path) or
            path.is_relative_to(app_home) or app_home.is_relative_to(path)):
        raise denied()
    return path


def target(root, relative):
    if not isinstance(relative, str) or len(relative) > 240:
        raise denied()
    if relative in ("", "."):
        return root
    segments = relative.replace("\\", "/").split("/")
    current = root
    for name in segments:
        if (not name or name in (".", "..") or name.endswith((" ", ".")) or DEVICE.match(name)
                or private(name) or re.search(r'[:*?"<>|\x00-\x1f]', name)):
            raise denied()
        current /= name
        entry(current)
    return current


def revision(path):
    info = entry(path)
    if not info:
        return None
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def preview(root, operation, args):
    relative = args.get("path", ".")
    subject = target(root, relative)
    paths = [subject]
    if subject == root and operation != "list":
        raise denied()
    if operation == "move":
        destination = target(root, args.get("destination"))
        if destination in (root, subject) or destination.is_relative_to(subject):
            raise denied()
        paths.append(destination)
    return {"paths": paths, "versions": tuple(revision(p) for p in paths), "root_version": revision(root)[:2]}


def _read_rich(path, suffix):
    if suffix == ".docx":
        from docx import Document
        doc = Document(path)
        return "\n".join(p.text for p in doc.paragraphs) + "\n" + "\n".join(
            "\t".join(cell.text for cell in row.cells) for table in doc.tables for row in table.rows
        )
    if suffix == ".pptx":
        from pptx import Presentation
        slides = Presentation(path).slides
        return "\n\n".join(
            f"第 {index} 页\n" + "\n".join(shape.text for shape in slide.shapes if shape.has_text_frame)
            for index, slide in enumerate(slides, 1)
        )
    from pypdf import PdfReader
    pdf = PdfReader(path)
    if pdf.is_encrypted:
        raise Failure("FILE_ENCRYPTED", "暂无法阅读加密 PDF。")
    return "\n\n".join(f"第 {index} 页\n{page.extract_text() or ''}" for index, page in enumerate(pdf.pages, 1))


def _check_container(path, suffix):
    if suffix not in (".docx", ".pptx"):
        return
    from zipfile import ZipFile
    with ZipFile(path) as archive:
        infos = archive.infolist()
        if len(infos) > 2000 or sum(item.file_size for item in infos) > 32 * 1024 * 1024:
            raise Failure("RESOURCE_LIMIT", "Office 文件展开后超出读取上限。")


def _read(path, suffix, cursor):
    if not path.is_file():
        raise FileNotFoundError()
    if path.stat().st_size > MAX_READ_BYTES:
        raise Failure("RESOURCE_LIMIT", "当前单文件读取上限为 32 MiB。")
    if suffix in RICH:
        _check_container(path, suffix)
        body = _read_rich(path, suffix)[cursor:cursor+READ_CHARS+1]
        note = "仅提取正文，图片、版式和扫描页需要阅读模块。"
    elif suffix in TEXT:
        with path.open("r", encoding="utf-8-sig") as stream:
            if cursor:
                stream.read(min(cursor,MAX_READ_BYTES))
            body = stream.read(READ_CHARS+1)
        note = None
    else:
        raise Failure("FORMAT_UNSUPPORTED", "此处支持 UTF-8 文本、DOCX、PPTX、PDF。")
    more=len(body)>READ_CHARS
    return {"text":body[:READ_CHARS],"truncated":more,"next_cursor":cursor+READ_CHARS if more else None,"note":note}


def _generate(path, suffix, text):
    if suffix in TEXT:
        path.write_text(text, encoding="utf-8")
    elif suffix == ".docx":
        from docx import Document
        doc = Document()
        for line in text.splitlines():
            doc.add_paragraph(line)
        doc.save(path)
    elif suffix == ".pptx":
        from pptx import Presentation
        slides = Presentation()
        if text.count("\f")>=10000:
            raise Failure("RESOURCE_LIMIT","单份幻灯片超过 10000 页，请分成多个文件。")
        for block in text.split("\f"):
            slide = slides.slides.add_slide(slides.slide_layouts[1])
            title, _, body = block.partition("\n")
            slide.shapes.title.text = title or " "
            slide.placeholders[1].text = body
        slides.save(path)
    elif suffix == ".pdf":
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.cidfonts import UnicodeCIDFont
        from reportlab.pdfgen.canvas import Canvas
        import textwrap
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
        pdf = Canvas(str(path), pageCompression=1)
        for index, line in enumerate(textwrap.wrap(text, 44, replace_whitespace=False, drop_whitespace=False)):
            if index % 38 == 0:
                if index:
                    pdf.showPage()
                pdf.setFont("STSong-Light", 11)
            pdf.drawString(45, 795 - (index % 38) * 19, line.replace("\n", " "))
        pdf.save()
    else:
        raise Failure("FORMAT_UNSUPPORTED", "支持写入 UTF-8 文本、DOCX、PPTX、PDF。")


def execute(root, operation, args, expected):
    current = preview(root, operation, args)
    if current != expected:
        raise Failure("STALE_TARGET", "目标在确认期间变化，请重新检查。")
    path = current["paths"][0]
    suffix = path.suffix.lower()
    cursor=args.get("cursor",0)
    if type(cursor) is not int or cursor<0:
        raise Failure("INVALID_ARGUMENT","cursor 使用上次返回的非负 next_cursor，首次填 0。")
    if operation == "list":
        if not path.is_dir():
            raise FileNotFoundError()
        entries = []
        skipped = 0
        with os.scandir(path) as rows:
            for item in rows:
                if private(item.name):
                    continue
                try:
                    info = entry(Path(item.path))
                except Failure:
                    continue
                if info:
                    if skipped<cursor:
                        skipped+=1
                        continue
                    entries.append({"name": item.name, "directory": stat.S_ISDIR(info.st_mode), "size": info.st_size})
                if len(entries)>LIST_ITEMS:
                    break
        more=len(entries)>LIST_ITEMS
        page=sorted(entries[:LIST_ITEMS],key=lambda item: (not item["directory"],item["name"].casefold()))
        return {"entries":page,"truncated":more,"next_cursor":cursor+LIST_ITEMS if more else None}
    if operation == "read":
        return _read(path,suffix,cursor)
    if operation == "mkdir":
        path.mkdir()
    elif operation == "write":
        text = args.get("text")
        if not isinstance(text, str) or len(text) > MAX_TEXT:
            raise Failure("INVALID_ARGUMENT", "一次可写入最多 400 万字符。")
        if path.exists() and (suffix in RICH or not args.get("overwrite")):
            raise Failure("TARGET_EXISTS", "目标已存在。富文本文档请写到新文件，以保护原件。")
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".dayscom-", delete=False) as stream:
            temp = Path(stream.name)
        try:
            _generate(temp, suffix, text)
            if preview(root, operation, args) != expected:
                raise Failure("STALE_TARGET", "目标已变更，未写入。")
            if path.exists():
                os.replace(temp, path)
            else:
                os.link(temp, path)
        finally:
            temp.unlink(missing_ok=True)
    elif operation == "move":
        dest = current["paths"][1]
        if dest.exists():
            raise Failure("TARGET_EXISTS", "目标已存在，请指定新位置。")
        if path.is_file():
            os.link(path, dest)
            try:
                path.unlink()
            except OSError:
                dest.unlink()
                raise
        else:
            raise Failure("FORMAT_UNSUPPORTED", "移动操作仅支持文件。")
    elif operation == "delete":
        if path.is_dir():
            path.rmdir()
        else:
            path.unlink()
    else:
        raise Failure("INVALID_ARGUMENT", "未知文件操作。")
    return {"path": args.get("destination") if operation == "move" else args["path"]}


def checked_execute(root, operation, args, expected):
    try:
        return execute(root, operation, args, expected)
    except Failure:
        raise
    except FileNotFoundError:
        raise Failure("NOT_FOUND", "找不到该文件或父目录。") from None
    except FileExistsError:
        raise Failure("TARGET_EXISTS", "目标已存在。") from None
    except UnicodeError:
        raise Failure("FILE_ENCODING", "该文本无法以 UTF-8 读取。") from None
    except OSError:
        raise Failure("FILE_IO", "无法访问目标，请检查文件是否已打开或目录是否为空。") from None
    except Exception:
        raise Failure("FORMAT_ERROR", "文件内容或格式无法处理。") from None
