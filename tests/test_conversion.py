import tempfile
import unittest
from pathlib import Path
from PIL import Image
from docx import Document
from pptx import Presentation
from pypdf import PdfReader
from dayscom.convert import convert


class ConversionTest(unittest.TestCase):
    def test_conversions(self):
        with tempfile.TemporaryDirectory() as work:
            root=Path(work)
            doc=Document()
            doc.add_paragraph('DOCX sample')
            doc.save(root/'test.docx')
            slides=Presentation()
            slide=slides.slides.add_slide(slides.slide_layouts[0])
            slide.shapes.title.text='PPTX sample'
            slides.save(root/'test.pptx')
            Image.new('RGB',(500,600),'red').save(root/'test.png')
            (root/'test.html').write_text('<script>secret</script><h1>Page title</h1>',encoding='utf8')
            (root/'test.md').write_text('## Short document',encoding='utf8')
            for source in list(root.iterdir()):
                with self.subTest(extension=source.suffix):
                    original=source.read_bytes()
                    output=source.with_suffix(source.suffix+'.pdf')
                    convert(source,output)
                    self.assertEqual(source.read_bytes(),original)
                    self.assertGreaterEqual(len(PdfReader(output).pages),1)
                    if source.suffix=='.html':
                        self.assertNotIn('secret',PdfReader(output).pages[0].extract_text())
