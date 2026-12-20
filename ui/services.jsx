import React, {useState,useEffect} from 'react';
import { ErrorNotice,Modal } from './controls';
import {unwrap} from './api';

export const mediaKinds={image:'图片理解',file:'PDF 理解',video:'视频理解',transcribe:'音频转文字',speech:'文字转语音'};
export function Services({call,close}) {
  const [items,setItems]=useState([]),[busy,setBusy]=useState(false),[error,fail]=useState('');
  useEffect(()=>{call('extensions.list').then(setItems).catch(e=>fail(e.message));},[]);
  async function save(row,remove) {
    fail('');setBusy(true);
    try {setItems(await call('extensions.save',{name:row.name,url:row.url,remove}));}
    catch(e){fail(e.message);} finally{setBusy(false);}
  }
  return <Modal title="解析与搜索服务" onClose={close}>
    <ErrorNotice message={error}/>
    <p className="muted">{items.find(row=>row.name==='MinerU')?.configured?'已配置文档解析凭据。':'完整配置需要文档解析服务。OXR 等待确认接口。'}</p>
    {items.map(row=><div className="memory-row" key={row.name}><h3>{row.name} · {row.configured?'已保存凭据':'待配置'}</h3>
      <label>服务地址<input value={row.url} onChange={e=>setItems(items.map(r=>r===row?{...r,url:e.target.value}:r))}/></label>
      <div className="button-line"><button className="button" disabled={busy} onClick={()=>save(row,false)}>录入凭据并保存</button>
      <button className="quiet-button" onClick={()=>setItems(items.map(r=>r===row?{...r,url:r.default}:r))}>恢复默认</button>
      {row.configured && <button disabled={busy} className="quiet-button danger-text" onClick={()=>save(row,true)}>移除凭据</button>}</div>
    </div>)}
  </Modal>;
}

export function MediaTask({state,close,insert,configure}) {
  const [kind,setKind]=useState('image'), [model,setModel]=useState(''), [question,ask]=useState('');
  const [text,setText]=useState(''),[busy,setBusy]=useState(false),[error,fail]=useState(''),[file,setFile]=useState('');
  const available=state.models.filter(m=>m.capabilities?.includes(kind));
  const active=available.find(item=>item.id===model) ?? available[0];
  const provider=state.providers.find(item=>item.id===active?.provider_id);
  async function run() {
    setBusy(true); fail(''); setText('');setFile('');
    try {
      const data=unwrap(await window.desktop.mediaTask({kind,question,model:active.id,endpoint:provider.base_url},state.epoch));
      if(data?.text) setText(data.text);
      if(data?.name) setFile(data.name);
    } catch(e){fail(e.message);} finally{setBusy(false);}
  }
  return <Modal title="文件、图片与语音" onClose={close}>
    <div className="entry-form"><label>任务<select aria-label="媒体任务" disabled={busy} value={kind} onChange={e=>{setKind(e.target.value);setModel('');setText('');setFile('');}}>
      {Object.entries(mediaKinds).map(([key,label])=><option key={key} value={key}>{label}</option>)}
    </select></label>
    {active ? <><label>已声明支持的模型<select disabled={busy} value={active.id} onChange={e=>setModel(e.target.value)}>
      {available.map(m=><option key={m.id} value={m.id}>{state.providers.find(p=>p.id===m.provider_id)?.name} · {m.remote_id}</option>)}
    </select></label><small className="muted">{provider.base_url}</small>
    {kind!=='transcribe' && <label>{kind==='speech'?'要朗读的内容':'希望模型回答什么？'}<textarea maxLength={3500} value={question} rows={4} onChange={e=>ask(e.target.value)}/></label>}
    <button className="button button--primary" disabled={busy || !provider.has_key || (kind!=='transcribe' && !question.trim())} onClick={run}>{busy?'正在处理…':kind==='speech'?'选择 MP3 保存位置':'选择本地文件（最多 16 MiB）'}</button>
    {!provider.has_key && <p>需要先录入该服务的凭据。</p>}</> : <p className="muted">请在模型设置中选择支持这项能力的模型，并核对接口类型。</p>}
    <button className="button" onClick={configure} disabled={busy}>配置模型能力</button><ErrorNotice message={error}/>
    {text && <><textarea aria-label="处理结果" rows={7} value={text} onChange={e=>setText(e.target.value)}/><button className="button" onClick={()=>insert(text)}>放入聊天草稿</button></>}
    {file && <p>已保存 {file}</p>}</div>
  </Modal>;
}
