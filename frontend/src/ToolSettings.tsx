import type { ToolPermission } from '@dayscom/contracts';
import { useEffect, useState } from 'react';

export function ToolSettings() {
  const [permissions, setPermissions] = useState<ToolPermission[]>([]);
  const [root, setRoot] = useState('');
  const [ocrBase, setOcrBase] = useState('https://mineru.net/api/v4');
  const [ocrToken, setOcrToken] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    void Promise.all([window.daysCom.listToolPermissions(), window.daysCom.getWorkspaceConfig(), window.daysCom.getOcrConfig()])
      .then(([items, config, ocr]) => { setPermissions(items); setRoot(config.root); setOcrBase(ocr.baseUrl); })
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  const toggle = async (key: string, enabled: boolean) => {
    setError('');
    try {
      setPermissions(await window.daysCom.setToolPermission(key, enabled));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const saveRoot = async () => {
    setError('');
    setMessage('');
    try {
      const config = await window.daysCom.setWorkspaceRoot(root);
      setRoot(config.root);
      setMessage('工作目录已保存，Agent 的文件与命令工具将限制在此目录内。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const saveOcr = async () => {
    try {
      await window.daysCom.saveOcrConfig(ocrBase, ocrToken || undefined);
      setOcrToken('');
      setMessage('MinerU 配置已保存。');
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };

  return <div className="tool-settings">
    <label>Agent 工作目录<div className="inline-input"><input value={root} onChange={(event) => setRoot(event.target.value)} /><button className="secondary-button" onClick={saveRoot}>保存</button></div></label>
    <label>MinerU Base URL<input value={ocrBase} onChange={(event) => setOcrBase(event.target.value)} /></label>
    <label>MinerU Token<div className="inline-input"><input type="password" value={ocrToken} onChange={(event) => setOcrToken(event.target.value)} placeholder="留空保留已保存 Token" /><button className="secondary-button" onClick={saveOcr}>保存 OCR</button></div></label>
    <div className="permission-list">
      {permissions.map((permission) => <label className="permission-row" key={permission.key}>
        <input type="checkbox" checked={permission.enabled} onChange={(event) => toggle(permission.key, event.target.checked)} />
        <span><strong>{permission.label}</strong><small>{permission.description}</small></span>
        <em className={`risk-${permission.risk}`}>{permission.risk === 'high' ? '高风险' : permission.risk === 'medium' ? '需控制' : '只读/低险'}</em>
      </label>)}
    </div>
    {message && <p className="form-notice">{message}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
