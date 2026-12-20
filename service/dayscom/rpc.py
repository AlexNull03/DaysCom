import asyncio
import json
import sys
from pathlib import Path

from agents import set_tracing_disabled

from .application import Application
from .credential_dialog import get_secret
from .errors import Failure, result

MAX_FRAME = 1024 * 1024


def send(payload):
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if len(raw.encode("utf-8")) > MAX_FRAME:
        if "request_id" in payload:
            send({"request_id": payload["request_id"],
                  "result": result(error=Failure("OUTPUT_LIMIT", "结果过大，请缩小查询范围。"))})
        return
    print(raw, flush=True)


async def main(home):
    set_tracing_disabled(True)
    app = Application(home, send, get_secret)
    in_flight = set()

    async def handle(frame):
        response = await app.dispatch(frame.get("method"), frame.get("params"), frame.get("epoch"))
        send({"request_id": frame.get("request_id"), "result": response})

    while True:
        line = await asyncio.to_thread(sys.stdin.buffer.readline, MAX_FRAME + 1)
        if not line:
            break
        if len(line) > MAX_FRAME:
            break
        try:
            frame = json.loads(line)
            if not isinstance(frame, dict) or frame.get("version") != 1:
                raise ValueError()
        except (ValueError, UnicodeError):
            send({"request_id": None, "result": result(error=Failure("PROTOCOL_ERROR", "通信版本或消息无效。"))})
            continue
        if len(in_flight) >= 64:
            send({"request_id": frame.get("request_id"),
                  "result": result(error=Failure("BUSY", "本地请求过多，请稍后。", retryable=True))})
            continue
        task = asyncio.create_task(handle(frame))
        in_flight.add(task)
        task.add_done_callback(in_flight.discard)
    for task in in_flight:
        task.cancel()
    await asyncio.gather(*in_flight, return_exceptions=True)
    await app.stop_all()


if __name__ == "__main__":
    asyncio.run(main(Path(sys.argv[1]).resolve()))
