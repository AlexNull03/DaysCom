import type { ToolPermission } from '@dayscom/contracts';
import { useEffect, useState } from 'react';

export function FeatureAiControls({ feature }: { feature: 'reader' | 'schedule' | 'diary' }) {
  const [permissions, setPermissions] = useState<ToolPermission[]>([]);
  const prefix = feature;
  useEffect(() => { void window.daysCom.listToolPermissions().then(setPermissions); }, []);
  const toggle = async (key: string, enabled: boolean) => setPermissions(await window.daysCom.setToolPermission(key, enabled));
  return <>
    {(feature === 'reader' ? ['read'] as const : ['read', 'write'] as const).map((operation) => {
      const key = `${prefix}.${operation}`;
      const permission = permissions.find((item) => item.key === key);
      const featureName = feature === 'reader' ? '伴读' : feature === 'schedule' ? '日程' : '日记';
      const title = feature === 'reader' ? 'AI 伴读' : `AI ${operation === 'read' ? '读取' : '写入'}${featureName}`;
      return <section className="ai-card" key={key}><div className="switch-row"><span><strong>{title}</strong><small>{permission?.description}</small></span><label className="switch"><input aria-label={permission?.label || key} type="checkbox" checked={permission?.enabled || false} onChange={(event) => toggle(key, event.target.checked)} /><span /></label></div></section>;
    })}
    <section className="ai-card"><div className="switch-row"><span><strong>主动行为</strong><small>频率、随机阅读和主动写作将在 M6 开放</small></span><span className="status-pill muted">关闭</span></div></section>
  </>;
}
