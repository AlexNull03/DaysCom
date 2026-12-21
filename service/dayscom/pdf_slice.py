"""Create a bounded PDF of just the requested pages, without actions or attachments."""
import sys
from pathlib import Path
from pypdf import PdfReader, PdfWriter


def slice_pages(source, destination, first, last, selected=None):
    document = PdfReader(source)
    if document.is_encrypted:
        raise ValueError("Encrypted PDF")
    first, last = (1, len(document.pages)) if first == last == -1 else (first, last)
    pages=list(range(first,last+1)) if selected is None and 1<=first<=last<=len(document.pages) and last-first<160 else selected
    if not pages or len(pages)>160 or any(type(p) is not int or not 1<=p<=len(document.pages) for p in pages):
        raise ValueError("Page range outside limit")
    output = PdfWriter()
    for number in pages:
        page=document.pages[number-1]
        output.add_page(page, excluded_keys=["/Annots", "/AA", "/OpenAction"])
    with Path(destination).open("xb") as stream:
        output.write(stream)


if __name__ == "__main__":
    source, destination, first, last, *extra = sys.argv[1:]
    slice_pages(source, destination, int(first), int(last), [int(p) for p in extra[0].split(",")] if extra else None)
