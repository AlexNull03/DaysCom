import React, { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { MessageBody, chronologicalRows } from './message-body';

// Both the separate browser window and the in-workbench panels own their
// conversations. The transcript owns only the viewport and reading position.
export default function FloatingTranscript({ ref, scene, rows, before, onEarlier, collapsed, empty, problem }) {
  const scroll=useRef(null), content=useRef(null);
  const position=useRef({follow:true,top:0,anchor:null});
  const [away,setAway]=useState(false);
  const [loading,setLoading]=useState(false), [historyError,setHistoryError]=useState('');

  function latest() {
    const view=scroll.current;
    if (view) view.scrollTop=view.scrollHeight;
    position.current={follow:true,top:view?.scrollTop ?? 0,end:view && view.scrollHeight-view.clientHeight,anchor:null};
    setAway(false);
  }
  useImperativeHandle(ref,()=>({latest}),[]);

  function trackScroll(view) {
    const state=position.current;
    state.top=view.scrollTop;
    state.end=view.scrollHeight-view.clientHeight;
    state.follow=state.end-state.top<=3;
    setAway(!state.follow);
  }

  useLayoutEffect(()=>{
    const view=scroll.current;
    if (!view) return;
    const state=position.current;
    view.scrollTop=state.follow ? view.scrollHeight : state.top;
    const observer=new ResizeObserver(()=>{
      if (position.current.follow) latest();
      else trackScroll(view);
    });
    observer.observe(view);
    observer.observe(content.current);
    return ()=>observer.disconnect();
  },[collapsed]);

  useLayoutEffect(()=>{
    const view=scroll.current;
    if (!view) return;
    const state=position.current;
    const anchor=state.anchor;
    state.anchor=null;
    if (anchor && view.contains(anchor.element)) {
      view.scrollTop+=anchor.element.getBoundingClientRect().top-view.getBoundingClientRect().top-anchor.offset;
      trackScroll(view);
    } else if (state.follow) latest();
  },[rows]);

  async function loadEarlier() {
    if (loading || !before) return;
    setLoading(true);
    setHistoryError('');
    try {
      // Measure at delivery, since the user can scroll while a page is in flight.
      await onEarlier(()=>{
        const view=scroll.current;
        if (!view) return;
        const top=view.getBoundingClientRect().top;
        const element=Array.from(content.current.children).find(node=>
          node.tagName==='ARTICLE' && node.getBoundingClientRect().bottom>top);
        position.current.anchor=element ? {element,offset:element.getBoundingClientRect().top-top} : null;
      });
    } catch (error) {
      setHistoryError(error.message || '暂时无法读取更早的消息，请重试。');
    } finally {
      setLoading(false);
    }
  }

  if (collapsed) return null;
  return <div className="floating-transcript">
    <section className="floating-messages" aria-label={`${scene}对话记录`} ref={scroll} tabIndex={0}
      onScroll={event=>{
        // Chromium can deliver the previous frame's scroll after the next drag
        // or zoom, before ResizeObserver. That old bottom is not a scroll up.
        const view=event.currentTarget, state=position.current;
        if (state.follow && state.end!==view.scrollHeight-view.clientHeight) latest();
        else trackScroll(view);
      }}
      onClickCapture={event=>{
        const summary=event.target.closest('summary');
        if ((summary && !summary.parentElement.open) || event.target.closest('.message-step button')) {
          position.current.follow=false;
        }
      }}
      onKeyDown={event=>{
        if (event.shiftKey || !['Home','End'].includes(event.key)) return;
        event.preventDefault();
        if (event.key==='End') latest();
        else {
          event.currentTarget.scrollTop=0;
          trackScroll(event.currentTarget);
        }
      }}>
      <div ref={content} className="floating-content">
        {before && <button type="button" className="button earlier" onClick={loadEarlier} disabled={loading}>
          {loading ? '正在加载…' : '加载更早消息'}
        </button>}
        {historyError && <p className="message-problem" role="alert">{historyError}</p>}
        {!rows.length && empty && <p className="muted">{empty}</p>}
        {chronologicalRows(rows).map(row => <article key={row.id} className="video-chat-row">
          <strong>{row.role === 'user' ? '你' : 'DaysCom'}</strong>
          <MessageBody row={row} />
          {row.status==='streaming' && <small className="streaming" role="status">正在回复…</small>}
          {['failed','cancelled','interrupted'].includes(row.status) && !(row.error?.message && row.body?.includes(row.error.message)) && <p className="message-problem" role="status">
            {row.error?.message || (row.status==='cancelled'?'已停止回复':'上次回复中断，已保留收到的内容。可以发消息继续。')}
          </p>}
        </article>)}
        {problem && <p role="alert" className="message-problem">{problem}</p>}
      </div>
    </section>
    {away && <button type="button" className="button floating-latest" aria-label="回到最新" title="回到最新"
      onClick={()=>{latest();scroll.current.focus({preventScroll:true});}}>
      <ArrowDown size={14}/><span>回到最新</span>
    </button>}
  </div>;
}
