"""User-confirmed source-linked memory and expiring local context."""
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import heapq
import re

from .errors import Failure
from .providers import validate_text
from .storage import identifier, now

SCHEMA = '''
CREATE TABLE IF NOT EXISTS memory(
 id TEXT PRIMARY KEY, source TEXT UNIQUE REFERENCES message ON DELETE CASCADE,
 summary TEXT NOT NULL, pinned INTEGER DEFAULT 0, global_scope INTEGER DEFAULT 0,
 updated TEXT NOT NULL, hits INTEGER DEFAULT 0, version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS memory_span(
 memory_id TEXT PRIMARY KEY REFERENCES memory ON DELETE CASCADE,
 first_char INTEGER NOT NULL CHECK(first_char>=1), size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 500)
);
CREATE TABLE IF NOT EXISTS memory_audit(
 id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, action TEXT NOT NULL, stamp TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_cursor(
 conversation_id TEXT PRIMARY KEY REFERENCES conversation ON DELETE CASCADE, position INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS short_state(
 id TEXT PRIMARY KEY, source TEXT UNIQUE REFERENCES message ON DELETE CASCADE,
 summary TEXT NOT NULL, expires TEXT NOT NULL
);
'''


def layer(item, moment):
    if item['pinned']:
        return 'latest'
    age = max(0, (moment-datetime.fromisoformat(item['updated'])).total_seconds()/86400)
    score = .78 * (.5**(age/30)) + min(.22, item['hits']*.04)
    return 'latest' if score >= .65 else 'former1' if score >= .35 else 'former2'


@dataclass
class MemoryTurn:
    # Shared by the parent and its role-limited copies, never between user turns.
    sources: dict = field(default_factory=dict)
    found: set = field(default_factory=set)
    submitted: set = field(default_factory=set)
    saved: list = field(default_factory=list)
    refused: bool = False


def checked_summary(value):
    text = validate_text(value, '长期记忆摘要', 500).strip()
    if re.search(r'(?i)(?:\b(?:sk-|gh[pousr]_|AKIA)[\w-]{10,}|(?:password|api[_ -]?key|bearer|cookie|密码|密钥|令牌|验证码)\s*[:：= ]\s*\S+)', text):
        raise Failure('MEMORY_SENSITIVE','请移除疑似凭据后再整理。')
    return text


class Memory:
    def memory_proposal(self, context, quote):
        cid = context.conversation
        run = self.runs.get(context.run_id)
        if (context.epoch != self.epoch or not run or run[1]!=cid or cid in self.deleting or
                self.conversation({'id':cid})['archived']):
            raise Failure('STALE_TARGET','本轮会话已变化，未保存。')
        if context.mode not in ('execute','free'):
            raise Failure('PERMISSION_DENIED','请切换到询问执行或自由执行后再委派保存。',stage='permission')
        if context.memory.refused:
            raise Failure('MEMORY_DECLINED','本轮已取消保存，不要再次请求。')
        if context.followups and context.followups.pending.is_set():
            raise Failure('FOLLOWUP_PENDING','收到新的用户消息，请先核对，原提议不写入。')
        if not isinstance(quote,str) or not 1 <= len(quote.strip()) <= 500:
            raise Failure('MEMORY_SOURCE','请逐字引用用户本人陈述的事实，不超过 500 字。')
        quote = quote.strip()
        if re.fullmatch(r'(?i)(?:ok|yes|好[的呀啊]?|可以|同意|确认|记住吧|行)[。.!！~～\s]*',quote):
            raise Failure('MEMORY_SOURCE','请引用用户陈述的事实，不能只引用同意保存的回复。')
        matches = [key for key,body in context.memory.sources.items() if quote in body]
        if len(matches) != 1:
            raise Failure('MEMORY_SOURCE','原句未能唯一对应本轮可见的用户消息，请引用更完整的用户原话。')
        rows = self.storage.rows("""SELECT id, ordinal, body FROM message WHERE id=? AND conversation_id=?
            AND role='user' AND status='completed'""", matches[0], cid)
        if not rows or rows[0]['body'] != context.memory.sources[matches[0]]:
            raise Failure('MEMORY_SOURCE','原消息已变化，未保存。')
        source = rows[0]
        if self.storage.rows('SELECT 1 FROM short_state WHERE source=? AND expires>?', source['id'], now()):
            raise Failure('MEMORY_EXISTS','此来源已有近期状态，不能自动转为长期记忆。')
        source['first_char'] = source['body'].index(quote)+1
        source['size'] = len(quote)
        return source

    def save_confirmed_memory(self, context, source, summary, shared):
        key = identifier()
        with self.storage.db as db:
            inserted = db.execute("""INSERT INTO memory(id,source,summary,global_scope,updated)
                VALUES(?,?,?,?,?) ON CONFLICT(source) DO NOTHING""", (key, source['id'], summary, shared, now()))
            if not inserted.rowcount:
                raise Failure('MEMORY_EXISTS','该来源已有记录，请在记忆整理中核对，未覆盖。')
            db.execute('INSERT INTO memory_span VALUES(?,?,?)',(key,source['first_char'],source['size']))
            db.execute('INSERT INTO memory_audit VALUES(?,?,?,?)',(identifier(),key,'secretary',now()))
        context.memory.saved.append(key)
        return {'saved':True, 'ordinal':source['ordinal'], 'global_scope':shared}

    def memory_sources(self, params):
        cid = self.conversation(params)['id']
        row = self.storage.rows('SELECT position FROM memory_cursor WHERE conversation_id=?',cid)
        position = row[0]['position'] if row else 0
        candidates = self.storage.rows('''SELECT id,ordinal,substr(body,1,500) AS summary,created FROM message
          WHERE conversation_id=? AND ordinal>? AND role='user' AND status='completed'
          AND NOT EXISTS (SELECT 1 FROM memory WHERE source=message.id)
          ORDER BY ordinal LIMIT 41''',cid,position)
        return {'position':position,'candidates':candidates[:40],'more':len(candidates)>40}

    def memory_commit(self, params):
        batch = self.memory_sources(params)
        if batch['position']!=params.get('position') or not batch['candidates']:
            raise Failure('CONFLICT','整理范围已变化，请重新预览。')
        source_ids = [row['id'] for row in batch['candidates']]
        if params['sources']!=source_ids:
            raise Failure('CONFLICT','消息有更新，请重新预览。')
        selected = params['selected']
        if not isinstance(selected,dict) or not set(selected).issubset(source_ids):
            raise ValueError()
        with self.storage.db as db:
            for source, row in selected.items():
                summary = validate_text(row['summary'],'记忆内容',500).strip()
                key = identifier()
                if row.get('short'):
                    expiry=(datetime.now(timezone.utc)+timedelta(days=7)).isoformat()
                    db.execute('INSERT INTO short_state VALUES(?,?,?,?)',(key,source,summary,expiry))
                else:
                    db.execute('INSERT INTO memory(id,source,summary,global_scope,updated) VALUES(?,?,?,?,?)',
                               (key,source,summary,bool(row.get('global_scope')),now()))
                db.execute('INSERT INTO memory_audit VALUES(?,?,?,?)',(identifier(),key,'create',now()))
            db.execute('INSERT OR REPLACE INTO memory_cursor VALUES(?,?)',(params['id'],batch['candidates'][-1]['ordinal']))
        return {'added':len(selected)}

    def _states(self, cid):
        stamp = datetime.now(timezone.utc).isoformat()
        with self.storage.db as db:
            db.execute('DELETE FROM short_state WHERE expires<=?', (stamp,))
        return self.storage.rows("""SELECT t.*,m.ordinal FROM short_state t JOIN message m ON t.source=m.id
          WHERE m.conversation_id=? AND m.status='completed' AND t.expires>? ORDER BY t.expires DESC LIMIT 50""", cid, stamp)

    def _memories(self, cid, *, query='', offset=0, key=None, search=False):
        # Only the UI needs the source preview. Search ranks every eligible summary.
        fields = '' if search else (",substr(s.body,coalesce(p.first_char,1),coalesce(p.size,500)) AS original,"
                                    " p.memory_id IS NOT NULL AS via_secretary")
        sql = f"""SELECT m.*,s.conversation_id,s.ordinal,c.title{fields}
          FROM memory m JOIN message s ON m.source=s.id JOIN conversation c ON s.conversation_id=c.id
          LEFT JOIN memory_span p ON p.memory_id=m.id
          WHERE s.status='completed' AND (s.conversation_id=? OR m.global_scope=1)"""
        args = [cid]
        if key is not None:
            sql += ' AND m.id=?'
            args.append(key)
        if not search:
            sql += ' AND instr(lower(m.summary),lower(?)) ORDER BY m.pinned DESC,m.updated DESC,m.id LIMIT 121 OFFSET ?'
            args.extend([query, offset])
        cursor = self.storage.db.execute(sql, args)
        stamp = datetime.now(timezone.utc)
        while batch := cursor.fetchmany(128):
            for row in batch:
                yield {**dict(row), 'layer': layer(row, stamp)}

    def memory_list(self, params):
        cid = self.conversation(params)['id']
        offset = params.get('offset', 0)
        if type(offset) is not int or not 0 <= offset <= 2**63-1:
            raise Failure('INVALID_ARGUMENT','无效的记忆页码。')
        rows = list(self._memories(cid, query=params.get('query',''), offset=offset))
        return {'items':rows[:120], 'more':len(rows)>120, 'states':self._states(cid)}

    def memory_edit(self, params):
        key, action = params['memory_id'], params['action']
        cid = self.conversation(params)['id']
        entries = self._states(cid) if action=='expire' else self._memories(cid, key=key)
        item = next((entry for entry in entries if entry['id']==key), None)
        if not item or action!='expire' and item['version']!=params.get('version'):
            raise Failure('CONFLICT','该记忆已更新或失效。')
        with self.storage.db as db:
            if action=='expire':
                db.execute('DELETE FROM short_state WHERE id=?',(key,))
            elif action=='delete':
                db.execute('DELETE FROM memory WHERE id=?',(key,))
            elif action=='save':
                summary = validate_text(params['summary'],'记忆内容',500).strip()
                db.execute('UPDATE memory SET summary=?,pinned=?,global_scope=?,updated=?,version=version+1 WHERE id=?',
                           (summary, bool(params['pinned']), bool(params['global_scope']),now(),key))
            else:
                raise ValueError()
            db.execute('INSERT INTO memory_audit VALUES(?,?,?,?)',(identifier(),key,action,now()))
        return True

    def recall(self, cid, query, *, recent=False):
        self.conversation({'id':cid})
        if recent:
            return [{'summary':v['summary'],'expires':v['expires'],'source':v['ordinal']} for v in self._states(cid)[:8]]
        phrase = query.casefold().strip()
        tokens = set(re.findall(r'[a-z0-9]+|[\u3400-\u9fff]', phrase))
        priority = {'latest':2, 'former1':1, 'former2':0}

        def candidates():
            for item in self._memories(cid, search=True):
                summary = item['summary'].casefold()
                exact = bool(phrase) and phrase in summary
                matched = sum(t in summary for t in tokens)
                if not exact and not matched and (phrase or not item['pinned']):
                    continue
                rank = (exact, matched, item['pinned'], priority[item['layer']], item['updated'], item['id'])
                yield rank, item

        best = heapq.nlargest(8, candidates(), key=lambda pair:pair[0])
        with self.storage.db as db:
            db.executemany('UPDATE memory SET hits=hits+1 WHERE id=?', [(r['id'],) for _,r in best])
        return [{k:row[k] for k in ('id','summary','title','ordinal','layer')} for _,row in best]

    def fragment(self, cid, key, cursor):
        if type(cursor) is not int or cursor<0:
            raise Failure('INVALID_ARGUMENT','cursor 应为非负整数。')
        items=self.storage.rows('''SELECT CASE WHEN p.memory_id IS NULL THEN s.body
            ELSE substr(s.body,p.first_char,p.size) END AS body FROM message s JOIN memory m ON m.source=s.id
            LEFT JOIN memory_span p ON p.memory_id=m.id WHERE m.id=? AND
            (s.conversation_id=? OR m.global_scope=1) AND s.status='completed' ''',key,cid)
        if not items:
            raise Failure('MEMORY_NOT_FOUND','来源已删除或未授权。请重新搜索，不要猜测编号。')
        body=items[0]['body']
        if cursor>len(body):
            raise Failure('INVALID_ARGUMENT','cursor 超出原文范围，请使用前一段的 next。')
        return {'text':body[cursor:cursor+3000], 'next':cursor+3000 if cursor+3000<len(body) else None}
