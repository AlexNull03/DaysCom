"""Current-turn browser evidence from the host and registered tools."""
import re
from dataclasses import dataclass

from .tool_diagnostics import hint

CLICK = {"click", "click_at", "visual_click", "canvas_click"}
NAV = {"chrome_address", "chrome_new", "chrome_switch", "chrome_back", "chrome_forward", "chrome_refresh"}
STOP = re.compile(r"^(?:不要|别|不用|无需|先不|停止|暂停|怎么|如何|为什么)")
CLICK_REQUEST = re.compile(r"(?:点击|点一下|点开|点进|落子|下一手)")
OPEN_REQUEST = re.compile(r"^(?:请你?|帮我|给我|麻烦你?|算了[，, ]*)*\s*(?:打开|进入|访问|切到|切换到|改成)")
SNAPSHOT = re.compile(r"^(?:你|现在|再|请你?|帮我|给我|先|一下|\s)*(?:截屏|截图|截个图|截张图|截一张图)(?:一下|吧|呗|[。.!！])*$")
INSPECT = re.compile(r"^(?:你|请你?|帮我|现在|再|\s)*(?:看看|看一下|观察一下)(?:吧|呗|[。.!！])*$")
WATCH = re.compile(r"(?:一起看(?:视频|电影|番剧|动画)|我在看(?:着)?什么|现在(?:正在|在)?(?:播放|看)(?:什么|哪(?:部|一集))|看的是哪)")
SCREEN_CLAIM = re.compile(r"(?:我截了|已经截[屏图]|已截[屏图]|截图(?:确认|看到|显示|看清|成功)|截了图|截好图|看清了|画面变了)")
COMPLETION = re.compile(r"(?:^|[。！\n])\s*(?:我(?:已经|已)|已经|已|我刚刚|刚刚|我帮你)(?:点击了|点开了|打开了|进入了|切换了|落子)")


@dataclass
class BrowserEvidence:
    request: str
    mode: str
    last_error: str = ""
    dispatched: bool = False
    navigated: bool = False
    observed: bool = False
    analyzed: bool = False
    canvas: bool = False
    captured: bool = False
    latest: dict | None = None

    @property
    def intent(self):
        text = self.request.strip()
        if STOP.search(text):
            return None
        if SNAPSHOT.search(text):
            return "capture"
        if INSPECT.search(text) or WATCH.search(text):
            return "observe"
        if OPEN_REQUEST.search(text):
            return "navigate"
        if CLICK_REQUEST.search(text) and not re.search(r"怎么|如何|不要|别|不用|先不", text):
            return "click"
        return None

    @property
    def wants_click(self):
        return self.intent == "click"

    def record(self, operation, args, code, data=None):
        payload = data or {}
        if operation == "scene_capture" and args.get("source") == "browser":
            if code == "OK" and args.get("format") == "png":
                self.captured = payload.get("preview") is True
                self.analyzed = bool(args.get("question", "").strip() and payload.get("text", "").strip())
                self.latest = payload.get("page") or self.latest
            elif self.intent == "capture":
                self.last_error = code
            return
        if operation != "browser":
            return
        action = args["action"]
        if action == "observe":
            if code == "OK" and not payload.get("blank"):
                self.observed = True
                self.latest = payload if payload.get("tab_id") is not None else self.latest
            return
        if action in NAV and code == "OK":
            self.navigated = True
        if action in CLICK or action in NAV:
            self.last_error = "" if code == "OK" else code
        if action in CLICK and code == "OK":
            self.dispatched = True
            self.canvas = payload.get("hit") == "canvas" or action == "canvas_click"
        if code == "OK" and action != "chrome_list":
            self.observed = self.analyzed = self.captured = False
            self.latest = None

    def answer(self, text):
        if self.last_error:
            sent = "先前已发送点击，但最后一次点击未完成。" if self.dispatched else "这轮网页操作没有完成。"
            return sent + hint(self.last_error)
        if self.intent == "capture" and not self.captured:
            return "本轮没有取得可打开的截图。"
        if self.intent == "observe" and not self.observed:
            return "本轮没有读取到当前网页。"
        if self.intent == "navigate" and self.mode=="ask" and not self.navigated:
            return "当前是禁止执行模式，未发出导航。可切换到询问执行或自由执行。"
        if self.intent == "navigate" and not (self.navigated or self.dispatched or self.observed):
            return "本轮没有核实目标网页是否已打开。"
        if not (self.dispatched or self.navigated) and (self.wants_click or COMPLETION.search(text)):
            if self.mode == "ask":
                return "当前是禁止执行模式，没有点击。可以在输入栏切换到询问执行或自由执行。"
            return "这轮没有可核实的点击记录。请保持目标页面可见，再指定要点的入口。"
        if (self.dispatched or self.navigated) and not (self.observed or self.analyzed):
            return "已发送网页操作，还没有读取操作后的页面，无法确认结果。"
        if self.dispatched and self.canvas and not self.analyzed and re.search(r"已落子|落子成功|棋子已", text):
            return "已向网页发送点击，还需要新的棋盘截图才能确认是否落子。"
        if SCREEN_CLAIM.search(text) and not self.analyzed:
            return "本轮没有分析当前网页的画面，无法确认画面内容。"
        return text
