import React, { useState } from 'react';
import { ArrowDownToLine, ChevronsUpDown, KeyRound, Plus, ShieldCheck, Star } from 'lucide-react';
import { mediaKinds } from './services';
import { effortLabels } from './api';
import { ErrorNotice, Modal } from './controls';

const newProvider = { name: '', base_url: '', region: '', protocol: 'chat_completions' };
const newModel = { remote_id: '', efforts: [], effort: '', context_limit: '', favorite: false, temperature_supported: false };

export default function Settings({ state, call, refresh, close }) {
  const [provider, setProvider] = useState(state.providers[0] ?? newProvider);
  const [model, setModel] = useState(newModel);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const models = state.models.filter(item => item.provider_id === provider.id);
  const field = (name, value) => setProvider(previous => ({ ...previous, [name]: value }));
  const modelField = (name, value) => setModel(previous => ({ ...previous, [name]: value }));

  async function work(action) {
    if (busy) return;
    setBusy(true);
    setProblem('');
    setMessage('');
    try { await action(); }
    catch (error) { setProblem(error.message); }
    finally { setBusy(false); }
  }

  function selectProvider(value) {
    setProvider(value);
    setModel(newModel);
    setProblem('');
    setMessage('');
  }

  async function saveProvider(withKey) {
    if (!provider.name.trim() || !provider.base_url.trim()) throw new Error('请先填写供应商名称和服务地址。');
    const saved = await call('provider.save', { ...provider, new_credential: withKey });
    const latest = await refresh();
    setProvider(latest.providers.find(item => item.id === saved.id));
    setMessage(saved.has_key ? '供应商和系统凭据已保存。' : '供应商已保存，可继续录入凭据。');
  }

  async function saveModel(pick) {
    if (!model.remote_id.trim()) throw new Error('请填写模型标识或从列表选择。');
    const saved = await call('model.save', { ...model, provider_id: provider.id,
      context_limit: model.context_limit ? Number(model.context_limit) : null });
    if (pick) await call('model.select', { id: saved.id });
    setModel(saved);
    await refresh();
    setMessage(pick ? '模型已设为当前会话的默认选择。' : '模型已保存。');
  }

  return <Modal title="模型与服务" onClose={close} wide>
    <div className="settings-layout">
      <nav className="provider-list" aria-label="已保存的供应商">
        <button className={!provider.id ? 'list-choice active' : 'list-choice'} onClick={() => selectProvider(newProvider)} disabled={busy}>
          <Plus size={16} />添加供应商
        </button>
        {state.providers.map(item => <button key={item.id} disabled={busy}
          className={provider.id === item.id ? 'list-choice active' : 'list-choice'} onClick={() => selectProvider(item)}>
          <span className="provider-mark">{item.name.slice(0, 1)}</span><span>{item.name}</span>
        </button>)}
      </nav>
      <section className="settings-fields">
        {!provider.id && <label>模板<select defaultValue="" disabled={busy} onChange={event =>
          selectProvider(event.target.value === '' ? newProvider : state.templates[Number(event.target.value)] ?? newProvider)}>
          <option value="">自定义供应商</option>
          {state.templates.map((item, i) => <option key={item.name} value={i}>{item.name}</option>)}
        </select></label>}
        <div className="field-grid">
          <label>供应商名称<input value={provider.name} maxLength={48} onChange={e => field('name', e.target.value)} disabled={busy} /></label>
          <label>协议<select value={provider.protocol} onChange={e => field('protocol', e.target.value)} disabled={busy}>
            <option value="responses">Responses</option><option value="chat_completions">Chat Completions</option>
          </select></label>
        </div>
        <label>服务地址<input type="url" placeholder="https://api.example.com/v1" value={provider.base_url}
          onChange={e => field('base_url', e.target.value)} disabled={busy} /></label>
        <label>地区<input value={provider.region} placeholder="选填" maxLength={48} onChange={e => field('region', e.target.value)} disabled={busy} /></label>
        <div className="inline-status"><ShieldCheck size={17} />
          {provider.has_key ? '目前的服务地址已配置系统凭据。修改地址、协议或地区后需要重新录入。' : '凭据通过本机窗口录入并保存到系统凭据库。'}
        </div>
        <div className="button-line">
          <button className="button" disabled={busy} onClick={() => work(() => saveProvider(false))}>保存供应商</button>
          <button className="button" disabled={busy} onClick={() => work(() => saveProvider(true))}><KeyRound size={15} />录入 API Key</button>
        </div>
        {provider.id && <>
          <div className="section-divider"><h3>模型</h3>
            <button className="button button--small" disabled={busy || !provider.has_key} onClick={() => work(async () => {
              const { count, limited } = await call('provider.models', { id: provider.id });
              await refresh();
              setMessage(`服务返回 ${count} 个模型${limited ? '，达到本次刷新上限' : ''}。原有选择已保留。`);
            })}><ArrowDownToLine size={14} />获取列表</button>
          </div>
          <label>选择已有模型<select value={model.id ?? ''} disabled={busy} onChange={e =>
            setModel(models.find(item => item.id === e.target.value) ?? newModel)}>
            <option value="">手工添加</option>
            {models.map(item => <option value={item.id} key={item.id}>{item.favorite ? '★ ' : ''}{item.remote_id} · {item.source}</option>)}
          </select></label>
          <label>模型标识<input value={model.remote_id} maxLength={200} readOnly={Boolean(model.id)}
            onChange={e => modelField('remote_id', e.target.value)} disabled={busy} /></label>
          <div className="field-grid"><label>上下文上限<input type="number" min="1024" max="4000000" disabled={busy}
            placeholder="未知" value={model.context_limit ?? ''} onChange={e => modelField('context_limit', e.target.value)} /></label>
          <label>默认思考强度<select value={model.effort ?? ''} onChange={e => modelField('effort', e.target.value)} disabled={busy}>
            <option value="">随模型默认</option>
            {model.efforts.map(value => <option value={value} key={value}>{effortLabels[value]}</option>)}
          </select></label></div>
          <fieldset><legend>可切换的思考强度</legend>
            <div className="check-grid">{Object.entries(effortLabels).map(([value, label]) =>
              <label key={value} className="check-label"><input type="checkbox" disabled={busy}
                checked={model.efforts.includes(value)} onChange={e => setModel(previous => ({
                  ...previous,
                  efforts: e.target.checked ? [...previous.efforts, value] : previous.efforts.filter(item => item !== value),
                  effort: !e.target.checked && previous.effort === value ? '' : previous.effort,
                }))} />{label}</label>)}</div>
          </fieldset>
          <label className="check-label"><input type="checkbox" disabled={busy} checked={model.favorite}
            onChange={e => modelField('favorite', e.target.checked)} /><Star size={14} />收藏此模型</label>
          <label className="check-label"><input type="checkbox" disabled={busy} checked={model.temperature_supported}
            onChange={e => modelField('temperature_supported', e.target.checked)} />已知此模型支持温度参数</label>
          <fieldset><legend>模型原生能力 · 用户声明</legend><div className="check-grid">
            {Object.entries({...mediaKinds,search:'内置搜索'}).map(([kind,label])=><label className="check-label" key={kind}>
              <input type="checkbox" disabled={busy} checked={model.capabilities?.includes(kind) ?? false}
                onChange={e=>modelField('capabilities',e.target.checked ? [...(model.capabilities ?? []),kind] : model.capabilities.filter(k=>k!==kind))}/>{label}</label>)}
          </div></fieldset>
          <div className="inline-status"><ChevronsUpDown size={15} />
            {model.efforts.length || model.context_limit || model.temperature_supported || model.capabilities?.length ? '证据：用户声明。' : '能力状态：未验证。'}
            视频需支持 video_url，PDF 需支持 Responses。
          </div>
          <div className="button-line">
            <button className="button" disabled={busy} onClick={() => work(() => saveModel(false))}>保存模型</button>
            <button className="button button--primary" disabled={busy} onClick={() => work(() => saveModel(true))}>保存并使用</button>
          </div>
        </>}
        {busy && <p className="muted" role="status">正在处理，请稍候。</p>}
        {message && <p className="inline-status" role="status">{message}</p>}
        <ErrorNotice message={problem} />
      </section>
    </div>
  </Modal>;
}
