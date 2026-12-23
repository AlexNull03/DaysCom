import React, { useEffect, useState } from 'react';
import { Modal, ErrorNotice } from './controls';
import { shortDate, unwrap } from './api';

export function Exchange({memory,state,call,refresh,initial,close}) {
  const [imported,setImported] = useState([]);
  const [mode,setMode] = useState('messages'), [id,setId] = useState(initial ?? state.conversations[0]?.id ?? '');
  const [items,setItems] = useState([]), [selection,setSelection] = useState({});
  const [format,setFormat] = useState('json'), [keys,setKeys] = useState(false);
  const [error,fail] = useState(''), [success,report] = useState(''), [busy,setBusy] = useState(false);
  const [preview,setPreview] = useState(null), [pending,setPending] = useState(false);
  const selected = selection[id] || [];
  const count = Object.values(selection).reduce((n,ids) => n+ids.length,0);
  useEffect(() => {
    if (!id) return;
    let active = true;
    setPending(true);setItems([]);
    async function load() {
      const rows = [];
      let more;
      do {
        const result = await call('exchange.preview',{id,offset:rows.length},state.epoch);
        if (!active) return;
        rows.push(...result.items);
        more = result.more;
      } while (more);
      setItems(rows);
      setSelection(old => old[id] ? old : {...old,[id]:rows.map(m=>m.id)});
    }
    load().catch(e => fail(e.message)).finally(()=>{ if(active) setPending(false); });
    return () => { active = false; };
  },[id]);
  const select = ids => setSelection(old=>({...old,[id]:ids}));
  async function perform(method) {
    if(busy) return;
    setBusy(true); fail(''); report('');
    try {
      const args = method === 'save' ? {kind:mode,selection,format,include_keys:keys} : {id:preview?.id};
      const result = unwrap(await window.desktop.exchange(method,args,state.epoch));
      if (!result) return;
      if (method === 'inspect') setPreview(result);
      if (method === 'save') report(`已导出 ${result.name}`);
      if (method === 'import') {
        report(`已导入 ${result.ids.length} 项。`);
        setImported(result.kind==='conversations'?result.ids:[]);
        setPreview(null);
        await refresh();
      }
    } catch(e) { fail(e.message); }
    finally { setBusy(false); }
  }
  return <Modal title="数据导入与导出" wide onClose={close}>
    <div className="entry-form">
      <div className="segments">{Object.entries({messages:'会话导出',settings:'配置导出',import:'导入'}).map(([value,name])=>
        <button key={value} aria-pressed={mode===value} disabled={busy} onClick={()=>{setMode(value);setKeys(false);report('');fail('');}}>{name}</button>)}</div>
      {mode==='messages' && (state.conversations.length ? <>
        <p className="muted">所选消息附带已记录的脱敏工具参数、输出和供应商公开思考摘要。旧记录若未保存过程，不会补造。</p>
        <div className="field-grid"><label>会话（切换后保留已勾选项）<select aria-label="选择导出会话" value={id} onChange={e=>setId(e.target.value)}>
          {state.conversations.map(c=><option key={c.id} value={c.id}>{c.title} · {shortDate(c.updated)}</option>)}</select></label>
        <label>导出格式<select aria-label="导出格式" value={format} onChange={e=>setFormat(e.target.value)}>
          {Object.entries({json:'JSON · 可导入',txt:'TXT',md:'Markdown',xlsx:'Excel · XLSX',csv:'CSV'}).map(([value,name])=><option key={value} value={value}>{name}</option>)}</select></label></div>
        <div className="date-toolbar"><div className="segments"><button onClick={()=>select(items.map(m=>m.id))}>全选本会话</button><button onClick={()=>select(items.filter(m=>!selected.includes(m.id)).map(m=>m.id))}>反选</button><button onClick={()=>select([])}>清空本会话</button></div>
          <span>共选 {Object.values(selection).filter(ids=>ids.length).length} 个会话，{count} 条消息</span></div>
        <div className="exchange-list">{items.map(m=><label key={m.id}><input type="checkbox" checked={selected.includes(m.id)} onChange={e=>select(e.target.checked ? [...selected,m.id] : selected.filter(value=>value!==m.id))}/>
          <span><small>{m.role==='user'?'我':'DaysCom'} · {shortDate(m.created)}</small>{m.preview}</span></label>)}
          {!items.length && <p className="muted">{pending?'正在读取…':'会话暂无消息。'}</p>}</div>
        <button className="button button--primary" disabled={busy || !count || pending} onClick={()=>perform('save')}>导出所选消息</button>
      </> : <p>暂无会话可导出。</p>)}
      {mode==='settings' && <><p>包括当前用户的供应商、地址和模型候选。</p>
        <label className="check-label"><input type="radio" checked={!keys} onChange={()=>setKeys(false)}/>星号占位</label>
        <label className="check-label"><input type="radio" checked={keys} onChange={()=>setKeys(true)}/>包含真实 API Key</label>
        <button className="button button--primary" disabled={busy || !state.providers.length} onClick={()=>perform('save')}>导出配置</button></>}
      {mode==='import' && <><button className="button" disabled={busy} onClick={()=>perform('inspect')}>选择 DaysCom JSON</button>
        {preview && <><p>{preview.kind==='settings' ? `${preview.count} 个供应商，同名同地址和地区的现有配置将跳过。` : `${preview.count} 个会话，共 ${preview.messages} 条消息。将创建新的独立会话。`}</p>
          <ul className="exchange-list">{preview.names.map((name,i)=><li key={i}>{name}</li>)}</ul>
          {preview.duplicate ? <p>已导入过这份文件。</p> : <button className="button button--primary" disabled={busy} onClick={()=>perform('import')}>确认导入</button>}</>}</>}
      {mode==='import' && imported.map(id=><button key={id} className="button" onClick={()=>memory(id)}>选择记忆来源 · {state.conversations.find(c=>c.id===id)?.title}</button>)}
      {busy && <p role="status">正在处理…</p>}{success && <p className="text-ok" role="status">{success}</p>}<ErrorNotice message={error}/>
    </div>
  </Modal>;
}
