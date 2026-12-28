"""Public, fixed guidance. Never include tool payloads, supplier bodies or paths."""
HINTS={
    "PAGE_UPDATED":"已收到新的网页输入。旧画面不再使用，继续核对新状态。",
    "FOLLOWUP_PENDING":"收到新的补充消息，先核对当前进度再继续。",
    "NAVIGATION_UNCONFIRMED":"已发出导航，未能确认同一标签的加载结果。请核对地址。",
    "BROWSER_TARGET_BUSY":"浏览器目标暂不可接收输入，请稍后在同一页面重试。",
    "BROWSER_ENGINE_UNAVAILABLE":"Browser Use 组件无法启动。请检查本机运行组件。",
    "BROWSER_DATA_LIMIT":"网页结构过大。用 browser_action 的 observe 按名称筛选可见控件，或用 browser_view 直接看当前画面。",
    "BROWSER_DRIVER_ERROR":"网页驱动未取得当前目标，请重新观察。",
    "IMAGE_UNCHANGED":"画面未变化，请核对目标或等页面更新。",
    "VISION_TIMEOUT":"这次读图未在时限内完成。模型长时间没有新响应，可重新观察，勿重发先前输入。",
    "CAPABILITY_UNVERIFIED":"请在设置 → 供应商的模型原生能力中核对声明。网页看图需当前对话模型支持图片理解。",
    "MOVE_UNCONFIRMED":"鼠标点击已经发出，目标交叉点没有可核实的新棋子。为避免多下一手，已暂停接力。",
    "BOARD_CHANGED":"棋盘已经变化，请保持完整棋盘可见后再继续。",
    "BROWSER_PAUSED":"网页操作已暂停。恢复后可重新发起。",
    "BROWSER_WAIT_TIMEOUT":"在指定时间内没有满足等待条件。",
    "PAGE_LOAD_FAILED":"活动标签加载失败，请检查地址和页面。",
    "USER_TURN_REQUIRED":"本轮已操作画布，等用户完成后再观察下一步。",
    "STATUS_FALLBACK":"状态整理服务未返回，已使用本机状态。",
    "CONTEXT_REQUIRED":"打开并挂载对应资料或网页，并检查当前对话的共享开关。",
    "PERMISSION_DENIED":"此动作未授权或需要由你手动完成；检查对应场景开关。",
    "TARGET_FORMAT":"本次未点击。请复制最近 browser_action 观察的完整 target，例如 12:下一页，不能只填序号。",
    "TARGET_AMBIGUOUS":"本次未点击。有多个同名控件，请按位置选取最近观察中的完整 target。",
    "TARGET_NOT_FOUND":"最近的单步观察没有该目标。用 observe 的 value 搜名称或用 next_controls 继续，再复制完整 target。",
    "TARGET_OBSCURED":"目标中心被遮挡，未发出输入。请先看当前画面或调整可见区域，再重新观察。",
    "STALE_TARGET":"页面、资源或授权已变化；重新观察或选择目标后再试。",
    "OBSERVATION_REQUIRED":"前一步已有输入，先看当前页面，只继续未完成的步骤。",
    "PAGE_LOADING":"网页尚未加载完。稍等后重新观察。",
    "BROWSER_NOT_VISIBLE":"请显示 DaysCom 浏览器并关闭遮挡它的面板。",
    "VISUAL_TARGET_MISS":"未命中可操作的链接、按钮或画布。请先观察页面，查找进入游戏的链接或滚动到目标。",
    "VISUAL_TARGET_STALE":"截图标识已失效或已用过。先重新看图，核对页面变化，只继续未完成的步骤。",
    "RESOURCE_LIMIT":"所选素材超出目标接口限制。请缩小时间或页面区间，或改用当前帧。",
    "MEDIA_RANGE_MISMATCH":"裁剪未覆盖指定区间。请缩短范围并重试，不要当作已经看过。",
    "MEDIA_BUSY":"本机正在处理另一段素材，等它结束后再试。",
    "MEDIA_REVOKED":"本轮视频读取授权已撤销；确认当前挂载及共享后重试。",
    "MEDIA_CHANGED":"素材已切换或任务已取消。请对当前素材发起新问题。",
    "MEDIA_TIMEOUT":"本机准备素材超时，尝试较短区间或当前画面。",
    "APPROVAL_EXPIRED":"确认未及时完成。请在主窗重试并确认。",
    "NETWORK_DISABLED":"本轮联网关闭；可在输入栏打开。",
    "CONFIG_REQUIRED":"请在设置 → 模型与用途选择对应模型或配置服务。",
    "PDF_MODEL_REJECTED":"当前 PDF 接口拒绝请求。请核对模型能力，或选页转 PNG 使用图片理解。",
    "MEDIA_UNAVAILABLE":"素材无法生成或已变化；请试更小的范围并检查当前资料。",
    "EMPTY_RESPONSE":"所选模型未返回可用内容。",
    "INVALID_ARGUMENT":"请重新检查工具的参数和范围。",
    "RESULT_UNKNOWN":"操作没有及时返回，请先核对当前目标。",
    "MEMORY_NOT_FOUND":"本轮没有匹配的可读原文。请先检索，未命中时停止。",
    "MEMORY_SOURCE":"来源未能对应唯一的本轮用户原话。请补充要记住的事实。",
    "MEMORY_EXISTS":"该来源已处理。请在记忆整理中核对，不重复提交。",
    "MEMORY_DECLINED":"你已取消本轮保存，未新增记忆。",
    "MEMORY_NOT_SAVED":"保存委派没有返回写入回执，请在记忆整理中核对。",
    "MEMORY_SENSITIVE":"请移除疑似敏感凭据后再保存。",
    "TOOL_FAILED":"工具未完成；请检查目标与设置。",
}


DIARY_HINTS = {
    "day":"日记日期 day 请填写 YYYY-MM-DD 格式的有效日期。",
    "body":"日记正文 body 需为 1–12000 字的文本。",
    "tags":"日记标签 tags 请填文本或文本列表，合计不超过 250 字。",
    "payload":"日记 payload 需为包含 day、body 的 JSON 对象字符串。",
    "revision":"修改或删除日记需提供原 id 和整数 revision。",
    "delete":"删除日记时 delete 须为布尔值且提供 id。",
}


def hint(code, stage=None, field=None):
    if stage=="role":
        return "当前角色无此权限，需交由相应角色执行。更改场景开关不会扩大角色权限。"
    if stage=="diary":
        return DIARY_HINTS.get(field,"请核对日记参数。")
    if code=="PERMISSION_DENIED" and stage=="permission":
        return "当前为禁止执行。请按需选择询问执行或自由执行。"
    return HINTS.get(code,"请在工具记录中核对具体状态。")
