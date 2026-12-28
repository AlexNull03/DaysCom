import React, { useEffect, useRef, useState } from 'react';
import { ErrorNotice, Modal } from './controls';
import { shortDate } from './api';

const levels = {latest:'当前', former1:'较早', former2:'久远'};
export default function Memory({ id, call, close }) {
  const [drafts, setDrafts] = useState({}), [source,setSource] = useState(null);
  const [view,setView] = useState('pending'), [items,setItems] = useState([]), [states,setStates] = useState([]);
  const [more,setMore] = useState(false), [loading,setLoading] = useState(false);
  const generation=useRef(0);
  const [query,setQuery] = useState(''), [problem,fail] = useState(''), [revision,update] = useState(0);
  const [busy,setBusy] = useState(false);
  useEffect(() => {
    const seq=++generation.current;
    setLoading(true);
    fail('');
    Promise.all([call('memory.sources',{id}),call('memory.list',{id,query})]).then(([batch,data])=>{
      if (seq!==generation.current) return;
      setSource(batch);setItems(data.items);setStates(data.states);setMore(data.more);
    }).catch(e=>{if(seq===generation.current)fail(e.message);})
      .finally(()=>{if(seq===generation.current)setLoading(false);});
    return ()=>{generation.current++;};
  },[id,query,revision]);
  async function loadMore() {
    const seq=generation.current;
    setLoading(true);
    fail('');
    try {
      const data=await call('memory.list',{id,query,offset:items.length});
      if(seq!==generation.current)return;
      setItems(old=>old.concat(data.items));setMore(data.more);
    } catch(e) {if(seq===generation.current)fail(e.message);}
    finally {if(seq===generation.current)setLoading(false);}
  }
  async function save(method,args) {
    if (busy) return;
    setBusy(true);fail('');
    try {
      await call('memory.'+method,{id,query,...args});
      if(method==='commit') { setDrafts({});setView('long'); }
      update(n=>n+1);
    } catch(e){fail(e.message);} finally {setBusy(false);}
  }
  function change(key,patch) { setDrafts(old=>({...old,[key]:{...old[key],...patch}})); }
  return <Modal wide title="记忆整理" onClose={close}>
    <div className="entry-form">
      <div className="segments">{Object.entries({pending:'待整理',long:'三级记忆',short:'近期状态'}).map(([value,label])=>
        <button key={value} aria-pressed={value===view} onClick={()=>setView(value)}>{label}</button>)}</div>
      <ErrorNotice message={problem}/>
      {source && view==='pending' && <>
        <p className="muted">已处理到消息 {source.position}。只保存你勾选的内容，确认时会跳过这批未勾选的消息。可先修改摘要。</p>
        <div className="memory-items">{source.candidates.map(item => {
          const row=drafts[item.id];
          return <div className="memory-row" key={item.id}><label className="check-label"><input type="checkbox" checked={!!row}
            onChange={e=>{ if(e.target.checked)change(item.id,{summary:item.summary});else setDrafts(old=>Object.fromEntries(Object.entries(old).filter(([key])=>key!==item.id))); }}/>
            第 {item.ordinal} 条 · {shortDate(item.created)}</label>
            {row ? <><textarea aria-label="记忆摘要" value={row.summary} maxLength="500" onChange={e=>change(item.id,{summary:e.target.value})}/>
              <label className="check-label"><input type="checkbox" checked={!!row.short} onChange={e=>change(item.id,{short:e.target.checked,global_scope:false})}/>仅保留七天，作为近期状态</label>
              {!row.short && <label className="check-label"><input type="checkbox" checked={!!row.global_scope} onChange={e=>change(item.id,{global_scope:e.target.checked})}/>允许当前用户的其他会话引用</label>}</> : <p>{item.summary}</p>}
          </div>;
        })}{!source.candidates.length && <p className="muted">暂时没有待整理的用户消息。</p>}</div>
        {source.candidates.length>0 && <button className="button button--primary" disabled={busy} onClick={()=>save('commit',{position:source.position,sources:source.candidates.map(item=>item.id),selected:drafts})}>确认整理本批（{Object.keys(drafts).length} 条）</button>}
      </>}
      {view==='long' && <><input aria-label="搜索记忆" placeholder="搜索记忆" value={query} onChange={e=>setQuery(e.target.value)}/>
        <div className="memory-items">{Object.entries(levels).map(([level,label])=> <section key={level}><h3>{label} · {items.filter(item=>item.layer===level).length}</h3>
          {items.filter(item=>item.layer===level).map(item=><div key={item.id+item.version} className="memory-row">
            <details><summary>来源 · {item.title} · 第 {item.ordinal} 条{item.via_secretary?' · 记忆秘书保存':''}</summary><p>{item.original}</p></details>
            <form className="entry-form" onSubmit={e=>{e.preventDefault();const f=e.currentTarget.elements;save('edit',{action:'save',memory_id:item.id,version:item.version,
              summary:f.summary.value,pinned:f.pinned.checked,global_scope:f.global_scope.checked});}}>
              <textarea name="summary" defaultValue={item.summary} maxLength="500" aria-label="更正记忆"/>
              <div className="button-line"><label className="check-label"><input type="checkbox" name="pinned" defaultChecked={!!item.pinned}/>固定</label>
                <label className="check-label"><input type="checkbox" name="global_scope" defaultChecked={!!item.global_scope}/>跨会话</label>
                <button disabled={busy} className="button button--small">保存更正</button>
                <button type="button" disabled={busy} className="quiet-button danger-text" onClick={()=>save('edit',{action:'delete',memory_id:item.id,version:item.version})}>删除记忆</button></div>
            </form></div>)}
        </section>)}
          {more && <button className="button button--small" disabled={loading || busy} onClick={loadMore}>加载更多记忆</button>}
        </div></>}
      {view==='short' && <div className="memory-items">{states.map(item=><div className="memory-row" key={item.id}><p>{item.summary}</p>
        <small>来源消息 {item.ordinal} · {shortDate(item.expires)} 过期</small>
        <button className="quiet-button" disabled={busy} onClick={()=>save('edit',{memory_id:item.id,action:'expire'})}>立即失效</button></div>)}
        {!states.length && <p className="muted">当前没有有效的近期状态。</p>}</div>}
    </div>
  </Modal>;
}
