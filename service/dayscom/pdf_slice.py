"""Create a bounded PDF of just the requested pages, without actions or attachments."""
import sys
from pathlib import Path
from pypdf import PdfReader, PdfWriter


def slice_pages(source, destination, first, last):
    document = PdfReader(source)
    if document.is_encrypted:
        raise ValueError("Encrypted PDF")
    first, last = (1, len(document.pages)) if first == last == -1 else (first, last)
    if not 1 <= first <= last <= len(document.pages) or last - first >= 160:
        raise ValueError("Page range outside limit")
    output = PdfWriter()
    for page in document.pages[first-1:last]:
        output.add_page(page, excluded_keys=["/Annots", "/AA", "/OpenAction"])
    with Path(destination).open("xb") as stream:
        output.write(stream)


if __name__ == "__main__":
    source, destination, first, last = sys.argv[1:]
    slice_pages(source, destination, int(first), int(last))
