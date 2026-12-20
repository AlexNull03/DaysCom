import type { BrowserState } from '@dayscom/contracts';
import { useEffect, useRef, useState } from 'react';

const empty: BrowserState = { activeId: '', aiState: 'off', tabs: [], history: [], bookmarks: [], downloads: [] };

export function BrowserPage() {
  const [state, setState] = useState(empty);
  const [address, setAddress] = useState('about:blank');
  const [panel, setPanel] = useState<'history' | 'bookmarks' | 'downloads' | ''>('');
  const [error, setError] = useState('');
  const container = useRef<HTMLDivElement>(null);
  const action = async (name: string, payload: Record<string, unknown> = {}) => {
    try {
      const result = await window.daysCom.browserAction(name, payload);
      if (result?.tabs) setState(result);
      return result;
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };

  useEffect(() => window.daysCom.subscribeBrowser(setState), []);
  useEffect(() => {
    void action('visible', { visible: true }).then(() => action('state')).then((state) => {
      if (state?.tabs?.length) return;
      return action('new', { url: 'about:blank' });
    });
    const element = container.current;
    if (!element) return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      void window.daysCom.browserAction('bounds', { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => { observer.disconnect(); void window.daysCom.browserAction('visible', { visible: false }); };
  }, []);

  const active = state.tabs.find((tab) => tab.id === state.activeId);
  useEffect(() => { if (active) setAddress(active.url); }, [active?.url]);
  const navigate = () => action('navigate', { url: address });

  return <section className="feature-page browser-page">
    <header className="browser-tabs"><div className="browser-tab-list">{state.tabs.map((tab) => <div className={`browser-tab ${tab.id === state.activeId ? 'active' : ''}`} key={tab.id}><button onClick={() => action('select', { tabId: tab.id })}>{tab.loading ? '◌' : '●'} {tab.title}</button><button onClick={() => action('close', { tabId: tab.id })}>×</button></div>)}<button className="icon-button" onClick={() => action('new', { url: 'about:blank' })}>＋</button></div></header>
    <div className="browser-navigation"><button onClick={() => action('back')}>‹</button><button onClick={() => action('forward')}>›</button><button onClick={() => action('reload')}>↻</button><input aria-label="地址和搜索" value={address} onChange={(event) => setAddress(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void navigate(); }} /><button className="primary-button" onClick={navigate}>访问</button><button onClick={() => action('bookmark')}>☆</button><button onClick={() => setPanel(panel === 'history' ? '' : 'history')}>历史</button><button onClick={() => setPanel(panel === 'bookmarks' ? '' : 'bookmarks')}>书签</button><button onClick={() => setPanel(panel === 'downloads' ? '' : 'downloads')}>下载</button></div>
    {error && <div className="error-banner">{error}</div>}
    <div className="browser-body"><div className={`browser-viewport ${state.aiState !== 'off' ? 'ai-active' : ''}`} ref={container}>
      {!state.tabs.length && <div className="empty-state">正在打开 Chromium…</div>}
      {state.aiState !== 'off' && <div className="browser-ai-controls"><span>AI {state.aiState === 'paused' ? '已暂停' : '正在使用浏览器'}</span><button onClick={() => action('ai', { state: 'off' })}>终止 AI 使用</button><button onClick={() => action('ai', { state: 'paused' })}>暂停 AI 使用</button><button onClick={() => { if (window.confirm('与 AI 一起使用可能相互干扰，AI 可能无法及时察觉更改')) void action('ai', { state: 'collaborative' }); }}>与 AI 一起使用</button></div>}
    </div>{panel && <aside className="browser-data-panel"><header><h3>{{ history: '浏览历史', bookmarks: '书签', downloads: '下载' }[panel]}</h3><button onClick={() => setPanel('')}>×</button></header>{panel === 'history' && <><button onClick={() => action('clear-history')}>清空历史</button>{state.history.map((item, index) => <button key={`${item.url}-${index}`} onClick={() => action('navigate', { url: item.url })}>{item.title}<small>{item.url}</small></button>)}</>}{panel === 'bookmarks' && <>{state.bookmarks.map((item) => <div key={item.id}><button onClick={() => action('navigate', { url: item.url })}>{item.title}</button><button onClick={() => action('remove-bookmark', { id: item.id })}>删除</button></div>)}</>}{panel === 'downloads' && <>{state.downloads.map((item) => <button key={item.path} onClick={() => action('open-download', { path: item.path })}>{item.path}<small>{item.state}</small></button>)}</>}</aside>}</div>
  </section>;
}
