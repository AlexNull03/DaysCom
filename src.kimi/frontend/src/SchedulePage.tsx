import type { ScheduleEvent } from '@dayscom/contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';

type View = 'month' | 'week' | 'day' | 'agenda';

const dayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const inputDate = (date: Date) => `${dayKey(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
const addDays = (date: Date, amount: number) => { const next = new Date(date); next.setDate(next.getDate() + amount); return next; };
const eventDay = (event: ScheduleEvent) => event.allDay ? event.startDate || '' : dayKey(new Date(event.startAtUtc || ''));

export function SchedulePage() {
  const [view, setView] = useState<View>('month');
  const [anchor, setAnchor] = useState(new Date());
  const [events, setEvents] = useState<ScheduleEvent[]>([]);
  const [editing, setEditing] = useState<ScheduleEvent | null | 'new'>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [allDay, setAllDay] = useState(false);
  const [start, setStart] = useState(inputDate(new Date()));
  const [end, setEnd] = useState(inputDate(new Date(Date.now() + 3600000)));
  const [startDate, setStartDate] = useState(dayKey(new Date()));
  const [endDate, setEndDate] = useState(dayKey(new Date()));
  const [recurrence, setRecurrence] = useState('');
  const [error, setError] = useState('');

  const range = useMemo(() => {
    const startDate = new Date(anchor);
    startDate.setHours(0, 0, 0, 0);
    if (view === 'month') startDate.setDate(1);
    if (view === 'week') startDate.setDate(startDate.getDate() - ((startDate.getDay() + 6) % 7));
    if (view === 'agenda') startDate.setDate(startDate.getDate() - 7);
    const days = view === 'month' ? 42 : view === 'week' ? 7 : view === 'agenda' ? 38 : 1;
    const rangeStart = view === 'month' ? addDays(startDate, -((startDate.getDay() + 6) % 7)) : startDate;
    return { start: rangeStart, end: addDays(rangeStart, days) };
  }, [anchor, view]);

  const refresh = useCallback(async () => {
    try {
      setEvents(await window.daysCom.listSchedule(range.start.toISOString(), range.end.toISOString()));
      setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }, [range]);

  useEffect(() => { void refresh(); }, [refresh]);

  const openEditor = async (event: ScheduleEvent | null) => {
    if (event?.occurrenceId) {
      try { event = await window.daysCom.getScheduleEvent(event.id); }
      catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); return; }
    }
    setError('');
    setEditing(event || 'new');
    setTitle(event?.title || '');
    setDescription(event?.description || '');
    setLocation(event?.location || '');
    setAllDay(event?.allDay || false);
    setRecurrence(event?.recurrenceRule || '');
    if (event?.allDay) {
      setStartDate(event.startDate || dayKey(anchor));
      setEndDate(event.endDate || event.startDate || dayKey(anchor));
    } else {
      const eventStart = event?.startAtUtc ? new Date(event.startAtUtc) : new Date();
      const eventEnd = event?.endAtUtc ? new Date(event.endAtUtc) : new Date(Date.now() + 3600000);
      setStart(inputDate(eventStart));
      setEnd(inputDate(eventEnd));
      setStartDate(dayKey(anchor));
      setEndDate(dayKey(anchor));
    }
  };

  const save = async () => {
    try {
      const payload = {
        title, description, location, allDay, recurrenceRule: recurrence, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
        ...(allDay ? { startDate, endDate } : { startAtUtc: new Date(start).toISOString(), endAtUtc: new Date(end).toISOString() }),
      };
      if (editing === 'new') await window.daysCom.createScheduleEvent(payload);
      else if (editing) await window.daysCom.updateScheduleEvent(editing.id, editing.version, payload);
      setEditing(null);
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };

  const remove = async () => {
    if (!editing || editing === 'new' || !window.confirm('确定删除这个日程吗？')) return;
    try {
      await window.daysCom.deleteScheduleEvent(editing.id, editing.version);
      setEditing(null);
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };

  const navigate = (direction: number) => {
    const next = new Date(anchor);
    if (view === 'month') next.setMonth(next.getMonth() + direction);
    else next.setDate(next.getDate() + direction * (view === 'week' ? 7 : view === 'agenda' ? 30 : 1));
    setAnchor(next);
  };

  const monthDays = Array.from({ length: 42 }, (_, index) => addDays(range.start, index));
  const groupedDays = view === 'month' ? monthDays : Array.from({ length: view === 'week' ? 7 : 1 }, (_, index) => addDays(range.start, index));

  return <section className="feature-page schedule-page">
    <header className="feature-header"><div><span className="eyebrow">SCHEDULE</span><h2>日程</h2><p>{anchor.getFullYear()} 年 {anchor.getMonth() + 1} 月</p></div><button className="primary-button" onClick={() => openEditor(null)}>＋ 新建日程</button></header>
    <div className="feature-toolbar"><div className="view-tabs">{(['month', 'week', 'day', 'agenda'] as View[]).map((item) => <button key={item} className={view === item ? 'selected' : ''} onClick={() => setView(item)}>{{ month: '月', week: '周', day: '日', agenda: '议程' }[item]}</button>)}</div><div className="date-nav"><button onClick={() => navigate(-1)}>‹</button><button onClick={() => setAnchor(new Date())}>今天</button><button onClick={() => navigate(1)}>›</button></div></div>
    {error && !editing && <div className="error-banner">{error}</div>}
    <div className={`schedule-content view-${view}`}>
      {view === 'agenda' ? <div className="agenda-list">{events.length ? events.map((event) => <EventCard key={event.occurrenceId || event.id} event={event} onClick={() => openEditor(event)} />) : <div className="empty-state">这一段时间还没有日程。</div>}</div> : <>
        {view === 'month' && <div className="weekday-row">{['一', '二', '三', '四', '五', '六', '日'].map((day) => <span key={day}>周{day}</span>)}</div>}
        <div className={`calendar-grid ${view !== 'month' ? 'time-grid' : ''}`}>{groupedDays.map((day) => {
          const key = dayKey(day);
          const dayEvents = events.filter((event) => eventDay(event) === key);
          return <div className={`calendar-day ${day.getMonth() !== anchor.getMonth() && view === 'month' ? 'outside' : ''}`} key={key} onClick={() => { if (view !== 'month') return; setAnchor(day); setView('day'); }}>
            <div className={`day-number ${key === dayKey(new Date()) ? 'today' : ''}`}>{view === 'month' ? day.getDate() : `${day.getMonth() + 1}月${day.getDate()}日`}</div>
            {dayEvents.slice(0, view === 'month' ? 3 : 20).map((event) => <button className="event-chip" key={event.occurrenceId || event.id} onClick={(clickEvent) => { clickEvent.stopPropagation(); openEditor(event); }}><span>{event.allDay ? '全天' : new Date(event.startAtUtc || '').toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>{event.title}</button>)}
            {dayEvents.length > 3 && view === 'month' && <small>另有 {dayEvents.length - 3} 项</small>}
          </div>;
        })}</div>
      </>}
    </div>
    {editing && <div className="dialog-backdrop"><section className="feature-editor" role="dialog" aria-label="编辑日程"><header><h3>{editing === 'new' ? '新建日程' : '编辑日程'}</h3><button className="icon-button" onClick={() => setEditing(null)}>×</button></header>
      <label>标题<input aria-label="日程标题" value={title} onChange={(event) => setTitle(event.target.value)} autoFocus /></label>
      <div className="form-grid"><label>地点<input value={location} onChange={(event) => setLocation(event.target.value)} /></label><label>重复<select value={recurrence} onChange={(event) => setRecurrence(event.target.value)}><option value="">不重复</option><option value="FREQ=DAILY;INTERVAL=1">每天</option><option value="FREQ=WEEKLY;INTERVAL=1">每周</option></select></label></div>
      <label className="checkbox-label"><input type="checkbox" checked={allDay} onChange={(event) => setAllDay(event.target.checked)} /> 全天日程</label>
      {allDay ? <div className="form-grid"><label>开始日期<input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} /></label><label>结束日期<input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></label></div> : <div className="form-grid"><label>开始时间<input type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} /></label><label>结束时间<input type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} /></label></div>}
      <label>说明<textarea rows={4} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
      {error && <div className="form-error">{error}</div>}
      <footer>{editing !== 'new' && <button className="danger-button" onClick={remove}>删除</button>}<span /><button className="secondary-button" onClick={() => setEditing(null)}>取消</button><button className="primary-button" disabled={!title.trim()} onClick={save}>保存日程</button></footer>
    </section></div>}
  </section>;
}

function EventCard({ event, onClick }: { event: ScheduleEvent; onClick: () => void }) {
  return <button className="event-card" onClick={onClick}><span className="event-date">{event.allDay ? event.startDate : new Date(event.startAtUtc || '').toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span><strong>{event.title}</strong><small>{event.location || event.description || '无地点或说明'}</small></button>;
}
