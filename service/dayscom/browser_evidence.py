"""Current-turn browser facts, shared by the main agent and its read-only delegates."""
import re
from dataclasses import dataclass

from .tool_diagnostics import hint

CLICK = {"click", "click_at", "visual_click", "canvas_click"}
REQUEST = re.compile(r"(?:(?:帮我|请你?|给我|试着|可以|继续|去|再)\s*)?(?:点击|点一下|点开|点进|落子|下一手)")
NEGATIVE = re.compile(r"不要|别点|不用|无需|先不|停止|暂停|怎么|如何|为什么|能否|没有|没点|无法")
CLAIM = re.compile(r"点(?:击)?(?:进|开|中|好|了|过|完)|已(?:经)?(?:帮你)?(?:点|落子)|进去了|落子成功")
VISION = re.compile(r"截图(?:确认|看到|显示|看清|成功)|截了图|截好图|看清了|画面变了")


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

    @property
    def wants_click(self):
        return bool(REQUEST.search(self.request) and not NEGATIVE.search(self.request))

    def record(self, operation, args, code):
        if operation == "scene_capture" and args.get("source") == "browser":
            if code == "OK" and args.get("question", "").strip() and args.get("format") == "png":
                self.analyzed = True
            return
        if operation != "browser":
            return
        action = args["action"]
        if action == "observe":
            if code == "OK":
                self.observed = True
            return
        if action in {"chrome_address","chrome_new","chrome_switch","chrome_back","chrome_forward"} and code == "OK":
            self.navigated = True
        if action in CLICK:
            self.last_error = "" if code == "OK" else code
            if code == "OK":
                self.dispatched = True
                self.canvas = action in ("visual_click", "canvas_click")
        if code == "OK" and action != "chrome_list":
            self.observed = self.analyzed = False

    def answer(self, text):
        # Never treat an old assistant message, a screenshot or an SDK completion as a click.
        if not (self.dispatched or self.navigated) and re.search(r"已(?:经)?(?:帮你)?(?:打开|切换|进入)", text):
            return "这轮没有成功打开或切换网页的记录，当前页面仍需核对。"
        if self.last_error:
            return ("先前已发送点击，但最后一次点击未完成。" if self.dispatched else "这轮点击没有成功。") + hint(self.last_error)
        if not self.dispatched and (self.wants_click or CLAIM.search(text)):
            if self.mode == "ask":
                return "当前是禁止执行模式，没有点击。可以在输入栏切换到询问执行或自由执行。"
            return "这轮没有可核实的点击记录，无法确认目标已打开。请保持目标页面可见，再指定要点的入口。"
        if self.navigated and not (self.observed or self.analyzed or self.dispatched) and re.search(r"页面|加载完|看到了|游戏已",text):
            return "已经发送导航请求，还没有读取新页面，无法确认加载结果。"
        if self.dispatched and not (self.observed or self.analyzed):
            return "已向网页发送点击，还没有重新查看页面，无法确认点击结果。"
        if self.dispatched and self.canvas and not self.analyzed and re.search(r"已落子|落子成功|棋子已", text):
            return "已向网页发送点击，还需要新的棋盘截图才能确认是否落子。"
        if VISION.search(text) and not self.analyzed:
            return "本轮没有取得可核实的最新画面，无法确认画面内容。"
        return text
