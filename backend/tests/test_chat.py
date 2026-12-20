import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
import pytest_asyncio

from dayscom.chat import ChatService
from dayscom.credentials import MemoryCredentialStore
from dayscom.database import Database
from dayscom.providers import ProviderService
from dayscom.sessions import SessionService


class OpenAIStub(BaseHTTPRequestHandler):
    requests: list[dict] = []
    tool_seen = False

    def log_message(self, *_args):
        pass

    def do_GET(self):
        if self.path.endswith("/models"):
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"object": "list", "data": [{"id": "test-model", "object": "model", "created": 1, "owned_by": "test"}]}).encode())
        else:
            self.send_error(404)

    def do_POST(self):
        length = int(self.headers["Content-Length"])
        body = json.loads(self.rfile.read(length))
        type(self).requests.append(body)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        has_tool_result = any(message.get("role") == "tool" for message in body["messages"])
        if has_tool_result:
            type(self).tool_seen = True
            chunks = [
                {"role": "assistant", "content": "时间工具已执行"},
                {"content": "。"},
            ]
            finish = "stop"
        else:
            chunks = [{
                "role": "assistant",
                "tool_calls": [{
                    "index": 0, "id": "call_time", "type": "function",
                    "function": {"name": "get_current_time", "arguments": "{}"},
                }],
            }]
            finish = "tool_calls"
        for index, delta in enumerate(chunks):
            payload = {
                "id": "chatcmpl-test", "object": "chat.completion.chunk", "created": 1,
                "model": body["model"],
                "choices": [{"index": 0, "delta": delta, "finish_reason": finish if index == len(chunks) - 1 else None}],
            }
            self.wfile.write(f"data: {json.dumps(payload)}\n\n".encode())
            self.wfile.flush()
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()


@pytest.fixture
def openai_server():
    OpenAIStub.requests = []
    OpenAIStub.tool_seen = False
    server = ThreadingHTTPServer(("127.0.0.1", 0), OpenAIStub)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}/v1"
    server.shutdown()
    thread.join()


@pytest_asyncio.fixture
async def services(tmp_path):
    db = Database(tmp_path / "test.sqlite3")
    await db.connect()
    credentials = MemoryCredentialStore()
    events = []
    providers = ProviderService(db, credentials)
    sessions = SessionService(db)
    chat = ChatService(sessions, providers, events.append_async if hasattr(events, "append_async") else _event_sink(events))
    yield db, credentials, providers, sessions, chat, events
    await chat.close()
    await db.close()


def _event_sink(events):
    async def sink(event):
        events.append(event)
    return sink


@pytest.mark.asyncio
async def test_sessions_and_providers_persist_without_exposing_keys(services):
    db, credentials, providers, sessions, _, _ = services
    saved = await providers.save({
        "name": "Test", "baseUrl": "http://localhost/v1", "apiKey": "secret-test-key",
        "modelId": "test-model", "reasoningOptions": ["default", "high"], "selectedReasoning": "default",
    })
    assert saved[0]["apiKeySet"] is True
    assert "secret-test-key" not in json.dumps(saved)
    created = await sessions.create()
    await sessions.rename(created["id"], "我的会话")
    turn = await sessions.begin_turn(created["id"], "你好")
    await sessions.finish_turn(created["id"], turn["runId"], turn["assistantMessageId"], "你好，朋友", "complete")
    messages = await sessions.messages(created["id"])
    assert [message["contentMarkdown"] for message in messages] == ["你好", "你好，朋友"]
    assert (await sessions.list())[0]["title"] == "我的会话"
    await sessions.archive(created["id"], True)
    assert await sessions.list(False) == []
    assert len(await sessions.list(True)) == 1
    assert credentials.get(saved[0]["credentialRef"]) == "secret-test-key"


@pytest.mark.asyncio
async def test_agents_sdk_executes_real_function_tool_over_http(services, openai_server):
    _, _, providers, sessions, chat, events = services
    saved = await providers.save({
        "name": "Local OpenAI", "baseUrl": openai_server, "apiKey": "local-test-key",
        "modelId": "test-model", "reasoningOptions": ["default"], "selectedReasoning": "default",
    })
    discovered = await providers.discover_models(saved[0]["id"])
    assert any(model["externalModelId"] == "test-model" for model in discovered[0]["models"])
    session = await sessions.create()
    await chat.send(session["id"], "现在几点？")
    for _ in range(100):
        if not await sessions.active_run(session["id"]):
            break
        await asyncio.sleep(0.05)
    assert OpenAIStub.tool_seen is True
    assert len(OpenAIStub.requests) == 2
    tool_messages = [message for message in OpenAIStub.requests[1]["messages"] if message["role"] == "tool"]
    assert tool_messages and "Asia/Shanghai" in tool_messages[0]["content"]
    messages = await sessions.messages(session["id"])
    assert messages[-1]["status"] == "complete"
    assert messages[-1]["contentMarkdown"] == "时间工具已执行。"
    assert any(event["type"] == "message.delta" for event in events)
    assert any(event["type"] == "tool.status" and event["status"] == "running" for event in events)



@pytest.mark.asyncio
async def test_interrupted_run_is_recovered_without_locking_session(services):
    _, _, _, sessions, _, _ = services
    session = await sessions.create()
    turn = await sessions.begin_turn(session["id"], "尚未完成")
    assert await sessions.active_run(session["id"]) == turn["runId"]
    await sessions.recover_interrupted()
    assert await sessions.active_run(session["id"]) is None
    messages = await sessions.messages(session["id"])
    assert messages[-1]["status"] == "interrupted"
    assert messages[-1]["contentMarkdown"] == "应用退出，生成已中断。"


@pytest.mark.asyncio
async def test_missing_configuration_becomes_persisted_message_error(services):
    _, _, _, sessions, chat, events = services
    session = await sessions.create()
    await chat.send(session["id"], "你好")
    for _ in range(50):
        if not await sessions.active_run(session["id"]):
            break
        await asyncio.sleep(0.02)
    messages = await sessions.messages(session["id"])
    assert messages[-1]["status"] == "error"
    assert messages[-1]["errorCode"] == "not_configured"
    assert events[-1]["code"] == "not_configured"
