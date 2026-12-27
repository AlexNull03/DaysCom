import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpRight, Globe2, Square, Minus, Maximize2 } from 'lucide-react';
import { PermissionSelect } from './permission';
import { IconButton } from './controls';
import { MessageBody } from './message-body';
import { unwrap } from './api';

export default function FloatingChat() {
  const [data, setData] = useState(null), [draft, setDraft] = useState('');
  const [compact,setCompact]=useState(false), [edit,setEdit]=useState(false);
  const [loadingEarlier,setLoadingEarlier]=useState(false), [historyError,setHistoryError]=useState('');
  const [away,setAway]=useState(false);
  const edited = useRef(false), scroll = useRef(null), content=useRef(null);
  const scrollState=useRef({follow:true,top:0,anchor:null});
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
  function latest() {
    const view=scroll.current;
    if (!view) return;
    view.scrollTop=view.scrollHeight;
    scrollState.current={follow:true,top:view.scrollTop,anchor:null};
    setAway(false);
  }
  useLayoutEffect(()=>{
    scrollState.current={follow:true,top:0,anchor:null};
    setAway(false);
  },[data?.conversationId,data?.epoch]);

  useLayoutEffect(()=>{
    const view=scroll.current;
    if (!view) return;
    const state=scrollState.current;
    view.scrollTop=state.follow ? view.scrollHeight : state.top;
    // A tool disclosure, zoom or input resize can change either box without new rows.
    const observer=new ResizeObserver(()=>{
      if (scrollState.current.follow) latest();
      else trackScroll(view);
    });
    observer.observe(view);
    observer.observe(content.current);
    return ()=>observer.disconnect();
  },[data?.conversationId,data?.epoch,compact]);

  useLayoutEffect(()=>{
    const view=scroll.current;
    if (!view) return;
    const state=scrollState.current;
    const anchor=state.anchor;
    state.anchor=null;
    if (anchor && view.contains(anchor.element)) {
      view.scrollTop+=anchor.element.getBoundingClientRect().top-anchor.top;
      trackScroll(view);
    } else if (state.follow) latest();
  },[data?.rows]);

  function trackScroll(view) {
    const state=scrollState.current;
    state.top=view.scrollTop;
    state.follow=view.scrollHeight-view.clientHeight-view.scrollTop<=3;
    setAway(!state.follow);
  }

  async function loadEarlier() {
    if (loadingEarlier || !data.before) return;
    setLoadingEarlier(true);
    setHistoryError('');
    const {before,conversationId,epoch}=data;
    try {
      const page=unwrap(await window.floating.action('older',before));
      const view=scroll.current;
      if (view) {
        const start=view.getBoundingClientRect().top;
        const element=Array.from(view.querySelectorAll('article')).find(row=>row.getBoundingClientRect().bottom>start);
        scrollState.current.anchor=element ? {element,top:element.getBoundingClientRect().top} : null;
      }
      setData(current=>{
        if (current.conversationId!==conversationId || current.epoch!==epoch || current.before!==before) return current;
        return {...current, rows:[...page.messages,...current.rows], before:page.before};
      });
    } catch (error) {
      setHistoryError(error.message);
    } finally {
      setLoadingEarlier(false);
    }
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
    {!compact && <div className="floating-transcript">
    <section className="floating-messages" aria-label="网页对话记录" ref={scroll}
      onScroll={event=>trackScroll(event.currentTarget)} tabIndex={0}
      onClickCapture={event=>{
        const summary=event.target.closest('summary');
        if (summary && !summary.parentElement.open) scrollState.current.follow=false;
      }}
      onKeyDown={event=>{
        if (event.key==='End' && !event.shiftKey) {event.preventDefault();latest();}
      }}>
      <div ref={content} className="floating-content">
      {data.before && <button type="button" className="button earlier" onClick={loadEarlier} disabled={loadingEarlier}>
        {loadingEarlier ? '正在加载…' : '加载更早消息'}
      </button>}
      {historyError && <p className="message-problem" role="alert">{historyError}</p>}
      {data.rows.map(row => <article key={row.id} className="video-chat-row">
        <strong>{row.role === 'user' ? '你' : 'DaysCom'}</strong>
        <MessageBody row={row} />
        {row.status==='streaming' && <small className="streaming" role="status">正在回复…</small>}
        {['failed','cancelled','interrupted'].includes(row.status) && !(row.error?.message && row.body?.includes(row.error.message)) && <p className="message-problem" role="status">
          {row.error?.message || (row.status==='cancelled'?'已停止回复':'上次回复中断，已保留收到的内容。可以发消息继续。')}
        </p>}
      </article>)}
      {data.problem && <p role="alert" className="message-problem">{data.problem}</p>}
      </div>
    </section>
    {away && <button type="button" className="button floating-latest" onClick={()=>{latest();scroll.current.focus({preventScroll:true});}}>
      <ArrowDown size={14}/>回到最新
    </button>}
    </div>}
    <form onSubmit={event => {
      event.preventDefault();
      if (draft.trim() && !data.busy) {
        scrollState.current.follow=true;
        latest();
        window.floating.action('send', draft);
      }
    }}>
      {compact && <><IconButton icon={Maximize2} label="展开网页对话" onClick={toggle} />
        <PermissionSelect value={data.mode} change={value=>window.floating.action('mode',value)} />
        <IconButton icon={ArrowUpRight} label="回到主聊天" onClick={()=>window.floating.action('main')} /></>}
      {compact && reply && !draft && !edit ? <button type="button" className="reply-preview" onClick={()=>setEdit(true)}>{reply}</button> :
      <textarea aria-label="网页对话消息" rows={compact?1:2} maxLength={20000} value={draft}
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
        }} placeholder="给 DaysCom 写消息…" />}
      {data.running ? <IconButton icon={Square} label="停止网页对话回复" onClick={() => window.floating.action('stop')} /> :
        <button className="icon-button send-button" aria-label="发送网页消息" disabled={!draft.trim() || data.busy}><ArrowUp size={18} /></button>}
    </form>
  </main>;
}
