"""User-confirmed source-linked memory and expiring local context."""
from datetime import datetime, timedelta, timezone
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


class Memory:
    def memory_sources(self, params):
        cid = self.conversation(params)['id']
        row = self.storage.rows('SELECT position FROM memory_cursor WHERE conversation_id=?',cid)
        position = row[0]['position'] if row else 0
        candidates = self.storage.rows('''SELECT id,ordinal,substr(body,1,500) AS summary,created FROM message
          WHERE conversation_id=? AND ordinal>? AND role='user' AND status='completed' ORDER BY ordinal LIMIT 41''',cid,position)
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

    def memory_list(self, params):
        cid = self.conversation(params)['id']
        stamp=datetime.now(timezone.utc)
        rows=self.storage.rows('''SELECT m.*,s.conversation_id,s.ordinal,substr(s.body,1,500) AS original,c.title
          FROM memory m JOIN message s ON m.source=s.id JOIN conversation c ON s.conversation_id=c.id
          WHERE s.status='completed' AND (s.conversation_id=? OR m.global_scope=1)
          AND instr(lower(m.summary),lower(?)) ORDER BY m.pinned DESC,m.updated DESC LIMIT 120''',cid,params.get('query',''))
        for row in rows:
            row['layer']=layer(row,stamp)
        with self.storage.db as db:
            db.execute('DELETE FROM short_state WHERE expires<=?',(stamp.isoformat(),))
        states=self.storage.rows('''SELECT t.*,m.ordinal FROM short_state t JOIN message m ON t.source=m.id
         WHERE m.conversation_id=? AND m.status='completed' AND t.expires>? ORDER BY t.expires DESC LIMIT 50''',cid,stamp.isoformat())
        return {'items':rows,'states':states}

    def memory_edit(self, params):
        key, action = params['memory_id'], params['action']
        current=self.memory_list({'id':params['id'],'query':params.get('query','')})
        entries = current['states'] if action=='expire' else current['items']
        item=next((entry for entry in entries if entry['id']==key),None)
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
        data=self.memory_list({'id':cid})
        if recent:
            return [{'summary':v['summary'],'expires':v['expires'],'source':v['ordinal']} for v in data['states'][:8]]
        tokens=set(re.findall(r'[a-z0-9]{2,}|[\u3400-\u9fff]',query.casefold()))
        ranked=[]
        for item in data['items']:
            matched=sum(t in item['summary'].casefold() for t in tokens)
            if not matched and not item['pinned']:
                continue
            ranked.append((matched+int(item['pinned'])*4,item))
        best=sorted(ranked,key=lambda v:v[0],reverse=True)[:8]
        with self.storage.db as db:
            db.executemany('UPDATE memory SET hits=hits+1 WHERE id=?',[(r['id'],) for _,r in best])
        return [{k:row[k] for k in ('id','summary','title','ordinal','layer')} for _,row in best]

    def fragment(self, cid, key, cursor):
        if cursor<0:
            raise ValueError()
        item=self.storage.one('''SELECT s.body FROM message s JOIN memory m ON m.source=s.id WHERE m.id=? AND
            (s.conversation_id=? OR m.global_scope=1) AND s.status='completed' ''',key,cid)
        body=item['body']
        return {'text':body[cursor:cursor+3000], 'next':cursor+3000 if cursor+3000<len(body) else None}
