import asyncio
import json
import sys
from pathlib import Path

from agents import set_tracing_disabled

from .application import Application
from .credential_dialog import get_secret
from .errors import Failure, result

MAX_FRAME = 32 * 1024 * 1024


def send(payload):
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if len(raw.encode("utf-8")) > MAX_FRAME:
        # A response can contain both full text and its timeline. Keep each
        # transport line bounded without swallowing the terminal chat event.
        length=MAX_FRAME//8
        for start in range(0,len(raw),length):
            print(json.dumps({"fragment":raw[start:start+length],"last":start+length>=len(raw)},
                             ensure_ascii=False,separators=(",",":")),flush=True)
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
