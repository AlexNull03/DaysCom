import React, { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bell, CalendarDays, Check, ChevronLeft, ChevronRight, Clock, Edit3, History, Plus, Trash2 } from 'lucide-react';
import { Modal, IconButton, ErrorNotice } from './controls';
import { shortDate } from './api';

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const weekdays = ['一','二','三','四','五','六','日'];
const dayKey = date => [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
const dateFor = key => new Date(`${key}T12:00:00`);
const shift = (key,n) => { const d = dateFor(key); d.setDate(d.getDate()+n); return dayKey(d); };
function monthShift(key,n) {
  const d = dateFor(key), date = d.getDate();
  d.setDate(1); d.setMonth(d.getMonth()+n);
  d.setDate(Math.min(date,new Date(d.getFullYear(),d.getMonth()+1,0).getDate()));
  return dayKey(d);
}
const today = () => dayKey(new Date());
const monday = key => shift(key,-((dateFor(key).getDay()+6)%7));
const dateLabel = key => dateFor(key).toLocaleDateString('zh-CN',{ month:'long', day:'numeric', weekday:'short' });
const clock = event => event.all_day ? '全天' : `${event.local_start.slice(11)}–${event.local_end.slice(11)}`;
const tags = text => text.split(/[,，、\s]+/).filter(Boolean);
function useLoad(kind, call, args, epoch) {
  const [data,setData] = useState(null), [error,setError] = useState(''), [revision,setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  const query = JSON.stringify(args);
  useEffect(() => {
    let valid = true;
    call(`${kind}.query`, JSON.parse(query), epoch).then(next => {
      if (valid) { setData(next); setError(''); }
    }).catch(e => { if (valid) setError(e.message); });
    return () => { valid = false; };
  }, [kind,query,revision,epoch]);
  useEffect(() => {
    function reload(e) { if (e.detail === kind) refresh(); }
    window.addEventListener('dayscom-refresh',reload);
    const unsubscribe = window.desktop.subscribe(e => { if (e.event === 'planner.changed' && e.epoch === epoch && e.kind === kind) refresh(); });
    return () => { unsubscribe(); window.removeEventListener('dayscom-refresh',reload); };
  }, [kind,epoch]);
  return [data, error, setError];
}

function Dates({day, select, step, month, title}) {
  return <div className="date-toolbar"><h2>{title}</h2><div className="date-actions">
    <IconButton icon={ChevronLeft} label="上一周期" onClick={() => select(month ? monthShift(day,-1) : shift(day,-step))}/>
    <button className="quiet-button" onClick={() => select(today())}>今天</button>
    <IconButton icon={ChevronRight} label="下一周期" onClick={() => select(month ? monthShift(day,1) : shift(day,step))}/>
    <input aria-label="选择日期" type="date" value={day} onChange={e => e.target.value && select(e.target.value)} />
  </div></div>;
}

function EventEditor({ initial, call, close }) {
  const [form,setForm] = useState(initial), [error,setError] = useState(''), [busy,setBusy] = useState(false);
  const update = patch => setForm(value => ({...value,...patch}));
  const input = key => ({ value:form[key] ?? '', onChange:e => update({[key]:e.target.value}) });
  async function save(remove) {
    if (busy) return;
    const range = {one:'本次',future:'本次及以后',series:'整个系列'}[form.scope];
    if (remove && !await window.desktop.confirm('删除日程',`删除「${initial.title}」？`,initial.repeat ? `影响范围为${range}` : '删除后无法恢复。')) return;
    setBusy(true);
    try { await call('calendar.change',{...form,delete:remove}); close(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <Modal title={form.id ? '编辑日程':'新建日程'} onClose={close}>
    <form className="entry-form" onSubmit={event => { event.preventDefault(); save(false); }}>
      <label>日程标题<input autoFocus required maxLength={120} {...input('title')} /></label>
      {initial.id && initial.repeat && <label>修改或删除范围<select value={form.scope} onChange={e => update({scope:e.target.value,
        start:e.target.value === 'series' ? initial.seriesStart : initial.occurrence,
        end:e.target.value === 'series' ? initial.seriesEnd : initial.occurrence_end})}>
        <option value="one">仅本次</option><option value="future">本次及以后</option><option value="series">整个系列</option></select></label>}
      <div className="field-grid">{['start','end'].map((key,i) => <label key={key}>{i ? form.all_day ? '结束日期（不含）' : '结束时间' : '开始时间'}
        <input type={form.all_day?'date':'datetime-local'} required value={form.all_day ? form[key].slice(0,10) : form[key]}
          onChange={e => update({[key]:e.target.value + (form.all_day ? 'T00:00' : '')})}/></label>)}</div>
      <div className="field-grid"><label className="check-label"><input type="checkbox" checked={form.all_day} onChange={e => update({all_day:e.target.checked,
        end:e.target.checked && form.start.slice(0,10) === form.end.slice(0,10) ? `${shift(form.start.slice(0,10),1)}T00:00` : form.end})}/>全天</label>
      <label className="check-label"><input type="checkbox" checked={form.completed} onChange={e => update({completed:e.target.checked})}/>已完成</label></div>
      <div className="field-grid"><label>时区<input list="zones" required {...input('zone')} /></label><datalist id="zones">{Intl.supportedValuesOf('timeZone').map(tz => <option key={tz}>{tz}</option>)}</datalist>
      <label>提醒<select {...input('reminder')}>{[-1,0,5,10,15,30,60,1440].map(n => <option value={n} key={n}>{n<0?'关闭':n===0?'开始时':`提前 ${n} 分钟`}</option>)}</select></label></div>
      {form.scope !== 'one' && <><div className="field-grid"><label>重复<select aria-label="重复" {...input('repeat')}>
        {Object.entries({'':'不重复',day:'按天',week:'按周',month:'按月',year:'按年'}).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        {form.repeat && <label>间隔<input type="number" min="1" max="365" {...input('interval')}/></label>}</div>
        {form.repeat === 'week' && <div className="weekday-picker">{weekdays.map((name,i) => <button key={i} type="button" className="button button--small" aria-pressed={form.weekdays.includes(i)}
          onClick={() => update({weekdays:form.weekdays.includes(i) ? form.weekdays.filter(v => v !== i) : [...form.weekdays,i]})}>{name}</button>)}</div>}
        {form.repeat && <div className="field-grid"><label>截止日期<input type="date" {...input('until')} /></label>
          <label>最多次数（0 为不限）<input type="number" min="0" max="10000" {...input('count')} /></label></div>}</>}
      <label>地点<input {...input('location')} maxLength="200" /></label><label>备注<textarea rows={2} maxLength={2000} {...input('notes')}/></label>
      <ErrorNotice message={error}/><div className="button-line">{form.id && <button type="button" disabled={busy} className="quiet-button danger-text" onClick={() => save(true)}><Trash2 size={16}/>删除日程</button>}
        <button className="button button--primary" disabled={busy || !form.title.trim()}>保存日程</button></div>
    </form>
  </Modal>;
}

export function Calendar({call,epoch}) {
  const [day,select] = useState(today), [view,setView] = useState('month');
  const [editing,edit] = useState(null), [query,search] = useState(''), [status,filter] = useState('all');
  const month = view === 'month';
  const start = month ? monday(day.slice(0,8)+'01') : view === 'week' ? monday(day) : day;
  const count = {month:42,week:7,day:1,agenda:30}[view];
  const dates = Array.from({length:count},(_,i) => shift(start,i));
  const [rows,problem,setError] = useLoad('calendar',call,{from:start,to:shift(start,count),zone,query},epoch);
  const events = (rows || []).filter(row => status === 'all' || row.completed === (status === 'done'));
  function create(key=day) {
    edit({title:'',start:key+'T09:00',end:key+'T10:00',all_day:false,completed:false,zone,reminder:-1,repeat:'',weekdays:[],interval:1,count:0,until:'',scope:'series'});
  }
  function open(event) { edit({...event,seriesStart:event.start,seriesEnd:event.end,start:event.occurrence,end:event.occurrence_end,scope:event.repeat?'one':'series'}); }
  const onDay = key => events.filter(e => e.local_start < shift(key,1)+'T00:00' && e.local_end > key+'T00:00');
  function group(key) {
    const entries = onDay(key);
    if (!entries.length && view === 'agenda') return null;
    return <section className="date-group" key={key}><h3>{dateLabel(key)}<IconButton label={`新建 ${key} 日程`} icon={Plus} onClick={() => create(key)}/></h3>
      {!entries.length && <p className="muted">这天还没有安排。</p>}
      {entries.map(row => <div className={`event-row ${row.completed ? 'done':''}`} key={row.id+row.occurrence}>
        <button className="event-check" aria-label={row.completed ? '恢复待办':'标记完成'} onClick={() => call('calendar.change',{
          ...row,start:row.occurrence,end:row.occurrence_end,completed:!row.completed,scope:row.repeat?'one':'series',
        }).catch(e => setError(e.message))}>{row.completed && <Check size={15}/>}</button>
        <button className="event-title" onClick={() => open(row)}><strong>{row.title}</strong><small>{clock(row)} {row.zone !== zone && `· ${row.zone} ${row.occurrence.slice(11)}`} {row.location} {row.repeat && '· 重复'}</small></button>
        {row.reminder >= 0 && <Bell size={14}/>}
      </div>)}
    </section>;
  }
  return <div className="planner">
    <div className="planner-heading"><h1>日程</h1><button className="button button--primary" onClick={() => create()}><Plus size={16}/>新建日程</button></div>
    <Dates day={day} select={select} step={count} month={month} title={month ? `${day.slice(0,4)} 年 ${Number(day.slice(5,7))} 月` : dateLabel(day)} />
    <div className="date-toolbar"><div className="segments">{Object.entries({month:'月',week:'周',day:'日',agenda:'议程'}).map(([key,name]) =>
      <button key={key} aria-pressed={view === key} onClick={() => setView(key)}>{name}</button>)}</div>
      <div className="date-actions"><input aria-label="搜索日程" placeholder="搜索标题、地点或备注" value={query} onChange={e => search(e.target.value)}/>
        <select aria-label="完成状态" value={status} onChange={e => filter(e.target.value)}><option value="all">全部</option><option value="open">待办</option><option value="done">已完成</option></select></div>
    </div><ErrorNotice message={problem} />
    {month && <div className="month-grid">{weekdays.map(name => <span key={name}>{name}</span>)}{dates.map(key => {
      const items = onDay(key);
      return <button key={key} aria-label={key} className={`${key === day ? 'picked':''} ${key === today() ? 'today':''} ${key.slice(5,7) === day.slice(5,7)?'':'outside'}`}
        onClick={() => select(key)} onDoubleClick={() => create(key)}><b>{Number(key.slice(8))}</b>
        {items.slice(0,2).map(item => <small className="ellipsis" key={item.id+item.occurrence}>{item.title}</small>)}{items.length > 2 && <small>+{items.length-2}</small>}</button>;
    })}</div>}
    {month ? group(day) : dates.map(group)}
    {view === 'agenda' && !events.length && <p className="muted">未来 30 天内没有匹配的安排。</p>}
    {editing && <EventEditor initial={editing} call={call} close={() => edit(null)}/>}
  </div>;
}

function Preview({text}) {
  return <div className="prose"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{img:({alt}) => <span>{alt}</span>,a:({children}) => <span>{children}</span>}}>{text}</Markdown></div>;
}

export function Diary({call,epoch,onActivity}) {
  const [day,select] = useState(today), [query,search] = useState(''), [author,filter] = useState('');
  const [draft,setDraft] = useState(null), [versions,history] = useState(null), [preview,toggle] = useState(false);
  const [data,error,problem] = useLoad('diary',call,{day,query,author},epoch);
  const [failure,fail] = useState('');
  const [saving,save] = useState(false);
  function edit(entry) { toggle(false); setDraft(entry); fail(''); }
  async function store(entry,remove=false) {
    if (saving) return;
    if (remove && !await window.desktop.confirm('删除日记','删除这篇日记和它的历史版本？','删除后无法恢复。')) return;
    save(true);
    try { await call('diary.change',{...entry,delete:remove}); onActivity?.(remove?'删除日记':'保存日记'); edit(null); history(null); }
    catch (e) { if (draft || versions) fail(e.message); else problem(e.message); }
    finally { save(false); }
  }
  return <div className="planner diary">
    <div className="planner-heading"><h1>日记</h1><button className="button button--primary" onClick={() => edit({day,body:'',tags:''})}><Edit3 size={16}/>写日记</button></div>
    <Dates day={day} select={key => {select(key); search('');}} step={1} title={dateLabel(day)}/>
    <nav className="diary-week">{weekdays.map((label,i) => {
      const key = shift(monday(day),i);
      return <button aria-label={key} aria-pressed={key === day} key={key} onClick={() => { select(key);search('');onActivity?.('切换日期'); }}><small>周{label}</small><strong>{Number(key.slice(-2))}</strong><i className={data?.days.includes(key)?'has-entry':''}/></button>;
    })}</nav>
    <div className="date-actions"><input aria-label="搜索日记" placeholder="跨日期搜索正文或标签" value={query} onChange={e => search(e.target.value)} />
      <select aria-label="日记作者" value={author} onChange={e => filter(e.target.value)}><option value="">全部作者</option><option value="user">我</option><option value="ai">AI</option></select></div>
    <ErrorNotice message={error}/>
    {data && !data.entries.length && <div className="journal-empty"><Edit3 size={28}/><p>{query?'没有匹配的文字。':'把今天想留住的事写下来。'}</p></div>}
    {data?.entries.map(entry => <article className="journal-entry" key={entry.id}>
      <header><strong>{entry.author === 'ai' ? 'DaysCom · AI':'我'}</strong><time>{entry.day} · {shortDate(entry.updated).split(' ').at(-1)}</time>
        <IconButton icon={History} label="编辑历史" onClick={async () => { try { fail(''); history({entry,rows:await call('diary.query',{id:entry.id})}); } catch(e) { problem(e.message); } }}/>
        {entry.author === 'user' && <IconButton icon={Edit3} label="编辑日记" onClick={() => edit(entry)}/>}
        <IconButton icon={Trash2} label="删除日记" onClick={() => store(entry,true)}/></header>
      <Preview text={entry.body}/><footer>{tags(entry.tags).map((tag,i) => <button key={i} onClick={() => search(tag)}>#{tag}</button>)}</footer>
    </article>)}
    {draft && <Modal wide title={draft.id?'编辑日记':'写日记'} onClose={async () => {
      if (!draft.body || await window.desktop.confirm('关闭日记','放弃未保存的内容？','可取消并保存日记。')) edit(null);
    }}><form className="entry-form" onSubmit={e => {e.preventDefault();store(draft);}}>
      <div className="date-toolbar"><input aria-label="日记日期" type="date" required value={draft.day} onChange={e => setDraft({...draft,day:e.target.value})}/>
      <button type="button" className="button" onClick={() => toggle(!preview)}>{preview?'继续编辑':'预览 Markdown'}</button></div>
      {preview ? <Preview text={draft.body}/> : <textarea aria-label="日记正文" placeholder="记录想法，支持 Markdown…" rows="12" maxLength={12000} autoFocus value={draft.body} onChange={e => setDraft({...draft,body:e.target.value})}/>}
      <label>标签<input value={draft.tags} placeholder="用逗号或空格分隔" onChange={e => setDraft({...draft,tags:e.target.value})}/></label>
      <ErrorNotice message={failure}/><button className="button button--primary" disabled={saving || !draft.body.trim()}>保存日记</button></form></Modal>}
    {versions && <Modal title="编辑历史" wide onClose={() => history(null)}><ErrorNotice message={failure}/>
      {versions.rows.map(v => <article className="journal-entry" key={v.version}><header>第 {v.version} 版 · {shortDate(v.updated)}</header><Preview text={v.body}/>
        {versions.entry.author === 'user' && v.version !== versions.entry.revision && <button className="button" disabled={saving} onClick={() => store({...versions.entry,body:v.body,tags:v.tags})}>恢复为新版本</button>}</article>)}
    </Modal>}
  </div>;
}

export function Reminders({call,epoch}) {
  const [items,setItems] = useState([]);
  useEffect(() => {
    let active = true;
    const refresh = () => call('calendar.due',{zone},epoch).then(rows => { if (active) setItems(rows); }).catch(() => {});
    refresh();
    const interval = setInterval(refresh,30000);
    const stop = window.desktop.subscribe(e => { if (e.event === 'planner.changed' && e.kind === 'calendar') refresh(); });
    return () => { active=false;clearInterval(interval);stop(); };
  },[epoch]);
  const row = items[0];
  if (!row) return null;
  async function dismiss(snooze) {
    await call('calendar.dismiss',{slot:row.slot,snooze},epoch);
    setItems(previous => previous.filter(value => value.slot !== row.slot));
  }
  return <aside className="reminder" role="alert"><Bell size={16}/><strong>{row.title}</strong><button className="button" onClick={() => dismiss(true)}>10 分钟后</button><button className="button" onClick={() => dismiss(false)}>知道了</button></aside>;
}
