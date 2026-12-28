import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, ArrowUpRight, Globe2, Square, Minus, Maximize2 } from 'lucide-react';
import { PermissionSelect } from './permission';
import { IconButton } from './controls';
import FloatingTranscript from './floating-transcript';
import { unwrap } from './api';

export default function FloatingChat() {
  const [data, setData] = useState(null), [draft, setDraft] = useState('');
  const [compact,setCompact]=useState(false), [edit,setEdit]=useState(false);
  const edited=useRef(false), transcript=useRef(null);
  useEffect(() => {
    let active = true, received = false;
    function update(state) {
      if (!active || !state) return;
      received = true;
      setData(previous => {
        if (previous?.conversationId!==state.conversationId || previous.epoch!==state.epoch || !state.rows.length) return state;
        const older=previous.rows.filter(row=>row.ordinal<state.rows[0].ordinal);
        if (!older.length) return state;
        return {...state, rows:[...older,...state.rows], before:previous.before};
      });
      if (!edited.current || !state.draft) {
        setDraft(state.draft);
        edited.current = false;
      }
    }
    const stop = window.floating.subscribe(update);
    window.floating.action('state').then(state=>{ if (!received) update(state); });
    return () => { active = false; stop(); };
  }, []);
  async function olderMessages(remember) {
    const {before,conversationId,epoch}=data;
    const page=unwrap(await window.floating.action('older',before));
    remember();
    setData(current=>{
      if (current.conversationId!==conversationId || current.epoch!==epoch || current.before!==before) return current;
      return {...current, rows:[...page.messages,...current.rows], before:page.before};
    });
  }

  if (!data) return <main className="floating-chat">正在打开对话…</main>;
  const reply=data.rows.at(-1)?.role==='assistant' && data.rows.at(-1)?.body;
  const toggle=async()=>{setCompact(await window.floating.action('compact'));setEdit(false);};
  return <main className={'floating-chat'+(compact?' floating-compact':'')}>
    {!compact && <header><Globe2 size={17} /><strong className="ellipsis">{data.title}</strong>
      <PermissionSelect value={data.mode} change={value=>window.floating.action('mode',value)} />
      <IconButton icon={Minus} label="收成一行" onClick={toggle} />
      <IconButton icon={Globe2} label="联网搜索" aria-pressed={data.online} onClick={() => window.floating.action('online')} />
      <IconButton icon={ArrowUpRight} label="回到主聊天" onClick={() => window.floating.action('main')} /></header>}
    {!compact && data.page && <small className="floating-page ellipsis" title={data.page.title}>
      {data.waiting || (data.page.loading ? '正在载入网页' : '当前网页')} · {data.page.title}
      {data.page.lastRead && ' · 取证 '+new Date(data.page.lastRead).toLocaleTimeString()}
    </small>}
    <FloatingTranscript key={`${data.epoch}/${data.conversationId}`} ref={transcript} scene="网页"
      rows={data.rows} before={data.before} onEarlier={olderMessages} collapsed={compact} problem={data.problem} />
    <form onSubmit={event => {
      event.preventDefault();
      if (draft.trim() && !data.busy) {
        transcript.current.latest();
        window.floating.action('send', draft);
      }
    }}>
      {compact && <><IconButton icon={Maximize2} label="展开网页对话" onClick={toggle} />
        <PermissionSelect value={data.mode} change={value=>window.floating.action('mode',value)} />
        <IconButton icon={ArrowUpRight} label="回到主聊天" onClick={()=>window.floating.action('main')} /></>}
      {compact && reply && !draft && !edit ? <button type="button" className="reply-preview" onClick={()=>setEdit(true)}>{reply}</button> :
      <textarea aria-label="网页对话消息" rows={compact?1:2} value={draft}
        onChange={event => {
          edited.current = true;
          setDraft(event.target.value);
          window.floating.action('draft', event.target.value);
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            event.currentTarget.form.requestSubmit();
          }
        }} placeholder={data.canFollowup ? "可以边玩边聊…" : "给 DaysCom 写消息…"} />}
      {data.running && <IconButton icon={Square} label="停止网页对话回复" onClick={() => window.floating.action('stop')} />}
      {(!data.running || data.canFollowup) &&
        <button className="icon-button send-button" aria-label={data.running ? "补充网页消息" : "发送网页消息"} disabled={!draft.trim() || data.busy}><ArrowUp size={18} /></button>}
    </form>
  </main>;
}
