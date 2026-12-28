"""Current-turn browser evidence from the host and registered tools."""
import re
import json
from agents.agent import ToolsToFinalOutputResult
from time import monotonic
from dataclasses import dataclass

from .browser_vision import VISION_ERRORS
from .tool_diagnostics import hint
from .tool_records import safe_text

CLICK = {"click", "click_at", "visual_click", "canvas_click"}
RECOVERABLE = {"OBSERVATION_REQUIRED","TARGET_FORMAT","TARGET_AMBIGUOUS","TARGET_NOT_FOUND","TARGET_OBSCURED","VISUAL_TARGET_MISS", "VISUAL_TARGET_STALE", "PAGE_LOADING", "EMPTY_RESPONSE", "INVALID_ARGUMENT"}
STOP_RETRY = {"PERMISSION_DENIED","APPROVAL_REQUIRED","APPROVAL_EXPIRED","STALE_TARGET","CANCELLED",
              "BROWSER_NOT_VISIBLE","BROWSER_PAUSED","BROWSER_WAIT_TIMEOUT","BROWSER_ENGINE_UNAVAILABLE","RESULT_UNKNOWN",
              "TOOL_FAILED","PAGE_LOAD_FAILED","NAVIGATION_UNCONFIRMED","RESOURCE_LIMIT"}
NAV = {"open_observe", "chrome_address", "chrome_new", "chrome_switch", "chrome_back", "chrome_forward", "chrome_refresh"}
STOP = re.compile(r"^(?:不要|别|不用|无需|先不|停止|暂停|怎么|如何|为什么)")
CLICK_REQUEST = re.compile(r"(?:点击|点一下|点开|点进|落子|下一手)")
OPEN_REQUEST = re.compile(r"^(?:请你?|帮我|给我|麻烦你?|算了[，, ]*)*\s*(?:打开|进入|访问|切到|切换到|改成)")
SNAPSHOT = re.compile(r"^(?:你|现在|再|请你?|帮我|给我|先|一下|\s)*(?:截屏|截图|截个图|截张图|截一张图)(?:一下|吧|呗|[。.!！])*$")
INSPECT = re.compile(r"^(?:你|请你?|帮我|现在|再|\s)*(?:看看|看一下|观察一下)(?:吧|呗|[。.!！])*$")
WATCH = re.compile(r"(?:一起看(?:视频|电影|番剧|动画)|我在看(?:着)?什么|现在(?:正在|在)?(?:播放|看)(?:什么|哪(?:部|一集))|看的是哪)")
SCREEN_CLAIM = re.compile(r"(?:我截了|已经截[屏图]|已截[屏图]|截图(?:确认|看到|显示|看清|成功)|截了图|截好图|看清了|画面变了)")
COMPLETION = re.compile(r"(?:^|[。！\n])\s*(?:我(?:已经|已)|已经|已|我刚刚|刚刚|我帮你)(?:点击了|点开了|打开了|进入了|切换了|落子)")


ACTION_CLAIM = re.compile(r"点过了|点进去了|已落子|我(?:走了|下了|下的是|落好了)|(?:已经|刚才|成功).{0,8}(?:落上|点了|按下)|(?:棋子|黑棋|白棋).{0,8}落在|(?:点击|调用).{0,8}成功")
PAGE_CLAIM = re.compile(r"(?:屏幕|页面|网页|棋盘|画面|标签页).{0,10}(?:显示|出现|出来了|加载|现在|上有|停在)|我(?:刚|现在|已经)?(?:看到|看见|看了)|盘面上|当前标签|棋盘上|找到了?入口|刚才我说要走")
TOOL_CLAIM = re.compile(r"(?:我(?:刚刚?|已经|已)?|已|已经)(?:调用|使用)了?.{0,16}(?:工具|browser[ -]?use)", re.I)


def browser_history(history):
    """Keep the user's dialogue. Past web replies cannot certify current page state."""
    messages=[]
    for row in history:
        if row["role"]=="assistant" and row.get("config"):
            try:
                config=json.loads(row["config"])
                if config.get("web"):
                    note=config.get("verified_web")
                    if isinstance(note,str) and note:
                        messages.append({"role":"assistant","content":"此前网页工具记录（历史资料） "+note[:250]})
                    continue
            except (ValueError,AttributeError):
                continue
        messages.append({"role":row["role"],"content":row["body"]})
    return messages


@dataclass
class BrowserEvidence:
    request: str
    mode: str
    last_error: str = ""
    dispatched: bool = False
    scrolled: bool = False
    clicked: bool = False
    sent_inputs: int = 0
    view_error: str = ""
    navigated: bool = False
    observed: bool = False
    analyzed: bool = False
    captured: bool = False
    latest: dict | None = None
    observation: dict | None = None
    recovery: str = ""
    observed_at: float = 0
    last_observe: tuple | None = None
    retry_blocked: bool = False
    browser_record: bool = False
    stop_reason: str = ""
    last_tool_code: str = ""
    reply_only: str = ""
    needs_observation: bool = False

    def historical_note(self):
        page=self.latest or {}
        title=page.get("title") or page.get("origin")
        notes=["当时读取了 "+safe_text(title,120)+"。"] if title and self.observed else []
        if self.sent_inputs:
            notes.append(f"当时发出 {self.sent_inputs} 次输入，不能据此推算完成的目标数。")
        if (self.reply_only or self.stop_reason or self.last_error or self.needs_observation) and (self.dispatched or self.reply_only=="RESULT_UNKNOWN"):
            notes.append("上一轮网页输入可能已生效。先读当前页面，别重复发送上一轮的动作。")
        return "".join(notes)+"网页状态需重新读取。" if notes else ""

    def prepare_reply(self, code, *, preview=False):
        self.captured |= preview
        self.reply_only=code
        self.retry_blocked=True
        self.analyzed=False

    def recovery_summary(self):
        parts=[]
        if self.captured:
            parts.append("网页截图已保存，可打开查看。")
        if self.reply_only:
            if self.reply_only in {"STALE_TARGET","VISUAL_TARGET_STALE"}:
                parts.append("刚才的画面已经失效，我没法确认还是原来的操作目标。请选中想继续的页面，我会先核对现状，不重发之前的操作。")
            else:
                parts.append(self.stop_reason or hint(self.reply_only))
        if self.dispatched:
            parts.append(f"这次已发送 {self.sent_inputs} 次网页输入，结果仍待核对。")
        elif self.reply_only=="RESULT_UNKNOWN":
            parts.append("网页输入可能已生效，我没有重发。")
        elif self.navigated:
            parts.append("已发出网页导航。")
        elif self.scrolled:
            parts.append("我尝试了滚动，还没有确认目标操作。")
        return "".join(dict.fromkeys(parts))

    def track_progress(self, operation, args, code, payload):
        self.last_tool_code=code
        if code=="RESULT_UNKNOWN":
            self.stop_reason=hint(code)
            self.prepare_reply(code)
        # Corrections, repeated observations and waiting are not terminal events.
        steps=payload.get("steps",[]) if operation=="browser_task" else [payload]
        for step in steps:
            if step.get("scrolled") is False:
                step["guidance"]="没有位移。核对边界，换控件、取图或等待变化，不再同向滚动。"
            if step.get("reused"):
                step["guidance"]="页面和问题未变。沿用结果，换关键词或等待变化。"
            if step.get("action",args.get("action"))=="scroll":
                self.scrolled |= bool(step.get("sent") or step.get("scrolled"))

    def interrupted(self, reason):
        if self.dispatched or self.navigated:
            return reason+"。已发出的网页操作保留，请核对当前标签。"
        return reason+"。"+(hint(self.last_tool_code) if self.last_tool_code not in ("","OK") else "")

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
        if code=="FOLLOWUP_PENDING" and not payload.get("steps"):
            return
        if operation=="browser_act_view":
            # Successful input was recorded before capturing its follow-up image.
            operation="browser_view" if payload.get("sent") or code=="CAPABILITY_UNVERIFIED" else "browser"
        if operation=="browser_task":
            self.browser_record=True
            for step in payload.get("steps",[]):
                action=step["action"]
                if action in ("open","switch_tab","new_tab","close_tab","refresh","back","forward"):
                    self.navigated=True
                if action in ("click","type","key","point") and step.get("sent"):
                    self.dispatched=True
                    self.sent_inputs+=1
                    self.clicked |= action in ("click","point")
                if action!="tabs":
                    self.observed=bool(step.get("observed"))
                    if self.observed:
                        self.view_error=""
                    self.analyzed=False
                    self.latest=step.get("page") if self.observed else None
                    self.observation=None
            code=payload.get("reason") or code
            if payload.get("state")=="interrupted" and any(step.get("sent") for step in payload.get("steps",[])):
                self.needs_observation=True
            elif self.observed:
                self.needs_observation=False
            self.track_progress(operation,args,code,payload)
            self.last_error= "" if code in {"OK","FOLLOWUP_PENDING"} else code
            self.retry_blocked=bool(self.reply_only) or code in STOP_RETRY
            self.recovery=code if code in RECOVERABLE else ""
            if payload.get("state")=="interrupted" and code in ("RESULT_UNKNOWN","NAVIGATION_UNCONFIRMED","CANCELLED","BROWSER_PAUSED","PERMISSION_DENIED"):
                self.prepare_reply(code)
            return
        if operation in ("browser_view","browser_analyze_image"):
            self.browser_record=True
            self.track_progress(operation,args,code,payload)
            if operation=="browser_view":
                self.view_error="" if code=="OK" else code
            if payload.get("observation_failed") and code in {"CANCELLED","PERMISSION_DENIED","STALE_TARGET","BROWSER_PAUSED"}:
                self.prepare_reply(code)
            elif code in VISION_ERRORS and not (operation=="browser_view" and code in {"CAPABILITY_UNVERIFIED","MEDIA_UNAVAILABLE","RESOURCE_LIMIT"}):
                self.prepare_reply(code,preview=payload.get("preview") is True)
            elif operation=="browser_view" and code=="OK":
                self.needs_observation=False
                self.captured |= payload.get("preview") is True
                if not payload.get("reused"):
                    self.analyzed=False
                self.latest=payload.get("page") or self.latest
                self.last_error=self.recovery=""
            return
        web_capture = operation=="scene_capture" and args.get("source")=="browser"
        if operation=="browser" or web_capture:
            self.browser_record=True
            self.track_progress(operation,args,code,payload)
            if code in RECOVERABLE and not (web_capture and code=="INVALID_ARGUMENT"):
                self.recovery=code
            elif code in STOP_RETRY:
                self.retry_blocked=True
                self.recovery=""
            elif code=="OK" and (web_capture or args["action"]!="observe" or self.recovery=="PAGE_LOADING"):
                self.recovery=""
        if web_capture:
            if code == "OK" and args.get("format") == "png":
                self.captured |= payload.get("preview") is True
                self.latest = payload.get("page") or self.latest
            elif self.intent == "capture":
                self.last_error = code
            return
        if operation=="scene_wait" and args.get("kind")=="browser_input" and payload.get("status")!="message":
            self.observation=None
            self.observed=self.analyzed=False
            self.latest=None
        if operation != "browser":
            return
        action = args["action"]
        if action=="open_observe" and code=="OK":
            self.navigated=True
            self.last_error=""
        if action in ("observe","open_observe") and (action=="observe" or code=="OK"):
            if code!="OK":
                self.observation=None
                self.observed=False
                self.latest=None
            if code == "OK" and not payload.get("blank"):
                if payload.get("reused"):
                    return
                self.observed_at = monotonic()
                self.observation = payload
                self.last_observe = (args.get("target",""),args.get("value","").strip())
                self.observed = True
                self.needs_observation = False
                self.latest = payload if payload.get("tab_id") is not None else self.latest
            return
        if action in NAV and code == "OK":
            self.navigated = True
        if code in ("STALE_TARGET","VISUAL_TARGET_STALE","VISUAL_TARGET_MISS") and self.dispatched:
            self.needs_observation=True
        if action in CLICK or action in NAV or action in ("scroll","input","select","game_key"):
            self.last_error = "" if code == "OK" else code
        if action in CLICK | {"input","select","game_key"} and code == "OK":
            self.dispatched = True
            self.sent_inputs+=1
            self.clicked |= action in CLICK
        if code == "OK" and action != "chrome_list":
            self.observed = self.analyzed = self.captured = False
            self.latest = None
            self.observation = None
            self.last_observe = None

    def answer(self, text):
        if self.stop_reason:
            return self.stop_reason
        if self.view_error and not self.analyzed and (not self.observed or SCREEN_CLAIM.search(text)):
            return self.recovery_summary()+hint(self.view_error)
        if self.last_error or self.recovery:
            sent = f"这次已发出 {self.sent_inputs} 次网页输入，后续步骤未完成。" if self.dispatched else "这轮网页操作没有完成。"
            # Unverified model text must not replace or embellish the driver's diagnosis.
            code=self.last_error or self.recovery
            if code=="INVALID_ARGUMENT":
                return sent+"工具参数没有通过检查。可以按工具卡标出的步骤修正，我会先核对已执行的部分。"
            next_step="告诉我继续时，我会先核对页面，不重发先前输入。" if self.dispatched else ""
            return sent+hint(code)+next_step
        if not self.browser_record and TOOL_CLAIM.search(text):
            return "这轮没有浏览器工具调用记录，无法确认网页状态或操作结果。"
        if self.intent == "capture" and not self.captured:
            return "本轮没有取得可打开的截图。"
        if self.intent == "observe" and not (self.observed or self.analyzed):
            return "本轮没有读取到当前网页。"
        if self.intent == "navigate" and self.mode=="ask" and not self.navigated:
            return "当前是禁止执行模式，未发出导航。可切换到询问执行或自由执行。"
        if self.intent == "navigate" and not (self.navigated or self.dispatched or self.observed):
            return "本轮没有核实目标网页是否已打开。"
        if not self.clicked and ACTION_CLAIM.search(text):
            return "这轮没有可核实的点击记录，无法确认网页操作结果。"
        if not (self.clicked or self.navigated) and (self.wants_click or COMPLETION.search(text)):
            if self.mode == "ask":
                return "当前是禁止执行模式，没有点击。可以在输入栏切换到询问执行或自由执行。"
            return "这轮没有可核实的点击记录。请保持目标页面可见，再指定要点的入口。"
        if (self.dispatched or self.navigated) and not (self.observed or self.analyzed):
            return "已发送网页操作，还没有读取操作后的页面，无法确认结果。告诉我继续时，我会先核对当前页面。"
        if not (self.observed or self.analyzed) and PAGE_CLAIM.search(text):
            return "这轮没有取得当前页面的观察结果，暂时无法确认页面内容。"
        if SCREEN_CLAIM.search(text) and not self.analyzed:
            return "本轮没有分析当前网页的画面，无法确认画面内容。"
        return text


def stop_browser_loop(wrapper, _results):
    evidence=wrapper.context.browser_evidence
    reason=(evidence.reply_only or evidence.stop_reason) if evidence else ""
    return ToolsToFinalOutputResult(bool(reason),reason or None)
