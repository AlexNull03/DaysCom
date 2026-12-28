"""Bound the main agent's working context independently of conversation lifetime."""
import asyncio
import json
from agents.run_config import ModelInputData

from agents.agent import ToolsToFinalOutputResult
from .browser_evidence import browser_history, stop_browser_loop
from .errors import Failure
from .providers import remote_error


class WebFollowups:
    """Additional user messages for one live run, never a second browser owner."""
    def __init__(self, answer_id, model_id, budget):
        self.answer_id=answer_id
        self.model_id=model_id
        self.pending=asyncio.Event()
        self.messages={}
        self.after_call={}
        self.budget=budget
        self.closed=False
        self.timeline=None

    def add(self, store, conv, params, body, client_id):
        if self.closed or params.get("model_id")!=self.model_id:
            raise Failure("CONFLICT","任务已结束或模型已切换。草稿已保留，请按当前设置重新发送。")
        if client_id in self.messages:
            key,prior=self.messages[client_id]
            if prior!=body:
                raise Failure("CONFLICT","发送编号已使用。")
            return key,conv["draft_rev"]
        cost=estimate_tokens(body)+8
        if cost>self.budget:
            raise Failure("CONTEXT_LIMIT","补充内容已超出本次可用上下文，草稿已保留。")
        from .storage import identifier,now
        key=identifier()
        with store.db as db:
            ordinal=store.one("SELECT ordinal FROM message WHERE id=? AND conversation_id=? AND status='streaming'",
                              self.answer_id,conv["id"])["ordinal"]
            db.execute("UPDATE message SET ordinal=ordinal+1 WHERE id=?",(self.answer_id,))
            db.execute("INSERT INTO message VALUES(?,?,?,?,?,?,?)",
                       (key,conv["id"],ordinal,"user",body,"completed",now()))
            db.execute("UPDATE conversation SET updated=?,draft='',draft_rev=draft_rev+1 WHERE id=?",(now(),conv["id"]))
            if self.timeline:
                # The separate user row is authoritative. This marker locates it
                # between the assistant's earlier and later words in both UIs.
                self.timeline.append("followup",key=key)
                self.timeline.save(db,self.answer_id)
        self.budget-=cost
        self.messages[client_id]=(key,body)
        self.pending.set()
        return key,conv["draft_rev"]+1

    def include(self,data):
        if not self.messages:
            return data
        # Place each message once, just after the completed tool exchange at
        # which it first became available. Do not turn old requests into new
        # instructions every time the model finishes another action.
        positions={item.get("call_id"):n+1 for n,item in enumerate(data.input)
                   if item.get("type")=="function_call_output"}
        last=next(reversed(positions),None)
        start=next((i+1 for i in range(len(data.input)-1,-1,-1)
                    if data.input[i].get("role")=="user"),0)
        additions={}
        for key,body in self.messages.values():
            anchor=self.after_call.setdefault(key,last)
            at=positions.get(anchor,start)
            additions.setdefault(at,[]).append({"role":"user","content":body})
        items=[]
        for i,item in enumerate(data.input):
            items.extend(additions.get(i,()))
            items.append(item)
        items.extend(additions.get(len(data.input),()))
        self.pending.clear()
        return ModelInputData(input=items,instructions=(data.instructions or "")+
                              "\n本轮用户可能在工具之间补充消息。按顺序回应，已处理的要求不要重复，用户要求停止时不再操作。")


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
        # A repeated code can refer to different arguments or unrelated targets.
        if code=="RESULT_UNKNOWN":
            context.tool_problem=code
            return ToolsToFinalOutputResult(True,"需要核对工具结果")
    return result


def estimate_tokens(text):
    # Providers use different tokenizers. Approximate 3 UTF-8 bytes per token.
    return (len(text.encode("utf-8"))+2)//3


def input_budget(model, max_tokens):
    capacity=model.get("context_limit") or 128_000
    reserve=max_tokens or min(4096,capacity//8)
    return capacity-reserve-min(8192,capacity//6)


def recent_messages(history, web, budget):
    """Return a suffix. Never remove the current request or modify stored messages."""
    rows=browser_history(history) if web else [
        {"role":row["role"],"content":row["body"]} for row in history]
    return fit_dialogue(rows,budget)

def fit_dialogue(rows,budget):
    """Receive SDK role/content pairs; the storage projection is already done."""
    start=len(rows)
    while start:
        size=estimate_tokens(rows[start-1]["content"])+8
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
    budget-=estimate_tokens(json.dumps(items[:user+1],ensure_ascii=False))
    # Walk whole model turns backwards. Never detach one parallel call from its reply.
    end=len(items)
    observations=0
    newest_frame=True
    last_state=None
    groups=[]
    while end>user+1:
        start=end
        while start>user+1 and items[start-1].get("type")=="function_call_output":
            start-=1
        while start>user+1 and items[start-1].get("type")!="function_call_output":
            start-=1
        group=items[start:end]
        calls={item.get("call_id"):item.get("name") for item in group if item.get("type")=="function_call"}
        state=current_state(group,calls)
        if state and state==last_state:
            end=start
            continue
        last_state=state
        for i,item in enumerate(group):
            if item.get("type")!="function_call_output" or calls.get(item.get("call_id")) not in (
                    "browser_action","browser_task","browser_view","browser_act_view"):
                continue
            output=item.get("output")
            if not isinstance(output,str):
                continue
            if calls.get(item.get("call_id")) in ("browser_view","browser_act_view") and '"vision":' in output:
                if not newest_frame:
                    group[i]=retire_frame(item)
                newest_frame=False
            if observations>=2:
                group[i]=compact_observation(group[i])
            elif any(field in output for field in ('"controls":','"structure":')):
                observations+=1
                # A complete replacement already contains every visible control.
                # Keep both pages for filtered, paginated or partial results.
                if '"controls_limited":' in output:
                    try:
                        payload=json.loads(output).get("data") or {}
                        if (payload.get("controls_limited") is False and not payload.get("controls_filtered") and
                                len(payload.get("controls",[]))==payload.get("controls_total")):
                            observations=2
                    except (ValueError,AttributeError,TypeError):
                        pass
        size=estimate_tokens(json.dumps(group,ensure_ascii=False,default=str))
        if groups and size>budget:
            break
        groups.append(group)
        budget-=size
        end=start
    data.input=items[:user+1]+[item for group in reversed(groups) for item in group]
    if end>user+1:
        data.instructions=(data.instructions or "")+"\n部分早期工具记录已省略。核对最新状态，禁止因记录省略而重做已发送的操作。"


def current_state(group,calls):
    """Only consecutive identical read-only snapshots are interchangeable."""
    if len(group)!=2 or list(calls.values())!=["state_query"]:
        return None
    try:
        reply=json.loads(group[1]["output"])
        if reply.get("ok"):
            return group[0].get("arguments"),reply.get("data")
    except (TypeError,ValueError,AttributeError,KeyError):
        pass
    return None


def retire_frame(item):
    """Retain the receipt and changes, never offer a stale credential as a target."""
    try:
        reply=json.loads(item["output"])
        data=reply.get("data")
        if not isinstance(data,dict) or not data.get("vision"):
            return item
        for key in ("vision","guidance","frame_trace","original_width","original_height",
                    "sample_width","sample_height","prepare_ms","capture_ms","page"):
            data.pop(key,None)
        data["previous_frame"]=True
        return {**item,"output":json.dumps(reply,ensure_ascii=False,separators=(",",":"))}
    except (TypeError,ValueError,AttributeError,KeyError):
        return item


def compact_observation(item):
    """Drop superseded page snapshots, keeping action receipts and failure details."""
    try:
        reply=json.loads(item["output"])
        data=reply.get("data")
        if not isinstance(data,dict):
            return item
        for row in [data,*data.get("steps",[])]:
            if any(key in row for key in ("controls","structure")):
                for key in ("controls","structure","surfaces","guidance"):
                    row.pop(key,None)
                row["previous_observation"]=True
        return {**item,"output":json.dumps(reply,ensure_ascii=False,separators=(",",":"))}
    except (TypeError,ValueError,AttributeError,KeyError):
        return item


def model_failure(exc):
    if isinstance(exc,Failure):
        return exc
    if isinstance(exc,TimeoutError):
        return Failure("TIMEOUT","这次模型请求超时了。",retryable=True)
    return remote_error(exc)


def add_usage(previous, counts):
    if not counts or not getattr(counts,"total_tokens",0):
        return previous
    usage=previous or {"input":0,"output":0,"total":0}
    entries=getattr(counts,"request_usage_entries",None)
    if entries:
        usage["last_input"]=entries[-1].input_tokens
    elif getattr(counts,"requests",1)==1:
        usage["last_input"]=counts.input_tokens
    else:
        usage.pop("last_input",None)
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
    elif error.code!="TOOL_ROUND_LIMIT":
        parts.append("你的消息已保留。我们可以先处理这个问题，再继续聊。")
    return "".join(parts)
