import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUp, Ellipsis, Minus, PanelLeft, PanelRight, RefreshCw, Search, Square, SquarePen, X, Copy } from 'lucide-react';
import { IconButton, Modal, Popup } from './controls';
import { areas } from './panels';

export function useHistory(area, current, state, jump) {
  const location = area === 'chat' && current ? `chat/${current}` : area;
  const [history, setHistory] = useState({ stack: [location], index: 0 });
  const owner = useRef(state.profile);
  const navigating = useRef(false);
  useLayoutEffect(() => {
    if (owner.current !== state.profile) {
      owner.current = state.profile;
      setHistory({ stack: [location], index: 0 });
      return;
    }
    if (navigating.current) return;
    setHistory(old => {
      if (old.stack[old.index] === location) return old;
      const stack = [...old.stack.slice(0, old.index + 1), location].slice(-100);
      return { stack, index: stack.length - 1 };
    });
  }, [location, state.profile]);
  const find = direction => {
    for (let i = history.index + direction; i >= 0 && i < history.stack.length; i += direction) {
      const entry = history.stack[i];
      if (entry !== location && (!entry.includes('/') || state.conversations.some(c => `chat/${c.id}` === entry))) return i;
    }
    return -1;
  };
  const go = async direction => {
    const index = find(direction);
    if (index < 0 || navigating.current) return;
    navigating.current = true;
    try {
      await jump(history.stack[index]);
      setHistory({ stack: history.stack, index });
    } finally { navigating.current = false; }
  };
  return { back: find(-1) >= 0, next: find(1) >= 0, go, parent: location.includes('/') ? 'chat' : 'home' };
}

export function Palette({ items, close, execute }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef(null);
  const results = items.filter(item => `${item.group} ${item.label}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 60);
  useEffect(() => { input.current.focus(); }, []);
  useEffect(() => { document.getElementById(`option-${index}`)?.scrollIntoView({ block: 'nearest' }); }, [index]);
  return <Modal title="搜索页面与操作" onClose={close}>
    <input ref={input} className="command-query" aria-label="搜索关键词" placeholder="输入页面、操作或会话名称" value={query}
      onChange={e => { setQuery(e.target.value); setIndex(0); }} onKeyDown={e => {
        if (e.nativeEvent.isComposing || !results.length) return;
        if (e.key === 'Enter') { e.preventDefault(); execute(results[index]); }
        if (['ArrowUp','ArrowDown'].includes(e.key)) {
          e.preventDefault(); setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
        }
      }} />
    <div className="command-results">{results.map((item, i) => <button id={`option-${i}`} className={`list-choice ${i === index ? 'active' : ''}`}
      key={item.key} onClick={() => execute(item)}><span className="ellipsis">{item.label}</span><small>{item.group}</small></button>)}
      {!results.length && <p className="muted">没有匹配项，试试“设置”或“新建”。</p>}</div>
  </Modal>;
}

export function TitleBar({ left, toggleLeft, right, toggleRight, area, title, history, navigate, up, refresh, onError, search, create, compact, disabled, operations }) {
  const [maximized, setMaximized] = useState(false);
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [menu, setMenu] = useState(null);
  useEffect(() => {
    window.desktop.windowAction('state').then(setMaximized);
    return window.desktop.subscribe(e => { if (e.event === 'window') setMaximized(e.maximized); });
  }, []);
  async function reload() {
    if (working) return;
    setWorking(true);
    try { await refresh(); setFeedback('已刷新'); }
    catch (error) { onError(error); }
    finally { setWorking(false); }
  }
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 1300);
    return () => clearTimeout(timer);
  }, [feedback]);
  useEffect(() => {
    function key(e) {
      if (e.isComposing || document.querySelector('dialog[open]') || disabled) return;
      const actions = { ArrowLeft: () => navigate(-1), ArrowRight: () => navigate(1), ArrowUp: up };
      const action = e.altKey ? actions[e.key] : e.key === 'F5' ? reload : e.ctrlKey && e.key.toLowerCase() === 'k' ? search : null;
      if (action) { e.preventDefault(); action(); }
    }
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  });
  return <header className="window-title">
    <div className="title-nav">
      <IconButton icon={PanelLeft} label={compact ? '打开会话抽屉' : left ? '收起左侧栏' : '展开左侧栏'} aria-expanded={left} onClick={toggleLeft} />
      <IconButton icon={ArrowLeft} label="后退" title="后退 (Alt+←)" disabled={!history.back || disabled} onClick={() => navigate(-1)} />
      <IconButton icon={ArrowRight} label="前进" title="前进 (Alt+→)" disabled={!history.next || disabled} onClick={() => navigate(1)} />
      <IconButton icon={ArrowUp} label="上一级" title="上一级 (Alt+↑)" disabled={area === 'home' || disabled} onClick={up} />
      <IconButton icon={RefreshCw} className={working ? 'spinning' : ''} label="刷新" title="刷新当前页面 (F5)" onClick={reload} disabled={working || disabled} />
    </div>
    <div className="title-crumb ellipsis" title={title}><span>工作台</span>{area !== 'home' && <> / <strong>{title}</strong></>}</div>
    <button type="button" className="title-search" aria-label="搜索页面与操作" onClick={search} disabled={disabled}>
      <Search size={16} /><span>搜索页面与操作</span><kbd>Ctrl K</kbd>
    </button>
    <div className="title-space" />
    <div className="title-actions">
      <IconButton icon={SquarePen} label="创建新会话" onClick={create} disabled={disabled} />
      <IconButton icon={PanelRight} label={right ? '收起会话设置' : '会话设置'} aria-expanded={right} onClick={toggleRight} />
      {operations.length > 0 && <Popup name="operations" open={menu} setOpen={setMenu} className="title-operations"
        label={<><Ellipsis size={16} /><span className="sr-only">操作</span></>}>
        {operations.map(([label, run]) => <button key={label} type="button" onClick={() => { setMenu(null); run(); }}>{label}</button>)}
      </Popup>}
    </div>
    <div className="caption-buttons">
      <IconButton icon={Minus} label="最小化窗口" onClick={() => window.desktop.windowAction('minimize')} />
      <IconButton icon={maximized ? Copy : Square} label={maximized ? '还原窗口' : '最大化窗口'} onClick={() => window.desktop.windowAction('maximize')} />
      <IconButton icon={X} label="关闭窗口" onClick={() => window.desktop.windowAction('close')} />
    </div>
    {feedback && <span className="refreshed" role="status">{feedback}</span>}
  </header>;
}

export function Home({ open, user, users, settings }) {
  return <div className="dashboard"><h1>{user ? `${user.name}的工作台` : '工作台'}</h1>
    <div>{areas.map(([key, name, Icon]) => <button key={key} onClick={() => open(key)}><Icon size={22} />{name}</button>)}</div>
    <button className="button" onClick={user ? settings : users}>{user ? '模型与服务' : '选择本机用户'}</button>
  </div>;
}
