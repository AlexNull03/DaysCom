"""Local, bounded conversions to a derived PDF file."""
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
from html.parser import HTMLParser
from pathlib import Path

from PIL import Image, ImageOps
from pypdf import PdfReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen.canvas import Canvas


class PlainHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ('script','style','head'):
            self.skip += 1
        elif tag in ('div','br','h1','h2','h3','li','p','section'):
            self.parts.append('\n')

    def handle_endtag(self,tag):
        if tag in ('script','style','head'):
            self.skip = max(0,self.skip-1)

    def handle_data(self,text):
        if not self.skip:
            self.parts.append(text)


def convert(source, target):
    suffix=source.suffix.lower()
    if source.stat().st_size > 20*1024*1024:
        raise ValueError('source too large')
    if suffix in ('.doc','.docx','.ppt','.pptx'):
        binary=shutil.which('soffice') or shutil.which('soffice.exe')
        if not binary:
            raise FileNotFoundError()
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root)
            shutil.copyfile(source,folder/('source'+suffix))
            subprocess.run([binary,'-env:UserInstallation='+(folder/'profile').as_uri(),'--headless','--norestore','--nodefault',
                            '--convert-to','pdf','--outdir',str(folder),str(folder/('source'+suffix))],check=True,
                           timeout=40,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                           creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            result=folder/'source.pdf'
            if not result.exists():
                raise ValueError('unsupported office file')
            shutil.copyfile(result,target)
    elif suffix in ('.png','.jpg','.jpeg','.webp','.tif','.tiff','.bmp'):
        with Image.open(source) as image:
            if image.width*image.height>32000000:
                raise ValueError('image too large')
            page=ImageOps.exif_transpose(image).convert('RGBA')
            page.thumbnail((2800,3200))
            rgb=Image.new('RGB',page.size,'white')
            rgb.paste(page,mask=page.getchannel('A'))
            rgb.save(target,format='PDF',resolution=144)
    elif suffix in ('.txt','.md','.markdown','.html','.htm'):
        if source.stat().st_size>2*1024*1024:
            raise ValueError('text too large')
        text=source.read_text(encoding='utf-8-sig')
        if suffix in ('.html','.htm'):
            parser=PlainHTML()
            parser.feed(text)
            text=''.join(parser.parts)
        if not text.strip():
            raise ValueError('empty text')
        pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
        pdf=Canvas(str(target),pagesize=(595,842),invariant=True)
        line=0
        for paragraph in text.splitlines():
            for fragment in textwrap.wrap(paragraph,width=41,drop_whitespace=False) or ['']:
                if line and line%39==0:
                    pdf.showPage()
                if line%39==0:
                    pdf.setFont('STSong-Light',12)
                if line>=39000:
                    raise ValueError('too many lines')
                pdf.drawString(46,785-(line%39)*19,fragment)
                line+=1
        pdf.save()
    else:
        raise ValueError('unsupported format')
    if not target.is_file() or not 0<target.stat().st_size<=20*1024*1024 or not 0<len(PdfReader(target).pages)<=2500:
        raise ValueError('invalid output')


if __name__=='__main__':
    try:
        convert(Path(sys.argv[1]),Path(sys.argv[2]))
    except FileNotFoundError:
        raise SystemExit(4)
    except UnicodeError:
        raise SystemExit(5)
    except Exception:
        raise SystemExit(2)
