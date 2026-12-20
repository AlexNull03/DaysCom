from __future__ import annotations

import csv
import json
import re
from pathlib import Path


def load_local_profile(name: str, root: Path | None = None) -> dict:
    key_directory = root or Path(__file__).parents[2] / "key"
    candidates = [path for path in key_directory.iterdir() if path.is_file() and path.stem.lower() == name.lower()]
    if not candidates:
        raise FileNotFoundError(f"Local profile {name} not found")
    path = candidates[0]
    text = path.read_text(encoding="utf-8-sig").strip()
    result: dict = {}
    try:
        value = json.loads(text)
        if isinstance(value, dict):
            result = value
    except json.JSONDecodeError:
        pass
    if not result and path.suffix.lower() == ".csv":
        rows = list(csv.DictReader(text.splitlines()))
        if rows:
            result = rows[0]
    if not result:
        for line in text.splitlines():
            match = re.match(r"\s*([^:=：]+)\s*[:=：]\s*(.+?)\s*$", line)
            if match:
                result[match.group(1)] = match.group(2).strip("'\"")
    if not result:
        result = {"token": text}
    normalized = {}
    for key, value in result.items():
        normalized[key.lower().replace("-", "_")] = value
    secret = next((normalized[key] for key in ("api_key", "apikey", "key", "token", "secret", "access_token", "密钥", "令牌", "api密钥", "apikey密钥") if normalized.get(key)), None)
    if not secret:
        match = re.search(r"(?:sk|key|token)-[A-Za-z0-9_-]+", text)
        secret = match.group(0) if match else re.split(r"[:：]", text)[-1].strip()
    base_url = next((normalized[key] for key in ("base_url", "baseurl", "url", "endpoint", "host") if normalized.get(key)), None)
    return {"secret": secret, "baseUrl": base_url, "fields": sorted(normalized), "path": path}
