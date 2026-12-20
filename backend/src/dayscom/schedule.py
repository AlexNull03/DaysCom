from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, field_validator, model_validator

from .database import Database
from .errors import ServiceError
from .ids import new_id, now_iso
from .models import CamelModel


class ScheduleEvent(CamelModel):
    id: str = ""
    title: str
    description: str = ""
    location: str = ""
    all_day: bool = False
    start_at_utc: str | None = None
    end_at_utc: str | None = None
    start_date: str | None = None
    end_date: str | None = None
    time_zone: str = "Asia/Shanghai"
    recurrence_rule: str = ""
    recurrence_series_id: str | None = None
    reminders: list[int] = Field(default_factory=list)
    status: Literal["pending", "completed", "cancelled"] = "pending"
    tags: list[str] = Field(default_factory=list)
    color: str = "#9d8cff"
    version: int = 1
    created_at: str = ""
    updated_at: str = ""
    occurrence_id: str | None = None

    @field_validator("title")
    @classmethod
    def valid_title(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("标题不能为空")
        return value[:200]

    @model_validator(mode="after")
    def valid_times(self):
        try:
            ZoneInfo(self.time_zone)
        except ZoneInfoNotFoundError as error:
            raise ValueError("无效时区") from error
        if self.all_day:
            if not self.start_date or not self.end_date:
                raise ValueError("全天日程需要开始和结束日期")
            if date.fromisoformat(self.end_date) < date.fromisoformat(self.start_date):
                raise ValueError("结束日期不能早于开始日期")
            self.start_at_utc = None
            self.end_at_utc = None
        else:
            if not self.start_at_utc or not self.end_at_utc:
                raise ValueError("定时日程需要开始和结束时间")
            start = parse_datetime(self.start_at_utc)
            end = parse_datetime(self.end_at_utc)
            if end <= start:
                raise ValueError("结束时间必须晚于开始时间")
            self.start_date = None
            self.end_date = None
        return self


class ScheduleService:
    def __init__(self, db: Database):
        self.db = db

    async def create(self, payload: dict) -> dict:
        event = ScheduleEvent.model_validate(payload)
        now = now_iso()
        event.id = new_id("evt")
        event.created_at = now
        event.updated_at = now
        event.version = 1
        if event.recurrence_rule:
            event.recurrence_series_id = event.id
        await self._put(event)
        return event.model_dump(by_alias=True)

    async def list(self, range_start: str, range_end: str, query: str = "") -> list[dict]:
        start = parse_datetime(range_start)
        end = parse_datetime(range_end)
        if end <= start:
            raise ServiceError("invalid_time_range", "日程查询结束时间必须晚于开始时间")
        rows = await self.db.all("SELECT data FROM schedule_events")
        results = []
        for row in rows:
            event = ScheduleEvent.model_validate_json(row["data"])
            if query and query.lower() not in f"{event.title} {event.description} {event.location}".lower():
                continue
            results.extend(self._occurrences(event, start, end))
        results.sort(key=lambda item: item["startAtUtc"] or item["startDate"] or "")
        return results[:500]

    async def get(self, event_id: str) -> ScheduleEvent:
        row = await self.db.one("SELECT data FROM schedule_events WHERE id = ?", (event_id,))
        if not row:
            raise ServiceError("not_found", "日程不存在")
        return ScheduleEvent.model_validate_json(row["data"])

    async def update(self, event_id: str, expected_version: int, patch: dict, recurrence_scope: str = "series") -> dict:
        current = await self.get(event_id)
        if current.version != expected_version:
            raise ServiceError("version_conflict", "日程已被修改，请刷新后重试", details={"currentVersion": current.version})
        if current.recurrence_rule and recurrence_scope != "series":
            raise ServiceError("invalid_input", "M2 当前支持修改整个重复系列，单次例外将在后续实现")
        values = current.model_dump(by_alias=True)
        values.update(patch)
        updated = ScheduleEvent.model_validate(values)
        updated.version = current.version + 1
        updated.updated_at = now_iso()
        async with self.db.transaction() as connection:
            cursor = await connection.execute(
                "UPDATE schedule_events SET data = ?, start_at_utc = ?, end_at_utc = ?, start_date = ?, end_date = ?, updated_at = ? WHERE id = ? AND json_extract(data, '$.version') = ?",
                (updated.model_dump_json(), updated.start_at_utc, updated.end_at_utc, updated.start_date, updated.end_date, updated.updated_at, event_id, expected_version),
            )
            if cursor.rowcount != 1:
                raise ServiceError("version_conflict", "日程版本发生冲突")
        return updated.model_dump(by_alias=True)

    async def delete(self, event_id: str, expected_version: int, recurrence_scope: str = "series") -> None:
        event = await self.get(event_id)
        if event.version != expected_version:
            raise ServiceError("version_conflict", "日程已被修改，请刷新后重试")
        if event.recurrence_rule and recurrence_scope != "series":
            raise ServiceError("invalid_input", "M2 当前支持删除整个重复系列")
        await self.db.db.execute("DELETE FROM schedule_events WHERE id = ?", (event_id,))

    def _occurrences(self, event: ScheduleEvent, range_start: datetime, range_end: datetime) -> list[dict]:
        if not event.recurrence_rule:
            if self._overlaps(event, range_start, range_end):
                return [event.model_dump(by_alias=True)]
            return []
        rules = dict(part.split("=", 1) for part in event.recurrence_rule.split(";") if "=" in part)
        frequency = rules.get("FREQ", "").upper()
        if frequency not in {"DAILY", "WEEKLY"}:
            return []
        interval = max(1, int(rules.get("INTERVAL", "1")))
        step = timedelta(days=interval * (7 if frequency == "WEEKLY" else 1))
        count_limit = min(200, int(rules.get("COUNT", "200")))
        results = []
        if event.all_day:
            occurrence_start = date.fromisoformat(event.start_date or "")
            original_start = occurrence_start
            duration = date.fromisoformat(event.end_date or "") - original_start
            index = 0
            while index < count_limit and occurrence_start < range_end.date():
                if occurrence_start + duration >= range_start.date() and occurrence_start <= range_end.date():
                    item = event.model_copy(update={
                        "start_date": occurrence_start.isoformat(), "end_date": (occurrence_start + duration).isoformat(),
                        "occurrence_id": f"{event.id}:{occurrence_start.isoformat()}",
                    })
                    results.append(item.model_dump(by_alias=True))
                occurrence_start = original_start + step * (index + 1)
                index += 1
        else:
            original_start = parse_datetime(event.start_at_utc or "")
            original_end = parse_datetime(event.end_at_utc or "")
            duration = original_end - original_start
            occurrence_start = original_start
            index = 0
            while index < count_limit and occurrence_start < range_end:
                occurrence_end = occurrence_start + duration
                if occurrence_end > range_start:
                    item = event.model_copy(update={
                        "start_at_utc": occurrence_start.isoformat(), "end_at_utc": occurrence_end.isoformat(),
                        "occurrence_id": f"{event.id}:{occurrence_start.isoformat()}",
                    })
                    results.append(item.model_dump(by_alias=True))
                occurrence_start = original_start + step * (index + 1)
                index += 1
        return results

    async def _put(self, event: ScheduleEvent) -> None:
        await self.db.db.execute(
            "INSERT INTO schedule_events(id, data, start_at_utc, end_at_utc, start_date, end_date, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)",
            (event.id, event.model_dump_json(), event.start_at_utc, event.end_at_utc, event.start_date, event.end_date, event.updated_at),
        )

    @staticmethod
    def _overlaps(event: ScheduleEvent, start: datetime, end: datetime) -> bool:
        if event.all_day:
            return (event.end_date or "") >= start.date().isoformat() and (event.start_date or "") < end.date().isoformat()
        return parse_datetime(event.start_at_utc or "") < end and parse_datetime(event.end_at_utc or "") > start


def parse_datetime(value: str) -> datetime:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as error:
        raise ServiceError("invalid_input", f"无效时间：{value}") from error
    if parsed.tzinfo is None:
        raise ServiceError("invalid_input", "时间必须包含时区")
    return parsed.astimezone(UTC)
