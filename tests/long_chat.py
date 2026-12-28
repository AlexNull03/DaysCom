"""Offline full-budget exercise for the production streamed runner and tool registry."""
import asyncio
import json
import sys
import tempfile
from pathlib import Path
from time import monotonic
from unittest.mock import patch

import httpx2
from openai import AsyncOpenAI

from dayscom.application import Application


async def main(home,unlimited=False):
    rounds=2002 if unlimited else 2000
    requests=0
    peak=0
    started=monotonic()
    issues=[]

    async def answer(request):
        nonlocal requests,peak
        requests+=1
        payload=json.loads(request.content)
        messages=payload["messages"]
        results=[m for m in messages if m["role"]=="tool"]
        peak=max(peak,len(results))
        if (not payload.get("stream") or len(results)>34 or requests>rounds or
                not any(m.get("content")=="继续记录状态" for m in messages) or
                requests>1 and (not results or results[-1]["tool_call_id"]!=f"status-{requests-1}" or
                                not json.loads(results[-1]["content"])["ok"])):
            issues.append(requests)
            return httpx2.Response(400,json={"error":{"message":"unexpected tool exchange"}})
        if requests%250==0:
            print(f"{requests} rounds, {monotonic()-started:.1f}s",flush=True)
        tool=requests<rounds
        delta={"tool_calls":[{"index":0,"id":f"status-{requests}","type":"function",
                               "function":{"name":"state_query","arguments":"{}"}}]} if tool else {"content":f"{rounds}轮完成"}
        def event(data,reason=None):
            packet={"id":f"reply-{requests}","object":"chat.completion.chunk","created":1700000000,
                    "model":"offline","choices":[{"index":0,"delta":data,"finish_reason":reason}]}
            return "data: "+json.dumps(packet)+"\n\n"
        stream=event({"role":"assistant"})+event(delta)+event({},"tool_calls" if tool else "stop")+"data: [DONE]\n\n"
        return httpx2.Response(200,headers={"Content-Type":"text/event-stream"},content=stream.encode())

    app=Application(home,lambda event:None,None)
    store=app.storage
    store.activate(store.create_profile("离线长对话"))
    try:
        cid=app.conversation_new({})["id"]
        if unlimited:
            app.advanced_save({"browser_turns":0,"model_idle_seconds":0})
        with store.db as db:
            db.execute("INSERT INTO provider VALUES('p','offline','chat_completions','https://example.invalid/v1','','local',0)")
            db.execute("INSERT INTO model(id,provider_id,remote_id,source) VALUES('m','p','offline','manual')")
        client=AsyncOpenAI(base_url="https://example.invalid/v1",api_key="placeholder",max_retries=0,
                           http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(answer)))
        with patch("dayscom.application.client_for",return_value=client):
            run=app.chat_send({"id":cid,"client_id":"offline","model_id":"m","body":"继续记录状态"})
            await app.runs[run["id"]][0]
        row=app.conversation_messages({"id":cid})["messages"][-1]
        count=store.one("SELECT COUNT(*) AS n FROM audit WHERE tool='state_query' AND code='OK'")["n"]
        assert not issues and requests==rounds and count==rounds-1,(issues,requests,count,row.get("error"))
        assert row["status"]=="completed" and row["body"]==f"{rounds}轮完成",row.get("error")
        assert row["blocks"][-1]["text"]==row["body"]
        print(f"{requests} offline model requests, {count} audited tool calls, peak {peak} paired results, final text saved.")
    finally:
        store.db.close()
        store.profiles.close()


if __name__=="__main__":
    with tempfile.TemporaryDirectory(prefix="dayscom-long-chat-") as folder:
        asyncio.run(main(Path(folder),"--unlimited" in sys.argv))
