import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Bookmark, Download, Globe2, History, Plus, RefreshCw, Search, Settings2, Star, Trash2, Undo2, X } from 'lucide-react';
import { unwrap } from './api';
import { ErrorNotice, IconButton } from './controls';

const titles = { bookmark: '书签', history: '历史记录', downloads: '下载', settings: '浏览器设置' };
export default function BrowserPane({ epoch, shown, overlay, openSearch, onChange }) {
  const [state, setState] = useState({ tabs: [], settings: {}, downloads: [] });
  const [input, setInput] = useState('');
  const [problem, setProblem] = useState('');
  const [panel, setPanel] = useState('');
  const [query, setQuery] = useState('');
  const [list, setList] = useState([]);
  const [prefs, setPrefs] = useState({});
  const [clear, setClear] = useState({});
  const [notice, setNotice] = useState('');
  const site = useRef(null), address = useRef(null), addressEdited=useRef(false);
  const tab = state.tabs.find(t => t.id === state.current);
  const hidden = !shown || overlay || !!panel;
  async function call(method, args = {}) {
    const result = await window.desktop.browser(method, args, epoch);
    return unwrap(result);
  }
  function accept(data) {
    if (data) setState(previous=>(data.revision ?? 0)>=(previous.revision ?? 0) ? data : previous);
  }
  async function action(method, args) {
    setProblem(''); setNotice('');
    if (['go','new','select','restore'].includes(method)) addressEdited.current=false;
    try {
      const data = await call(method, args);
      accept(data);
      if (['go','new','select','restore'].includes(method)) setPanel('');
      if (method === 'new') requestAnimationFrame(() => address.current?.focus());
      if (method === 'settings') setNotice('浏览器设置已保存。');
      if (method === 'star') setNotice('已加入书签。');
      if (method === 'clear' && data) setNotice('已清理所选数据。');
      if (['remove','rename'].includes(method)) setList(await call('list', { kind: panel, query }));
    } catch (e) { setProblem(e.message); }
  }
  useEffect(() => { action('state'); }, []);
  useEffect(() => { onChange(state); }, [state]);
  async function share() {
    if (await window.desktop.confirm('与 AI 一起使用', '与AI一起使用可能相互干扰，AI可能无法及时察觉更改', '请避免同时操作同一个控件。')) {
      action('control', { command: 'shared' });
    }
  }
  useEffect(() => {
    const refresh = event => { if (event.detail === 'browser') action('refresh'); };
    window.addEventListener('dayscom-refresh', refresh);
    const handle = e => {
      if (e.epoch !== epoch && e.event !== 'browser.shortcut') return;
      if (e.event === 'browser') accept(e.data);
      if (e.event === 'browser.shortcut' && shown && !overlay) {
        if (e.key === 'l') address.current?.select();
        if (e.key === 'k') openSearch();
        if (e.key === 't') action('new');
        if (e.key === 'w' && tab) action('close', { id: tab.id });
      }
    };
    const stop = window.desktop.subscribe(handle);
    return () => { stop(); window.removeEventListener('dayscom-refresh', refresh); };
  }, [epoch, tab?.id, shown, overlay]);
  useLayoutEffect(() => { if (!addressEdited.current) setInput(tab?.url || ''); }, [tab?.id, tab?.url]);
  useEffect(() => {
    if (!['history','bookmark'].includes(panel)) return;
    let stale = false;
    call('list', { kind: panel, query }).then(rows => { if (!stale) setList(rows); }).catch(e => setProblem(e.message));
    return () => { stale = true; };
  }, [panel, query]);
  useLayoutEffect(() => {
    const send = () => {
      const bounds = hidden ? null : site.current?.getBoundingClientRect().toJSON();
      call('bounds', { bounds }).catch(e => setProblem(e.message));
    };
    const observer = new ResizeObserver(send);
    observer.observe(site.current);
    window.addEventListener('resize', send);
    send();
    return () => { observer.disconnect(); window.removeEventListener('resize', send); };
  }, [hidden, problem, notice]);
  useEffect(() => () => { call('bounds', { bounds: null }).catch(() => {}); }, []);
  function toggle(name) {
    setPanel(panel === name ? '' : name); setQuery(''); setNotice(''); setProblem(''); setList([]);
    if (name === 'settings') setPrefs(state.settings);
  }
  return <section className={`browser-pane${state.aiActive ? ' browser-ai-active' : ''}`} hidden={!shown} aria-label="浏览器工作区">
    <div className="web-tabs">{state.tabs.map(t => <div className={t.id === tab?.id ? 'web-tab selected' : 'web-tab'} key={t.id}>
      <button className="ellipsis" title={t.title} onClick={() => action('select', { id:t.id })}>{t.title}</button>
      <IconButton label="关闭标签" icon={X} onClick={() => action('close',{id:t.id})} />
    </div>)}<IconButton label="新建标签页" icon={Plus} onClick={() => action('new')}/>
      <IconButton label="恢复关闭的标签页" icon={Undo2} disabled={!state.canRestore} onClick={() => action('restore')}/></div>
    <div className="web-tools">
      <IconButton label="网页后退" icon={ArrowLeft} disabled={!tab?.back} onClick={() => action('back')} />
      <IconButton label="网页前进" icon={ArrowRight} disabled={!tab?.forward} onClick={() => action('forward')} />
      <IconButton label={tab?.loading ? '停止加载' : '刷新网页'} icon={tab?.loading ? X : RefreshCw} disabled={!tab?.url} onClick={() => action(tab.loading ? 'stop':'refresh')} />
      <form onSubmit={e => { e.preventDefault(); action('go',{text:address.current?.value || input}); }}>
        <input ref={address} aria-label="网址或搜索词" placeholder="搜索或输入网址" value={input} onChange={e => {addressEdited.current=true;setInput(e.target.value);}} onFocus={e => e.target.select()} />
        <button className="icon-button" aria-label="访问网页"><Search size={16}/></button>
      </form>
      <IconButton label="加入书签" icon={Star} disabled={!tab?.url} onClick={() => action('star')} />
      <button className="web-library-button" aria-pressed={panel === 'bookmark'} onClick={() => toggle('bookmark')}><Bookmark size={15}/>书签</button>
      <button className="web-library-button" aria-pressed={panel === 'history'} onClick={() => toggle('history')}><History size={15}/>历史记录</button>
      {Object.entries({ downloads: Download, settings: Settings2 }).map(([name,icon]) =>
        <IconButton key={name} icon={icon} label={titles[name]} aria-pressed={panel === name} onClick={() => toggle(name)} />)}
    </div>
    <ErrorNotice message={problem} onClose={() => setProblem('')}/>
    {notice && <p className="text-ok" role="status">{notice}</p>}
    {state.aiActive && <div className="web-control-layer"><div className="web-control" role="status">
      <strong>{state.control === 'paused' ? 'Agent 已暂停' : state.control === 'shared' ? '共同使用中' : 'Agent 正在使用浏览器'}</strong>
      <button className="button button--small danger-text" onClick={() => action('control',{command:'stop'})}>终止 AI 使用</button>
      <button className="button button--small" onClick={() => action('control',{command:state.control === 'paused'?'resume':'pause'})}>{state.control === 'paused'?'继续 AI 使用':'暂停 AI 使用'}</button>
      <button className="button button--small" disabled={state.control !== 'running'} onClick={share}>与 AI 一起使用</button>
    </div></div>}
    <div className={`web-surface ${state.aiActive ? 'web-active':''}`} ref={site}>
      {!panel && (!tab?.url || tab.error) && <div className="video-empty"><Globe2 size={36}/><h1>{tab?.error || (tab ? '新标签页' : '标签页已全部关闭')}</h1>
        <button className="button" onClick={() => address.current.focus()}>输入网址或搜索词</button></div>}
      {panel && <section className="web-library"><div className="section-divider"><h2>{titles[panel]}</h2><IconButton icon={X} label="返回网页" onClick={() => toggle(panel)} /></div>
        {['history','bookmark'].includes(panel) && <><input placeholder="按标题或网址查找" aria-label="查找网页记录" value={query} onChange={e => setQuery(e.target.value)} />
          {list.map(row => <div className="web-record" key={row.id}>
            <button className="list-choice" onClick={() => action('go',{text:row.url})}><span>{row.title || row.url}<small>{row.url} · {new Date(row.created).toLocaleString()}</small></span></button>
            {panel === 'bookmark' && <form onSubmit={e => {e.preventDefault(); action('rename',{id:row.id,title:e.target.elements.title.value});}}>
              <input name="title" aria-label="书签名称" defaultValue={row.title} /><button className="button button--small">改名</button></form>}
            <IconButton icon={Trash2} label="移除记录" onClick={() => action('remove',{id:row.id})}/></div>)}
          {!list.length && <p className="muted">暂无匹配记录</p>}</>}
        {panel === 'downloads' && <>{state.downloads.map(d => <div className="web-record" key={d.id}><span>{d.name}<small>{d.url} · {d.bytes} / {d.total || '未知'} 字节</small></span>
          <button className="button" onClick={() => action('download',{id:d.id,action:d.state === 'progressing' ? 'cancel' : d.state === 'completed' ? 'show':'retry'})}>{d.state === 'progressing' ? '取消下载':d.state === 'completed' ? '打开位置':'重试下载'}</button></div>)}
          {!state.downloads.length && <p className="muted">本次启动还没有下载。</p>}</>}
        {panel === 'settings' && <><label>默认搜索引擎<select value={prefs.engine} onChange={e => setPrefs({...prefs,engine:e.target.value})}>
          {['Bing','Google','百度','custom'].map(value => <option key={value} value={value}>{value === 'custom'?'自定义':value}</option>)}
        </select></label>
        {prefs.engine === 'custom' && <label>搜索模板（用 {'{q}'} 表示搜索词）<input value={prefs.custom} onChange={e => setPrefs({...prefs,custom:e.target.value})}/></label>}
        <label>启动页<input placeholder="留空时打开新标签页" value={prefs.home} onChange={e => setPrefs({...prefs,home:e.target.value})}/></label>
        <label>网页缩放<select value={prefs.zoom} onChange={e => setPrefs({...prefs,zoom:e.target.value})}>{[75,90,100,110,125,150,175,200].map(n => <option key={n} value={n}>{n}%</option>)}</select></label>
        <button className="button" onClick={() => action('settings',prefs)}>保存浏览器设置</button>
        <h3>清理浏览数据</h3>{Object.entries({ history:'全部浏览历史', cache:'缓存', sites:'Cookie 和站点存储（将退出登录）' }).map(([key,label]) =>
          <label className="check-label" key={key}><input type="checkbox" checked={!!clear[key]} onChange={e => setClear({...clear,[key]:e.target.checked})}/>{label}</label>)}
        <button className="button" onClick={() => action('clear',clear)}>清理所选数据</button></>}
      </section>}
    </div>
  </section>;
}
