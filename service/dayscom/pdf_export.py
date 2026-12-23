"""Combine a user selected PDF and its normalized edit layer in an isolated process."""
import base64
import hashlib
from reportlab.lib.utils import ImageReader
import io
import json
import sys
from collections import defaultdict
from pathlib import Path

from pypdf import PdfReader, PdfWriter, Transformation
from reportlab.lib.colors import HexColor
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen.canvas import Canvas


def merge(data, edits, output):
    pages = defaultdict(list)
    for entry in edits:
        pages[entry["page"]].append(entry)
    pdf = PdfReader(io.BytesIO(data), strict=False)
    if pdf.is_encrypted or len(pdf.pages) > 2500:
        raise ValueError("unsupported PDF")
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    # Copy only pages and their visual resources. Do not carry document level actions or attachments.
    writer = PdfWriter()
    for number, source_page in enumerate(pdf.pages, 1):
        page = writer.add_page(source_page, excluded_keys=["/Annots", "/AA"])
        if number in pages:
            if page.rotation:
                page.transfer_rotation_to_content()
            crop = page.cropbox
            width, height = float(crop.width), float(crop.height)
            if not 1 <= width <= 14400 or not 1 <= height <= 14400:
                raise ValueError("invalid page size")
            raw = io.BytesIO()
            canvas = Canvas(raw, pagesize=(width, height), pageCompression=1)
            for entry in pages[number]:
                ink = HexColor(entry["color"])
                if entry["type"] == "ink":
                    canvas.setStrokeColor(ink)
                    canvas.setLineWidth(entry["width"])
                    canvas.setLineCap(1)
                    canvas.setLineJoin(1)
                    line = canvas.beginPath()
                    x, y = entry["points"][0]
                    line.moveTo(x * width, (1 - y) * height)
                    for x, y in entry["points"][1:]:
                        line.lineTo(x * width, (1 - y) * height)
                    canvas.drawPath(line)
                elif entry["type"] == "ocr":
                    for word in entry['words']:
                        size=max(1,word['h']*height*.88)
                        line=canvas.beginText(word['x']*width,(1-word['y']-word['h']*.9)*height)
                        line.setFont('STSong-Light',size)
                        line.setTextRenderMode(3)
                        natural=pdfmetrics.stringWidth(word['text'],'STSong-Light',size)
                        if natural>0:
                            line.setHorizScale(100*word['w']*width/natural)
                        line.textOut(word['text'])
                        canvas.drawText(line)
                    canvas.setFillColor(ink)
                elif entry["type"] == "image":
                    image = ImageReader(io.BytesIO(base64.b64decode(entry["src"].split(",", 1)[1], validate=True)))
                    canvas.drawImage(image, entry["x"] * width, (1-entry["y"]-entry["h"]) * height,
                                     width*entry["w"],height*entry["h"],mask="auto")
                elif entry["type"] == "text":
                    canvas.setFillColor(ink)
                    canvas.setFont("STSong-Light", entry["size"])
                    lines=entry["text"].splitlines()
                    if entry.get("w") and entry.get("h"):
                        maximum=entry["w"]*width
                        arranged=[]
                        for line in lines:
                            pending=""
                            for char in line:
                                if pending and pdfmetrics.stringWidth(pending+char,"STSong-Light",entry["size"])>maximum:
                                    arranged.append(pending);pending=""
                                pending+=char
                            arranged.append(pending)
                        lines=arranged[:max(1,int(entry["h"]*height/(entry["size"]*1.18)))]
                    for index, text in enumerate(lines):
                        y = (1 - entry["y"]) * height - index * entry["size"] * 1.18
                        canvas.drawString(entry["x"] * width, y, text)
            canvas.save()
            overlay = PdfReader(io.BytesIO(raw.getvalue())).pages[0]
            page.merge_transformed_page(overlay, Transformation().translate(float(crop.left), float(crop.bottom)))
    with output.open("xb") as stream:
        writer.write(stream)
    generated = PdfReader(output)
    if len(generated.pages) != len(pdf.pages):
        raise ValueError("output failed verification")


def main(file, digest, output):
    try:
        with Path(file).open("rb") as stream:
            data = stream.read(20 * 1024 * 1024 + 1)
        if hashlib.sha256(data).hexdigest() != digest:
            return 3
        body = sys.stdin.buffer.read(1_000_001)
        if len(body) > 1_000_000:
            return 2
        merge(data, json.loads(body), Path(output))
        return 0
    except Exception:
        return 2


if __name__ == "__main__":
    raise SystemExit(main(*sys.argv[1:]))
