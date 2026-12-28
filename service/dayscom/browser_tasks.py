"""Run typed browser action batches against the active Electron target."""
import asyncio
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

from .errors import Failure
from .storage import identifier


ACTIONS = ("observe", "open", "click", "type", "tabs", "new_tab", "switch_tab", "close_tab","refresh","back","forward",
           "key", "point", "scroll", "wait_input", "wait_text")
AX_NODE = re.compile(r'(?m)^\s*\*?\[(\d+)\]\s+[\w-]+(?: "([^"\n]+)")?')
READS = {"observe", "tabs", "wait_input", "wait_text"}
WORKSPACE = {
    "open": "chrome_address", "tabs": "chrome_list", "new_tab": "chrome_new",
    "switch_tab": "chrome_switch", "close_tab": "chrome_close",
    "refresh":"chrome_refresh","back":"chrome_back","forward":"chrome_forward",
}
NAMED_KEYS = ("ArrowLeft","ArrowUp","ArrowRight","ArrowDown","Space","Enter","Escape","Tab",
              "Backspace","PageUp","PageDown","Home","End")
KEY_NAMES = {key.lower():key for key in NAMED_KEYS}
KEY_NAMES.update(left="ArrowLeft",right="ArrowRight",up="ArrowUp",down="ArrowDown",esc="Escape")
CORRECTIONS = {
    "shape":"每步只传 action、target 和 value，均为字符串。无内容的字段填空字符串。",
    "scroll":"target 留空，value 填 up、down 或 1–99999999 像素。向上用负数，例如 -400。",
    "key":"target 填单个英文字母、数字或 " + "、".join(NAMED_KEYS)+"。短按时 value 留空。",
    "hold":"value 留空表示短按，也可填 0–60000 毫秒，例如 80。",
    "wait":"value 填 1–86400 的整数秒数。wait_text 的 target 填要等的文字。",
    "open":"value 填网址或搜索词。",
    "target":"target 不能为空。控件用本次观察的编号，切换或关闭标签用 tabs 返回的编号。",
    "point":"target 填本次直读的 vision.id，value 填送达图像中的像素坐标，例如 320,240。",
    "control":"使用最近 browser_task 观察中 [数字] 的数字或唯一全名。输入后先 observe 再选下一目标。不要重发此前已完成的步骤。",
    "settle":"settle_ms 填等待页面更新的毫秒数，0–60000，例如 350。",
    "point_once":"一批只能有一个 point，整批尚未执行。请改用 browser_act_view 发送一次 visual_click，核对返回的新图后再用新 vision.id。",
}


class BrowserArgumentError(Failure):
    """Only these fixed explanations may be shown in a saved tool card."""
    def __init__(self, step, field, rule):
        self.step, self.field, self.rule = step, field, rule
        message=f"第 {step} 步 {field} 有误。"+CORRECTIONS[rule]
        super().__init__("INVALID_ARGUMENT",message,stage="browser.arguments",retryable=True)


def scroll_value(value, index=1):
    value=value.strip().lower()
    if value in ("up","down"):
        return value
    value=value.removesuffix("px").strip()
    if re.fullmatch(r"[+-]?[0-9]{1,8}",value) and int(value)!=0:
        return str(int(value))
    raise BrowserArgumentError(index,"value","scroll")


def validated_step(raw, index):
    if (not isinstance(raw,dict) or not raw.keys()<={"action","target","value"} or
            raw.get("action") not in ACTIONS):
        raise BrowserArgumentError(index,"steps","shape")
    step={"target":"","value":"",**raw}
    if step["action"] in ("scroll","key","wait_text","wait_input") and type(step["value"]) is int:
        step["value"]=str(step["value"])
    if (any(not isinstance(value,str) for value in step.values()) or
            len(step["target"])>4096 or len(step["value"])>100_000):
        raise BrowserArgumentError(index,"steps","shape")
    action,target,value=step["action"],step["target"].strip(),step["value"]
    step["target"]=target
    if action=="scroll":
        if target:
            raise BrowserArgumentError(index,"target","scroll")
        step["value"]=scroll_value(value,index)
    elif action=="key":
        if not re.fullmatch("[a-zA-Z0-9]",target) and target.lower() not in KEY_NAMES:
            raise BrowserArgumentError(index,"target","key")
        step["target"]=KEY_NAMES.get(target.lower(),target)
        if value and (not re.fullmatch("[0-9]{1,5}",value) or int(value)>60000):
            raise BrowserArgumentError(index,"value","hold")
    elif action in ("wait_input","wait_text"):
        if action=="wait_text" and not target:
            raise BrowserArgumentError(index,"target","wait")
        if not re.fullmatch(r"[1-9][0-9]{0,4}",value) or int(value)>86400:
            raise BrowserArgumentError(index,"value","wait")
    elif action=="open" and not value.strip():
        raise BrowserArgumentError(index,"value","open")
    elif action in ("click","type","close_tab","switch_tab") and not target:
        raise BrowserArgumentError(index,"target","target")
    elif action=="point" and (not target or not re.fullmatch(r"[0-9]{1,5},[0-9]{1,5}",value)):
        raise BrowserArgumentError(index,"target" if not target else "value","point")
    return step


class BrowserTasks:
    def __init__(self, tools):
        self.tools = tools
        self.in_use = set()
        self.observations = {}

    async def run(self, context, args, trace):
        steps, goal = args["steps"], args["goal"].strip()
        if not goal or not steps:
            raise Failure("INVALID_ARGUMENT","请填写 goal，并在 steps 中提供至少一个步骤。",retryable=True,stage="browser.arguments")
        steps=[validated_step(step,i) for i,step in enumerate(steps,1)]
        has_point=False
        for i,step in enumerate(steps,1):
            if step["action"]=="point":
                if has_point:
                    raise BrowserArgumentError(i,"target","point_once")
                has_point=True
        if not context.web or not context.web.get("chrome"):
            raise Failure("CONTEXT_REQUIRED","请挂载网页会话并开启 Browser Use。")
        if context.run_id in self.in_use:
            raise Failure("BROWSER_TARGET_BUSY","本轮已有一组网页操作在执行。")
        changes=any(step["action"] not in READS for step in steps)
        if context.mode=="ask":
            if len(steps)==1 and steps[0]["action"]=="observe":
                page=await self.tools.browser(context,{"action":"observe","target":"","value":steps[0]["value"]},trace)
                return {"steps":[{"action":"observe","page":page,"observed":True}]}
            raise Failure("PERMISSION_DENIED","禁止执行模式只可查看当前网页。")
        self.in_use.add(context.run_id)
        process=None
        runtime_home=None
        output=[]
        try:
            if changes:
                await self.tools.authorize(context,trace,"执行一组网页操作",{
                    "query":goal+"\n"+"\n".join(
                        " ".join((step["action"],step["target"],step["value"])).strip() for step in steps
                    )
                },changes=True)
            if any(step["action"] in ("observe","type","click") for step in steps):
                runtime_home=TemporaryDirectory(prefix="dayscom-browser-use-")
                process=await self.start_worker(runtime_home.name)
            for index,step in enumerate(steps,1):
                try:
                    if context.followups and context.followups.pending.is_set():
                        raise Failure("FOLLOWUP_PENDING","收到用户补充，后续步骤尚未发出。先核对新消息。")
                    item=await self.step(context,process,step)
                except Failure as error:
                    if error.code=="INVALID_ARGUMENT" and step["action"] in ("click","type"):
                        error=BrowserArgumentError(index,"target","control")
                    if not output:
                        raise error
                    return {"steps":output,"state":"interrupted","reason":error.code,"failed_step":index,
                            "field":getattr(error,"field",None),"rule":getattr(error,"rule",None),
                            "sent_inputs":sum(bool(r.get("sent")) for r in output),
                            "detail":str(error),"recovery":f"第 {index} 步未完成，保留前 {index-1} 步。先重新观察或 browser_view 核对新图，禁止重发已派发的动作。"+str(error)}
                output.append(item)
            return {"steps":output,"state":"completed"}
        finally:
            try:
                if process and process.returncode is None:
                    process.kill()
                    await process.wait()
                await self.host(context,command="close")
            except (Failure,ProcessLookupError):
                pass
            finally:
                if runtime_home:
                    runtime_home.cleanup()
                self.in_use.discard(context.run_id)

    @staticmethod
    async def start_worker(runtime_home):
        root=Path(__file__).resolve().parents[2]
        vendors=(root/"browser-runtime",root/"artifacts"/"browser-use"/"runtime")
        library=next((path for path in vendors if (path/"browser_use"/"ax.py").is_file()),None)
        if library is None:
            raise Failure("BROWSER_ENGINE_UNAVAILABLE","开源 Browser Use 运行组件缺失，请完成安装。")
        env={key:value for key,value in os.environ.items() if key.upper() in {
            "SYSTEMROOT","WINDIR","SYSTEMDRIVE","TEMP","TMP","PATH"
        }}
        env.update(BH_HOME=runtime_home)
        process=await asyncio.create_subprocess_exec(
            sys.executable,"-I","-S","-B","-u","-X","utf8",str(Path(__file__).with_name("browser_use_worker.py")),
            str(library),stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,limit=1048576,cwd=runtime_home,env=env,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name=="nt" else 0,
        )
        try:
            async with asyncio.timeout(60):
                if (await receive(process)).get("ready") is not True:
                    raise Failure("BROWSER_ENGINE_UNAVAILABLE","无法启动开源 Browser Use 运行组件。")
            return process
        except (TimeoutError,Failure,asyncio.CancelledError) as error:
            if process.returncode is None:
                process.kill()
                await process.wait()
            if isinstance(error,TimeoutError):
                raise Failure("BROWSER_ENGINE_UNAVAILABLE","Browser Use 运行组件启动超时。") from None
            raise

    async def host(self, context, **driver):
        return await self.tools.browser_rpc(context,identifier(),{"driver":driver})

    async def step(self, context, process, step):
        action,target,value=step["action"],step["target"],step["value"]
        if action in WORKSPACE:
            result=await self.host(context,command="workspace",action=WORKSPACE[action],target=target,value=value)
            if action!="tabs":
                self.observations.pop(context.run_id,None)
            return {"action":action,**{key:result[key] for key in ("current","tabs","page") if key in result}}
        if action=="wait_input":
            await self.host(context,command="close")
            result=await self.tools.scene_wait(context,{"kind":"browser_input","seconds":int(value),"value":0},identifier())
            self.observations.pop(context.run_id,None)
            if result["status"]=="timeout":
                raise Failure("BROWSER_WAIT_TIMEOUT","等待期限内没有收到真人网页输入。")
            return {"action":action,**result}
        page=(await self.host(context,command="page"))["page"]
        if page["blank"]:
            raise Failure("CONTEXT_REQUIRED","当前是空白标签，可以先打开网址或搜索。")
        if action=="wait_text":
            def activity(active):
                self.tools.service.emit("scene.wait_activity",conversation_id=context.conversation,
                                        run_id=context.run_id,kind="browser",label="等待网页信号",active=active)
            activity(True)
            try:
                result=await self.host(context,command="wait_text",expected=page,text=target,milliseconds=int(value)*1000)
            finally:
                activity(False)
            self.observations.pop(context.run_id,None)
            if result["status"]=="timeout":
                raise Failure("BROWSER_WAIT_TIMEOUT","在等待期限内没有看到指定网页文字。")
            return {"action":action,**result}
        if action=="key":
            result=await self.host(context,command="key",expected=page,key=target,hold_ms=int(value or 0))
            self.observations.pop(context.run_id,None)
            return {"action":action,**result}
        if action=="scroll":
            result=await self.host(context,command="scroll",expected=page,
                                   pixels=value if value in ("up","down") else int(value))
            self.observations.pop(context.run_id,None)
            return {"action":action,**result}
        if action=="point":
            await self.host(context,command="close")
            result=await self.tools.browser_rpc(context,identifier(),{
                "args":{"action":"visual_click","target":target,"value":value}
            })
            self.observations.pop(context.run_id,None)
            return {"action":action,"sent":True,"detail":result.get("detail"),"page":page}
        node=None
        if action!="observe":
            previous=self.observations.get(context.run_id)
            if not previous or previous[0]!=(page["sequence"],page.get("input_sequence")):
                raise Failure("STALE_TARGET","请先观察当前页，再定位控件。")
            if re.fullmatch(r"\[\d+\]",target):
                target=target[1:-1]
            targets=[node_id for node_id,name in previous[1] if target==node_id or target and target==name]
            if len(targets)!=1:
                raise Failure("INVALID_ARGUMENT","请提供当前观察中唯一的控件编号或完整名称。")
            node=int(targets[0])
        text=await self.worker_call(context,process,page,{"action":action,"target":node,"value":value})
        if action=="observe":
            self.observations[context.run_id]=((page["sequence"],page.get("input_sequence")),AX_NODE.findall(text))
            view=await self.tools.browser_rpc(context,identifier(),{"args":{"action":"observe","target":"","value":""}})
            if view["sequence"]!=page["sequence"]:
                self.observations.pop(context.run_id,None)
                raise Failure("STALE_TARGET","结构观察期间活动网页发生变化。")
            return {"action":action,"observed":True,"page":page,"structure":text,
                    "structure_limited":"lines cut here" in text,
                    "guidance":"click/type 用本次 [数字] 的编号或唯一全名，输入后重新 observe。结构不全可用 browser_action 按名称筛选，画面判断用 browser_view。",
                    **{key:view[key] for key in ("headings","player","playerStatus","viewport","surfaces") if key in view}}
        self.observations.pop(context.run_id,None)
        return {"action":action,"sent":True,"verified":False,"detail":text,"page":page,
                "guidance":"输入已发，先核对页面。下一次 click/type 需要新的 observe。"}

    async def worker_call(self, context, process, page, request):
        await send(process,request)
        failed=None
        sent=False
        try:
            async with asyncio.timeout(180):
                while True:
                    message=await receive(process)
                    if "cdp" not in message:
                        if failed:
                            if sent and failed.code not in ("BROWSER_PAUSED","CANCELLED"):
                                raise Failure("RESULT_UNKNOWN","已发送网页输入，请先查看页面变化。")
                            raise failed
                        if "result" not in message and sent:
                            raise Failure("RESULT_UNKNOWN","已发送网页输入，但没有收到完成确认。请先核对结果。")
                        if "result" not in message:
                            raise Failure("INVALID_ARGUMENT","网页操作失败，请根据当前结构重新定位。")
                        return message["result"]
                    method=message["cdp"]
                    if not failed:
                        try:
                            reply=await self.host(context,command="cdp",expected=page,method=method,params=message["params"])
                            sent=sent or method.startswith("Input.")
                        except Failure as error:
                            if error.code not in ("BROWSER_DRIVER_ERROR","INVALID_ARGUMENT"):
                                failed=error
                            reply={"error":str(error)}
                    if failed:
                        reply={"error":str(failed)}
                    await send(process,reply)
        except Failure as error:
            if sent and error.code not in ("CANCELLED","BROWSER_PAUSED","RESULT_UNKNOWN"):
                raise Failure("RESULT_UNKNOWN","已发出网页输入，执行过程意外中断。请先核对结果。") from None
            raise
        except TimeoutError:
            raise Failure("RESULT_UNKNOWN" if sent else "PAGE_LOADING","网页驱动未及时返回，请核对当前页。") from None


async def send(process, content):
    try:
        process.stdin.write((json.dumps(content,ensure_ascii=True)+"\n").encode())
        await process.stdin.drain()
    except (ConnectionError, BrokenPipeError) as error:
        raise Failure("BROWSER_ENGINE_UNAVAILABLE","Browser Use 执行进程已退出。") from error


async def receive(process):
    line=await process.stdout.readline()
    if not line:
        raise Failure("BROWSER_ENGINE_UNAVAILABLE","Browser Use 执行进程已退出。")
    return json.loads(line)
