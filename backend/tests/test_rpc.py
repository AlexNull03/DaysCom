import asyncio
import json
import os
import sys
from pathlib import Path

import pytest


@pytest.mark.asyncio
async def test_stdio_rpc_end_to_end(tmp_path):
    root = Path(__file__).parents[2]
    environment = os.environ.copy()
    environment["PYTHONPATH"] = str(root / "backend" / "src")
    environment["DAYS_COM_DATA_DIR"] = str(tmp_path)
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-u", "-m", "dayscom.rpc.stdio_server",
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE, env=environment, cwd=root / "backend",
    )

    async def request(request_id, method, params=None):
        payload = {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}}
        process.stdin.write((json.dumps(payload) + "\n").encode())
        await process.stdin.drain()
        response = json.loads(await asyncio.wait_for(process.stdout.readline(), 5))
        assert response["id"] == request_id
        assert "error" not in response, response
        return response["result"]

    assert (await request("1", "app.ping"))["status"] == "ok"
    created = await request("2", "session.create", {"title": "RPC 测试"})
    sessions = await request("3", "session.list")
    assert sessions[0]["title"] == "RPC 测试"
    messages = await request("4", "session.messages", {"sessionId": created["id"]})
    assert messages == []
    process.stdin.close()
    await asyncio.wait_for(process.wait(), 5)
