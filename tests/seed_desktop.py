import sys
from pathlib import Path

import keyring

from dayscom.providers import VAULT, vault_delete, vault_write
from dayscom.storage import Storage


home = Path(sys.argv[2]).resolve() / "profiles-v1"
storage = Storage(home)
if sys.argv[1] == "create":
    profile = storage.create_profile("桌面验收")
    storage.activate(profile)
    with storage.db as db:
        key = vault_write(profile, "loopback", "dayscom-test-fixture")
        # Simulate a credential saved by an older build before normalization.
        keyring.set_password(VAULT, key, "  dayscom-test-fixture\n")
        db.execute("INSERT INTO provider VALUES(?,?,?,?,?,?,?)",
                   ("loopback", "本机测试服务", "chat_completions", sys.argv[3], "本机", key, 0))
        db.execute("INSERT INTO model(id,provider_id,remote_id,source) VALUES(?,?,?,?)",
                   ("fixture-model", "loopback", "dayscom-test-model", "手工"))
    storage.pref("model", "fixture-model")
    storage.pref("workspace", sys.argv[4])
    from PIL import Image, ImageDraw, ImageFont
    image=Image.new('RGB',(900,450),'white')
    ImageDraw.Draw(image).text((40,55),'DaysCom 2026',fill='black',font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',64))
    image.save(home.parent/'scan.png')
    from reportlab.pdfgen.canvas import Canvas
    pdf = Canvas(str(Path(sys.argv[2]) / "two-pages.pdf"), pagesize=(450, 500))
    pdf.drawString(50, 430, "SAMPLE PAGE 1")
    pdf.showPage()
    pdf.drawString(50, 430, "SAMPLE PAGE 2")
    pdf.save()
elif sys.argv[1] == 'read-ocr':
    from pypdf import PdfReader
    assert '2026' in PdfReader(home.parent/'ocr.pdf').pages[0].extract_text()
elif sys.argv[1] == "read-pdf":
    from pypdf import PdfReader
    result = PdfReader(Path(sys.argv[2]) / "composite.pdf")
    assert len(result.pages) == 2
    assert "SAMPLE PAGE 1" in result.pages[0].extract_text()
    content = result.pages[1].extract_text()
    assert "SAMPLE PAGE 2" in content and "Export annotation" in content
else:
    for profile in storage.list_profiles():
        storage.activate(profile["id"])
        for row in storage.rows("SELECT credential_id FROM provider"):
            vault_delete(row["credential_id"])
