import sys
from pathlib import Path

from dayscom.providers import vault_delete, vault_write
from dayscom.storage import Storage


home = Path(sys.argv[2]).resolve() / "profiles-v1"
storage = Storage(home)
if sys.argv[1] == "create":
    profile = storage.create_profile("桌面验收")
    storage.activate(profile)
    with storage.db as db:
        key = vault_write(profile, "loopback", "dayscom-test-fixture")
        db.execute("INSERT INTO provider VALUES(?,?,?,?,?,?,?)",
                   ("loopback", "本机测试服务", "chat_completions", sys.argv[3], "本机", key, 0))
        db.execute("INSERT INTO model(id,provider_id,remote_id,source) VALUES(?,?,?,?)",
                   ("fixture-model", "loopback", "dayscom-test-model", "手工"))
    storage.pref("model", "fixture-model")
    storage.pref("workspace", sys.argv[4])
else:
    for profile in storage.list_profiles():
        storage.activate(profile["id"])
        for row in storage.rows("SELECT credential_id FROM provider"):
            vault_delete(row["credential_id"])
