"""Public, fixed guidance. Never include tool payloads, supplier bodies or paths."""
HINTS={
    "CONTEXT_REQUIRED":"打开并挂载对应资料或网页，并检查当前对话的共享开关。",
    "PERMISSION_DENIED":"此动作未授权或需要由你手动完成；检查对应场景开关。",
    "STALE_TARGET":"页面、资源或授权已变化；重新观察或选择目标后再试。",
    "PAGE_LOADING":"网页尚未加载完。稍等后重新观察。",
    "BROWSER_NOT_VISIBLE":"请显示 DaysCom 浏览器并关闭遮挡它的面板。",
    "APPROVAL_EXPIRED":"确认未及时完成。请在主窗重试并确认。",
    "NETWORK_DISABLED":"本轮联网关闭；可在输入栏打开。",
    "CONFIG_REQUIRED":"请在设置 → 模型与用途选择对应模型或配置服务。",
    "PDF_MODEL_REJECTED":"当前 PDF 接口拒绝请求。请核对模型能力，或选页转 PNG 使用图片理解。",
    "MEDIA_UNAVAILABLE":"素材无法生成或已变化；请试更小的范围并检查当前资料。",
    "EMPTY_RESPONSE":"所选模型未返回可用内容。",
    "INVALID_ARGUMENT":"请重新检查工具的参数和范围。",
    "RESULT_UNKNOWN":"操作没有及时返回，请先核对当前目标。",
    "TOOL_FAILED":"工具未完成；请检查目标与设置。",
}


def hint(code):
    return HINTS.get(code,"请在工具记录中核对具体状态。")
