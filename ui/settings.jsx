import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronsUpDown, KeyRound, Pencil, Plus, ShieldCheck, Star, Trash2 } from 'lucide-react';
import { mediaKinds, Services } from './services';
import { effortLabels } from './api';
import { ErrorNotice, IconButton, Modal } from './controls';
import { ProfileSettings } from './panels';

const tabs = { users: '本机用户', providers: '供应商', models: '模型与用途', services: '解析与搜索', advanced:'高级' };
const purposeLabels = { chat: '主对话', search: '联网搜索', ...mediaKinds };
const modelLabel = model => model.display_name || model.remote_id;

const newProvider = { name: '', base_url: '', region: '', protocol: 'chat_completions' };
const newModel = { remote_id: '', efforts: [], effort: '', context_limit: '', favorite: false, temperature_supported: false };

export default function Settings({ state, call, refresh, close, initial, focusPurpose, profiles }) {
  const [tab, setTab] = useState(initial);
  return <Modal title="设置" onClose={close} wide>
    <nav className="segments settings-nav" aria-label="设置分区">
      {Object.entries(tabs).map(([key, label]) =>
        <button key={key} type="button" aria-pressed={tab === key} disabled={!state.profile && key !== 'users'}
          onClick={() => setTab(key)}>{label}</button>)}
    </nav>
    {tab === 'users' && <ProfileSettings profiles={state.profiles} current={state.profile} {...profiles} />}
    {state.profile && tab === 'providers' && <Providers state={state} call={call} refresh={refresh} />}
    {state.profile && tab === 'models' && <ModelPurposes state={state} call={call} refresh={refresh}
      focusPurpose={focusPurpose} providers={() => setTab('providers')} />}
    {state.profile && tab === 'services' && <Services call={call} />}
    {state.profile && tab === 'advanced' && <Advanced state={state} call={call} refresh={refresh}/>}
  </Modal>;
}

function Advanced({state,call,refresh}) {
  const [limit,setLimit]=useState(state.advanced?.browser_turns ?? 2000);
  const [problem,fail]=useState(''),[saved,setSaved]=useState(false);
  return <form className="settings-fields" onSubmit={async e=>{
    e.preventDefault(); fail('');setSaved(false);
    try {await call('advanced.save',{browser_turns:Number(limit)});await refresh();setSaved(true);}
    catch(error){fail(error.message);}
  }}>
    <label>对话与工具轮数上限<input required type="number" min="8" max="2000" step="1" value={limit}
      onChange={e=>{setLimit(e.target.value);setSaved(false);}}/></label>
    <p className="muted">普通和网页对话共用，每条新消息默认 2000 轮，可设为 8–2000。每次主模型回复或决定调用工具算一轮，一轮可执行多个动作。长任务可能增加费用，仍受模型上下文和服务限制，可随时停止。</p>
    <button className="button button--primary" type="submit">保存高级设置</button>
    {saved && <p className="text-ok" role="status">已保存对话与工具轮数上限。</p>}
    <ErrorNotice message={problem}/>
  </form>;
}

function ModelPurposes({ state, call, refresh, focusPurpose, providers }) {
  const [query, setQuery] = useState('');
  const [feedback, setFeedback] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [visionModel, setVisionModel] = useState(state.selected_model || state.purposes?.chat || '');
  const catalog = state.models.filter(model =>
    [modelLabel(model), model.remote_id, state.providers.find(p => p.id === model.provider_id)?.name]
      .some(value => value?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
  const label = model => `${modelLabel(model)} · ${state.providers.find(p => p.id === model.provider_id)?.name} · ${model.source}`;
  async function quick(model, enabled) {
    setProblem('');
    setBusy(true);
    try {
      await call('model.quick', { id: model.id, enabled });
      await refresh();
    } catch (error) { setProblem(error.message); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (focusPurpose) document.getElementById(`purpose-${focusPurpose}`)?.focus();
  }, [focusPurpose]);

  async function assign(kind, id) {
    const model = catalog.find(row => row.id === id);
    setFeedback('');
    setProblem('');
    if (id && !model) return;
    const declared = kind !== 'chat' && !!model && !model.capabilities?.includes(kind);
    setBusy(true);
    try {
      if (declared && !await window.desktop.confirm('确认模型能力', `${modelLabel(model)} 支持${purposeLabels[kind]}？`,
        'API 列表只提供模型标识。这次选择将记为用户声明。')) return;
      await call('model.purpose', { kind, id, declared });
      await refresh();
      setFeedback(id ? `已保存${purposeLabels[kind]}默认模型。` : `已清除${purposeLabels[kind]}默认模型。`);
    } catch (error) { setProblem(error.message); }
    finally { setBusy(false); }
  }

  async function verifyVision(enabled) {
    const model=state.models.find(row=>row.id===visionModel);
    if (!model || busy) return;
    setFeedback('');
    setProblem('');
    setBusy(true);
    try {
      if (enabled && !await window.desktop.confirm('验证挂载模型读图', `给 ${modelLabel(model)} 发一张合成测试图？`,
        '仅发送含随机数字的测试图，可能产生一次模型调用费用。验证通过后，该模型可在网页会话中直接接收授权的画面。')) return;
      await call('model.browser_vision',{id:model.id,enabled,confirmed:enabled});
      await refresh();
      setFeedback(enabled?'已验证挂载模型可直接读网页画面。':'已停用此模型的网页直接读图。');
    } catch (error) { setProblem(error.message); }
    finally { setBusy(false); }
  }
  const currentVision=state.models.find(row=>row.id===visionModel);

  return <div className="settings-fields">
    <p className="muted">为不同任务选择默认模型。聊天输入框可以临时切换，对默认设置没有影响。</p>
    <label>搜索模型目录<input value={query} onChange={e => setQuery(e.target.value)} placeholder="展示名、供应商或 API 标识" /></label>
    {!state.models.length && <p className="muted">先到供应商获取列表或手工添加模型。</p>}
    <details className="purpose-quick">
      <summary>对话快捷候选（{state.models.filter(model => model.favorite).length}）</summary>
      <div aria-label="快捷候选列表">
        {catalog.map(model => <label className="check-label" key={model.id}>
          <input type="checkbox" checked={model.favorite} disabled={busy} onChange={event => quick(model, event.target.checked)} />
          {label(model)}
        </label>)}
        {!catalog.length && <p className="muted">没有符合条件的模型。</p>}
      </div>
    </details>
    {Object.entries(purposeLabels).map(([kind, name]) => {
      const id = state.purposes?.[kind] || '';
      const saved = state.models.find(model => model.id === id);
      const options = catalog.filter(model => kind === 'chat' || model.available_purposes?.includes(kind));
      if (saved && !options.some(model => model.id === saved.id)) options.unshift(saved);
      return <label key={kind}>{name}
        <select id={`purpose-${kind}`} aria-label={`${name}默认模型`} value={id} disabled={busy || !options.length} onChange={event => assign(kind, event.target.value)}>
          <option value="">未设置</option>
          {options.map(model => <option key={model.id} value={model.id}>{label(model)}{kind !== 'chat' && (model.capabilities?.includes(kind) ? ' · 用户声明' : ' · 待确认能力')}</option>)}
        </select>
      </label>;
    })}
    <p className="muted">普通网页截图只保存本地。网页结构够用时优先读取结构，游戏或视频需要辨认当前画面时由挂载模型直接看图。</p>
    <p className="muted">「图片理解」用于明确委派的读图任务，例如辨认已保存截图上的文字。网页直读不可用时，程序不会自动委派。</p>
    {state.models.length>0 && <div className="settings-fields">
      <label>网页直接读图模型
        <select value={visionModel} disabled={busy} onChange={event=>setVisionModel(event.target.value)}>
          <option value="">选择待验证模型</option>
          {state.models.map(model=><option key={model.id} value={model.id}>{label(model)}{model.browser_vision?' · 已验证':''}</option>)}
        </select>
      </label>
      <div className="button-line">
        <button className="button" type="button" disabled={busy || !currentVision}
          onClick={()=>verifyVision(true)}>验证网页直接读图</button>
        {currentVision?.browser_vision && <button className="button" type="button" disabled={busy}
          onClick={()=>verifyVision(false)}>停用直接读图</button>}
      </div>
      <p className="muted">验证会发送一张含随机数字的合成图。网页直接读图要求验证通过的模型正在当前挂载会话中使用。</p>
    </div>}
    <p className="muted">PDF 可用 Responses、OpenRouter 或百炼兼容接口。你可以选任意已录入的百炼模型并声明它支持 PDF；实际以该模型和端点返回为准。看版式或文字乱码时，选页导出 PNG，使用「图片理解」模型。</p>
    <p className="muted">百炼可选 Qwen4-Max 进行实时联网和视频理解。其他模型如不返回搜索来源，应用会提示更换模型或另配检索服务。</p>
    <button className="button" type="button" onClick={providers}>管理供应商、模型展示名和快捷候选</button>
    {feedback && <p className="text-ok" role="status">{feedback}</p>}
    <ErrorNotice message={problem} />
  </div>;
}

function Providers({ state, call, refresh }) {
  const [provider, setProvider] = useState(state.providers[0] ?? newProvider);
  const [model, setModel] = useState(newModel);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const nameField = useRef(null);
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
    const previous = state.models.find(item => item.id === model.id);
    const codeChanged = previous && previous.remote_id !== model.remote_id.trim();
    if (codeChanged && !await window.desktop.confirm('更换 API 模型标识', '更换后清除旧模型的能力声明和专项用途。', '请保存后重新核对能力并选择专项用途。')) return;
    const saved = await call('model.save', { ...model, provider_id: provider.id,
      context_limit: model.context_limit ? Number(model.context_limit) : null });
    if (pick) await call('model.purpose', { kind: 'chat', id: saved.id });
    setModel(saved);
    await refresh();
    setMessage(pick ? '模型已设为主对话默认。' : codeChanged ? '模型已保存；请重新核对专项用途。' : '模型已保存。');
  }

  async function deleteProvider() {
    if (!await window.desktop.confirm('删除供应商', `删除「${provider.name}」？`,
      '将移除该供应商的凭据及其模型、用途和主动计划。现有聊天记录会保留。')) return;
    const value = await call('provider.delete', { id: provider.id, confirmed: true });
    const latest = await refresh();
    selectProvider(latest.providers[0] ?? newProvider);
    setMessage(value.cleanup_pending ? '已删除供应商，系统凭据仍待清理。' : '供应商已删除。');
  }

  async function deleteModel() {
    if (!await window.desktop.confirm('删除模型', `删除「${modelLabel(model)}」？`, '该模型的快捷候选、用途和主动计划会一并移除。聊天记录保留。')) return;
    await call('model.delete', { id: model.id, confirmed: true });
    setModel(newModel);
    await refresh();
    setMessage('模型已删除。');
  }

  return (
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
          <label>供应商名称<input ref={nameField} value={provider.name} maxLength={48} onChange={e => field('name', e.target.value)} disabled={busy} /></label>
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
          {provider.id && <>
            <IconButton icon={Pencil} label="重命名供应商" disabled={busy} onClick={() => { nameField.current.focus(); nameField.current.select(); }} />
            <IconButton icon={Trash2} label="删除供应商" className="danger-text" disabled={busy} onClick={() => work(deleteProvider)} />
          </>}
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
            {models.map(item => <option value={item.id} key={item.id}>{item.favorite ? '★ ' : ''}{modelLabel(item)} · {item.source}</option>)}
          </select></label>
          <label>模型标识<input value={model.remote_id} maxLength={200}
            onChange={e => modelField('remote_id', e.target.value)} disabled={busy} /></label>
          <label>模型展示名<input value={model.display_name ?? ''} maxLength={80} placeholder="留空时显示 API 模型标识"
            onChange={e => modelField('display_name', e.target.value)} disabled={busy} /></label>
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
            onChange={e => modelField('favorite', e.target.checked)} /><Star size={14} />加入对话快捷候选</label>
          <label className="check-label"><input type="checkbox" disabled={busy} checked={model.temperature_supported}
            onChange={e => modelField('temperature_supported', e.target.checked)} />已知此模型支持温度参数</label>
          <fieldset><legend>模型原生能力 · 用户声明</legend><div className="check-grid">
            {Object.entries({...mediaKinds,search:'内置搜索'}).map(([kind,label])=><label className="check-label" key={kind}>
              <input type="checkbox" disabled={busy} checked={model.capabilities?.includes(kind) ?? false}
                onChange={e=>modelField('capabilities',e.target.checked ? [...(model.capabilities ?? []),kind] : model.capabilities.filter(k=>k!==kind))}/>{label}</label>)}
          </div></fieldset>
          <div className="inline-status"><ChevronsUpDown size={15} />
            {model.efforts.length || model.context_limit || model.temperature_supported || model.capabilities?.length ? '证据：用户声明。' : '能力状态：未验证。'}
            视频需支持 video_url。百炼 PDF 需模型与端点支持 file-extract 文件上传及 fileid 引用。
          </div>
          <div className="button-line">
            <button className="button" disabled={busy} onClick={() => work(() => saveModel(false))}>保存模型</button>
            {model.id && <button className="button danger-text" disabled={busy} onClick={() => work(deleteModel)}>删除模型</button>}
            <button className="button button--primary" disabled={busy} onClick={() => work(() => saveModel(true))}>保存为主对话默认</button>
          </div>
        </>}
        {busy && <p className="muted" role="status">正在处理，请稍候。</p>}
        {message && <p className="inline-status" role="status">{message}</p>}
        <ErrorNotice message={problem} />
      </section>
    </div>
  );
}
