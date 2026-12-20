import asyncio
import json
from dataclasses import dataclass, replace
from urllib.parse import urlsplit

from agents import FunctionTool

from .errors import Failure, result
from .providers import client_for, model_code, remote_error
from .storage import identifier, now
from .workspace import checked_execute, preview, workspace_root


@dataclass
class ToolContext:
    service: object
    run_id: str
    mode: str
    online: bool
    provider: dict
    client: object
    model: str
    epoch: int
    role: str = "主智能体"
    allow_files: bool = True
    web: dict | None = None
    scene: str | None = None
    conversation: str | None = None


@dataclass(frozen=True)
class Definition:
    name: str
    description: str
    operation: str
    fields: dict


PATH = {"type": "string", "description": "相对于用户选定工作目录的路径。目录列表用 . 表示根。"}
DEFINITIONS = (
    Definition('net_lookup','联网后使用独立检索 Tavily、网页正文 Firecrawl 或 MinerU URL 解析任务。需要单独凭据、联网开关和确认。','net_lookup',{
        'service':{'type':'string','enum':['Tavily','Firecrawl','MinerU']},
        'value':{'type':'string','description':'检索词或公开 HTTPS 文档网址'},
    }),
    Definition('memory_search','只读查找当前会话和用户确认可以共享的记忆。仅用于相关的历史问题，返回最多八条及来源。','memory_search',{'query':{'type':'string','description':'需要回忆的关键词'}}),
    Definition('memory_fragment','按允许的记忆编号分段读取用户来源，最多 3000 字符。来源失效时拒绝。','memory_fragment',{'id':{'type':'string','description':'记忆编号'},'cursor':{'type':'string','description':'分段起始字符，首次为 0'}}),
    Definition('state_query','只读查询本会话尚未过期的近期状态与有效期。','state_query',{}),
    Definition('reader_current_page','经授权读取提问时的文档页码、当前页最多 12000 字符的原文和前 100 个批注摘要。图片只给位置，不含画面。权限关闭返回 PERMISSION_DENIED。','reader',{}),
    Definition("planner_query", "在已挂载的日历或日记界面查询。需要相应读取授权和用户确认，按日期查询。最多返回 20 项。", "planner_query", {
        "kind":{"type":"string","enum":["calendar","diary"]},
        "day":{"type":"string","description":"YYYY-MM-DD 格式的日期"},
        "zone":{"type":"string","description":"如 Asia/Shanghai 的 IANA 时区"},
    }),
    Definition("planner_change", "经用户确认创建、编辑、删除日程或仅 AI 署名的日记。需执行模式和场景写权限。更新删除需原 id、revision。", "planner_change", {
        "kind":{"type":"string","enum":["calendar","diary"]},
        "payload":{"type":"string","description":"JSON 对象。日程含 title、start、end (YYYY-MM-DDTHH:mm)、zone。日记含 day (YYYY-MM-DD)、body、tags。修改重复日程还需 scope (one/future/series)、occurrence。删除需 delete=true。"},
    }),
    Definition("browser_action", "在已挂载且已授权的当前网页读取或操作普通控件。先 observe 获取目标；切换标签或来源须重新授权。禁止操作登录、凭据和敏感行为。", "browser", {
        "action": {"type":"string", "enum":["observe", "click", "scroll", "input", "select"], "description":"观察、点击、滚动、填写非敏感文本或选择"},
        "target": {"type":"string", "description":"观察结果中的控件编号和名称，观察或滚动时填空字符串"},
        "value": {"type":"string", "description":"普通文本、选项值、up 或 down，无内容时填空字符串"},
    }),
    Definition("video_position", "读取本次提问时刻获准的视频名称、播放时间和总时长，单位毫秒。只描述位置。未授权时返回 PERMISSION_DENIED。", "video_position", {}),
    Definition("video_analyze", "将挂载视频交给已配置的原生视频理解模型，回答问题并返回素材时间范围。范围最长 60 秒、文件最多 16 MiB。start_ms 和 end_ms 同为 -1 时分析完整文件。", "video_analyze", {
        "start_ms": {"type": "integer", "description": "起点毫秒，-1 表示整段"},
        "end_ms": {"type": "integer", "description": "终点毫秒，-1 表示整段"},
        "question": {"type": "string", "description": "需要分析的问题"},
    }),
    Definition("document_analyze", "将挂载文档的 PDF 交给已配置的原生文件模型。最多 16 MiB。原文含图表时优先标明页码。", "document_analyze", {
        "question": {"type": "string", "description": "需要分析的问题"},
    }),
    Definition("workspace_list", "查看允许目录的内容。最多返回 200 项。需要用户确认，越界返回 PATH_OUTSIDE_SCOPE。", "list", {"path": PATH}),
    Definition("workspace_read", "读取 UTF-8 文本或提取 DOCX、PPTX、PDF 正文。最多 4 MiB 和 20,000 字符。需确认，找不到时返回 NOT_FOUND。", "read", {"path": PATH}),
    Definition("workspace_mkdir", "在选定工作区创建目录。仅执行模式且用户确认。父目录必须存在。", "mkdir", {"path": PATH}),
    Definition("workspace_write", "写入 UTF-8 文本或生成新的 DOCX、PPTX、PDF，也可将代码保存为待审文件。最多 20,000 字符。执行模式且需确认。富文本不覆盖。", "write",
               {"path": PATH, "text": {"type": "string", "description": "完整内容。PPTX 中每页首行为标题，换页用 form feed。"},
                "overwrite": {"type": "boolean", "description": "是否允许覆盖已存在的 UTF-8 文本。"}}),
    Definition("workspace_move", "在选定工作区内移动文件且不覆盖目标。执行模式且需确认。目标变更返回 STALE_TARGET。", "move",
               {"path": PATH, "destination": {**PATH, "description": "工作区内尚不存在的目标文件路径。"}}),
    Definition("workspace_delete", "永久删除工作区单个文件或空目录。执行模式且需用户确认。不会递归删除。", "delete", {"path": PATH}),
    Definition("net_provider_search", "经用户同意用已配置供应商实际联网检索公开信息。需开启本轮联网。返回文本和网页引用，接口未配置时返回 CONFIG_REQUIRED。", "search",
               {"query": {"type": "string", "description": "不包含本地私有内容的公开搜索问题，最多 500 字符。"}}),
)

WRITES = {"write", "move", "delete", "mkdir"}


def build_tools(allowed=None, *, role=None):
    def register(definition):
        async def invoke(wrapper, raw):
            context = replace(wrapper.context, role=role, allow_files=False) if role else wrapper.context
            executor = context.service.tools
            def rejected(code, message):
                trace = identifier()
                executor.audit(context, definition.name, trace, "rejected", code)
                return json.dumps(result(error=Failure(code, message), trace_id=trace), ensure_ascii=False)
            if allowed is not None and definition.name not in allowed:
                return rejected('PERMISSION_DENIED','本次委派仅限指定的只读范围。')
            try:
                if len(raw) > 100_000:
                    raise ValueError()
                args = json.loads(raw)
                if not isinstance(args, dict) or args.keys() != definition.fields.keys():
                    raise ValueError()
                expected_types = {"string": str, "boolean": bool, "integer": int}
                for name, field in definition.fields.items():
                    if type(args[name]) is not expected_types[field["type"]]:
                        raise ValueError()
            except (ValueError, TypeError):
                return rejected("INVALID_ARGUMENT", "工具参数与定义不符。")
            response = await executor.invoke(context, definition, args)
            return json.dumps(response, ensure_ascii=False)

        return FunctionTool(
            name=definition.name, description=definition.description + " 返回 ok、data、error 和脱敏诊断编号。",
            params_json_schema={"type": "object", "properties": definition.fields,
                                "required": list(definition.fields), "additionalProperties": False},
            on_invoke_tool=invoke,
        )
    return [register(definition) for definition in DEFINITIONS]


@dataclass
class Approval:
    run_id: str
    epoch: int
    decision: asyncio.Future


class ToolExecution:
    def __init__(self, service):
        self.service = service
        self.pending = {}
        self.lock = asyncio.Lock()

    def emit_approval(self, context, trace, title, details):
        approval = Approval(context.run_id, self.service.epoch, asyncio.get_running_loop().create_future())
        self.pending[trace] = approval
        self.service.emit("approval", approval_id=trace, run_id=context.run_id, title=title, details=details)

        async def wait():
            try:
                approved = await asyncio.wait_for(approval.decision, timeout=120)
                if not approved:
                    raise Failure("PERMISSION_DENIED", "用户拒绝了本次工具调用。")
            except TimeoutError:
                raise Failure("APPROVAL_EXPIRED", "确认已过期，请重新申请。") from None
            finally:
                self.pending.pop(trace, None)
                self.service.emit("approval.closed", approval_id=trace, run_id=context.run_id)
        return wait()

    def decide(self, approval_id, approved):
        action = self.pending.get(approval_id)
        if not action or action.epoch != self.service.epoch or action.decision.done():
            raise Failure("APPROVAL_EXPIRED", "该操作已处理或过期。")
        action.decision.set_result(approved is True)
        return {"answered": True}

    def audit(self, context, name, trace, decision, code):
        if context.epoch != self.service.epoch:
            return
        db = self.service.storage.db
        with db:
            db.execute("INSERT INTO audit VALUES(?,?,?,?,?,?,?)",
                       (trace, now(), context.run_id, context.role, name, decision, code))

    def root(self):
        configured = self.service.storage.pref("workspace")
        if not configured:
            raise Failure("CONFIG_REQUIRED", "请先通过系统目录选择器设定工作区。")
        return workspace_root(configured, self.service.storage.home)

    async def invoke(self, context, definition, args):
        trace = identifier()
        code, decision = "OK", "completed"
        try:
            if context.epoch != self.service.epoch or context.run_id not in self.service.runs:
                raise Failure("PERMISSION_DENIED", "任务已停止。")
            if definition.operation == 'net_lookup':
                data=await self.service.net_lookup(args['service'],args['value'],trace,context)
            elif definition.operation in ('memory_search','memory_fragment','state_query'):
                if not context.conversation:
                    raise Failure('PERMISSION_DENIED','没有可访问的会话。')
                if definition.operation == 'memory_fragment':
                    await self.emit_approval(context,trace,'读取并发送记忆来源片段',{'external':context.provider['base_url'],'query':args['id']})
                    data=self.service.fragment(context.conversation,args['id'],int(args['cursor']))
                else:
                    data=self.service.recall(context.conversation,args.get('query','')[:300],recent=definition.operation=='state_query')
            elif definition.operation == 'reader':
                snapshot = self.service.reading_contexts.get(context.run_id)
                if self.service.storage.pref('reader.read') != 'on':
                    raise Failure('PERMISSION_DENIED','请先开启本文件的 AI 伴读权限。')
                if not snapshot:
                    raise Failure('CONTEXT_REQUIRED', '请先把打开的文档挂载到当前会话。')
                data = {k:snapshot[k] for k in ('page','text','name','annotations')}
            elif definition.operation in ('planner_query','planner_change'):
                data = await self.planner(context, definition.operation, args, trace)
            elif definition.operation == "browser":
                data = await self.browser(context, args, trace)
            elif definition.operation == "video_position":
                video = self.service.video_contexts.get(context.run_id)
                if video is None:
                    raise Failure("CONTEXT_REQUIRED", "请把打开的视频挂载到当前会话，并允许读取播放位置。")
                data = {key: video[key] for key in ("name", "time_ms", "duration_ms", "captured_at")}
            elif definition.operation in ("video_analyze", "document_analyze"):
                data = await self.analyze_media(context, definition.operation, args, trace)
            elif definition.operation == "search":
                data = await self.search(context, args, trace)
            else:
                data = await self.file(context, definition, args, trace)
            return result(data, trace_id=trace)
        except Failure as error:
            code, decision = error.code, "rejected"
            return result(error=error, trace_id=trace)
        except asyncio.CancelledError:
            code, decision = "CANCELLED", "cancelled"
            raise
        except Exception:
            code, decision = "TOOL_FAILED", "failed"
            return result(error=Failure(code, "工具执行中断，请重新检查目标。"), trace_id=trace)
        finally:
            self.audit(context, definition.name, trace, decision, code)

    async def analyze_media(self, context, operation, args, trace):
        video = operation == "video_analyze"
        kind = "video" if video else "file"
        snapshots = self.service.video_contexts if video else self.service.reading_contexts
        snapshot = snapshots.get(context.run_id)
        if not snapshot:
            raise Failure("CONTEXT_REQUIRED", "当前会话缺少获准的挂载资料。")
        if not video and self.service.storage.pref('reader.read') != 'on':
            raise Failure("PERMISSION_DENIED", "AI 伴读授权已关闭。")
        model, provider = self.service.resolve_purpose(kind)
        question = args["question"].strip()
        if not question or len(question) > 3400:
            raise Failure("INVALID_ARGUMENT", "问题须为 1–3400 字符。")
        start, end = args.get("start_ms", -1), args.get("end_ms", -1)
        whole = start == end == -1
        if video and not whole and (not 0 <= start < end <= snapshot["duration_ms"] or end - start > 60000):
            raise Failure("INVALID_ARGUMENT", "片段须在视频内且不超过 60 秒。")
        target = "整份文件" if whole else f"{start / 1000:g}–{end / 1000:g} 秒"
        await self.emit_approval(context, trace, "发送视频素材" if video else "发送 PDF 原件", {
            "external": provider["base_url"], "query": f"{snapshot['name']} · {target}",
        })
        def check():
            if snapshots.get(context.run_id) is not snapshot or (not video and self.service.storage.pref('reader.read') != 'on'):
                raise Failure("STALE_TARGET", "挂载资料已更换或授权已撤销。")
            if self.service.resolve_purpose(kind) != (model, provider):
                raise Failure("STALE_TARGET", "资料理解模型已更换，请重新发起。")
        check()
        pending = asyncio.get_running_loop().create_future()
        self.service.media_requests[trace] = pending
        try:
            self.service.emit("media.request", trace=trace, source="video" if video else "reader", id=snapshot["id"],
                              start=None if whole else start, end=None if whole else end)
            reply = await asyncio.wait_for(pending, 110)
            artifact = reply.get("data")
            if not artifact:
                raise Failure("MEDIA_UNAVAILABLE", reply.get("error") or "当前素材无法读取。")
            check()
            data = await self.service.extensions_media({
                "kind": kind, "model": model["id"], "endpoint": provider["base_url"],
                "path": artifact["path"], "question": f"{question}\n素材范围：{target}。",
            })
            check()
            return {**data, **{k: artifact[k] for k in ("start_ms", "end_ms") if k in artifact}}
        finally:
            self.service.media_requests.pop(trace, None)
            self.service.emit("media.release", trace=trace)

    async def file(self, context, definition, args, trace):
        operation = definition.operation
        if not context.allow_files or operation in WRITES and context.mode != "execute":
            raise Failure("PERMISSION_DENIED", "当前角色或提问模式没有此项文件权限。")
        root = self.root()
        snapshot = preview(root, operation, args)
        description = {"read": "读取文件并把结果交给所选模型", "list": "列出目录并把结果交给所选模型",
                       "write": "保存文件", "mkdir": "创建目录", "move": "移动文件", "delete": "永久删除"}
        details = {"location": str(root), "paths": [str(p.relative_to(root)) for p in snapshot["paths"]]}
        if operation in ("read", "list"):
            details["external"] = context.provider["base_url"]
        if operation == "write":
            details["chars"] = len(args["text"])
            details["content"] = args["text"]
            details["overwrite"] = args["overwrite"] and snapshot["versions"][0] is not None
        await self.emit_approval(context, trace, description[operation], details)
        async with self.lock:
            if (context.epoch != self.service.epoch or root != self.root()
                    or context.run_id not in self.service.runs):
                raise Failure("STALE_TARGET", "工作区或任务已变化。")
            return await self.perform(root, operation, args, snapshot)

    @staticmethod
    async def perform(root, operation, args, snapshot):
        job = asyncio.create_task(asyncio.to_thread(checked_execute, root, operation, args, snapshot))
        try:
            return await asyncio.shield(job)
        except asyncio.CancelledError:
            # An already dispatched local write finishes before the profile can switch.
            await asyncio.gather(job, return_exceptions=True)
            raise

    async def planner(self, context, operation, args, trace):
        from datetime import date, timedelta
        kind = args['kind']
        writing = operation == 'planner_change'
        key = kind + ('.write' if writing else '.read')
        def check():
            if (context.epoch != self.service.epoch or context.scene != kind or kind not in ('calendar','diary')
                    or writing and context.mode != 'execute' or self.service.storage.pref(key) != 'on'):
                raise Failure('PERMISSION_DENIED','请在对应界面授权本次读取或写入。')
        check()
        label = '日记' if kind == 'diary' else '日程'
        if writing:
            payload = json.loads(args['payload'])
            if not isinstance(payload,dict) or len(args['payload']) > 15000:
                raise Failure('INVALID_ARGUMENT','写入参数无效。')
            if payload.get('id') and kind == 'calendar' and not payload.get('scope'):
                raise Failure('INVALID_ARGUMENT','更新日程时须指定范围。')
            action = '删除' if payload.get('delete') else '修改' if payload.get('id') else '新建'
            await self.emit_approval(context,trace,action+label,{'query':json.dumps(payload,ensure_ascii=False,indent=2)})
            check()
            if kind == 'diary':
                return self.service.diary_change(payload,actor='ai')
            return self.service.calendar_change(payload)
        day = date.fromisoformat(args['day'])
        await self.emit_approval(context,trace,'读取并发送'+label,{'query':str(day),'external':context.provider['base_url']})
        check()
        if kind == 'diary':
            rows = self.service.diary_query({'day':str(day)})['entries']
        else:
            rows = self.service.calendar_query({'from':str(day),'to':str(day+timedelta(days=1)),'zone':args['zone']})
        return {'entries':rows[:20],'truncated':len(rows)>20}

    async def browser(self, context, args, trace):
        grant = context.web
        reading = args["action"] == "observe"
        if not grant:
            raise Failure("CONTEXT_REQUIRED", "请打开网页、挂载当前会话并开启网页读取或 Browser Use。")
        if not (grant["read"] if reading else grant["write"]):
            raise Failure("PERMISSION_DENIED", "请开启对应的网页权限。")
        if len(args["target"]) > 120 or len(args["value"]) > 500:
            raise Failure("INVALID_ARGUMENT", "网页操作内容超出范围。")
        future = asyncio.get_running_loop().create_future()
        self.service.browser_requests[trace] = future
        try:
            self.service.emit("browser.action", trace=trace, run_id=context.run_id, grant=grant, args=args)
            response = await asyncio.wait_for(future, 120)
            if not response.get("data"):
                raise Failure("STALE_TARGET", response.get("reason") or "网页、权限或目标发生变化。")
            return response["data"]
        except TimeoutError:
            raise Failure("RESULT_UNKNOWN", "网页操作未及时返回，请先核对页面。") from None
        finally:
            self.service.browser_requests.pop(trace, None)

    async def search(self, context, args, trace):
        query = args.get("query", "").strip()
        if not query or len(query) > 500:
            raise Failure("INVALID_ARGUMENT", "搜索问题须为 1–500 个字符。")
        if not context.online:
            raise Failure("NETWORK_DISABLED", "本轮联网已关闭。请在聊天输入处打开联网。")
        model, provider = self.service.resolve_purpose("search")
        await self.emit_approval(context, trace, "向模型服务提交联网搜索", {
            "external": provider["base_url"], "query": query,
        })
        if self.service.resolve_purpose("search") != (model, provider):
            raise Failure("STALE_TARGET", "搜索模型或供应商已更换，请重新发起。")
        try:
            async with client_for(provider) as client:
                return await provider_search(client, provider, model_code(provider["base_url"], model["remote_id"]), query)
        except Failure:
            raise
        except Exception as error:
            raise remote_error(error) from None


async def provider_search(client, provider, model, query):
    """Send only the approved query to the selected search model."""
    openrouter = urlsplit(provider["base_url"]).hostname == "openrouter.ai"
    if provider["protocol"] == "responses":
        search_tool = {"type": "openrouter:web_search", "parameters": {"max_results": 5}} if openrouter else {"type": "web_search"}
        response = await client.responses.create(
            model=model, input=query, tools=[search_tool], tool_choice="required",
            max_output_tokens=1500, store=False,
        )
        if not any(item.type == "web_search_call" and item.status == "completed" for item in response.output):
            raise Failure("SEARCH_INCOMPLETE", "没有收到已完成的联网搜索。")
        sources = []
        for item in response.output:
            if item.type == "message":
                for part in item.content:
                    for annotation in getattr(part, "annotations", []):
                        if annotation.type == "url_citation" and annotation.url.startswith(("https://", "http://")):
                            source = {"title": annotation.title, "url": annotation.url}
                            if source not in sources:
                                sources.append(source)
        return {"answer": response.output_text[:6000], "sources": sources[:12]}

    if openrouter:
        options = {"plugins": [{"id": "web", "max_results": 5}]}
    else:
        options = {"enable_search": True, "include_tool_usage": True,
                   "search_options": {"search_strategy": "max", "forced_search": True}}
    response = await client.chat.completions.create(
        model=model, messages=[{"role": "user", "content": query}], max_tokens=1500, extra_body=options,
    )
    message = response.choices[0].message if response.choices else None
    answer = message.content if message else None
    if not isinstance(answer, str) or not answer.strip():
        raise Failure("EMPTY_RESPONSE", "搜索模型没有返回正文。")
    if openrouter:
        annotations = message.model_dump().get("annotations") or []
        sources = [item.get("url_citation", {}) for item in annotations if item.get("type") == "url_citation"]
        sources = [{"title": item.get("title", ""), "url": item["url"]} for item in sources
                   if isinstance(item.get("url"), str) and item["url"].startswith(("https://", "http://"))]
        if not sources:
            raise Failure("SEARCH_INCOMPLETE", "未收到网关提供的引用，无法核对检索结果。")
        return {"answer": answer[:6000], "sources": sources[:12]}
    usage = response.usage.model_dump() if response.usage else {}
    count = ((usage.get("x_tools") or {}).get("search") or {}).get("count", 0)
    if not isinstance(count, int) or count < 1:
        raise Failure("SEARCH_INCOMPLETE", "服务未返回已执行搜索的计数。")
    return {"answer": answer[:6000], "sources": [], "search_count": count,
            "note": "该兼容接口没有提供结构化网页来源。"}
