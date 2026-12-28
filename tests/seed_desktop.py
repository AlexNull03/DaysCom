import json
import sys
from pathlib import Path

import keyring

from dayscom.providers import VAULT, vault_delete, vault_write
from dayscom.storage import Storage, now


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
elif sys.argv[1] == "planner":
    from datetime import datetime, timedelta, timezone
    from dayscom.planner import event_data
    storage.activate(storage.list_profiles()[0]['id'])
    with storage.db as db:
        cid='a'*32
        db.execute("INSERT INTO conversation(id,title,updated) VALUES(?,?,?)",(cid,"提醒与检索",now()))
        moment=datetime.now(timezone.utc)
        for i in range(1,123):
            text="久远的风铃" if i==1 else "旧条目"+str(i)
            mid=f"{i:032x}"
            stamp=(moment-timedelta(days=122-i)).isoformat()
            db.execute("INSERT INTO message VALUES(?,?,?,?,?,?,?)",(mid,cid,i,"user",text,"completed",stamp))
            db.execute("INSERT INTO memory(id,source,summary,updated) VALUES(?,?,?,?)",(mid,mid,text,stamp))
        db.execute("INSERT INTO memory_cursor VALUES(?,122)",(cid,))
        for offset in (0,3,6):
            day=str(datetime.now().date()+timedelta(days=offset))
            item=event_data(dict(title=f"例会{offset}",zone=sys.argv[3],start=day+'T10:00',end=day+'T11:00',
                                 location="会议厅",notes="会议议题",all_day=offset==3))
            db.execute("INSERT INTO events VALUES(?,?,1)",(str(offset),json.dumps(item)))
elif sys.argv[1] in ("floating-history", "scene-history"):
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
    if sys.argv[1] == "scene-history":
        from reportlab.pdfgen.canvas import Canvas
        sample = Canvas(str(home.parent / "sample.pdf"))
        sample.drawString(40, 400, "Scene history")
        sample.save()
        # Four records, including tool disclosures, materials and Markdown lists.
        short = "c"*32
        paragraphs = "第一段。"+"这是测试对话。"*14+"\n\n"+"这里是一段较长的说明。"*13+"\n\n第一段回复结束。"
        listing = ("**场景对话** 观察窗口内的文字和图片。\n\n" + "继续往下读。"*7 + "\n\n"
                   + "".join(f"- **第{i}项** " + "检查列表中的一条记录。"*5 + "\n" for i in range(1,4))
                   + "\n" + "跟随窗口变化。"*12 + "短会话末行")
        with storage.db as db:
            db.execute("INSERT INTO conversation(id,title,updated) VALUES(?,?,?)",(short,"短对话样本",stamp))
            for i, (body,kinds) in enumerate([("一起看看播放进度。",""),(paragraphs,"ttdededete"),
                                              ("再看一下刚才的记录。",""),(listing,"tet")],1):
                mid = f"{i+100:032x}"
                db.execute("INSERT INTO message VALUES(?,?,?,?,?,?,?)",
                           (mid,short,i,"user" if i%2 else "assistant",body,"completed",stamp))
                if not kinds:
                    continue
                entries = [{"kind":{"d":"diagnostic","t":"tool","e":"evidence"}[kind],"name":"video_analyze",
                            "key":str(index),"status":"completed","text":"测试素材","output":{"data":"记录"*220}}
                           for index,kind in enumerate(kinds)]
                entries.append({"kind":"text","text":body})
                db.execute("INSERT INTO chat_timeline VALUES(?,?)",(mid,json.dumps(entries,ensure_ascii=False)))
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
