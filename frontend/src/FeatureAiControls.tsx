import type { ToolPermission } from '@dayscom/contracts';
import { useEffect, useState } from 'react';

export function FeatureAiControls({ feature }: { feature: 'schedule' | 'diary' }) {
  const [permissions, setPermissions] = useState<ToolPermission[]>([]);
  const prefix = feature === 'schedule' ? 'schedule' : 'diary';
  useEffect(() => { void window.daysCom.listToolPermissions().then(setPermissions); }, []);
  const toggle = async (key: string, enabled: boolean) => setPermissions(await window.daysCom.setToolPermission(key, enabled));
  return <>
    {(['read', 'write'] as const).map((operation) => {
      const key = `${prefix}.${operation}`;
      const permission = permissions.find((item) => item.key === key);
      return <section className="ai-card" key={key}><div className="switch-row"><span><strong>AI {operation === 'read' ? '读取' : '写入'}{feature === 'schedule' ? '日程' : '日记'}</strong><small>{permission?.description}</small></span><label className="switch"><input aria-label={permission?.label || key} type="checkbox" checked={permission?.enabled || false} onChange={(event) => toggle(key, event.target.checked)} /><span /></label></div></section>;
    })}
    <section className="ai-card"><div className="switch-row"><span><strong>主动行为</strong><small>频率、随机阅读和主动写作将在 M6 开放</small></span><span className="status-pill muted">关闭</span></div></section>
  </>;
}
