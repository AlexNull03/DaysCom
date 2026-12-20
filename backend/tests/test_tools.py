import asyncio

import pytest

from dayscom.tool_registry import ToolContext


@pytest.mark.asyncio
async def test_registry_exposes_denied_tools_and_returns_detailed_error(services):
    context = ToolContext("ses_test", "run_test")
    tools = services.registry.sdk_tools(context)
    names = {tool.name for tool in tools}
    assert {"workspace_write", "code_execute", "shell_execute", "schedule_create", "diary_create"} <= names
    await services.permissions.set("workspace.write", False)
    result = await services.registry.execute("workspace_write", {"path": "denied.txt", "content": "no"}, context)
    assert result["ok"] is False
    assert result["error"]["code"] == "permission_denied"
    assert result["error"]["details"]["requiredPermission"] == "workspace.write"
    assert not (await services.workspace.root() / "denied.txt").exists()
    assert "workspace_write" in names


@pytest.mark.asyncio
async def test_workspace_hash_conflicts_and_path_escape(services):
    context = ToolContext("ses_test", "run_test")
    written = await services.registry.execute("workspace_write", {"path": "notes/today.md", "content": "第一版"}, context)
    assert written["ok"] is True
    file_hash = written["data"]["sha256"]
    conflict = await services.registry.execute("workspace_write", {
        "path": "notes/today.md", "content": "覆盖", "expectedHash": "wrong",
    }, context)
    assert conflict["error"]["code"] == "version_conflict"
    read = await services.registry.execute("workspace_read", {"path": "notes/today.md"}, context)
    assert read["data"]["content"] == "第一版"
    escaped = await services.registry.execute("workspace_read", {"path": "../outside.txt"}, context)
    assert escaped["error"]["code"] == "workspace_escape"
    moved = services.registry.execute("workspace_move", {"source": "notes/today.md", "destination": "notes/moved.md"}, context)
    task = asyncio.create_task(moved)
    for _ in range(50):
        approval = next((event for event in services.events if event["type"] == "approval.requested"), None)
        if approval:
            break
        await asyncio.sleep(0.01)
    await services.approvals.resolve(approval["approvalId"], True)
    assert (await task)["ok"] is True
    assert file_hash


@pytest.mark.asyncio
@pytest.mark.parametrize("suffix", ["docx", "pptx", "pdf"])
async def test_rich_document_roundtrip(services, suffix):
    context = ToolContext("ses_test", "run_test")
    path = f"documents/sample.{suffix}"
    content = "M2 document\nShared content"
    written = await services.registry.execute("file_write_document", {"path": path, "content": content}, context)
    assert written["ok"] is True, written
    read = await services.registry.execute("file_read_document", {"path": path}, context)
    assert read["ok"] is True, read
    if suffix == "docx":
        assert "Shared content" in read["data"]["content"]
    elif suffix == "pptx":
        assert read["data"]["slideCount"] == 1
        assert "Shared content" in read["data"]["slides"][0]["content"]
    else:
        assert "M2 document" in read["data"]["pages"][0]["content"]


@pytest.mark.asyncio
async def test_code_execution_and_confirmed_shell(services):
    context = ToolContext("ses_test", "run_test")
    await services.permissions.set("code.execute", True)
    await services.permissions.set("shell.execute", True)
    await services.workspace.write("hello.py", "import sys\nprint('M2_CODE', sys.argv[1])\n")
    code = await services.registry.execute("code_execute", {"entryPath": "hello.py", "args": ["ok"]}, context)
    assert code["ok"] is True
    assert code["data"]["exitCode"] == 0
    assert "M2_CODE ok" in code["data"]["output"]

    task = asyncio.create_task(services.registry.execute("shell_execute", {"shell": "cmd", "command": "echo M2_SHELL"}, context))
    approval = None
    for _ in range(50):
        approval = next((event for event in reversed(services.events) if event["type"] == "approval.requested"), None)
        if approval:
            break
        await asyncio.sleep(0.01)
    assert approval and approval["toolName"] == "shell_execute"
    await services.approvals.resolve(approval["approvalId"], True)
    shell = await task
    assert shell["ok"] is True
    assert "M2_SHELL" in shell["data"]["output"]
    output = await services.registry.execute("process_read_output", {"path": shell["data"]["outputPath"]}, context)
    assert "M2_SHELL" in output["data"]["content"]
    rows = await services.db.all("SELECT * FROM tool_calls")
    assert any(row["tool_name"] == "shell_execute" and row["status"] == "success" for row in rows)

    rejected_task = asyncio.create_task(services.registry.execute("workspace_delete", {"path": "hello.py"}, context))
    rejected = None
    for _ in range(50):
        rejected = next((event for event in reversed(services.events) if event["type"] == "approval.requested" and event["toolName"] == "workspace_delete"), None)
        if rejected:
            break
        await asyncio.sleep(0.01)
    await services.approvals.resolve(rejected["approvalId"], False)
    rejection = await rejected_task
    assert rejection["error"]["code"] == "permission_denied"
    assert (await services.workspace.root() / "hello.py").exists()
