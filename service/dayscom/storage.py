import json
import sqlite3
from datetime import datetime, timezone
from uuid import uuid4


def identifier():
    return uuid4().hex


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


SCHEMA = """
CREATE TABLE IF NOT EXISTS conversation(
    id TEXT PRIMARY KEY, title TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
    draft TEXT NOT NULL DEFAULT '', draft_rev INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS preference(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS message(
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversation ON DELETE CASCADE,
    ordinal INTEGER NOT NULL, role TEXT NOT NULL, body TEXT NOT NULL,
    status TEXT NOT NULL, created TEXT NOT NULL, UNIQUE(conversation_id, ordinal)
);
CREATE TABLE IF NOT EXISTS run(
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversation ON DELETE CASCADE,
    client_id TEXT NOT NULL, question_id TEXT NOT NULL REFERENCES message ON DELETE CASCADE,
    answer_id TEXT NOT NULL REFERENCES message ON DELETE CASCADE,
    status TEXT NOT NULL, config TEXT NOT NULL, error TEXT, usage TEXT,
    UNIQUE(conversation_id, client_id)
);
CREATE TABLE IF NOT EXISTS provider(
    id TEXT PRIMARY KEY, name TEXT NOT NULL, protocol TEXT NOT NULL, base_url TEXT NOT NULL,
    region TEXT NOT NULL, credential_id TEXT, network_search INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS model(
    id TEXT PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES provider ON DELETE CASCADE,
    remote_id TEXT NOT NULL, source TEXT NOT NULL, favorite INTEGER NOT NULL DEFAULT 0,
    efforts TEXT NOT NULL DEFAULT '[]', effort TEXT, context_limit INTEGER,
    temperature_supported INTEGER NOT NULL DEFAULT 0, UNIQUE(provider_id, remote_id)
);
CREATE TABLE IF NOT EXISTS audit(
    id TEXT PRIMARY KEY, occurred TEXT NOT NULL, run_id TEXT, role TEXT NOT NULL,
    tool TEXT NOT NULL, decision TEXT NOT NULL, code TEXT NOT NULL
);
"""


class Storage:
    def __init__(self, home):
        self.home = home
        home.mkdir(parents=True, exist_ok=True)
        self.profiles = self.connect(home / "profiles.sqlite3")
        self.profiles.execute(
            "CREATE TABLE IF NOT EXISTS profile(id TEXT PRIMARY KEY, name TEXT NOT NULL, created TEXT NOT NULL)"
        )
        self.profiles.commit()
        self.current = None
        self.db = None

    @staticmethod
    def connect(path):
        db = sqlite3.connect(path)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA journal_mode=WAL")
        return db

    def list_profiles(self):
        return [dict(row) for row in self.profiles.execute("SELECT id,name FROM profile ORDER BY created")]

    def create_profile(self, name):
        if len(self.list_profiles()) >= 50:
            raise ValueError("最多可创建 50 位本机用户。")
        profile_id = identifier()
        with self.profiles:
            self.profiles.execute("INSERT INTO profile VALUES(?,?,?)", (profile_id, name, now()))
        return profile_id

    def activate(self, profile_id):
        if not self.profiles.execute("SELECT 1 FROM profile WHERE id=?", (profile_id,)).fetchone():
            raise LookupError("用户不存在。")
        folder = self.home / profile_id
        folder.mkdir(exist_ok=True)
        db = self.connect(folder / "workspace.sqlite3")
        try:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version > 1:
                raise RuntimeError("数据版本高于当前应用。")
            if not version:
                db.executescript(SCHEMA)
                db.execute("PRAGMA user_version=1")
            from .planner import SCHEMA as planner_schema
            from .exchange import SCHEMA as exchange_schema
            from .memory import SCHEMA as memory_schema
            from .proactive import SCHEMA as proactive_schema
            from .extensions import SCHEMA as extension_schema
            db.executescript(planner_schema + exchange_schema + memory_schema + proactive_schema + extension_schema)
            db.execute("""CREATE TABLE IF NOT EXISTS tool_issue(
                trace TEXT PRIMARY KEY REFERENCES audit(id) ON DELETE CASCADE, stage TEXT NOT NULL, field TEXT)""")
            db.execute("""CREATE TABLE IF NOT EXISTS chat_timeline(
                message_id TEXT PRIMARY KEY REFERENCES message ON DELETE CASCADE, blocks TEXT NOT NULL)""")
            if not any(row["name"] == "display_name" for row in db.execute("PRAGMA table_info(model)")):
                db.execute("ALTER TABLE model ADD COLUMN display_name TEXT NOT NULL DEFAULT ''")
            db.execute("""CREATE TABLE IF NOT EXISTS model_purpose(
                kind TEXT PRIMARY KEY, model_id TEXT NOT NULL REFERENCES model ON DELETE CASCADE)""")
            db.execute("""CREATE TABLE IF NOT EXISTS browser_board_state(
                conversation_id TEXT PRIMARY KEY REFERENCES conversation ON DELETE CASCADE,
                state TEXT NOT NULL)""")
            # Pre-0.1.16 successful probes are scoped to the exact model route.
            # Migrate once so that disabling image input later really disables it.
            legacy=db.execute("""SELECT m.id AS model_id,m.remote_id,p.id,p.base_url,p.protocol,p.region,q.value
                FROM preference q JOIN model m ON q.key='browser.vision.' || m.id
                JOIN provider p ON m.provider_id=p.id""").fetchall()
            if legacy:
                from .browser_vision import vision_signature
                for row in legacy:
                    if row["value"]==vision_signature(row,row):
                        db.execute("INSERT OR IGNORE INTO capability VALUES(?,'image')",(row["model_id"],))
                db.execute("DELETE FROM preference WHERE key LIKE 'browser.vision.%'")
            db.execute("UPDATE run SET status='interrupted' WHERE status IN ('running','waiting_approval')")
            note="上次回复时本地服务断开了。我保留了已收到的内容，先前操作可能已生效，不会自动重发。可以发消息让我先核对进度，再接着聊。"
            for row in db.execute("""SELECT m.id,m.body,t.blocks FROM message m LEFT JOIN chat_timeline t
                                  ON t.message_id=m.id WHERE m.status='streaming'""").fetchall():
                try:
                    blocks=json.loads(row["blocks"] or "[]")
                    if not isinstance(blocks,list) or not all(isinstance(b,dict) for b in blocks):
                        blocks=[]
                except ValueError:
                    blocks=[]
                for block in blocks:
                    if block.get("status")=="running":
                        block["status"]="interrupted"
                partial=row["body"]
                if partial and not any(b.get("kind")=="text" for b in blocks):
                    blocks.append({"kind":"text","text":partial})
                suffix=("\n\n" if partial else "")+note
                blocks.append({"kind":"text","text":suffix})
                db.execute("INSERT OR REPLACE INTO chat_timeline VALUES(?,?)",
                           (row["id"],json.dumps(blocks,ensure_ascii=False)))
                db.execute("UPDATE message SET status='interrupted',body=? WHERE id=?",(partial+suffix,row["id"]))
            db.commit()
        except Exception:
            db.close()
            raise
        if self.db is not None:
            self.db.close()
        self.current, self.db = profile_id, db

    def rows(self, sql, *args):
        return [dict(row) for row in self.db.execute(sql, args)]

    def one(self, sql, *args):
        row = self.db.execute(sql, args).fetchone()
        if row is None:
            raise LookupError("该项已删除或不属于当前用户。")
        return dict(row)

    def pref(self, key, value=None):
        if value is None:
            row = self.db.execute("SELECT value FROM preference WHERE key=?", (key,)).fetchone()
            return row["value"] if row else None
        with self.db:
            self.db.execute(
                "INSERT INTO preference VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (key, value)
            )
