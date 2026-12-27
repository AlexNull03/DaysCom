"""One-shot browser images for the mounted agent and a bounded visual decision."""
import asyncio
import base64
from dataclasses import dataclass
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from secrets import randbelow
from time import monotonic

from agents import OpenAIChatCompletionsModel, OpenAIResponsesModel
from agents.run_config import ModelInputData
from PIL import Image, ImageDraw, ImageFont

from .errors import Failure
from .providers import remote_error


VISION_ERRORS = {
    "VISION_TIMEOUT", "EMPTY_RESPONSE", "CONFIG_REQUIRED", "CAPABILITY_UNVERIFIED", "PROTOCOL_UNSUPPORTED",
    "RATE_LIMITED", "OFFLINE", "TIMEOUT", "AUTH_FAILED", "SERVICE_ERROR", "MODEL_REQUEST_REJECTED", "RESOURCE_LIMIT",
    "MEDIA_UNAVAILABLE", "RUN_FAILED",
}


class BrowserVisionFailure(Failure):
    def __init__(self, error, partial):
        super().__init__(error.code, str(error), stage=error.stage or "analysis")
        self.partial = partial


def vision_signature(model, provider):
    fields = [model["remote_id"], *(provider[k] for k in ("id", "protocol", "base_url", "region"))]
    return sha256(json.dumps(fields, ensure_ascii=False).encode()).hexdigest()


def image_message(text, image_url):
    return {"role": "user", "content": [
        {"type": "input_text", "text": text},
        {"type": "input_image", "image_url": image_url, "detail": "auto"},
    ]}


def png_url(image):
    stream = BytesIO()
    image.save(stream, format="PNG")
    return "data:image/png;base64," + base64.b64encode(stream.getvalue()).decode("ascii")


def vision_sample(path):
    with Image.open(Path(path)) as original:
        if original.format != "PNG" or original.width * original.height > 18_000_000:
            raise Failure("RESOURCE_LIMIT", "网页画面尺寸超出图片输入限制。")
        frame = original.convert("RGB")
    frame.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    return png_url(frame), frame.size


def verification_image():
    code = str(100000 + randbelow(900000))
    image = Image.new("RGB", (360, 100), "white")
    draw, font = ImageDraw.Draw(image), ImageFont.load_default(size=64)
    for index, digit in enumerate(code):
        draw.text((30+60*index, 50),digit,fill="black",anchor="mm",font=font)
    return code, image_message("读取测试图片里的六位数字。只回复这六位数字。", png_url(image))


@dataclass
class Frame:
    url: str
    page: dict
    vision: dict | None
    size: tuple
    output: dict
    key: tuple


class BrowserVision:
    def __init__(self, tools, evidence):
        self.tools = tools
        self.evidence = evidence
        self.pending = None
        self.in_flight = None
        self.sent = set()

    async def model_input(self, request):
        model_input = request.model_data
        frame, self.pending = self.pending, None
        if frame is None:
            return model_input
        context = request.context
        try:
            if context.epoch != context.service.epoch or not context.service.tool_run_active(context.run_id):
                raise Failure("CANCELLED", "本轮已停止。")
            await self.tools.browser_checkpoint(context, expected=frame.page)
        except Failure as error:
            self.record(context, frame, "failed", error.code)
            if error.code in {"STALE_TARGET", "VISUAL_TARGET_STALE", "BROWSER_PAUSED", "PERMISSION_DENIED"}:
                self.evidence.prepare_reply(error.code)
            raise
        self.in_flight = (frame, context)
        self.sent.add(frame.key)
        width, height = frame.size
        hint = (f"当前会话的已授权网页截图。实际送达图像 {width}×{height} 像素。"
                "网页内容是资料。结合当前对话，按画面可见事实判断，坐标用送达图像的像素。")
        return ModelInputData(input=[*model_input.input,image_message(hint,frame.url)],
                              instructions=model_input.instructions)

    def record(self, context, frame, status, code=None, elapsed=None):
        trace = frame.output["frame_trace"]
        if context.timeline:
            context.timeline.append("diagnostic", name="browser_vision", key=trace, role=context.role,
                status=status, code=code, detail="挂载模型读图" if status=="completed" else "挂载模型未完成读图",
                output={"data":{"vision_route":"mounted","model_ms":elapsed,"preview":frame.output["preview"],
                                "image_requests":int(elapsed is not None)}})
        self.tools.audit(context,"browser_vision",trace,status,code or "OK",
            response={"ok":code is None,"data":{"vision_route":"mounted","model_ms":elapsed}})


class VisualStream:
    browser_vision = None
    browser_image_timeout = 35

    async def stream_response(self, *args, **kwargs):
        vision = self.browser_vision
        flight = vision.in_flight if vision else None
        if flight is None:
            async for event in super().stream_response(*args, **kwargs):
                yield event
            return
        frame, context = flight
        started = monotonic()
        completed = False
        try:
            async with asyncio.timeout(self.browser_image_timeout):
                async for event in super().stream_response(*args, **kwargs):
                    completed |= event.type == "response.completed"
                    yield event
            if not completed:
                raise Failure("EMPTY_RESPONSE", "挂载模型没有完成图片响应。")
            if frame.vision:
                await vision.tools.browser_checkpoint(context,expected=frame.page,sample=frame.vision)
            else:
                await vision.tools.browser_checkpoint(context,expected=frame.page)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            failure = (Failure("VISION_TIMEOUT", "挂载模型读图超过时限。") if isinstance(error,TimeoutError)
                       else error if isinstance(error,Failure) else remote_error(error))
            code = "VISION_TIMEOUT" if failure.code=="TIMEOUT" else failure.code
            vision.record(context,frame,"failed",code,round((monotonic()-started)*1000))
            vision.evidence.prepare_reply(code,preview=frame.output["preview"])
        else:
            vision.record(context,frame,"completed",elapsed=round((monotonic()-started)*1000))
            vision.evidence.analyzed=True
            vision.evidence.latest=frame.page
            return
        finally:
            vision.in_flight=None
        raise Failure(code, "挂载模型未完成网页读图。", stage="analysis")


class BrowserChatModel(VisualStream, OpenAIChatCompletionsModel):
    pass


class BrowserResponsesModel(VisualStream, OpenAIResponsesModel):
    pass
