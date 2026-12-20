from datetime import UTC, datetime, timedelta

import pytest

from dayscom.errors import ServiceError
from dayscom.tool_registry import ToolContext


@pytest.mark.asyncio
async def test_schedule_crud_recurrence_and_version_conflict(services):
    start = datetime.now(UTC).replace(microsecond=0) + timedelta(days=1)
    event = await services.schedule.create({
        "title": "项目讨论", "startAtUtc": start.isoformat(), "endAtUtc": (start + timedelta(hours=1)).isoformat(),
        "timeZone": "Asia/Shanghai", "tags": ["工作"],
    })
    listed = await services.schedule.list(start.isoformat(), (start + timedelta(days=1)).isoformat())
    assert listed[0]["title"] == "项目讨论"
    updated = await services.schedule.update(event["id"], 1, {"location": "线上"})
    assert updated["version"] == 2
    with pytest.raises(ServiceError) as conflict:
        await services.schedule.update(event["id"], 1, {"location": "覆盖"})
    assert conflict.value.code == "version_conflict"

    all_day = await services.schedule.create({
        "title": "每日阅读", "allDay": True, "startDate": "2026-12-21", "endDate": "2026-12-21",
        "recurrenceRule": "FREQ=DAILY;INTERVAL=1",
    })
    occurrences = await services.schedule.list("2026-12-20T00:00:00Z", "2026-12-25T00:00:00Z")
    reading = [item for item in occurrences if item["id"] == all_day["id"]]
    assert len(reading) == 4
    assert reading[0]["startDate"] == "2026-12-21"
    await services.schedule.delete(event["id"], 2)
    with pytest.raises(ServiceError):
        await services.schedule.get(event["id"])


@pytest.mark.asyncio
async def test_diary_ai_permissions_authorship_and_revisions(services):
    context = ToolContext("ses_test", "run_test")
    denied = await services.registry.execute("diary_create", {"entry": {"title": "AI 日记", "contentMarkdown": "今天"}}, context)
    assert denied["error"]["code"] == "permission_denied"
    await services.permissions.set("diary.write", True)
    created = await services.registry.execute("diary_create", {"entry": {
        "entryDate": "2026-12-20", "title": "AI 日记", "contentMarkdown": "今天", "tags": ["陪伴"],
    }}, context)
    assert created["ok"] is True
    entry = created["data"]
    assert entry["authorType"] == "ai"
    updated = await services.diary.update(entry["id"], 1, {"contentMarkdown": "今天和明天"})
    assert updated["version"] == 2
    revisions = await services.diary.revisions(entry["id"])
    assert revisions[0]["contentMarkdown"] == "今天"
    await services.diary.update(entry["id"], 2, {"agentAccess": "deny"})
    assert await services.diary.list(actor="ai") == []
    private = await services.registry.execute("diary_read", {"entryId": entry["id"]}, context)
    assert private["error"]["code"] == "permission_denied"
    with pytest.raises(ServiceError) as conflict:
        await services.diary.update(entry["id"], 2, {"title": "旧版本"})
    assert conflict.value.code == "version_conflict"
