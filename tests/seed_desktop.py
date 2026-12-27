import json
import sys
from pathlib import Path

import keyring

from dayscom.providers import VAULT, vault_delete, vault_write
from dayscom.storage import Storage, now


if sys.argv[1] == "read-vision-probe":
    import base64
    from io import BytesIO
    from PIL import Image, ImageDraw, ImageFont

    image = Image.open(BytesIO(base64.b64decode(sys.argv[2]))).convert("RGB")
    font = ImageFont.load_default(size=64)
    digits = {}
    for digit in "0123456789":
        sample = Image.new("RGB",(60,100),"white")
        ImageDraw.Draw(sample).text((30,50),digit,fill="black",anchor="mm",font=font)
        digits[sample.tobytes()] = digit
    print("".join(digits[image.crop((x,0,x+60,100)).tobytes()] for x in range(0,360,60)))
    sys.exit(0)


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
elif sys.argv[1] == "floating-history":
    profile=storage.create_profile("长对话测试")
    storage.activate(profile)
    stamp=now()
    conversation="a"*32
    body=("长回复起始标记\n\n"+("这是需要完整显示的对话内容。\n\n"*850)+
          "- **第一步** 读完这一段\n- **第二步** 看看下方是否还有其他内容\n- **第三步** 检查最后一行\n\n浮窗长回复尾部标记")
    blocks=[
        {"kind":"diagnostic","key":"fixture-tool","name":"browser_action","status":"completed"},
        {"kind":"text","text":body},
    ]
    with storage.db as db:
        db.execute("INSERT INTO conversation(id,title,updated) VALUES(?,?,?)",
                   (conversation,"长对话浮窗测试",stamp))
        db.executemany("INSERT INTO message VALUES(?,?,?,?,?,?,?)",(
            (f"{ordinal:032x}",conversation,ordinal,"user" if ordinal%2 else "assistant",
             f"历史消息 {ordinal:02d}", "completed",stamp) for ordinal in range(1,88)
        ))
        db.execute("INSERT INTO message VALUES(?,?,?,?,?,?,?)",("b"*32,conversation,88,"assistant",body,"completed",stamp))
        db.execute("INSERT INTO chat_timeline VALUES(?,?)",("b"*32,json.dumps(blocks,ensure_ascii=False)))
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
