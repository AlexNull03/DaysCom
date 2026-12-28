import { Automation } from './automation';
import React, { useState } from 'react';
import {
  Archive, ArrowLeft, BookOpen, CalendarDays, ChevronDown, ChevronsUpDown, CircleUserRound, ClipboardList,
  Compass, Ellipsis, Film, FolderOpen, Folder, MessageSquare, NotebookPen, PanelLeftClose, Plus, Search,
  Settings2, ShieldCheck, Sparkles, Trash2, Pencil, X, FileText, Download, ArchiveRestore, Box,
} from 'lucide-react';
import { ErrorNotice, IconButton, Modal, Popup } from './controls';
import { shortDate, unwrap } from './api';

export const areas = [
  ['chat', '聊天', MessageSquare], ['reader', '阅读', BookOpen], ['video', '视频', Film],
  ['browser', '浏览器', Compass], ['calendar', '日程', CalendarDays], ['diary', '日记', NotebookPen],
];

export function Brand() {
  return <div className="brand"><span className="brand-icon"><Sparkles size={18} strokeWidth={2} /></span>
    <span>DaysCom</span></div>;
}

export function Sidebar({ state, area, setArea, current, create, choose, menuAction, user, openSettings,
  openUsers, show, close, folded, setFolded, videoBinding, webBinding, readingBinding }) {
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [menu, setMenu] = useState(null);
  const rows = state.conversations.filter(row => Boolean(row.archived) === archived &&
    row.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <aside className={`sidebar ${show ? 'sidebar--open' : ''}`} aria-label="会话与功能">
    <div className="sidebar-brand"><Brand /><IconButton icon={PanelLeftClose} label="关闭侧栏" onClick={close} /></div>
    <nav className="nav-items" aria-label="功能">
      {areas.map(([id, label, Icon]) => <button key={id} type="button" title={label}
        className={area === id ? 'nav-item nav-item--active' : 'nav-item'} aria-current={area === id ? 'page' : undefined}
        onClick={() => { setArea(id); }}><Icon size={17} strokeWidth={1.65} /><span>{label}</span>
      </button>)}
    </nav>
    <div className="sessions">
      <div className="sessions-title">
        <button type="button" className="fold-button" onClick={() => setFolded(!folded)} aria-expanded={!folded}>
          <ChevronDown size={15} className={folded ? 'arrow-folded' : ''} />会话
        </button>
        <IconButton label="新建会话" icon={Plus} onClick={create} disabled={!user} />
      </div>
      {!folded && <>
        <label className="session-search"><Search size={15} /><input value={query} onChange={e => setQuery(e.target.value)}
          aria-label="查找会话" placeholder="查找会话" /></label>
        <div className="session-list">
          {rows.map(row => <div key={row.id} className={current === row.id ? 'session-row active' : 'session-row'}>
            <button className="session-choice" aria-current={current === row.id ? 'page' : undefined}
              title={row.title} onClick={() => choose(row.id)}><MessageSquare size={14} /><span>{row.title}</span></button>
            {row.id === readingBinding && <small className="binding-label">阅读</small>}
            {row.id === webBinding && <small className="binding-label">浏览器</small>}
            {row.id === videoBinding && <small className="binding-label" title="此会话关联了当前视频">视频</small>}
            <Popup name={row.id} className="session-popup" label={<><Ellipsis size={16} /><span className="sr-only">会话菜单 {row.title}</span></>}
              open={menu} setOpen={setMenu}>
              <button type="button" onClick={() => { setMenu(null); menuAction('rename', row); }}><Pencil size={14} />重命名</button>
              <button type="button" onClick={() => { setMenu(null); menuAction('archive', row); }}>
                {archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}{archived ? '恢复会话' : '归档'}
              </button>
              <button type="button" onClick={() => { setMenu(null); menuAction('export', row); }}><Download size={14} />导出</button>
              <button className="danger-text" type="button" onClick={() => { setMenu(null); menuAction('delete', row); }}>
                <Trash2 size={14} />删除
              </button>
            </Popup>
          </div>)}
          {!rows.length && <p className="session-empty">{query ? '没有匹配的会话' : archived ? '尚无归档会话' : '尚无会话'}</p>}
        </div>
        <button className="archive-link" type="button" aria-pressed={archived} onClick={() => setArchived(!archived)}>
          {archived ? <ArrowLeft size={15} /> : <Archive size={15} />}{archived ? '返回会话' : '归档会话'}
        </button>
      </>}
    </div>
    <div className="sidebar-footer">
      <button className="account" type="button" onClick={openUsers}>
        <span className="avatar">{user?.name.slice(0, 1) ?? <CircleUserRound size={18} />}</span>
        <span className="account-text"><strong>{user?.name ?? '本机用户'}</strong><small>{user ? '切换用户' : '创建或选择用户'}</small></span>
        <ChevronsUpDown size={15} />
      </button>
      <IconButton icon={Settings2} label="设置" className="settings-button" onClick={openSettings} />
    </div>
  </aside>;
}

export function ProfileSettings({ profiles, current, switchUser, createUser, renameUser, deleteUser }) {
  const [name, setName] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  async function run(action) {
    setBusy(true); setProblem('');
    try { await action(); }
    catch (error) { setProblem(error.message); }
    finally { setBusy(false); }
  }
  return <section aria-label="本机用户管理">
    {profiles.length > 0 && <div className="profile-list">
      {profiles.map(profile => <div className="settings-profile-row" key={profile.id}>
        {editing?.id === profile.id ? <form onSubmit={e => {
          e.preventDefault();
          run(async () => { await renameUser(profile.id, editing.name); setEditing(null); });
        }}>
          <input aria-label="新的用户名称" autoFocus maxLength={40} value={editing.name}
            onChange={event => setEditing({ ...editing, name: event.target.value })} />
          <button className="button" disabled={busy || !editing.name.trim()}>保存名称</button>
          <button type="button" className="quiet-button" onClick={() => setEditing(null)}>取消</button>
        </form> : <>
          <button type="button" className="list-choice" disabled={busy} onClick={() => run(() => switchUser(profile.id))}>
            <span className="avatar">{profile.name.slice(0, 1)}</span><span>{profile.name}</span>
            {current === profile.id && <small className="muted">当前用户</small>}
          </button>
          {current && <><IconButton icon={Pencil} label={`重命名用户 ${profile.name}`} onClick={() => setEditing(profile)} disabled={busy} />
            <IconButton icon={Trash2} label={`删除用户 ${profile.name}`} className="danger-text"
              onClick={() => run(() => deleteUser(profile))} disabled={busy} /></>}
        </>}
      </div>)}
    </div>}
    <form className="profile-form" onSubmit={e => { e.preventDefault(); if (name.trim()) run(() => createUser(name)); }}>
      <label>新用户名称<input value={name} maxLength={40} onChange={e => setName(e.target.value)} disabled={busy} /></label>
      <button className="button button--primary" disabled={!name.trim() || busy}>创建用户</button>
    </form>
    <p className="muted">每位用户有独立的会话、配置与凭据。</p>
    <ErrorNotice message={problem} />
  </section>;
}

export function Profiles({ close, ...props }) {
  return <Modal title="本机用户" onClose={close}><ProfileSettings {...props} /></Modal>;
}

export function Workspace({ state, call, refresh, close }) {
  const [path, setPath] = useState('');
  const [content, setContent] = useState(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(action) {
    setBusy(true); setProblem('');
    try { await action(); }
    catch (error) { setProblem(error.message); }
    finally { setBusy(false); }
  }
  const open = (next, operation) => run(async () => {
    const data = await call('workspace.action', { operation, path: next });
    setPath(next); setContent({ type: operation, data });
  });
  return <Modal title="工作区" onClose={close} wide>
    <div className="workspace-top"><FolderOpen size={19} /><span>{state.workspace || '未选择工作目录'}</span></div>
    <div className="button-line">
      <button className="button" type="button" disabled={busy} onClick={() => run(async () => {
        const value = unwrap(await window.desktop.chooseWorkspace(state.epoch));
        if (value) { setContent(null); setPath(''); await refresh(); }
      })}>选择目录</button>
      <button className="button" type="button" disabled={busy || !state.workspace} onClick={() => open('.', 'list')}>浏览目录</button>
      <button className="button" type="button" disabled={busy || !state.workspace} onClick={() => run(async () => {
        await call('workspace.clear'); await refresh(); setContent(null); setPath('');
      })}>撤销目录授权</button>
    </div>
    {content && <div className="file-view">
      <div className="file-path"><IconButton icon={ArrowLeft} label="返回上一级" onClick={() => {
        const parent = path.replaceAll('\\', '/').split('/').slice(0, -1).join('/');
        open(parent || '.', 'list');
      }} disabled={busy || path === '.'} /><code>{path}</code></div>
      {content.type === 'list' && <>
        {content.data.entries.map(item => {
          const Icon = item.directory ? Folder : FileText;
          return <button className="list-choice" key={item.name} disabled={busy} onClick={() =>
            open(path === '.' ? item.name : `${path}/${item.name}`, item.directory ? 'list' : 'read')}>
            <Icon size={16} /><span>{item.name}</span></button>;
        })}
        {!content.data.entries.length && <p className="muted">此目录没有可读条目。</p>}
        {content.data.truncated && <p className="muted">仅显示前 200 项。</p>}
      </>}
      {content.type === 'read' && <><pre>{content.data.text}</pre>{content.data.truncated && <p>显示内容已截断。</p>}
        {content.data.note && <p className="muted">{content.data.note}</p>}</>}
    </div>}
    <p className="muted">禁止执行只能申请读取。询问执行逐项确认。自由执行可直接读取、覆盖、移动或永久删除工作区文件。</p>
    <ErrorNotice message={problem} />
  </Modal>;
}

export function Approval({ approval, decide:submit }) {
  const [pending,setPending]=useState(false), [error,setError]=useState('');
  async function decide(approved,memory) {
    if (pending) return;
    setPending(true);
    try { await submit(approved,memory); }
    catch (e) { setError(e.message);setPending(false); }
  }
  const { details } = approval;
  const source = details.memory;
  const [summary,setSummary]=useState(source?.summary ?? '');
  const [shared,setShared]=useState(false);
  if (source) return <Modal title="确认长期记忆" onClose={()=>decide(false)}>
    <div className="entry-form">
      <p className="muted">记忆秘书 · {source.title} · 第 {source.ordinal} 条用户消息</p>
      <div>来源原句<pre className="approval-preview">{source.quote}</pre></div>
      <label>记忆摘要<textarea aria-label="记忆摘要" value={summary} onChange={e=>setSummary(e.target.value)}
        maxLength={500} rows={4}/></label>
      <label className="check-label"><input type="checkbox" checked={shared} onChange={e=>setShared(e.target.checked)}/>
        允许当前用户的其他会话引用</label>
      <p className="muted">{shared?'其他会话可以引用摘要并按权限读取上面的原句。':'仅当前会话可引用。'}可在「记忆整理 → 三级记忆」更正或删除。</p>
      <ErrorNotice message={error}/>
      <div className="button-line justify-end">
        <button autoFocus className="button" disabled={pending} onClick={()=>decide(false)}>不保存</button>
        <button className="button button--primary" disabled={pending || !summary.trim()}
          onClick={()=>decide(true,{summary,global_scope:shared})}>保存长期记忆</button>
      </div>
    </div>
  </Modal>;
  return <Modal title="确认工具操作" onClose={() => decide(false)}>
    <p className="approval-title">{approval.title}</p>
    <ErrorNotice message={error}/>
    {details.location && <p className="approval-detail"><FolderOpen size={16} />{details.location}</p>}
    {details.paths?.map(path => <code className="approval-path" key={path}>{path}</code>)}
    {details.external && <p className="approval-detail">发送到 {details.external}</p>}
    {details.query && <pre className="approval-preview">{details.query}</pre>}
    {details.content != null && <><p>{details.overwrite ? '将覆盖原文件的全部文本。' : '写入内容'}</p>
      <pre className="approval-preview">{details.content}</pre></>}
    <div className="button-line justify-end"><button autoFocus className="button" onClick={() => decide(false)}>拒绝</button>
      <button className="button button--primary" onClick={() => decide(true)}>允许本次</button></div>
  </Modal>;
}

export function Audit({ log, close }) {
  return <Modal title="工具记录" onClose={close}>
    {log.length ? <ul className="audit-list">{log.map(entry => <li key={entry.id}>
      <strong>{entry.tool}</strong><small>{shortDate(entry.occurred)} · {entry.role}</small>
      <code>{entry.code}</code>
      {entry.detail && <p className="muted">{entry.detail}</p>}
    </li>)}</ul> : <p className="muted">还没有工具操作。</p>}
  </Modal>;
}

export function RightPanel({ shown, close, state, model, provider, openSettings, workspace, video, web, scene, auto }) {
  return <aside className={`inspector ${shown ? 'inspector--open' : ''}`} aria-label="当前场景">
    <div className="inspector-header"><h2>当前场景</h2><IconButton icon={X} label="关闭会话设置" onClick={close} /></div>
    <div className="inspector-content">
      {scene && <section className="inspector-section">
        <h3>{scene.label}权限</h3>
        {(scene.kind==='reader'?['read']:['read','write']).map(op => <label className="check-label" key={op}><input type="checkbox" checked={state.rights[scene.kind+'.'+op]}
          onChange={e=>scene.permit(scene.kind+'.'+op,e.target.checked)}/>{scene.kind==='reader'?'AI 伴读 · 读取当前页和批注':`AI ${op === 'read'?'读取':'写入'}${scene.label}`}</label>)}
        {scene.kind!=='reader' && <p className="muted">手动读写无需挂载。选择会话用于{scene.kind==='calendar'?'接收日程提醒':'自动读写日记'}和场景对话。</p>}
        <button className="inspector-row" disabled={!scene.available} onClick={scene.select}><MessageSquare size={16}/><span className="ellipsis">{scene.linked?.title || '未选择'}</span><small>选择会话</small></button>
        <div className="button-line"><button className="button button--small" disabled={!scene.available} onClick={scene.chat}>打开{scene.label}对话</button>
          {scene.review && <button className="button button--small" onClick={scene.review}>共享并总结</button>}
          {scene.linked && <button className="quiet-button" onClick={scene.detach}>解除挂载</button>}</div>
      </section>}
      {web && <section className="inspector-section">
        <h3>网页权限</h3>
        {web.control==='idle' ? <label className="check-label">AI 阅读界面
          <select value={web.shareScope} onChange={event => web.changeScope(event.target.value)}>
            <option value="none">不共享</option>
            <option value="viewport">共享当前界面</option>
            <option value="page">共享整个网页</option>
          </select>
        </label> : <p>由 Browser Use 按需读取</p>}
        <label className="check-label"><input type="checkbox" checked={!!web.control && web.control !== 'idle'}
          onChange={() => web.change(web.control === 'idle' ? 'start' : 'disable')} />Browser Use · 操作网页</label>
        <p>共享设置跨标签保留。禁止执行只查看，询问执行确认一组操作，自由执行可连续操作。登录可在当前网页由你接手。</p>
        {web.control==='running' && <button className="button button--small" onClick={web.share}>与 AI 一起操作画布</button>}
        {!web.bound && <p>先选择会话，开启的权限才会用于该对话。</p>}
        <button className="inspector-row" disabled={!web.current} onClick={web.select}><MessageSquare size={16}/><span className="ellipsis">{web.bound?.title || '未选择'}</span><small>选择会话</small></button>
        <div className="button-line"><button className="button button--small" disabled={!web.current} onClick={web.chat}>打开网页对话</button>
          {web.review && <button className="button button--small" onClick={web.review}>共享并总结</button>}
          {web.bound && <button className="quiet-button" onClick={web.detach}>解除挂载</button>}</div>
      </section>}
      {video && <section className="inspector-section">
        <label className="check-label"><input type="checkbox" disabled={!video.asset} checked={video.reading}
          onChange={event => video.changeReading(event.target.checked)} />允许读取提问时的播放位置</label>
        <p>播放位置不等于已观看。自由执行可直接把已共享的视频发送给配置的模型。</p>

        <button className="inspector-row" disabled={!video.asset} type="button" onClick={video.select}>
          <MessageSquare size={16} /><span className="ellipsis">{video.bound?.title || '未选择'}</span><small>选择会话</small>
        </button>
        <div className="button-line"><button type="button" className="button button--small" disabled={!video.asset} onClick={video.chat}>
          打开视频对话</button>
          {video.review && <button className="button button--small" onClick={video.review}>共享并总结</button>}
          {video.bound && <button className="quiet-button" type="button" onClick={video.detach}>解除挂载</button>}</div>
      </section>}
      {state.profile && <Automation key={state.profile+auto.scene} state={state} {...auto}/>}
      <section className="inspector-section">
        <h3><Box size={16} /> 模型</h3>
        {model ? <><strong className="wrap">{model.display_name || model.remote_id}</strong>
          <p>{provider?.name} · {provider?.has_key ? '已配置凭据' : '待配置凭据'}</p></> :
          <p>配置服务和模型后即可开始聊天。</p>}
        <button className="button button--small" type="button" onClick={openSettings} disabled={!state.profile}>模型与服务</button>
      </section>
      <section className="inspector-section">
        <h3><ShieldCheck size={16} /> 工作区权限</h3>
        <p>选择允许访问的目录。读取和写入时仍会要求确认。</p>
        <button className="inspector-row" type="button" disabled={!state.profile} onClick={workspace}>
          <FolderOpen size={16} /><span>工作区</span><small>{state.workspace ? '已选择' : '未选择'}</small>
        </button>
      </section>
    </div>
  </aside>;
}
