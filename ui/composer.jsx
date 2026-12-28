import React, { useState } from 'react';
import { permissionLabels } from './permission';
import { ArrowUp, ChevronDown, Ellipsis, Globe2, SlidersHorizontal, Square, Star } from 'lucide-react';
import { effortLabels } from './api';
import { IconButton, Popup } from './controls';

export default function Composer({ memory, draft, setDraft, input, state, model, select, send, stop, activeRun,
  sending, active, configured, openSettings, openModels, usage, estimate, online, setOnline, mode, setMode, attach }) {
  const [open, setOpen] = useState(null);
  const [maxTokens, setMaxTokens] = useState('');
  const [temperature, setTemperature] = useState('');
  const visibleModels = state.models.filter(m => m.favorite || m.id === model?.id || m.id === state.purposes?.chat);
  const candidates = visibleModels.length ? visibleModels : state.models;
  const contextValue = `上下文 ${usage?.last_input ?? (estimate ? `≈${estimate}` : '—')}${model?.context_limit ? ` / ${model.context_limit}` : ''}`;
  const composeOptions = () => ({ mode, online,
    max_tokens: maxTokens ? Number(maxTokens) : null,
    temperature: model?.temperature_supported && temperature ? Number(temperature) : null });

  function submit(event) {
    event?.preventDefault();
    if (draft.trim() && (!activeRun || activeRun.can_followup) && !sending) {
      setOpen(null);
      send(composeOptions());
    }
  }

  function keyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      submit();
    }
  }

  return <form className="composer" onSubmit={submit} aria-label="消息输入">
    <textarea ref={input} value={draft} aria-label="给 DaysCom 写消息" placeholder={activeRun?.can_followup ? "随时接着聊，消息会交给当前网页任务…" : "给 DaysCom 写消息…"}
      disabled={!active} rows={3} onChange={e => setDraft(e.target.value)} onKeyDown={keyDown} />
    <div className="composer-tools">
      <div className="tool-buttons">
        <button type="button" className="toolbar-button" aria-label="添加附件" title="添加附件" onClick={attach}>＋</button>
        <button type="button" className="toolbar-button memory-button" onClick={memory}>记忆整理</button>
        <Popup name="model" label={<><span>模型</span><span className="muted toolbar-value">· {model?.display_name || model?.remote_id || '默认'}</span></>}
          open={open} setOpen={setOpen} className="model-popup">
          <span className="popup-title">本次使用的模型</span>
          {candidates.map(item => <button key={item.id} type="button" title={item.remote_id}
            aria-pressed={model?.id === item.id} onClick={() => { select(item.id); setTemperature(''); setOpen(null); }}>
            {item.favorite && <Star size={13} />}<span className="ellipsis">{item.display_name || item.remote_id}</span>
            <small className="muted ellipsis">{state.providers.find(p => p.id === item.provider_id)?.name}</small>
          </button>)}
          <button type="button" onClick={() => { setOpen(null); openModels(); }}>配置模型与快捷候选</button>
        </Popup>
        <Popup name="effort" label={<><span>思考</span><span className="muted toolbar-value">· {effortLabels[model?.effort] ?? '默认'}</span></>}
          open={open} setOpen={setOpen} className="optional-popup">
          <span className="popup-title">当前模型的思考强度</span>
          {!model?.efforts.length && <p className="popup-note">当前模型尚未配置思考候选。</p>}
          {model && <button type="button" onClick={() => { select(model.id, null); setOpen(null); }}>随模型默认</button>}
          {model?.efforts.map(value => <button key={value} type="button" aria-pressed={model.effort === value}
            onClick={() => { select(model.id, value); setOpen(null); }}>{effortLabels[value]}</button>)}
        </Popup>
        <span className="context-meter" title={usage ? '上次完整回复的服务商输入量' : '按已加载文字 UTF-8 字节近似估算'}>
          {contextValue}
        </span>
        <Popup name="parameters" label={<><SlidersHorizontal size={16} /><span className="sr-only">附加参数</span></>}
          open={open} setOpen={setOpen} className="more-popup">
          <span className="popup-title">附加参数</span>
          <label>输出上限<input value={maxTokens} min="1" max={model?.context_limit || 4000000} type="number" placeholder="服务默认"
            onChange={e => setMaxTokens(e.target.value)} /></label>
          {model?.temperature_supported && <label>温度<input value={temperature} step="any" min="0" max="2" type="number"
            placeholder="模型默认" onChange={e => setTemperature(e.target.value)} /></label>}
          <button type="button" onClick={() => { setMaxTokens(''); setTemperature(''); }}>恢复默认</button>
        </Popup>
        <button className={online ? 'toolbar-button toggled' : 'toolbar-button'} type="button"
          aria-pressed={online} onClick={() => setOnline(!online)}><Globe2 size={16} /><span>联网</span></button>
        <Popup name="mode" label={<><span>{permissionLabels[mode]}</span><ChevronDown size={14} /></>}
          open={open} setOpen={setOpen} className="mode-popup">
          {Object.entries(permissionLabels).map(([id,label])=><button key={id} type="button" aria-pressed={mode===id}
            onClick={()=>{setMode(id);setOpen(null);}}>{label}</button>)}
        </Popup>
        <Popup name="extras" open={open} setOpen={setOpen} className="compact-popup"
          label={<><Ellipsis size={17} /><span className="sr-only">更多输入设置</span></>}>
          <button type="button" onClick={()=>{setOpen(null);memory();}}>记忆整理</button>
          <label>思考强度<select value={model?.effort ?? ''} disabled={!model?.efforts.length}
            onChange={e => select(model.id, e.target.value || null)}>
            <option value="">随模型默认</option>
            {model?.efforts.map(value => <option key={value} value={value}>{effortLabels[value]}</option>)}
          </select></label>
          <span className="popup-title">{contextValue}</span>
          <label>输出上限<input value={maxTokens} min="1" max={model?.context_limit || 4000000} type="number" placeholder="服务默认"
            onChange={e => setMaxTokens(e.target.value)} /></label>
          {model?.temperature_supported && <label>温度<input value={temperature} step="any" min="0" max="2" type="number"
            placeholder="模型默认" onChange={e => setTemperature(e.target.value)} /></label>}
          <label>执行权限<select value={mode} onChange={e => setMode(e.target.value)}>
            {Object.entries(permissionLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}
          </select></label>
        </Popup>
      </div>
      {activeRun && <IconButton icon={Square} label="停止回复" className="send-button" onClick={stop} />}
      {(!activeRun || activeRun.can_followup) &&
        <button className="icon-button send-button" type="submit" aria-label={activeRun ? "补充消息" : "发送消息"} title={activeRun ? "补充消息" : "发送消息"}
          disabled={!active || !draft.trim() || sending}><ArrowUp size={21} /></button>}
    </div>
    {active && !configured && <div className="composer-note"><button type="button" onClick={openSettings}>配置模型</button>后即可发送消息。</div>}
  </form>;
}
