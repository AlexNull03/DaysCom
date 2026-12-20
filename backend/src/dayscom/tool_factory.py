from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from .approvals import ApprovalService
from .browser import BrowserAgentService
from .database import Database
from .diary import DiaryService
from .memory import MemoryService
from .documents import DocumentService
from .permissions import PermissionService
from .processes import ProcessService
from .reader import ReaderService
from .schedule import ScheduleService
from .tool_registry import ToolContext, ToolDefinition, ToolRegistry
from .video import VideoService
from .workspace import WorkspaceService


def schema(properties: dict, required: list[str] | None = None) -> dict:
    return {"type": "object", "properties": properties, "required": required or [], "additionalProperties": False}


def text(description: str) -> dict:
    return {"type": "string", "description": description}


def build_tool_registry(
    db: Database,
    permissions: PermissionService,
    approvals: ApprovalService,
    workspace: WorkspaceService,
    documents: DocumentService,
    processes: ProcessService,
    schedule: ScheduleService,
    diary: DiaryService,
    reader: ReaderService,
    video: VideoService,
    browser: BrowserAgentService,
    memory: MemoryService,
) -> ToolRegistry:
    registry = ToolRegistry(db, permissions, approvals)

    def add(name: str, description: str, permission: str, parameters: dict, handler, approval: bool = False) -> None:
        registry.register(ToolDefinition(name, description, permission, parameters, handler, approval))

    def current_time(_args: dict, _context: ToolContext) -> dict:
        now = datetime.now(ZoneInfo("Asia/Shanghai"))
        return {"dateTime": now.isoformat(), "timeZone": "Asia/Shanghai", "weekday": now.strftime("%A")}

    add("get_current_time", "获取用户当前的本地日期、时间和时区。询问现在几点或今天日期时使用。", "time.read", schema({}), current_time)
    add("workspace_list", "列出 Agent 工作目录内的文件和子目录。路径必须相对工作区。", "workspace.read", schema({"path": text("相对目录，默认 .")}), lambda a, c: workspace.list(a.get("path", ".")))
    add("workspace_read", "分块读取工作区文本文件。先读取返回的 nextCursor，再按需继续，不要一次假设读完全文。", "workspace.read", schema({
        "path": text("相对文件路径"), "cursor": {"type": "integer", "minimum": 0}, "maxChars": {"type": "integer", "minimum": 1, "maximum": 20000},
    }, ["path"]), lambda a, c: workspace.read(a["path"], a.get("cursor", 0), a.get("maxChars", 4000)))
    add("workspace_write", "创建或完整覆盖工作区文本文件。修改已有文件时先读取并携带 expectedHash，版本冲突时重新读取。", "workspace.write", schema({
        "path": text("相对文件路径"), "content": text("完整 UTF-8 正文"), "expectedHash": text("读取文件时取得的 SHA-256，可选"),
    }, ["path", "content"]), lambda a, c: workspace.write(a["path"], a["content"], a.get("expectedHash")))
    add("workspace_append", "向工作区文本文件末尾追加内容，不覆盖原内容。", "workspace.write", schema({"path": text("相对文件路径"), "content": text("追加正文")}, ["path", "content"]), lambda a, c: workspace.append(a["path"], a["content"]))
    add("workspace_move", "移动工作区内文件或目录；目标存在时拒绝覆盖。需要用户本次确认。", "workspace.write", schema({"source": text("源相对路径"), "destination": text("目标相对路径")}, ["source", "destination"]), lambda a, c: workspace.move(a["source"], a["destination"]), True)
    add("workspace_delete", "删除工作区内文件或目录，操作不可撤销，需要用户本次确认。", "workspace.write", schema({"path": text("待删除相对路径")}, ["path"]), lambda a, c: workspace.delete(a["path"]), True)
    add("file_read_document", "读取工作区中的 TXT、Markdown、DOCX、PPTX 或 PDF。PDF 可用 pageRange=1-5 限制页码。", "workspace.read", schema({"path": text("相对文件路径"), "pageRange": text("PDF 页码范围，如 1-5")}, ["path"]), lambda a, c: documents.read(a["path"], a.get("pageRange")))
    add("file_write_document", "在工作区写入 TXT、Markdown、JSON、DOCX、PPTX 或 PDF；内容使用简单段落和 Markdown 标题，不保留复杂原始排版。", "workspace.write", schema({"path": text("目标相对路径，扩展名决定格式"), "content": text("文档正文")}, ["path", "content"]), lambda a, c: documents.write(a["path"], a["content"]))
    add("code_execute", "执行工作区内已有 Python 脚本，返回退出码、输出和受管输出文件。先用 workspace_write 创建脚本。", "code.execute", schema({
        "entryPath": text("相对 .py 入口路径"), "args": {"type": "array", "items": {"type": "string"}}, "timeoutMs": {"type": "integer", "minimum": 100, "maximum": 60000},
    }, ["entryPath"]), lambda a, c: processes.execute_code(a["entryPath"], a.get("args", []), a.get("timeoutMs", 10000)))
    add("shell_execute", "执行 CMD、PowerShell 或 Bash 命令。权限开启后每次仍需用户确认；超时返回退出码与输出文件。", "shell.execute", schema({
        "shell": {"type": "string", "enum": ["cmd", "powershell", "bash"]}, "command": text("要执行的命令"), "cwd": text("相对工作区目录，默认 ."), "timeoutMs": {"type": "integer", "minimum": 100, "maximum": 60000},
    }, ["shell", "command"]), lambda a, c: processes.execute_shell(a["shell"], a["command"], a.get("cwd", "."), a.get("timeoutMs", 10000)), True)
    add("process_read_output", "分页读取 code_execute 或 shell_execute 返回的 outputPath。", "workspace.read", schema({"path": text("受管输出路径"), "cursor": {"type": "integer", "minimum": 0}, "maxChars": {"type": "integer", "minimum": 1, "maximum": 20000}}, ["path"]), lambda a, c: processes.read_output(a["path"], a.get("cursor", 0), a.get("maxChars", 4000)))

    async def list_schedule(args: dict, _context: ToolContext):
        now = datetime.now(UTC)
        return await schedule.list(args.get("rangeStart", (now - timedelta(days=7)).isoformat()), args.get("rangeEnd", (now + timedelta(days=30)).isoformat()), args.get("query", ""))

    add("schedule_list", "按时间范围查询日程；创建或修改前先用它取得 eventId 和 version。", "schedule.read", schema({"rangeStart": text("带时区 ISO 时间"), "rangeEnd": text("带时区 ISO 时间"), "query": text("标题、说明或地点关键词")}), list_schedule)
    add("schedule_create", "创建日程。event 字段包含 title、allDay，以及 startAtUtc/endAtUtc 或 startDate/endDate。", "schedule.write", schema({"event": {"type": "object"}}, ["event"]), lambda a, c: schedule.create(a["event"]))
    add("schedule_update", "按 eventId 和 expectedVersion 修改日程；版本冲突时重新查询，不自动覆盖。", "schedule.write", schema({"eventId": text("日程 ID"), "expectedVersion": {"type": "integer", "minimum": 1}, "patch": {"type": "object"}, "recurrenceScope": {"type": "string", "enum": ["series"]}}, ["eventId", "expectedVersion", "patch"]), lambda a, c: schedule.update(a["eventId"], a["expectedVersion"], a["patch"], a.get("recurrenceScope", "series")))
    add("schedule_delete", "删除日程，需要用户本次确认和正确的 expectedVersion。", "schedule.write", schema({"eventId": text("日程 ID"), "expectedVersion": {"type": "integer", "minimum": 1}, "recurrenceScope": {"type": "string", "enum": ["series"]}}, ["eventId", "expectedVersion"]), lambda a, c: schedule.delete(a["eventId"], a["expectedVersion"], a.get("recurrenceScope", "series")), True)
    add("diary_list", "按日期或关键词列出 AI 可访问的日记；禁止 AI 访问的单篇不会出现。", "diary.read", schema({"dateFrom": text("YYYY-MM-DD"), "dateTo": text("YYYY-MM-DD"), "query": text("标题、正文或标签关键词")}), lambda a, c: diary.list(a.get("dateFrom"), a.get("dateTo"), a.get("query", ""), actor="ai"))
    async def read_diary(args: dict, _context: ToolContext):
        entry = await diary.get(args["entryId"], actor="ai")
        return entry.model_dump(by_alias=True)

    add("diary_read", "读取指定日记正文。单篇禁止 AI 访问时返回 permission_denied。", "diary.read", schema({"entryId": text("日记 ID")}, ["entryId"]), read_diary)
    add("diary_create", "以 AI 作者身份创建日记，不能冒充用户作者。entry 包含 entryDate、title、contentMarkdown、tags。", "diary.write", schema({"entry": {"type": "object"}}, ["entry"]), lambda a, c: diary.create(a["entry"], actor="ai"))
    add("diary_update", "按 entryId 和 expectedVersion 修改 AI 可访问日记；保留修改历史。", "diary.write", schema({"entryId": text("日记 ID"), "expectedVersion": {"type": "integer", "minimum": 1}, "patch": {"type": "object"}}, ["entryId", "expectedVersion", "patch"]), lambda a, c: diary.update(a["entryId"], a["expectedVersion"], a["patch"], actor="ai"))
    add("diary_delete", "删除 AI 可访问日记，需要用户本次确认和正确的 expectedVersion。", "diary.write", schema({"entryId": text("日记 ID"), "expectedVersion": {"type": "integer", "minimum": 1}}, ["entryId", "expectedVersion"]), lambda a, c: diary.delete(a["entryId"], a["expectedVersion"], actor="ai"), True)
    add("reader_get_current_page", "读取当前阅读实例的页码、可见页和缩放。surfaceInstanceId 来自打开的阅读界面。", "reader.read", schema({"surfaceInstanceId": text("阅读实例 ID")}, ["surfaceInstanceId"]), lambda a, c: reader.current_page(a["surfaceInstanceId"]))
    add("reader_read", "读取当前页或指定页码范围的正文；默认只读当前页，完整文档应分范围读取。", "reader.read", schema({"surfaceInstanceId": text("阅读实例 ID"), "pageRange": text("可选页码范围，如 2-5")}, ["surfaceInstanceId"]), lambda a, c: reader.read(a["surfaceInstanceId"], a.get("pageRange")))
    add("reader_capture_view", "截取当前原文与批注共同渲染的 PDF 页面为 PNG。", "reader.read", schema({"surfaceInstanceId": text("阅读实例 ID")}, ["surfaceInstanceId"]), lambda a, c: reader.capture_page(a["surfaceInstanceId"]))
    add("reader_get_edits", "读取文档的结构化手写、文本和图片批注，可按页码过滤。", "reader.read", schema({"documentId": text("阅读文档 ID"), "pageNumber": {"type": "integer", "minimum": 1}}, ["documentId"]), lambda a, c: reader.annotations.state(a["documentId"], a.get("pageNumber")))
    add("reader_render_combined", "把原 PDF 与所有批注合成为新 PDF，返回文件路径、版本和逐批注渲染警告。", "reader.read", schema({"documentId": text("阅读文档 ID")}, ["documentId"]), lambda a, c: reader.render_combined(a["documentId"]))
    add("document_make_searchable", "使用 MinerU 为扫描 PDF 生成可检索文字层副本，保留处理前文件。", "reader.write", schema({"documentId": text("阅读文档 ID")}, ["documentId"]), lambda a, c: reader.make_searchable(a["documentId"]))
    add("video_get_current_position", "读取用户当前视频播放位置、时长和播放状态。", "video.read", schema({"videoId": text("视频 ID")}, ["videoId"]), lambda a, c: video.current(a["videoId"]))
    add("video_capture_frame", "按毫秒时间点截取视频画面帧。", "video.read", schema({"videoId": text("视频 ID"), "positionMs": {"type": "integer", "minimum": 0}}, ["videoId", "positionMs"]), lambda a, c: video.capture(a["videoId"], a["positionMs"]))
    add("video_clip", "按起止毫秒裁剪视频副本，不修改源文件。", "video.read", schema({"videoId": text("视频 ID"), "startMs": {"type": "integer", "minimum": 0}, "endMs": {"type": "integer", "minimum": 1}}, ["videoId", "startMs", "endMs"]), lambda a, c: video.clip(a["videoId"], a["startMs"], a["endMs"]))
    browser_actions = [
        ("browser_list_tabs", "state", "列出浏览器标签、历史、书签和 AI 控制状态。"),
        ("browser_new_tab", "new", "新建浏览器标签并导航到指定 URL 或搜索词。"),
        ("browser_navigate", "navigate", "在当前标签导航到 URL 或搜索词。"),
        ("browser_get_snapshot", "snapshot", "读取当前页面文本和可交互元素引用。"),
        ("browser_click", "click", "点击快照中的元素引用。"),
        ("browser_type", "type", "在快照中的输入元素填写文本。"),
        ("browser_scroll", "scroll", "滚动当前页面。"),
        ("browser_back", "back", "返回上一页。"),
        ("browser_reload", "reload", "刷新当前页面。"),
        ("browser_screenshot", "screenshot", "截取当前网页画面。"),
    ]
    for name, action, description in browser_actions:
        parameters = schema({})
        if action in {"new", "navigate"}:
            parameters = schema({"url": text("URL 或搜索词")}, ["url"])
        elif action in {"click", "type"}:
            parameters = schema({"ref": text("快照元素引用"), "text": text("输入文本")}, ["ref"] + (["text"] if action == "type" else []))
        elif action == "scroll":
            parameters = schema({"x": {"type": "integer"}, "y": {"type": "integer"}})
        add(name, description, "browser.use", parameters, lambda a, c, action=action: browser.call(action, a))
    add("memory_search", "搜索与当前问题相关的长期记忆，返回摘要、层级和来源。", "memory.read", schema({"query": text("检索问题")}, ["query"]), lambda a, c: memory.search(a["query"], c.session_id))
    add("memory_save", "保存用户明确表达的长期偏好、稳定事实或共同经历；不要保存琐碎寒暄。", "memory.write", schema({"summary": text("简洁记忆摘要"), "layer": {"type": "string", "enum": ["latest", "former1", "former2"]}, "importance": {"type": "number", "minimum": 0, "maximum": 1}, "sourceMessageIds": {"type": "array", "items": {"type": "string"}}}, ["summary"]), lambda a, c: memory.save(a["summary"], c.session_id, a.get("layer", "latest"), a.get("importance", 0.7), a.get("sourceMessageIds")))
    return registry
