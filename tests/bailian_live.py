"""Opt-in paid Bailian protocol smoke tests, using only synthetic input.

Run with PYTHONPATH=service and a user-approved local key file under key/.
No prompts, payloads, responses, credentials, or remote error bodies are printed.
"""
import argparse
import asyncio
import csv
import re
import subprocess
import tempfile
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

from agents import Agent, Runner, RunConfig, ModelSettings, OpenAIChatCompletionsModel
from PIL import Image
from reportlab.pdfgen import canvas
from dayscom.extensions import parse_media
from dayscom.providers import client_for, remote_error
from dayscom.tools import provider_search
from dayscom.errors import Failure

ROOT=Path(__file__).resolve().parents[1]
PROVIDER={"base_url":"https://dashscope.aliyuncs.com/compatible-mode/v1",
          "protocol":"chat_completions","credential_id":"local-only"}


async def smoke(path, cases):
    path=path.resolve(strict=True)
    if not path.is_relative_to((ROOT/"key").resolve()) or path.stat().st_size>8192:
        raise SystemExit("Use a local Bailian key file under key/.")
    content=path.read_text(encoding="utf-8-sig")
    rows=list(csv.reader(content.splitlines())) if path.suffix.lower()==".csv" else []
    fields=[row[1].strip() for row in rows if len(row)==2 and row[0].strip().casefold() in ("apikey","api_key")]
    values=set(fields or re.findall(r"(?<![\w-])sk-[a-zA-Z0-9_-]{16,128}(?![\w-])",content))
    if len(values)!=1:
        raise SystemExit("Expected one key in the local file.")
    provider=PROVIDER.copy()
    for row in rows:
        if len(row)!=2 or not row[1].startswith("https://"):
            continue
        url=urlsplit(row[1])
        if re.fullmatch(r"[a-z0-9-]+\.cn-[a-z0-9-]+\.maas\.aliyuncs\.com",url.hostname or "") and url.path.rstrip("/") == "/compatible-mode/v1" and not (url.username or url.password or url.port or url.query or url.fragment):
            provider["base_url"]=url.geturl().rstrip("/")
            break
    failures=0
    with tempfile.TemporaryDirectory() as temporary, patch("dayscom.providers.vault_read",return_value=next(iter(values))):
        tmp=Path(temporary)
        async with client_for(provider) as client:
            listing=await client.models.list()
            ids={model.id for model in listing.data}
            print("models: PASS",len(ids),flush=True)
            async def test(name, fn):
                nonlocal failures
                try:
                    await fn()
                    print(name+": PASS",flush=True)
                except Exception as e:
                    failures+=1
                    error=e if isinstance(e,Failure) else remote_error(e)
                    print(name+": FAIL",error.code,flush=True)
            async def chat():
                model=OpenAIChatCompletionsModel("qwen4-max",client)
                agent=Agent(name="DaysCom",model=model,model_settings=ModelSettings(max_tokens=180))
                result=await Runner.run(agent,input="只逐字回复下列测试编号：DAYSCOM731",
                    max_turns=1,run_config=RunConfig(tracing_disabled=True))
                assert "DAYSCOM731" in str(result.final_output)
            async def pdf():
                source=tmp/"sample.pdf"
                out=canvas.Canvas(str(source))
                out.drawString(85,700,"CONIFER538");out.save()
                answer=await parse_media(client,provider,"qwen-long","file",source.name,"application/pdf",
                    source.read_bytes(),"请逐字返回 PDF 中的唯一字母数字编号，不要猜测。")
                assert "CONIFER538" in answer
            async def vision():
                source=tmp/"sample.png"
                Image.new("RGB",(256,256),"#ff1620").save(source)
                answer=await parse_media(client,provider,"qwen3-vl-plus","image",source.name,"image/png",
                    source.read_bytes(),"图像是什么颜色？只用一个中文字。")
                assert "红" in answer
            async def video():
                source=tmp/"sample.mp4"
                subprocess.run([str(ROOT/"ffmpeg/bin/ffmpeg.exe"),"-v","error","-f","lavfi","-i","color=blue:s=256x256:r=10",
                    "-t","3","-pix_fmt","yuv420p",str(source)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                answer=await parse_media(client,provider,"qwen4-max","video",source.name,"video/mp4",
                    source.read_bytes(),"视频画面主要是什么颜色？只用一个中文字。")
                assert "蓝" in answer
            async def search():
                response=await provider_search(client,provider,"qwen4-max","联网核对阿里云百炼在 2026 年 12 月发布的公开文档，引用实际搜索来源。")
                assert response.get("sources")
            for name,fn in (("chat",chat),("pdf",pdf),("image",vision),("video",video),("search",search)):
                if name in cases:
                    await test(name,fn)
    return failures


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("credential",type=Path)
    parser.add_argument("--cases",nargs="+",choices=["chat","pdf","image","video","search"],
                        default=["chat","pdf","image","video","search"])
    args=parser.parse_args()
    try:
        raise SystemExit(bool(asyncio.run(smoke(args.credential,args.cases))))
    except Exception as exc:
        print("setup: FAIL",remote_error(exc).code)
        raise SystemExit(1) from None
