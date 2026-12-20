import type { ProviderConfig, ProviderTemplate } from '@dayscom/contracts';
import { useState } from 'react';
import { ToolSettings } from './ToolSettings';

interface Props {
  providers: ProviderConfig[];
  templates: ProviderTemplate[];
  onClose: () => void;
  onSaved: (providers: ProviderConfig[], closeAfter: boolean) => void;
}

export function SettingsDialog({ providers, templates, onClose, onSaved }: Props) {
  const first = providers.find((provider) => provider.isActive) || providers[0];
  const [editingId, setEditingId] = useState(first?.id || 'new');
  const [name, setName] = useState(first?.name || 'OpenAI');
  const [baseUrl, setBaseUrl] = useState(first?.baseUrl || 'https://api.openai.com/v1');
  const [protocol, setProtocol] = useState<'openai-chat' | 'openai-responses'>(first?.protocol || 'openai-chat');
  const [modelId, setModelId] = useState(first?.selectedModelId || '');
  const [apiKey, setApiKey] = useState('');
  const [reasoning, setReasoning] = useState('default,low,medium,high');
  const [selectedReasoning, setSelectedReasoning] = useState(first?.selectedReasoning || 'default');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadProvider = (id: string) => {
    setEditingId(id);
    setError('');
    if (id === 'new') {
      setName('OpenAI');
      setBaseUrl('https://api.openai.com/v1');
      setProtocol('openai-chat');
      setModelId('');
      setApiKey('');
      return;
    }
    const provider = providers.find((item) => item.id === id);
    if (!provider) return;
    setName(provider.name);
    setBaseUrl(provider.baseUrl);
    setProtocol(provider.protocol);
    setModelId(provider.selectedModelId || provider.models[0]?.externalModelId || '');
    const model = provider.models.find((item) => item.externalModelId === provider.selectedModelId);
    setReasoning((model?.reasoningOptions || ['default']).join(','));
    setSelectedReasoning(provider.selectedReasoning);
    setApiKey('');
  };

  const persist = async (closeAfter: boolean) => {
    const updated = await window.daysCom.saveProvider({
      id: editingId === 'new' ? undefined : editingId,
      name, baseUrl, protocol, modelId, apiKey,
      reasoningOptions: reasoning.split(/[,，]/).map((item) => item.trim()).filter(Boolean),
      selectedReasoning,
      isActive: true,
    });
    const active = updated.find((provider) => provider.isActive);
    if (active) setEditingId(active.id);
    onSaved(updated, closeAfter);
    return active?.id;
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await persist(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const discover = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const providerId = await persist(false);
      if (!providerId) throw new Error('供应商保存后未取得 ID');
      const updated = await window.daysCom.discoverModels(providerId);
      onSaved(updated, false);
      const count = updated.find((provider) => provider.id === providerId)?.models.length || 0;
      setNotice(`已获取模型列表，当前保存 ${count} 个模型。可在模型 ID 输入框的下拉候选中选择。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="settings-dialog" role="dialog" aria-modal="true" aria-label="模型供应商设置">
      <header><div><span className="eyebrow">SETTINGS</span><h2>模型与供应商</h2></div><button className="icon-button" onClick={onClose} aria-label="关闭设置">×</button></header>
      <label>编辑配置
        <select value={editingId} onChange={(event) => loadProvider(event.target.value)}>
          <option value="new">新增供应商</option>
          {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
        </select>
      </label>
      {editingId === 'new' && <label>内置模板
        <select defaultValue="openai" onChange={(event) => {
          const template = templates.find((item) => item.id === event.target.value);
          if (template) {
            setName(template.name);
            setBaseUrl(template.baseUrl);
            setProtocol(template.protocol);
          }
        }}>
          {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
        </select>
      </label>}
      <div className="form-grid">
        <label>显示名称<input value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label>接口协议<select value={protocol} onChange={(event) => setProtocol(event.target.value as typeof protocol)}><option value="openai-chat">OpenAI Chat Completions</option><option value="openai-responses">OpenAI Responses</option></select></label>
      </div>
      <label>Base URL<input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com/v1" /></label>
      <label>API Key<input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={first?.apiKeySet && editingId !== 'new' ? '留空以保留已保存密钥' : '输入密钥，保存到操作系统凭据库'} autoComplete="off" /></label>
      <label>模型 ID<input list="discovered-models" value={modelId} onChange={(event) => setModelId(event.target.value)} placeholder="手工填写，或从 API 获取后选择" /><datalist id="discovered-models">{providers.find((provider) => provider.id === editingId)?.models.map((model) => <option key={model.id} value={model.externalModelId} />)}</datalist></label>
      <button className="secondary-button full-width" disabled={busy || !name || !baseUrl || !modelId} onClick={discover}>{busy ? '处理中…' : '保存配置并从 API 获取模型'}</button>
      <div className="form-grid">
        <label>思考强度候选<input value={reasoning} onChange={(event) => setReasoning(event.target.value)} /></label>
        <label>默认思考强度<select value={selectedReasoning} onChange={(event) => setSelectedReasoning(event.target.value)}>{reasoning.split(/[,，]/).filter(Boolean).map((item) => <option key={item}>{item}</option>)}</select></label>
      </div>
      <p className="settings-note">能力标记需要按具体模型验证。CAI API 等实验模板不会自动获得搜索、文件或视频能力。</p>
      <details className="advanced-settings"><summary>工具权限与工作区</summary><ToolSettings /></details>
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <div className="form-notice" role="status">{notice}</div>}
      <footer><button className="secondary-button" onClick={onClose}>取消</button><button className="primary-button" disabled={busy || !name || !baseUrl || !modelId} onClick={save}>{busy ? '保存中…' : '保存并启用'}</button></footer>
    </section>
  </div>;
}
