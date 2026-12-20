import { useEffect, useState } from 'react';

export function BrowserAiControls() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => { void window.daysCom.listToolPermissions().then((items) => setEnabled(items.find((item) => item.key === 'browser.use')?.enabled || false)); }, []);
  const toggle = async (value: boolean) => {
    await window.daysCom.setToolPermission('browser.use', value);
    await window.daysCom.browserAction('ai', { state: value ? 'active' : 'off' });
    setEnabled(value);
  };
  return <>
    <section className="ai-card"><div className="switch-row"><span><strong>AI 阅读网页</strong><small>读取正文、链接和页面截图</small></span><label className="switch"><input aria-label="AI 阅读网页" type="checkbox" checked={enabled} onChange={(event) => toggle(event.target.checked)} /><span /></label></div></section>
    <section className="ai-card"><div className="switch-row"><span><strong>Browser Use</strong><small>导航、点击、输入、滚动和截图</small></span><label className="switch"><input aria-label="Browser Use" type="checkbox" checked={enabled} onChange={(event) => toggle(event.target.checked)} /><span /></label></div></section>
    <section className="ai-card"><div className="switch-row"><span><strong>主动行为</strong><small>Browser Use 只执行明确任务，不按频率自动操作</small></span><span className="status-pill muted">受控</span></div></section>
  </>;
}
