"""Public, fixed guidance. Never include tool payloads, supplier bodies or paths."""
HINTS={
    "NAVIGATION_UNCONFIRMED":"已发出导航，未能确认同一标签的加载结果。请核对地址。",
    "BROWSER_TARGET_BUSY":"浏览器目标暂不可接收输入，请稍后在同一页面重试。",
    "IMAGE_UNCHANGED":"同一画面已经过两次分析，可以先沿用前面的观察。",
    "VISION_TIMEOUT":"网页截图已保存，图片模型本次未及时返回。",
    "MOVE_UNCONFIRMED":"鼠标点击已经发出，目标交叉点没有可核实的新棋子。为避免多下一手，已暂停接力。",
    "BOARD_CHANGED":"棋盘已经变化，请保持完整棋盘可见后再继续。",
    "BROWSER_PAUSED":"网页操作已暂停。恢复后可重新发起。",
    "PAGE_LOAD_FAILED":"活动标签加载失败，请检查地址和页面。",
    "USER_TURN_REQUIRED":"本轮已操作画布，等用户完成后再观察下一步。",
    "STATUS_FALLBACK":"状态整理服务未返回，已使用本机状态。",
    "CONTEXT_REQUIRED":"打开并挂载对应资料或网页，并检查当前对话的共享开关。",
    "PERMISSION_DENIED":"此动作未授权或需要由你手动完成；检查对应场景开关。",
    "STALE_TARGET":"页面、资源或授权已变化；重新观察或选择目标后再试。",
    "PAGE_LOADING":"网页尚未加载完。稍等后重新观察。",
    "BROWSER_NOT_VISIBLE":"请显示 DaysCom 浏览器并关闭遮挡它的面板。",
    "VISUAL_TARGET_MISS":"未命中可操作的链接、按钮或画布。请先观察页面，查找进入游戏的链接或滚动到目标。",
    "VISUAL_TARGET_STALE":"开启 Browser Use，重新取得本轮截图，核对截图像素坐标和实际画布是否已加载。",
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
    "TOOL_FAILED":"工具未完成；请检查目标与设置。",
}


def hint(code):
    return HINTS.get(code,"请在工具记录中核对具体状态。")
