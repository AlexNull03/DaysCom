from __future__ import annotations

import asyncio
import os
import sys
import time
from pathlib import Path

from .errors import ServiceError
from .ids import new_id
from .workspace import WorkspaceService


class ProcessService:
    def __init__(self, workspace: WorkspaceService):
        self.workspace = workspace

    async def execute_code(self, entry_path: str, arguments: list[str], timeout_ms: int) -> dict:
        path = await self.workspace._file(entry_path)
        if path.suffix.lower() != ".py":
            raise ServiceError("invalid_input", "代码执行入口必须是 .py 文件")
        if len(arguments) > 20 or any(len(value) > 500 for value in arguments):
            raise ServiceError("invalid_input", "代码参数过多或过长")
        command = [sys.executable, "-u", str(path), *arguments]
        return await self._run(command, ".", timeout_ms, "python")

    async def execute_shell(self, shell: str, command_text: str, cwd: str, timeout_ms: int) -> dict:
        directory = await self.workspace.resolve(cwd)
        if not directory.is_dir():
            raise ServiceError("not_found", "命令工作目录不存在")
        if len(command_text) > 10000:
            raise ServiceError("invalid_input", "命令文本不能超过 10000 字符")
        if shell == "cmd":
            command = ["cmd", "/d", "/c", command_text]
        elif shell == "powershell":
            command = ["powershell", "-NoProfile", "-NonInteractive", "-Command", command_text]
        elif shell == "bash":
            command = ["bash", "-lc", command_text]
        else:
            raise ServiceError("invalid_input", "shell 必须是 cmd、powershell 或 bash")
        return await self._run(command, cwd, timeout_ms, shell)

    async def read_output(self, path: str, cursor: int, max_chars: int) -> dict:
        if not path.startswith(".dayscom/outputs/"):
            raise ServiceError("invalid_input", "只能读取受管进程输出文件")
        return await self.workspace.read(path, cursor, max_chars)

    async def _run(self, command: list[str], cwd: str, timeout_ms: int, kind: str) -> dict:
        if not 100 <= timeout_ms <= 60_000:
            raise ServiceError("invalid_input", "执行超时必须在 100 到 60000 毫秒之间")
        root = await self.workspace.root()
        environment = {
            key: value for key, value in os.environ.items()
            if key.upper() in {"PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "PATHEXT", "COMSPEC", "PYTHONIOENCODING"}
        }
        environment["PYTHONIOENCODING"] = "utf-8"
        started = time.monotonic()
        try:
            process = await asyncio.create_subprocess_exec(
                *command, cwd=root / cwd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                env=environment,
            )
        except FileNotFoundError as error:
            raise ServiceError("capability_unsupported", f"找不到 {command[0]} 可执行程序") from error
        timed_out = False
        try:
            stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=timeout_ms / 1000)
        except TimeoutError:
            timed_out = True
            process.kill()
            stdout, stderr = await process.communicate()
        output = (stdout + stderr).decode("utf-8", errors="replace")
        output_id = new_id("out")
        output_path = f".dayscom/outputs/{output_id}.log"
        await self.workspace.write(output_path, output)
        truncated = len(output) > 12000
        return {
            "kind": kind, "exitCode": process.returncode, "timedOut": timed_out,
            "durationMs": round((time.monotonic() - started) * 1000),
            "output": output[:12000], "truncated": truncated, "outputPath": output_path,
        }
