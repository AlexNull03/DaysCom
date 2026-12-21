import React, { useEffect, useState } from 'react';
import { Modal, ErrorNotice } from './controls';

export function RecentMedia({kind,call,reopen,close}) {
  const [rows,setRows]=useState([]),[problem,fail]=useState('');
  function load() { return call('history').then(setRows).catch(e=>fail(e.message)); }
  useEffect(()=>{load();},[]);
  return <Modal title={kind==='reader'?'阅读历史':'视频历史'} onClose={close}>
    <ErrorNotice message={problem} />
    {!rows.length && <p className="muted">没有最近打开的资料。</p>}
    <div className="recent-media">{rows.map(row=><div className="web-record" key={row.id}>
      <button className="list-choice" onClick={async()=>{
        fail('');
        try { if (await reopen(row.id)) close(); } catch(e) {fail(e.message);}
      }}><span>{row.name}<small>{kind==='reader'?'第 '+row.position+' 页':Math.floor(row.position/1000)+' 秒'}</small></span></button>
      <button className="quiet-button" aria-label={'移除历史 '+row.name} onClick={async()=>{
        try { await call('remove-history',{id:row.id}); await load(); } catch(e) {fail(e.message);}
      }}>移除</button>
    </div>)}</div>
  </Modal>;
}
