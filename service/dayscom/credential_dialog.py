"""Read a new credential in a dedicated Python process."""
import asyncio
import json
import subprocess
import sys
import tkinter as tk
from tkinter import simpledialog


def prompt(destination):
    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        return simpledialog.askstring(
            "DaysCom · 供应商凭据",
            f"凭据对应的请求地址\n{destination}\n\nAPI Key",
            show="•", parent=root,
        )
    finally:
        root.destroy()


async def get_secret(destination):
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    child = await asyncio.create_subprocess_exec(
        sys.executable, "-B", "-s", "-X", "utf8", "-m", "dayscom.credential_dialog", destination,
        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        creationflags=flags,
    )
    try:
        output, _ = await asyncio.wait_for(child.communicate(), timeout=70)
        if child.returncode:
            raise RuntimeError("Credential dialog failed.")
        return json.loads(output)
    finally:
        if child.returncode is None:
            child.kill()
            await child.wait()


if __name__ == "__main__":
    print(json.dumps(prompt(sys.argv[1])), flush=True)
