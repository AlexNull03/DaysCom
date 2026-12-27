"""Bound the main agent's working context independently of conversation lifetime."""
import json

from agents.agent import ToolsToFinalOutputResult
from .browser_evidence import browser_history, stop_browser_loop
from .errors import Failure
from .providers import remote_error


def after_tools(wrapper, results):
    context=wrapper.context
    result=stop_browser_loop(wrapper,results)
    if result.is_final_output:
        return result
    for item in results:
        try:
            output=json.loads(item.output)
            code=(output.get("error") or {}).get("code")
        except (TypeError,ValueError,AttributeError):
            code=None
        key=(item.tool.name,code)
        context.failure_count=context.failure_count+1 if code and key==context.failure_key else int(bool(code))
        context.failure_key=key
        if context.failure_count>=3 or code=="RESULT_UNKNOWN":
            context.tool_problem=code
            return ToolsToFinalOutputResult(True,"需要核对工具结果")
    return result


def input_budget(model, max_tokens):
    return min(model.get("context_limit") or 64_000, 64_000) - max_tokens - 2200


def recent_messages(history, web, budget):
    """Return a suffix. Never remove the current request or modify stored messages."""
    rows=browser_history(history) if web else [
        {"role":row["role"],"content":row["body"]} for row in history]
    start=len(rows)
    while start:
        size=len(rows[start-1]["content"].encode("utf-8"))
        if start<len(rows) and size>budget:
            break
        budget-=size
        start-=1
    if start and start<len(rows)-1 and rows[start]["role"]=="assistant":
        start+=1
    return rows[start:]


def trim_tool_history(data, budget):
    """Keep the latest complete tool exchanges, including calls made in parallel."""
    items=data.input
    if not items or items[-1].get("type")!="function_call_output":
        return
    user=next((i for i in range(len(items)-1,-1,-1) if items[i].get("role")=="user"),None)
    if user is None:
        return
    budget-=len(json.dumps(items[:user+1],ensure_ascii=False).encode("utf-8"))
    start=len(items)
    for i in range(len(items)-1,user,-1):
        item=items[i]
        if item.get("type")=="function_call_output" and i+1<len(items) and items[i+1].get("type")!="function_call_output":
            if budget<0 or len(items)-i>64:
                break
        budget-=len(json.dumps(item,ensure_ascii=False,default=str).encode("utf-8"))
        start=i
    if start>user+1:
        data.input=items[:user+1]+items[start:]
        data.instructions=(data.instructions or "")+"\n部分早期工具记录已省略。核对最新状态，禁止因记录省略而重做已发送的操作。"


def model_failure(exc):
    if isinstance(exc,Failure):
        return exc
    if isinstance(exc,TimeoutError):
        return Failure("TIMEOUT","这次模型请求超时了。",retryable=True)
    return remote_error(exc)


def add_usage(previous, counts):
    if not counts or not counts.total_tokens:
        return previous
    usage=previous or {"input":0,"output":0,"total":0}
    usage["input"]+=counts.input_tokens
    usage["output"]+=counts.output_tokens
    usage["total"]+=counts.total_tokens
    return usage


def local_reply(error, timeline, evidence):
    """Explain a failed turn even when a second model request is impossible."""
    parts=[str(error)]
    if evidence and (evidence.dispatched or evidence.navigated):
        parts.append("已发出的网页操作我没有重做。我们可以从当前页面核对结果再继续。")
    elif evidence and evidence.scrolled:
        parts.append("我只尝试了滚动，还没确认目标。可以从眼前的画面继续。")
    elif timeline.calls:
        parts.append("工具记录已保留。我们可以先核对刚才的进度，再从那里继续。")
    elif error.code in ("OFFLINE","TIMEOUT","SERVICE_ERROR","EMPTY_RESPONSE","RUN_FAILED"):
        parts.append("你的消息还在，等服务恢复后可以继续聊。")
    return "".join(parts)
