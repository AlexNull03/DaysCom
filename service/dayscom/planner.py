"""Local calendar, diary and versioned author-aware edits."""
import heapq
from itertools import islice
import json
import re
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from dateutil.rrule import DAILY, WEEKLY, MONTHLY, YEARLY, rrule

from .errors import Failure
from .providers import validate_text
from .storage import identifier, now

SCHEMA = '''
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, body TEXT NOT NULL, revision INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS exception(event_id TEXT REFERENCES events ON DELETE CASCADE, start TEXT,
    PRIMARY KEY(event_id,start));
CREATE TABLE IF NOT EXISTS reminder(slot TEXT PRIMARY KEY, due TEXT, title TEXT, dismissed INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS journal(id TEXT PRIMARY KEY, day TEXT NOT NULL, author TEXT NOT NULL,
    revision INTEGER NOT NULL, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS revision(id TEXT REFERENCES journal ON DELETE CASCADE, version INTEGER,
    body TEXT NOT NULL, tags TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY(id,version));
'''
FREQUENCIES = {'day': DAILY, 'week': WEEKLY, 'month': MONTHLY, 'year': YEARLY}


def check_revision(row, params):
    if row['revision'] != params.get('revision'):
        raise Failure('CONFLICT', '记录已更新，请重新打开以查看最新版本。')


def local_time(value, zone, fold=0):
    candidate = value.replace(tzinfo=zone, fold=fold)
    if candidate.astimezone(timezone.utc).astimezone(zone).replace(tzinfo=None) != value:
        raise Failure('INVALID_TIME', '当地时间因夏令时跳过，请选择其他时间。')
    return candidate


def event_data(params):
    start, end = (datetime.fromisoformat(params[field]) for field in ('start','end'))
    if start.tzinfo or end.tzinfo or start.year < 1970 or end.year > 2200:
        raise Failure('INVALID_TIME', '请使用 1970–2200 年之间的当地时间。')
    if params.get('all_day'):
        start = datetime.combine(start.date(), datetime.min.time())
        end = max(start + timedelta(days=1), datetime.combine(end.date(), datetime.min.time()))
    try:
        zone = ZoneInfo(params['zone'])
    except ZoneInfoNotFoundError:
        raise Failure('INVALID_TIMEZONE', '请输入有效的时区，例如 Asia/Shanghai。') from None
    fold = int(params.get('fold', 0))
    if end <= start or end - start > timedelta(days=366) or local_time(end, zone, fold) <= local_time(start, zone, fold):
        raise Failure('INVALID_TIME', '结束须晚于开始，单个事项最长一年。')
    repeat = params.get('repeat', '')
    interval = int(params.get('interval', 1))
    count = int(params.get('count') or 0)
    until = params.get('until', '')
    if repeat and repeat not in FREQUENCIES or not 1 <= interval <= 365 or not 0 <= count <= 10000:
        raise Failure('INVALID_RULE', '重复间隔或次数无效。')
    if until and date.fromisoformat(until) < start.date():
        raise Failure('INVALID_RULE', '重复结束日期须在首次发生日期之后。')
    reminder = int(params.get('reminder', -1))
    if reminder not in (-1,0,5,10,15,30,60,1440):
        raise Failure('INVALID_ARGUMENT', '提醒时间无效。')
    weekdays = sorted(set(params.get('weekdays', [])))
    if not all(type(i) is int and 0 <= i <= 6 for i in weekdays):
        raise ValueError()
    return dict(title=validate_text(params['title'], '标题', 120).strip(),
                start=start.isoformat(timespec='minutes'), end=end.isoformat(timespec='minutes'),
                zone=zone.key, fold=fold, repeat=repeat, interval=interval, count=count, until=until,
                weekdays=weekdays, reminder=reminder, completed=bool(params.get('completed')),
                all_day=bool(params.get('all_day')), location=validate_text(params.get('location',''), '地点',200,True),
                notes=validate_text(params.get('notes',''), '备注',2000,True))


def instances(body, first, last, zone):
    start, end = (datetime.fromisoformat(body[key]) for key in ('start','end'))
    span = end - start
    source_zone = ZoneInfo(body['zone'])
    if body['repeat']:
        until = datetime.fromisoformat(body['until']) + timedelta(days=1,seconds=-1) if body['until'] else None
        rule = rrule(FREQUENCIES[body['repeat']], dtstart=start, interval=body['interval'],
                     byweekday=body['weekdays'] or None if body['repeat'] == 'week' else None,
                     count=body['count'] or None, until=until)
        candidates = rule.xafter(first - span - timedelta(days=2), inc=True)
    else:
        candidates = [start]
    until_exclusive = last + timedelta(days=2)
    for when in candidates:
        if when >= until_exclusive or body.get('cutoff') and when >= datetime.fromisoformat(body['cutoff']):
            break
        try:
            original = local_time(when, source_zone, body['fold'])
            finish = local_time(when + span, source_zone, body['fold'])
        except Failure:
            continue
        begin = when if body['all_day'] else original.astimezone(zone).replace(tzinfo=None)
        stop = when + span if body['all_day'] else finish.astimezone(zone).replace(tzinfo=None)
        if begin < last and stop > first:
            yield {**body, 'occurrence': when.isoformat(timespec='minutes'), 'occurrence_end': (when+span).isoformat(timespec='minutes'),
                   'local_start': begin.isoformat(timespec='minutes'), 'local_end': stop.isoformat(timespec='minutes'),
                   'utc': original.astimezone(timezone.utc).isoformat()}


def calendar_bounds(start, end, zone):
    try:
        tz = ZoneInfo(zone) if zone else None
    except (ValueError, ZoneInfoNotFoundError):
        raise Failure('INVALID_TIMEZONE', '请输入有效的 IANA 时区，如 Asia/Shanghai。') from None
    try:
        first, last = datetime.fromisoformat(start), datetime.fromisoformat(end)
        fmt = 'minutes' if 'T' in start else 'date'
        for point, raw in ((first, start), (last, end)):
            expected = point.date().isoformat() if fmt == 'date' else point.isoformat(timespec='minutes')
            if point.tzinfo or raw != expected or not 1970 <= point.year <= 2200:
                raise ValueError()
            local_time(point, tz)
        if fmt == 'date':
            last += timedelta(days=1)
        if first >= last:
            raise ValueError()
    except ValueError:
        raise Failure('INVALID_ARGUMENT','起止须同为 YYYY-MM-DD（含结束日）或 YYYY-MM-DDTHH:mm（不含结束时刻），1970–2200 年，结束须在开始之后。') from None
    return first, last, tz


def reminder_days(raw):
    if not isinstance(raw, str) or len(raw) > 2048:
        raise Failure('INVALID_ARGUMENT','提前天数请用逗号分隔，最多 2048 个字符。')
    values = [part.strip() for part in re.split('[,，]', raw)]
    if not all(re.fullmatch('[0-9]+', value) and int(value) <= (date(2200,12,31) - date(1970,1,1)).days for value in values):
        raise Failure('INVALID_ARGUMENT','请用逗号分隔非负整数，如 3,0。不要留空项或超出日历跨度。')
    return sorted({int(value) for value in values}, reverse=True)


class Planner:
    def planner_bind(self, params):
        kind=params.get('kind')
        if kind not in ('calendar','diary'):
            raise ValueError()
        cid = params.get('id')
        if cid is not None:
            row = self.conversation(params)
            if row["archived"] or cid in self.deleting:
                raise Failure("CONTEXT_REQUIRED","请先选择未归档的会话。")
        if self.planner_bindings.get(kind) != cid:
            self.invalidate_plans(kind)
            previous = self.planner_bindings.pop(kind,None)
            self.scenes.pop((previous,kind),None)
            if cid is not None:
                self.planner_bindings[kind]=cid
        return True

    def planner_scopes(self,cid):
        return [kind for kind,owner in self.planner_bindings.items() if cid==owner]

    def planner_permission(self, params):
        key = params['key']
        if key not in ('calendar.read','calendar.write','diary.read','diary.write','reader.read','video.read'):
            raise ValueError()
        self.storage.pref(key, 'on' if params['enabled'] is True else 'off')
        if key in ("reader.read","video.read"):
            self.scene_waits.notify()
        elif params['enabled'] is not True:
            self.invalidate_plans(key.split('.')[0], key)
        return {'key':key,'enabled':self.storage.pref(key) == 'on'}

    def calendar_query(self, params):
        first, last = (datetime.fromisoformat(params[key]) for key in ('from','to'))
        if not first < last <= first + timedelta(days=93):
            raise Failure('INVALID_ARGUMENT','请选择 1 至 93 天的查询范围。')
        zone = ZoneInfo(params['zone'])
        rows = list(islice(self.calendar_instances(first, last, zone, params.get('query','')), 801))
        if len(rows) > 800:
            raise Failure('OUTPUT_LIMIT','结果较多，请缩小时间范围或添加关键词。')
        return rows

    def calendar_instances(self, first, last, zone, query=''):
        excluded = {(r['event_id'], r['start']) for r in self.storage.rows('SELECT * FROM exception')}

        def series(event):
            body = json.loads(event['body'])
            if query.casefold() not in ' '.join(body[k] for k in ('title','location','notes')).casefold():
                return
            for item in instances(body, first, last, zone):
                if (event['id'],item['occurrence']) not in excluded:
                    yield {**item, 'id':event['id'], 'revision':event['revision']}

        streams = (series(event) for event in self.storage.rows('SELECT * FROM events ORDER BY id'))
        yield from heapq.merge(*streams, key=lambda item:item['local_start'])

    def calendar_page(self, cursor, bounds=None):
        # Enumerate only the requested page, never materialize an unbounded recurrence.
        size = 40
        if type(cursor) is not int or not 0 <= cursor <= 2**63-2-size:
            raise Failure('INVALID_ARGUMENT','cursor 首次填 0，后续使用返回的 next_cursor。')
        if bounds:
            rows = list(islice(self.calendar_instances(*bounds), cursor, cursor+size+1))
        else:
            events = self.storage.rows("""SELECT * FROM events ORDER BY json_extract(body,'$.start'),id
                LIMIT ? OFFSET ?""", size+1, cursor)
            rows = []
            for event in events:
                exceptions = self.storage.rows('SELECT start FROM exception WHERE event_id=? ORDER BY start',event['id'])
                rows.append({**json.loads(event['body']), 'id':event['id'], 'revision':event['revision'],
                             'excluded_occurrences':[row['start'] for row in exceptions]})
        return {'entries':rows[:size], 'next_cursor':cursor+size if len(rows)>size else None,
                'view':'occurrences' if bounds else 'series', 'zone':(bounds[2].key if bounds[2] else 'local') if bounds else 'per_event'}

    def calendar_change(self, params):
        removing = params.get('delete') is True
        key = params.get('id')
        scope = params.get('scope', 'series')
        if scope not in ('series','one','future') or removing and not key:
            raise ValueError()
        with self.storage.db as db:
            body=None
            if key:
                previous = self.storage.one('SELECT * FROM events WHERE id=?',key)
                check_revision(previous,params)
                old = json.loads(previous['body'])
                if not removing:
                    defaults=old
                    if old["repeat"] and scope!="series" and "occurrence" in params:
                        when=datetime.fromisoformat(params["occurrence"])
                        span=datetime.fromisoformat(old["end"])-datetime.fromisoformat(old["start"])
                        defaults={**old,"start":when.isoformat(timespec="minutes"),
                                  "end":(when+span).isoformat(timespec="minutes")}
                    body=event_data({**defaults,**params})
                db.execute('DELETE FROM reminder WHERE slot LIKE ? AND dismissed=0',(key+'/%',))
                if not old['repeat']:
                    scope = 'series'
                if scope != 'series':
                    when = datetime.fromisoformat(params['occurrence'])
                    possible = instances(old, when, when + timedelta(minutes=1), ZoneInfo(old['zone']))
                    if not any(item['occurrence'] == params['occurrence'] for item in possible):
                        raise Failure('STALE_TARGET','该次日程已失效。')
                    if scope == 'one':
                        db.execute('INSERT INTO exception VALUES(?,?)',(key,params['occurrence']))
                        if body:
                            body.update(repeat='',count=0,until='',weekdays=[])
                    else:
                        old['cutoff'] = params['occurrence']
                    db.execute('UPDATE events SET revision=revision+1,body=? WHERE id=?',(json.dumps(old),key))
                    key = None
                elif removing:
                    db.execute('DELETE FROM events WHERE id=?',(key,))
                else:
                    db.execute('UPDATE events SET revision=revision+1,body=? WHERE id=?',(json.dumps(body),key))
            if not removing and not key:
                if body is None:
                    body=event_data(params)
                key=identifier()
                db.execute('INSERT INTO events VALUES(?,?,1)',(key,json.dumps(body)))
        self.emit('planner.changed', kind='calendar')
        return {'id':key, 'deleted':removing}

    def reminder_batch(self, options, today):
        """Keep each occurrence separate even when the parent series repeats forever."""
        zone = ZoneInfo(options['zone'])
        offsets = set(options['days'])
        first = datetime.combine(today, datetime.min.time())
        last = first + timedelta(days=max(offsets)+1)
        sent = {(row['event_id'],row['occurrence'],row['ahead']):row['delivered']
                for row in self.storage.rows('SELECT * FROM calendar_delivery WHERE occurrence>=?',
                                             str(today-timedelta(days=2)))}
        items = []
        for event in self.calendar_instances(first, last, zone):
            ahead = (date.fromisoformat(event['local_start'][:10])-today).days
            key = (event['id'],event['occurrence'],ahead)
            if event['completed'] or ahead not in offsets or sent.get(key):
                continue
            when = event['local_start'].replace('T',' ')
            if event['all_day']:
                when = when[:10]+' 全天'
            lead = f'还有 {ahead} 天' if ahead else '今天'
            title = ' '.join(event['title'].splitlines())
            items.append({'key':key, 'attempted':key in sent, 'revision':event['revision'],
                          'line':f'{lead} · {when} · {title}'})
            if len(items) == 40:
                break
        return items

    def calendar_due(self, params):
        zone = ZoneInfo(params['zone'])
        moment = datetime.now(timezone.utc)
        day = moment.astimezone(zone).date()
        with self.storage.db as db:
            for row in self.calendar_query({'from':str(day-timedelta(days=1)), 'to':str(day+timedelta(days=3)), 'zone':zone.key}):
                if row['completed'] or row['reminder'] < 0:
                    continue
                due = datetime.fromisoformat(row['utc']) - timedelta(minutes=row['reminder'])
                if moment - timedelta(hours=12) < due <= moment:
                    key = f"{row['id']}/{row['occurrence']}/{row['reminder']}"
                    db.execute('INSERT OR IGNORE INTO reminder(slot,due,title) VALUES(?,?,?)',(key,due.isoformat(),row['title']))
            return self.storage.rows('SELECT * FROM reminder WHERE dismissed=0 AND due<=? ORDER BY due LIMIT 10',moment.isoformat())

    def calendar_dismiss(self, params):
        with self.storage.db as db:
            db.execute('UPDATE reminder SET dismissed=?,due=? WHERE slot=?',
                       (0 if params.get('snooze') else 1, (datetime.now(timezone.utc)+timedelta(minutes=10)).isoformat(),params['slot']))
        return True

    def diary_query(self, params):
        if params.get('id'):
            return self.storage.rows('SELECT * FROM revision WHERE id=? ORDER BY version DESC LIMIT 15',params['id'])
        day = date.fromisoformat(params['day'])
        search = params.get('query','').strip()
        author = params.get('author','')
        rows = self.storage.rows('''SELECT j.*,r.body,r.tags,r.updated FROM journal j JOIN revision r ON j.id=r.id AND j.revision=r.version
          WHERE (?='' OR j.author=?) AND ((?='' AND j.day=?) OR (?<>'' AND instr(lower(r.body || ' ' || r.tags),lower(?))))
          ORDER BY day DESC, r.updated DESC LIMIT 40''',author,author,search,day.isoformat(),search,search)
        return {'entries':rows,'days':[row['day'] for row in self.storage.rows('SELECT DISTINCT day FROM journal WHERE day LIKE ?',day.strftime('%Y-%m-')+'%')]}

    def diary_change(self, params, actor='user'):
        key = params.get('id')
        removing = params.get('delete') is True
        if not removing:
            text = validate_text(params['body'],'正文',12000)
            tags = validate_text(params.get('tags',''),'标签',250,True)
            day = date.fromisoformat(params['day']).isoformat()
        with self.storage.db as db:
            if key:
                previous = self.storage.one('SELECT * FROM journal WHERE id=?', key)
                if previous['author'] != actor and (actor == 'ai' or not removing):
                    raise Failure('PERMISSION_DENIED','只能编辑自己署名的条目。')
                check_revision(previous,params)
                if removing:
                    db.execute('DELETE FROM journal WHERE id=?',(key,))
                else:
                    version = previous['revision']+1
                    db.execute('UPDATE journal SET revision=?,day=? WHERE id=?',(version,day,key))
            elif not removing:
                key,version=identifier(),1
                db.execute('INSERT INTO journal VALUES(?,?,?,?,?)',(key,day,actor,version,now()))
            else:
                raise ValueError()
            if not removing:
                db.execute('INSERT INTO revision VALUES(?,?,?,?,?)',(key,version,text,tags,now()))
        self.emit('planner.changed',kind='diary')
        return {'id':key,'deleted':removing}
