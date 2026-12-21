import React, { useState, useEffect } from 'react';
import { Clock3 } from 'lucide-react';
import { Modal, ErrorNotice } from './controls';

const names = { chat:'聊天', reader:'阅读', video:'视频', browser:'浏览器', calendar:'日程',diary:'日记', diary_read:'主动阅读日记',diary_write:'主动写日记' };
const stamp = value => new Date(value).toLocaleString('zh-CN');
const defaults = { minutes:1, limit:24, start:22, end:8, mode:'interval', time:'19:00', zone:Intl.DateTimeFormat().resolvedOptions().timeZone };
export function Automation({scene, call, state, target}) {
  const [kind,setKind] = useState(''), [options,change] = useState(defaults), [error,fail] = useState('');
  const [data,setData] = useState({jobs:[],history:[]});
  const job = data.jobs.find(row=>row.kind===kind);
  const load = () => call('proactive.list').then(setData).catch(e=>fail(e.message));
  useEffect(()=>{load();},[scene,state.epoch]);
  function edit(key) {
    fail(''); setKind(key);
    change(data.jobs.find(row=>row.kind===key)?.options ?? defaults);
    load();
  }
  function field(key) { return {value:options[key],onChange:e=>change({...options,[key]:e.target.value})}; }
  async function save(enabled) {
    const settings={...options,id:target,kind,enabled};
    if(enabled && !await window.desktop.confirm('启用自动任务',`${names[kind]} · 每天最多 ${options.limit} 次`,
      `在应用运行期间按计划将${kind==='diary_read'?'当天的日记正文':'关联会话最近的消息'}发送给当前模型，可能产生费用。${kind==='diary_write'?'结果会写入新的 AI 日记。':'结果会发送到关联会话。'}`)) return;
    try { setData(await call('proactive.set',settings));setKind(''); }
    catch(e) {fail(e.message);}
  }
  if(!names[scene]) return null;
  const entries=scene==='diary'?['diary','diary_read','diary_write']:[scene];
  return <section className="inspector-section"><h3><Clock3 size={16}/>主动陪伴</h3>
    {entries.map(key=> <button key={key} className="inspector-row" onClick={()=>edit(key)}>
      <span>{key===scene?'AI 主动聊天':names[key]}</span><small>{data.jobs.some(r=>r.kind===key)?'已开启':'关闭'}</small></button>)}
    {kind && <Modal title={kind===scene?`${names[kind]} · 主动聊天`:names[kind]} onClose={()=>setKind('')}>
      <div className="entry-form">
        <p>关联会话 · {state.conversations.find(row=>row.id===target)?.title || '请先选择会话'}</p>
        {job && <div className="muted">原计划 · {state.conversations.find(row=>row.id===job.conversation_id)?.title} · {job.options.mode==='trigger'?'下次打开日记时检查':`下次检查 ${stamp(job.next_at)}`}</div>}
        <label>触发方式<select {...field('mode')}><option value="interval">固定间隔</option><option value="fixed">每天固定时间</option><option value="random">随机时间 · 一至两个间隔之间</option>
          {kind==='diary_read' && <option value="trigger">打开日记时触发</option>}</select></label>
        {options.mode==='fixed' && <label>当地时间<input type="time" {...field('time')}/></label>}
        <div className="field-grid"><label>最短间隔（分钟）<input min="1" max="1440" type="number" {...field('minutes')}/></label>
          <label>每日上限<input min="1" max="240" type="number" {...field('limit')}/></label>
          <label>免打扰开始（时）<input type="number" min="0" max="23" {...field('start')}/></label><label>免打扰结束（时）<input type="number" min="0" max="23" {...field('end')}/></label></div>
        <div className="muted">{options.zone} · 模型回复期间和结束后 60 秒不会唤起。开始和结束相同表示全天可用。</div>
        <div className="muted">若近期没有新消息或共享场景变化，应用不会为了凑次数打扰你。</div>
        <ErrorNotice message={error}/>
        <div className="button-line">{job && <button className="button" onClick={()=>save(false)}>关闭计划</button>}
          <button className="button button--primary" disabled={!target || !state.selected_model} onClick={()=>save(true)}>{job?'更新计划':'启用计划'}</button></div>
        {!state.selected_model && <p className="muted">请先选择模型。</p>}
        <h3>最近运行记录</h3>{data.history.filter(row=>row.kind===kind).map(row=><p key={row.stamp}>{stamp(row.stamp)} · {row.detail}</p>)}
      </div>
    </Modal>}
  </section>;
}
