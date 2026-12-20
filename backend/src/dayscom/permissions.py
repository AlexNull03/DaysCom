from __future__ import annotations

import json

from .database import Database
from .errors import ServiceError
from .ids import now_iso


PERMISSIONS = {
    "time.read": {"label": "读取当前时间", "description": "允许 Agent 获取当前日期、时间和时区。", "enabled": True, "risk": "low"},
    "workspace.read": {"label": "读取工作区", "description": "允许列出和读取 Agent 工作目录内的文件。", "enabled": True, "risk": "low"},
    "workspace.write": {"label": "写入工作区", "description": "允许在工作目录内创建、修改和移动文件。", "enabled": True, "risk": "medium"},
    "code.execute": {"label": "执行 Python 代码", "description": "允许执行工作区内的 Python 脚本并读取输出。", "enabled": False, "risk": "high"},
    "shell.execute": {"label": "执行系统命令", "description": "允许执行 CMD、PowerShell 或 Bash；每次仍需人工确认。", "enabled": False, "risk": "high"},
    "schedule.read": {"label": "AI 读取日程", "description": "允许 Agent 查询日程。", "enabled": True, "risk": "low"},
    "schedule.write": {"label": "AI 写入日程", "description": "允许 Agent 创建和修改日程。", "enabled": False, "risk": "medium"},
    "diary.read": {"label": "AI 读取日记", "description": "允许 Agent 读取未单独禁止 AI 访问的日记。", "enabled": True, "risk": "low"},
    "diary.write": {"label": "AI 写入日记", "description": "允许 Agent 以 AI 作者身份创建和修改日记。", "enabled": False, "risk": "medium"},
    "reader.read": {"label": "AI 伴读", "description": "允许 Agent 读取当前阅读页、正文和页面截图。", "enabled": True, "risk": "low"},
    "reader.write": {"label": "扫描件文字识别", "description": "允许调用 MinerU 为扫描 PDF 创建文字层副本。", "enabled": True, "risk": "medium"},
    "video.read": {"label": "AI 陪看", "description": "允许读取播放位置、截帧和裁剪视频副本。", "enabled": True, "risk": "medium"},
    "browser.use": {"label": "Browser Use", "description": "允许 Agent 读取和控制内置浏览器页面。", "enabled": False, "risk": "high"},
    "memory.read": {"label": "记忆读取", "description": "允许检索相关长期记忆。", "enabled": True, "risk": "low"},
    "memory.write": {"label": "记忆写入", "description": "允许保存用户偏好和共同经历。", "enabled": True, "risk": "medium"},
}


class PermissionService:
    def __init__(self, db: Database):
        self.db = db

    async def list(self) -> list[dict]:
        values = await self._values()
        return [{"key": key, **meta, "enabled": values.get(key, meta["enabled"])} for key, meta in PERMISSIONS.items()]

    async def set(self, permission: str, enabled: bool) -> list[dict]:
        if permission not in PERMISSIONS:
            raise ServiceError("invalid_input", f"未知权限：{permission}")
        values = await self._values()
        values[permission] = bool(enabled)
        await self.db.db.execute(
            "INSERT INTO app_settings(key, value, updated_at) VALUES('tool.permissions', ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (json.dumps(values), now_iso()),
        )
        return await self.list()

    async def allowed(self, permission: str) -> bool:
        values = await self._values()
        return bool(values.get(permission, PERMISSIONS[permission]["enabled"]))

    async def _values(self) -> dict:
        row = await self.db.one("SELECT value FROM app_settings WHERE key = 'tool.permissions'")
        return json.loads(row["value"]) if row else {}
