import React, { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUpRight, ArrowRight, ChevronLeft, CircleAlert, Copy, RefreshCw,
  RotateCcw, Sparkles, SquarePen, UserRound,
} from 'lucide-react';
import { Home, Palette, TitleBar, useHistory } from './navigation';
import { request, shortDate, unwrap } from './api';
import { ErrorNotice, IconButton, Modal } from './controls';
import { MediaTask } from './services';
import Memory from './memory';
import { Exchange } from './exchange';
import Composer from './composer';
import { MessageBody, chronologicalRows } from './message-body';
import { Recover } from './recover';
import { Calendar, Diary, Reminders } from './planner';
import BrowserPane from './browser';
import Settings from './settings';
import { areas, Approval, Audit, Profiles, RightPanel, Sidebar, Workspace } from './panels';
import { VideoChat, VideoPlayer } from './video';
const Reader = lazy(() => import('./reader'));

const blank = { epoch: 0, profile: null, profiles: [], providers: [], models: [], templates: [], conversations: [], runs: [], rights:{} };

function Message({ row, retry, conversation }) {
  const [copied, setCopied] = useState(false);
  const mine = row.role === 'user';
  return <article className={`message ${mine ? 'message--user' : ''}`} aria-label={mine ? '你' : 'DaysCom'}>
    <div className={mine ? 'message-avatar avatar-user' : 'message-avatar avatar-ai'}>
      {mine ? <UserRound size={15} /> : <Sparkles size={16} />}
    </div>
    <div className="message-content">
      <div className="message-meta"><strong>{mine ? '你' : 'DaysCom'}</strong>
        {row.created && <time dateTime={row.created}>{shortDate(row.created)}</time>}</div>
      <MessageBody row={row} conversation={conversation} />
      {row.status === 'streaming' && <span className="streaming" role="status">正在回复<span>…</span></span>}
      {['failed', 'cancelled', 'interrupted'].includes(row.status) && <div className="message-problem">
        <CircleAlert size={15} /><span>{row.error?.message && row.body?.includes(row.error.message)
          ? '本次未完成，可以继续发消息。' : row.error?.message ?? (row.status === 'cancelled' ? '已停止回复' : '上次回复中断，已保留收到的内容。可以发消息继续。')}</span>
        {retry && <button className="quiet-button" type="button" onClick={retry}><RotateCcw size={14} />重试</button>}
      </div>}
      {row.body && <button type="button" className="quiet-button copy-button" onClick={async () => {
        try { await navigator.clipboard.writeText(row.body); setCopied(true); }
        catch { setCopied(false); }
      }}><Copy size={14} />{copied ? '已复制' : '复制'}</button>}
    </div>
  </article>;
}

const prompts = ['我想把今天的思绪理一理', '陪我聊聊最近在读的书', '一起想想周末可以做些什么'];

function EmptyChat({ user, configured, openUsers, openSettings, suggest }) {
  return <div className="empty-chat">
    <span className="empty-mark"><Sparkles size={28} strokeWidth={1.6} /></span>
    <h1>{user ? '今天想聊点什么？' : '欢迎来到 DaysCom'}</h1>
    <p>{user ? '从此刻想说的事开始。' : '创建本机用户，保存属于你的会话和配置。'}</p>
    {!user ? <button className="button button--primary" onClick={openUsers}>选择本机用户 <ArrowRight size={16} /></button>
      : !configured ? <button className="button" onClick={openSettings}>配置模型与服务 <ArrowUpRight size={16} /></button>
      : <div className="suggestions">{prompts.map(prompt => <button type="button" key={prompt} onClick={() => suggest(prompt)}>
        {prompt}<ArrowUpRight size={15} /></button>)}</div>}
  </div>;
}

export default function App() {
  const [state, setState] = useState(blank);
  const [connection, setConnection] = useState('loading');
  const [current, setCurrent] = useState(null);
  const [mode,setMode] = useState('ask');
  const [leftWidth,setLeftWidth]=useState(242), [rightWidth,setRightWidth]=useState(272);
  const [rows, setRows] = useState([]);
  const [before, setBefore] = useState(null);
  const [draft, setDraft] = useState('');
  const [online, setOnline] = useState(false);
  const [area, setArea] = useState('chat');
  const [side, setSide] = useState(false);
  const [hiddenLeft, setHiddenLeft] = useState(false);
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 760px), (max-aspect-ratio: 1/1)').matches);
  useEffect(() => {
    const query = matchMedia('(max-width: 760px), (max-aspect-ratio: 1/1)');
    const change = () => { setCompact(query.matches); setSide(false); };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  const [folded, setFolded] = useState(false);
  const [right, setRight] = useState(null);
  const [wide, setWide] = useState(() => matchMedia('(min-width: 1120px) and (min-aspect-ratio: 1/1)').matches);
  const [modal, setModal] = useState(null);
  const [settingsTarget, setSettingsTarget] = useState({ tab: 'providers' });
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);
  const [approvals, setApprovals] = useState([]);
  const [sceneWait,setSceneWait]=useState(null);
  const [audit, setAudit] = useState([]);
  const [memoryId,setMemoryId] = useState(null);
  const [exportId,setExportId] = useState(null);
  const [rename, setRename] = useState(null);
  const [away, setAway] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [bindings, setBindings] = useState({});
  const [sceneChat, setSceneChat] = useState('');
  const [web, setWeb] = useState(null);
  const [webBinding, setWebBinding] = useState('');
  const [readerActivity, setReaderActivity] = useState(null);
  const [webChat, setWebChat] = useState(false);
  const floatingAction = useRef(null);
  const [nativeOverlay,setNativeOverlay] = useState(false);
  const [browserUsed, setBrowserUsed] = useState(false);
  const [readerUsed, setReaderUsed] = useState(false);
  const [video, setVideo] = useState(null);
  const [videoBinding, setVideoBinding] = useState('');
  const [videoReading, setVideoReading] = useState(false);
  const [videoChat, setVideoChat] = useState(false);
  const player = useRef(null);
  useEffect(() => {
    const observer = new MutationObserver(() => setNativeOverlay(Boolean(document.querySelector('dialog[open],.popup-panel'))));
    observer.observe(document.body, {childList:true, subtree:true, attributes:true, attributeFilter:['open']});
    return () => observer.disconnect();
  }, []);
  const refs = useRef({ epoch: 0, current: null, revision: 0, draft: '', saved: '', switchId: 0,
    sending: false, follow: true, loading: false, persisted: Promise.resolve() });
  const scroller = useRef(null);
  const input = useRef(null);
  const readerGuard = useRef(null);
  const readerReference = useRef(null);
  const [book,setBook] = useState(null);
  const R = refs.current;
  const user = state.profiles.find(profile => profile.id === state.profile);
  const model = state.models.find(item => item.id === state.selected_model);
  const provider = state.providers.find(item => item.id === model?.provider_id);
  const configured = Boolean(model && provider?.has_key);
  const rightShown = right ?? wide;
  const conversation = state.conversations.find(item => item.id === current);
  const activeRun = state.runs.find(item => item.conversation_id === current);
  const latest = rows.at(-1);
  const call = (method, data, epoch = R.epoch) => request(method, data, epoch);

  function display(error) { setNotice(error.message || String(error)); }

  function applyState(next) {
    R.epoch = next.epoch;
    setState(next);
  }

  async function refresh() {
    const epoch = R.epoch;
    const next = await call('state');
    if (R.epoch === epoch) setState(next);
    return next;
  }

  function setLocalDraft(value, revision = R.revision, saved = R.saved) {
    R.draft = value;
    R.revision = revision;
    R.saved = saved;
    setDraft(value);
  }

  function persistDraft() {
    const id = R.current;
    const epoch = R.epoch;
    R.persisted = R.persisted.catch(() => {}).then(async () => {
      if (R.current !== id || R.epoch !== epoch || !id || R.draft === R.saved) return;
      const body = R.draft;
      const value = await call('conversation.draft', { id, body, revision: R.revision }, epoch);
      if (R.current === id && R.epoch === epoch) {
        R.revision = value.revision;
        R.saved = body;
      }
    });
    return R.persisted;
  }

  useEffect(() => {
    if (!current || !state.profile) return;
    const timer = setTimeout(() => persistDraft().catch(display), 220);
    return () => clearTimeout(timer);
  }, [draft, current, state.profile]);

  function focusComposer() {
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  }

  function clearChat() {
    setMode('ask');
    R.current = null;
    setCurrent(null);
    setRows([]);
    setBefore(null);
    setLocalDraft('', 0, '');
    setAway(false);
  }

  async function choose(id, { save = true, focus = false } = {}) {
    const seq = ++R.switchId;
    if (save) await persistDraft();
    const data = await call('conversation.messages', { id, activate:true });
    if (seq !== R.switchId) return;
    if (R.current !== id) setMode('ask');
    R.current = id;
    R.follow = true;
    setAway(false);
    setCurrent(id);
    setRows(data.messages);
    setBefore(data.before);
    setLocalDraft(data.conversation.draft, data.conversation.draft_rev, data.conversation.draft);
    setArea('chat');
    setSide(false);
    if (focus) focusComposer();
  }

  async function reloadChat(id) {
    const epoch = R.epoch;
    const seq = R.switchId;
    const payload = await call('conversation.messages', { id }, epoch);
    if (R.current !== id || R.epoch !== epoch || R.switchId !== seq) return;
    setRows(previous => {
      if (!previous.length || !payload.messages.length) return payload.messages;
      const cutoff = payload.messages[0].ordinal;
      return [...previous.filter(item => item.ordinal && item.ordinal < cutoff), ...payload.messages];
    });
    if (R.draft === R.saved) setLocalDraft(payload.conversation.draft, payload.conversation.draft_rev, payload.conversation.draft);
  }

  async function connect() {
    setConnection('loading');
    setNotice('');
    try {
      const hello = await request('hello');
      if (hello.version !== 1) throw new Error('桌面与本地服务的协议版本不同。');
      if (!hello.profile) {
        clearChat();
        applyState({ ...blank, ...hello });
      } else {
        const next = await request('state', {}, hello.epoch);
        applyState(next);
        const id = next.conversations.find(item => !item.archived)?.id;
        if (id) await choose(id, { save: false });
      }
      setConnection('ready');
    } catch {
      setConnection('offline');
      setNotice('无法连接本地服务。检查 Python 环境和依赖后重试。');
    }
  }

  useEffect(() => {
    const unsubscribe = window.desktop.subscribe(value => {
      if (value.event === 'before-close') {
        persistDraft().then(async () => {
          const approved = readerGuard.current ? await readerGuard.current() : true;
          await window.desktop.closeReady(approved);
        }).catch(async error => {
          const confirmed = await window.desktop.confirm('退出 DaysCom', '有草稿尚未保存。仍要退出吗？', error.message);
          await window.desktop.closeReady(confirmed);
        }).catch(display);
        return;
      }
      if (value.event === 'disconnect') {
        ++R.switchId;
        setConnection('offline');
        setState(previous=>({...previous,runs:[]}));
        setRows(previous=>previous.map(row=>row.status==='streaming'?{...row,status:'interrupted',
          body:(row.body ? row.body+'\n\n':'')+'本地服务断开了。已发操作可能已生效，恢复连接后可先核对进度，再接着聊。',
          blocks:row.blocks?.map(block=>block.status==='running'?{...block,status:'interrupted'}:block)}:row));
        changeVideo(null);
        setApprovals([]);
        setNotice('本地服务连接中断。恢复后可继续查看已经保存的消息。');
        return;
      }
      if (value.epoch !== R.epoch) return;
      if (value.event === 'floating.action') {
        floatingAction.current?.(value);
        return;
      }
      if (value.event === 'proactive.sent') {
        refresh().catch(display);
        if (value.conversation_id === R.current) reloadChat(R.current).catch(display);
      }
      if (value.event==='scene.wait_activity') {
        setSceneWait(previous=>value.active ? value : previous?.run_id===value.run_id ? null : previous);
      } else if (value.event === 'approval') {
        setApprovals(previous => [...previous, value]);
      } else if (value.event === 'approval.closed') {
        setApprovals(previous => previous.filter(item => item.approval_id !== value.approval_id));
      } else if (value.event === 'chat.delta' && value.conversation_id === R.current) {
        setRows(previous => previous.map(item => item.id === value.id && item.status === 'streaming'
          ? { ...item, body: value.body, blocks: value.blocks } : item));
      } else if (value.event === 'chat.finished') {
        setState(previous => ({ ...previous, runs: previous.runs.filter(item => item.id !== value.run_id) }));
        if (value.conversation_id === R.current) {
          setRows(previous => previous.map(item => item.id === value.id ?
            { ...item, status: value.status, body: value.body, blocks: value.blocks, error: value.error, usage: value.usage } : item));
          if (R.sending) return;
          reloadChat(value.conversation_id).catch(display);
        }
      }
    });
    connect();
    return unsubscribe;
  }, []);

  useEffect(() => {
    const layout = matchMedia('(min-width: 1120px) and (min-aspect-ratio: 1/1)');
    const change = event => { setWide(event.matches); setRight(null); };
    layout.addEventListener('change', change);
    return () => layout.removeEventListener('change', change);
  }, []);

  useLayoutEffect(() => {
    if (R.follow && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [rows, area]);

  useEffect(() => { if (area === 'reader') setReaderUsed(true); }, [area]);

  function resetProfileView(next) {
    setMode('ask');
    clearChat();
    setOnline(false);
    applyState({ ...blank, ...next });
    changeVideo(null);
    setVideoReading(next.rights?.['video.read'] === true);
    setBook(null); setBrowserUsed(false);
    setBindings({}); setSceneChat('');
    setWeb(null); setWebBinding(''); setWebChat(false);
    setApprovals([]);
    setModal(null);
    setArea('chat');
    setSide(false);
    setRight(null);
  }

  async function switchUser(id) {
    if (id === state.profile) { setModal(null); return; }
    if (id !== state.profile && readerGuard.current && !await readerGuard.current()) return;
    await persistDraft();
    ++R.switchId;
    setSwitching(true);
    try {
      const next = await request('profile.activate', { id });
      resetProfileView(next);
      const last = next.conversations.find(item => item.id === next.last_conversation && !item.archived) ?? next.conversations.find(item => !item.archived);
      if (last) await choose(last.id, { save: false });
    } finally { setSwitching(false); }
  }

  async function createUser(name) {
    const profile = await request('profile.create', { name });
    await switchUser(profile.id);
  }

  async function renameUser(id, name) {
    const next = await call('profile.rename', { id, name });
    setState(old => ({ ...old, profiles: next.profiles }));
  }

  async function deleteUser(profile) {
    if (!await window.desktop.confirm('删除本机用户', `删除「${profile.name}」？`,
      '该用户在 DaysCom 内的会话、日程、日记、记忆、批注、浏览数据和凭据将被清理。此操作无法撤销。')) return;
    const active = profile.id === state.profile;
    if (active) setSwitching(true);
    try {
      const next = await call('profile.delete', { id: profile.id, confirmed: true });
      if (active) { ++R.switchId; resetProfileView(next); setModal('users'); }
      else setState(old => ({ ...old, profiles: next.profiles }));
      if (next.cleanup_pending) setNotice('用户已删除，部分本地数据或系统凭据仍待清理。');
    } finally { if (active) setSwitching(false); }
  }

  async function newConversation() {
    if (!user) { setModal('users'); return null; }
    await persistDraft();
    const value = await call('conversation.new');
    await refresh();
    await choose(value.id, { save: false, focus: true });
    return value.id;
  }

  async function submit(options, retryId = null) {
    if (R.sending || !R.current) return;
    if (!configured) { showSettings(); return; }
    R.sending = true;
    setSending(true);
    setNotice('');
    const id = R.current, body = R.draft, epoch = R.epoch;
    const position = video && videoReading && player.current && videoBinding === id
      ? { id: video.id, time_ms: Math.round(player.current.currentTime * 1000) } : undefined;
    try {
      const reading = bindings.reader === id && state.rights['reader.read'] ? await readerReference.current?.() : null;
      await persistDraft();
      const setup = { ...options, mode, online, web: webBinding === id,
        id, model_id: model.id, effort: model.effort, video: position, reading };
      const response = retryId ? await call('chat.retry', { ...setup, run_id: retryId }, epoch) :
        await call('chat.send', { ...setup, body, client_id: crypto.randomUUID(),
          continue_run:activeRun?.can_followup ? activeRun.id : undefined }, epoch);
      if (R.current === id && R.epoch === epoch && !retryId) {
        const nextDraft = R.draft === body ? '' : R.draft;
        setLocalDraft(nextDraft, response.draft_revision, '');
        if (nextDraft) await persistDraft();
      }
      await Promise.all([reloadChat(id), refresh()]);
      if (response.status === 'running') focusComposer();
    } catch (error) { display(error); }
    finally {
      R.sending = false; setSending(false);
      if (R.current === id && R.epoch === epoch) reloadChat(id).catch(display);
    }
  }

  const floatingTab=web?.pageReadable ? web.tabs.find(tab=>tab.id===web.current) : null;
  const showFloating = area === 'browser' && webChat && webBinding && webBinding === current && !approvals.length;
  useEffect(() => {
    if (!showFloating) return;
    const recent=rows.slice(-16);
    window.desktop.floatingChat({
      epoch: state.epoch, title: conversation?.title || '网页对话', conversationId: current,
      rows: recent, before: rows.length > recent.length || before ? recent[0]?.ordinal ?? null : null,
        page: floatingTab ? {title:floatingTab.title, loading:floatingTab.loading,lastRead:web.lastRead} : null,
        draft, online, mode, running: Boolean(activeRun), canFollowup:Boolean(activeRun?.can_followup),
        busy: Boolean((activeRun && !activeRun.can_followup) || sending || connection==='offline'),
        problem:notice,
        waiting: sceneWait?.kind==='browser' && sceneWait.conversation_id===current ?
          (sceneWait.label || '等待你操作网页') : null,
    }).catch(display);
  }, [showFloating, state.epoch, current, conversation?.title, rows, before, draft, online, mode, activeRun, sending, floatingTab?.id, floatingTab?.title, floatingTab?.loading, web?.lastRead, sceneWait, notice, connection]);
  useEffect(() => {
    if (!showFloating) window.desktop.floatingChat(null).catch(() => {});
  }, [showFloating]);
  floatingAction.current = event => {
    if (event.action === 'close') { setWebChat(false); return; }
    if (!showFloating || event.conversation_id !== current) return;
    if (event.action === 'main') { setArea('chat'); return; }
    if (event.action === 'online') { setOnline(value => !value); return; }
    if (event.action === 'mode' && ['ask','execute','free'].includes(event.body)) { changeMode(event.body).catch(display); return; }
    if (event.action === 'draft') setLocalDraft(event.body || '');
    if (event.action === 'send' && event.body?.trim()) {
      setLocalDraft(event.body);
      void submit({});
    }
    if (event.action === 'stop' && activeRun) call('chat.stop', { run_id: activeRun.id }).catch(display);
  };

  async function menuAction(action, row) {
    if (action === 'export') { setExportId(row.id);setModal('exchange');return; }
    if (action === 'rename') { setRename(row); setModal('rename'); return; }
    if (action === 'delete' && !await window.desktop.confirm('删除会话', `删除「${row.title}」？`,
      '此操作不可撤销。该会话中的消息、草稿和仍在进行的回复会被移除。')) return;
    if (row.id === R.current) await persistDraft();
    const changed=await call(`conversation.${action}`, { id: row.id, confirmed: true });
    if (action==='delete' || action==='archive' && changed.archived) {
      setBindings(previous=>Object.fromEntries(Object.entries(previous).filter(([,v])=>v!==row.id)));
    }
    const next = await refresh();
    if (action === 'delete' && row.id === webBinding) await detachWeb();
    if (action === 'delete' && row.id === videoBinding) {
      await changeVideoPermission(false);
      setVideoBinding('');
      setVideoChat(false);
    }
    if (R.current === row.id && action === 'delete') {
      ++R.switchId; clearChat();
      const other = next.conversations.find(item => !item.archived);
      if (other) await choose(other.id, { save: false });
    }
  }

  async function attachScene(id) {
    const kind = area;
    if (!id) id = await newConversation();
    else await choose(id);
    if (!id) return;
    if (['calendar','diary'].includes(kind)) await call('planner.bind',{kind,id},R.epoch);
    setBindings(old => ({...old,[kind]:id})); setSceneChat(kind); setArea(kind); setModal(null);
    if (!wide) setRight(false);
  }

  async function webControl(command, scope) {
    const response = unwrap(await window.desktop.browser('control', { command, scope }, state.epoch));
    setWeb(response);
    return response;
  }
  async function changeWebScope(scope) {
    if (scope===web.shareScope) return;
    const next=await webControl('share_scope',scope);
    if (next.pageReadable && webBinding && configured && !activeRun) {
      await reviewScene('browser',webBinding,{confirm:false});
    }
  }
  async function changeMode(value) {
    if (value === mode) return;
    const id = R.current, epoch = R.epoch;
    if (value === 'free' && !await window.desktop.confirm('自由执行授权',
      '允许本会话在已授权范围内直接执行工具？',
      'AI 可以点击网页、操作标签、读写已授权的日程和 AI 日记，移动、覆盖或永久删除工作区文件。网页截图、文档、视频、记忆原文及工作区内容可能发送到所配置的模型和联网服务，可能产生费用。外部内容可能误导模型。\n\n仅对当前会话生效，不逐项询问。切换会话后新消息恢复禁止执行。已启动的任务可用停止回复中止。')) return;
    if (R.current !== id || R.epoch !== epoch) return;
    if (activeRun && (value === 'ask' || mode === 'free')) {
      await call('chat.stop', {run_id:activeRun.id}, epoch);
    }
    if (R.current === id && R.epoch === epoch) setMode(value);
  }
  function updateWeb(next) {
    setWeb(next);
  }
  async function detachWeb() {
    unwrap(await window.desktop.browser('bind',{id:null},R.epoch));
    setWebBinding('');setWebChat(false);
  }
  async function attachWeb(id) {
    if (!id) id = await newConversation();
    else await choose(id);
    if (!id) return;
    unwrap(await window.desktop.browser('bind',{id},R.epoch));
    setWebBinding(id); setWebChat(true); setArea('browser'); setModal(null);
    if (!wide) setRight(false);
  }

  function changeVideo(asset) {
    setVideo(asset);
    setVideoBinding('');
    setVideoChat(false);
  }

  async function changeVideoPermission(value) {
    if (!video) return;
    unwrap(await window.desktop.video('permission', { id: video.id, enabled: value }, R.epoch));
    setVideoReading(value);
  }

  async function attachVideo(id, create = false) {
    if (!video) return;
    if (create) id = await newConversation();
    else await choose(id);
    if (!id) return;
    setVideoBinding(id);
    setVideoChat(true);
    setArea('video');
    setModal(null);
    if (!wide) setRight(false);
  }

  function openVideoChat() {
    if (!videoBinding) setModal('video-binding');
    else attachVideo(videoBinding).catch(display);
  }

  async function reviewScene(source,id,{confirm=true}={}) {
    if (!id || !configured) { if (!configured) showModelSettings(); return; }
    if (confirm && !await window.desktop.confirm('共享并总结', '让对应子智能体了解当前内容？',
      '会发送当前会话资料与获准的场景内容给已配置模型，可能产生费用。发送原始文件或请求外部搜索时仍会确认。')) return;
    const payload={source,id,model_id:model.id,effort:model.effort,mode:id===current?mode:'ask',online};
    if (source==='reader') {
      await call('planner.permission',{key:'reader.read',enabled:true});
      payload.reading=await readerReference.current?.();
    } else if (source==='video') {
      await changeVideoPermission(true);
      payload.video={id:video.id,time_ms:Math.round((player.current?.currentTime || 0)*1000)};
    } else {
      if (confirm && !web.pageReadable && web.control==='idle') await webControl('share_scope','viewport');
      payload.web=true;
    }
    await call('scene.scan',payload,state.epoch);
    await Promise.all([refresh(),reloadChat(id)]);
  }

  async function olderMessages(remember) {
    if (R.loading || !before) return;
    const id=R.current, epoch=R.epoch, seq=R.switchId;
    R.loading=true;
    try {
      const data=await call('conversation.messages', { id, before }, epoch);
      if (R.current!==id || R.epoch!==epoch || R.switchId!==seq) return;
      remember();
      setRows(currentRows=>[...data.messages,...currentRows]);
      setBefore(data.before);
    } finally { R.loading=false; }
  }

  function olderMainMessages() {
    return olderMessages(()=>{
      const view=scroller.current;
      if (!view) return;
      const oldHeight=view.scrollHeight, oldTop=view.scrollTop;
      R.follow=false;
      requestAnimationFrame(()=>{
        if (scroller.current===view) view.scrollTop=oldTop+view.scrollHeight-oldHeight;
      });
    });
  }

  function openSettings(tab, purpose) {
    setSettingsTarget({ tab: user ? tab : 'users', purpose });
    setModal('settings');
  }
  const showSettings = () => openSettings('providers');
  const showModelSettings = purpose => openSettings('models', typeof purpose === 'string' ? purpose : 'chat');
  const showServices = () => openSettings('services');
  async function addAttachment() {
    if (!state.workspace) { setModal('workspace'); return; }
    const id=R.current, epoch=R.epoch;
    const file=unwrap(await window.desktop.attachment(epoch));
    if (!file || id!==R.current || epoch!==R.epoch) return;
    const line='[本地附件 · '+file.name.replace(/[\r\n]/g,' ')+' · 工作区/'+file.relative.replaceAll('\\','/')+']';
    if (R.draft.length+line.length+1>4000000) { setNotice('附件已复制，草稿过长，未加入附件引用。'); return; }
    setLocalDraft([R.draft,line].filter(Boolean).join('\n'));
    focusComposer();
  }
  const showUsers = () => setModal('users');
  const showAudit = async () => { setAudit(await call('tool.audit')); setModal('audit'); };
  const showExchange = () => { setExportId(current); setModal('exchange'); };
  const profileActions = { switchUser, createUser, renameUser, deleteUser };
  const openArea = id => { if (id === 'browser') setBrowserUsed(true); setArea(id); setSide(false); if (!wide) setRight(false); };
  const jump = async route => {
    if (route.startsWith('chat/')) { await choose(route.slice(5)); return; }
    if (route === 'chat' && R.current) { await persistDraft(); ++R.switchId; clearChat(); }
    openArea(route);
  };
  const history = useHistory(area, current, state, jump);
  const refreshPage = async () => {
    if (connection === 'offline') return connect();
    if (!user) { const hello = await request('hello'); applyState({ ...blank, ...hello }); return; }
    await persistDraft();
    await refresh();
    if (area === 'chat' && R.current) await reloadChat(R.current);
    window.dispatchEvent(new CustomEvent('dayscom-refresh', { detail: area }));
  };
  const commands = [
    ...areas.map(([key,label]) => ({ key, label, group: '页面', run: () => openArea(key) })),
    { key: 'home', label: '工作台', group: '页面', run: () => openArea('home') },
    { key: 'users', label: '切换或创建本机用户', group: '设置', run: showUsers },
    ...(user ? [
      { key: 'settings', label: '供应商设置', group: '设置', run: showSettings },
      { key: 'models', label: '模型与用途', group: '设置', run: showModelSettings },
      { key: 'create', label: '新建会话', group: '操作', run: newConversation },
      { key: 'workspace', label: '工作区与目录授权', group: '设置', run: () => setModal('workspace') },
      { key:'media',label:'文件、图片与语音',group:'操作',run:()=>setModal('media') },
      { key:'services',label:'解析与搜索服务',group:'设置',run:showServices },
      { key: 'exchange', label: '数据导入与导出',group:'操作',run:showExchange },
      { key: 'audit', label: '工具记录', group: '操作', run: showAudit },
      ...state.conversations.map(c => ({ key: c.id, group: c.archived ? '归档' : '会话', label: c.title, run: () => choose(c.id) })),
    ] : []),
  ];
  const activeArea = areas.find(entry => entry[0] === area);
  const linked = state.conversations.find(c => c.id === bindings[area]);
  const localScene = user && ['calendar','diary','reader'].includes(area);

  const contexts = { ...bindings, chat:current, video:videoBinding, browser:webBinding };
  const contextKey = JSON.stringify(contexts);
  const webTab = web?.tabs?.find(item=>item.id===web.current);
  const webReading = Boolean(webTab?.url && web.pageReadable);
  function reportActivity(kind, id, event) {
    if (!id || !user || connection!=='ready') return;
    return call('scene.update',{kind,id,event},state.epoch).catch(()=>{});
  }
  useEffect(() => {
    if (readerActivity?.id===book && state.rights['reader.read']) reportActivity('reader',bindings.reader,readerActivity);
  }, [readerActivity,book,state.rights['reader.read'],bindings.reader,state.epoch]);
  useEffect(() => {
    if (webBinding && area==='browser') reportActivity('browser',webBinding,{});
  }, [area,webReading,webBinding,webTab?.id,webTab?.url,webTab?.title,webTab?.loading,state.epoch]);
  useEffect(() => {
    if (!video || !videoReading || !videoBinding) return;
    let last;
    const send = () => {
      const p = player.current;
      if (!p || !Number.isFinite(p.currentTime)) return;
      const time_ms=Math.round(p.currentTime*1000);
      if (last===undefined || Math.abs(time_ms-last)>=(sceneWait?.kind==='video'?250:1500)) {
        last=time_ms; reportActivity('video',videoBinding,{id:video.id,time_ms});
      }
    };
    const p = player.current;
    p?.addEventListener('seeked',send);
    send();
    const waiting=sceneWait?.kind==='video' && sceneWait.conversation_id===videoBinding;
    const timer=setInterval(send,waiting?500:15000);
    return () => { p?.removeEventListener('seeked',send); clearInterval(timer); };
  }, [video?.id,videoReading,videoBinding,state.epoch,sceneWait]);
  useEffect(() => {
    if (area==='diary' && state.rights['diary.read']) reportActivity('diary',bindings.diary,{action:'打开日记'});
  }, [area,bindings.diary,state.rights['diary.read'],state.epoch]);
  useEffect(() => () => {
    if (bindings.reader) call('scene.update',{kind:'reader',id:bindings.reader,clear:true},state.epoch).catch(()=>{});
  }, [bindings.reader,state.rights['reader.read'],state.epoch]);
  useEffect(() => () => {
    if (videoBinding) call('scene.update',{kind:'video',id:videoBinding,clear:true},state.epoch).catch(()=>{});
  }, [videoBinding,videoReading,state.epoch]);
  useEffect(() => () => {
    if (webBinding) call('scene.update',{kind:'browser',id:webBinding,clear:true},state.epoch).catch(()=>{});
  }, [webBinding,webReading,state.epoch]);
  useEffect(() => () => {
    if (bindings.diary) call('scene.update',{kind:'diary',id:bindings.diary,clear:true},state.epoch).catch(()=>{});
  }, [bindings.diary,state.rights['diary.read'],state.epoch]);
  useEffect(() => {
    if (!user || switching || connection !== 'ready') return;
    let disposed=false;
    const tick = async trigger => {
      const observations={browser:area==='browser' && webReading};
      if (video && videoReading && videoBinding && player.current) observations.video={
        id:video.id,time_ms:Math.round(player.current.currentTime*1000),
      };
      if (bindings.reader && state.rights['reader.read'] && readerReference.current) {
        try { observations.reader=await readerReference.current(); } catch {}
      }
      if (!disposed) call('proactive.tick',{contexts:JSON.parse(contextKey),trigger,observations},state.epoch).catch(display);
    };
    tick(area==='diary');
    const timer=setInterval(()=>tick(false),15000);
    return ()=>{disposed=true;clearInterval(timer);};
  },[state.epoch,connection,contextKey,area,switching,video?.id,videoReading,webReading,state.rights['reader.read'],state.rights['calendar.read'],state.rights['diary.read']]);
  const approval = approvals[0];
  const estimate = Math.ceil(new TextEncoder().encode(rows.filter(row => row.status === 'completed').map(row => row.body).join('') + draft).length/3);
  const usage = [...rows].reverse().find(row => row.usage)?.usage;
  const onScroll = () => {
    const element = scroller.current;
    R.follow = element.scrollHeight - element.clientHeight - element.scrollTop < 100;
    setAway(!R.follow);
  };
  const direct = action => (...args) => Promise.resolve(action(...args)).catch(display);
  const handleDivider = (side,width,setWidth) => <div className={'panel-divider divider-'+side}
    tabIndex={0} role="separator" aria-orientation="vertical" aria-label={side==='left'?'调整左栏宽度':'调整右栏宽度'}
    aria-valuemin={180} aria-valuemax={420} aria-valuenow={width}
    onKeyDown={e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();setWidth(n=>Math.max(180,Math.min(420,n+(e.key==='ArrowLeft'?-10:10)*(side==='left'?1:-1))));}}}
    onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);}}
    onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))setWidth(Math.round(Math.max(180,Math.min(420,side==='left'?e.clientX:window.innerWidth-e.clientX))));}} />;

  return <div className="window-shell">
    <TitleBar area={area} history={history} navigate={direct(history.go)} up={direct(() => jump(history.parent))}
      refresh={refreshPage} onError={display} search={() => setModal('search')} create={direct(newConversation)} compact={compact}
      title={area === 'chat' ? conversation?.title || 'Agent 会话' : activeArea?.[1] || '工作台'} disabled={switching || connection === 'loading'}
      left={compact ? side : !hiddenLeft} toggleLeft={() => compact ? setSide(!side) : setHiddenLeft(!hiddenLeft)}
      right={rightShown} toggleRight={() => setRight(!rightShown)}
      operations={user ? [
        ['文件、图片与语音', () => setModal('media')],
        ['工具记录', direct(showAudit)],
        ['数据导入与导出', showExchange],
      ] : []} />
    <div style={{'--left-width':leftWidth+'px','--right-width':rightWidth+'px'}} className={`workbench ${hiddenLeft && !compact ? 'hide-left' : ''} ${rightShown ? 'workbench--inspector' : ''}`}>
    {side && <button type="button" className="scrim" aria-label="关闭会话抽屉" onClick={() => setSide(false)} />}
    <Sidebar key={state.profile ?? 'empty'} state={state} area={area} setArea={openArea} current={current}
      readingBinding={bindings.reader} videoBinding={videoBinding} webBinding={webBinding}
      create={direct(newConversation)} choose={id => choose(id, { focus: true }).catch(display)}
      menuAction={direct(menuAction)} user={user} openSettings={showSettings} openUsers={showUsers}
      show={side} close={() => compact ? setSide(false) : setHiddenLeft(true)} folded={folded} setFolded={setFolded} />
    <main className="main-pane">
      {user && connection === 'ready' && <Reminders key={state.epoch} epoch={state.epoch} call={call}/>}
      {notice && <div className="notice-holder"><ErrorNotice message={notice} onClose={() => setNotice('')} /></div>}
      {connection === 'offline' ? <div className="unavailable"><CircleAlert size={30} /><h1>本地连接已断开</h1>
        <button className="button" onClick={connect}><RefreshCw size={16} />重新连接</button></div>
        : connection === 'loading' || switching ? <div className="unavailable" role="status">正在打开工作台…</div>
        : area === 'home' ? <Home open={openArea} user={user} users={showUsers} settings={showSettings} />
        : area === 'browser' ? (user ? null : <EmptyChat openUsers={showUsers} />)
        : area === 'calendar' ? (user ? <Calendar key={state.epoch} call={call} epoch={state.epoch}/> : <EmptyChat openUsers={showUsers}/>)
        : area === 'diary' ? (user ? <Diary key={state.epoch} call={call} epoch={state.epoch}
            onActivity={action=>reportActivity('diary',bindings.diary,{action})}/> : <EmptyChat openUsers={showUsers}/>)
        : area === 'video' || area === 'reader' ? null
        : <>
          <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
            {rows.length ? <div className="transcript">
              {before && <button className="button earlier" onClick={direct(olderMainMessages)}>加载更早消息</button>}
              {chronologicalRows(rows).map(row => <Message key={row.id} row={row} conversation={current} retry={row.id === latest?.id && row.run_id && !activeRun
                ? () => submit({ mode: 'ask', online: false }, row.run_id) : null} />)}
            </div> : <EmptyChat user={user} configured={configured} openUsers={showUsers} openSettings={showSettings}
              suggest={direct(async text => {
                const id = R.current || await newConversation();
                if (id) { setLocalDraft(text); focusComposer(); }
              })} />}
          </div>
          {user && <div className="composer-wrap">
            {away && rows.length > 0 && <button type="button" className="button latest" onClick={() => {
              scroller.current.scrollTop = scroller.current.scrollHeight;
              R.follow = true; setAway(false);
            }}><ArrowDown size={15} />回到最新</button>}
            {!current ? <button className="button button--primary start-chat" onClick={direct(newConversation)}>
              <SquarePen size={16} />新建会话</button> :
              <Composer memory={()=>{setMemoryId(current);setModal('memory');}} key={state.profile} draft={draft} setDraft={setLocalDraft} input={input} state={state} model={model}
                select={direct(async (id, effort) => { await call('model.select', { id, ...(effort !== undefined ? { effort } : {}) }); await refresh(); })}
                send={submit} stop={direct(() => call('chat.stop', { run_id: activeRun.id }))}
                activeRun={activeRun} sending={sending} active={Boolean(current)} configured={configured}
                openSettings={showSettings} openModels={showModelSettings} usage={usage} estimate={estimate}
                online={online} setOnline={setOnline} mode={mode} setMode={direct(changeMode)} attach={direct(addAttachment)} />}
          </div>}
        </>}
      {connection === 'ready' && !switching && <VideoPlayer key={state.profile ?? 'empty'} shown={area === 'video'}
        asset={video} setAsset={changeVideo} player={player} epoch={state.epoch} allowOpen={Boolean(user)}
        onAnalysis={summary=>{if (videoBinding && R.current===videoBinding && R.draft.length+summary.length+15<=4000000)
          setLocalDraft([R.draft,'[视频素材分析]\n'+summary].filter(Boolean).join('\n'));}} />}
      {connection === 'ready' && !switching && (readerUsed || area === 'reader') &&
        <Recover key={`reader-recovery/${state.epoch}`} local title="阅读器未能打开" onError={()=>{readerGuard.current=null; readerReference.current=null;}}>
        <Suspense fallback={area === 'reader' ? <p className="unavailable" role="status">正在打开阅读器…</p> : null}>
          <Reader key={`reader/${state.profile ?? 'empty'}`} shown={area === 'reader'}
            epoch={state.epoch} allowOpen={Boolean(user)} guard={readerGuard} reference={readerReference} openServices={showServices} onActivity={setReaderActivity}
            onResource={id=>{setBook(id);setBindings(old=>({...old,reader:null}));setSceneChat('');}} />
        </Suspense></Recover>}
      {connection === 'ready' && user && !switching && (browserUsed || area === 'browser') &&
        <BrowserPane key={`web/${state.profile}`} epoch={state.epoch} shown={area === 'browser'}
          onChange={updateWeb} overlay={Boolean(nativeOverlay || modal || approval || side || (!wide && rightShown))} openSearch={() => setModal('search')} />}
      <nav className="mobile-bar" aria-label="功能导航">
        {areas.map(([id, label, Icon]) => <button type="button" key={id} aria-current={area === id ? 'page' : undefined}
          onClick={() => openArea(id)}><Icon size={18} strokeWidth={1.7} /><span>{label}</span></button>)}
      </nav>
    </main>
    {rightShown && <button type="button" className="scrim inspector-scrim" aria-label="关闭会话设置面板" onClick={() => setRight(false)} />}
    <RightPanel auto={{scene:area,target:contexts[area],call}} shown={rightShown} close={() => setRight(false)} state={state} model={model} provider={provider}
      openSettings={showModelSettings} workspace={() => setModal('workspace')}
      scene={localScene ? {available:area !== 'reader' || Boolean(book),kind:area,label:activeArea[1],linked,select:()=>setModal('scene-binding'),
        chat:direct(()=>linked ? attachScene(linked.id) : setModal('scene-binding')),
        detach:direct(async()=>{if (['calendar','diary'].includes(area)) await call('planner.bind',{kind:area,id:null},R.epoch);
          setBindings(old => ({...old,[area]:null}));setSceneChat('');}),
        permit:direct(async(key,enabled)=>{await call('planner.permission',{key,enabled});await refresh();}),
        review:bindings.reader && area==='reader' ? direct(()=>reviewScene('reader',bindings.reader)) : null} : null}
      web={area === 'browser' && web ? { ...web, bound: state.conversations.find(c => c.id === webBinding),
        share:direct(async()=>{if(await window.desktop.confirm('与 AI 一起使用','允许 AI 和你同时操作当前网页？',
          '你和 AI 的操作可能相互干扰。可随时暂停或接管。')) await webControl('shared');}),
        change: direct(webControl), changeScope:direct(changeWebScope), select: () => setModal('web-binding'),
        chat: direct(() => webBinding ? attachWeb(webBinding) : setModal('web-binding')),
        review:webBinding && webTab?.url ? direct(()=>reviewScene('browser',webBinding)) : null,
        detach: direct(detachWeb) } : null}
      video={area === 'video' ? { asset: video, bound: state.conversations.find(item => item.id === videoBinding),
        reading: videoReading, changeReading: direct(changeVideoPermission), chat: openVideoChat,
        review:videoBinding && video ? direct(()=>reviewScene('video',videoBinding)) : null,
        select: () => setModal('video-binding'), detach: direct(async () => {
          setVideoBinding('');
          setVideoChat(false);
        }) } : null} />
    {wide && !hiddenLeft && handleDivider('left',leftWidth,setLeftWidth)}
    {wide && rightShown && handleDivider('right',rightWidth,setRightWidth)}
    <div className="workbench-float-layer">
      {area==='video' && video && videoChat && videoBinding===current && connection==='ready' && !switching &&
        <VideoChat key={`video/${state.epoch}/${current}`} before={before} onEarlier={olderMessages} name={conversation?.title ?? '视频对话'} rows={rows} draft={draft} update={setLocalDraft}
          submit={() => submit({})} run={activeRun} online={online} setOnline={setOnline} mode={mode} setMode={direct(changeMode)}
          stop={direct(() => call('chat.stop', { run_id: activeRun.id }))}
          close={() => setVideoChat(false)} main={() => setArea('chat')} />}
      {localScene && sceneChat===area && linked?.id===current && <VideoChat key={`${area}/${state.epoch}/${current}`} before={before} onEarlier={olderMessages} scene={activeArea[1]} name={linked.title}
        rows={rows} draft={draft} update={setLocalDraft} run={activeRun} stop={direct(() => call('chat.stop',{run_id:activeRun.id}))}
        submit={() => submit({scene:area})} online={online} setOnline={setOnline} mode={mode} setMode={direct(changeMode)}
        close={() => setSceneChat('')} main={() => setArea('chat')}/>}
    </div>
    {modal === 'search' && <Palette items={commands} close={() => setModal(null)} execute={direct(async item => { setModal(null); await item.run(); })} />}
    {modal === 'users' && <Profiles profiles={state.profiles} current={state.profile} {...profileActions}
      close={() => setModal(null)} />}
    {modal === 'settings' && <Settings key={settingsTarget.tab + (settingsTarget.purpose || '')}
      initial={settingsTarget.tab} focusPurpose={settingsTarget.purpose} profiles={profileActions}
      state={state} call={call} refresh={refresh} close={() => setModal(null)} />}
    {modal === 'workspace' && user && <Workspace state={state} call={call} refresh={refresh} close={() => setModal(null)} />}
    {modal === 'media' && <MediaTask state={state} close={()=>setModal(null)} configure={showModelSettings} insert={direct(async text=>{
      if(!R.current) await newConversation();
      if(text.length+R.draft.length+1>4000000) {setNotice('草稿超过 400 万字符，请先缩短。');return;}
      setLocalDraft([R.draft,text].filter(Boolean).join('\n'));setModal(null);setArea('chat');focusComposer();
    })}/>}
    {modal === 'memory' && memoryId && <Memory id={memoryId} call={call} close={()=>setModal(null)}/>}
    {modal === 'exchange' && <Exchange memory={id=>{setMemoryId(id);setModal('memory');}} initial={exportId} state={state} call={call} refresh={refresh} close={()=>setModal(null)}/>}
    {modal === 'audit' && <Audit log={audit} close={() => setModal(null)} />}
    {modal === 'scene-binding' && localScene && <Modal title={`选择${activeArea[1]}会话`} onClose={() => setModal(null)}>
      <div className="video-binding-list">{state.conversations.filter(item => !item.archived).map(item =>
        <button type="button" key={item.id} className="list-choice" onClick={direct(() => attachScene(item.id))}>{item.title}</button>)}</div>
      <button className="button button--primary" onClick={direct(() => attachScene(null))}>新建并挂载</button>
    </Modal>}
    {modal === 'web-binding' && web && <Modal title="选择浏览器会话" onClose={() => setModal(null)}>
      <div className="video-binding-list">{state.conversations.filter(item => !item.archived).map(item =>
        <button type="button" key={item.id} className="list-choice" onClick={direct(() => attachWeb(item.id))}>{item.title}</button>)}</div>
      <button className="button button--primary" onClick={direct(() => attachWeb(null))}>新建并挂载</button>
    </Modal>}
    {modal === 'video-binding' && video && <Modal title="选择视频会话" onClose={() => setModal(null)}>
      <div className="video-binding-list">
        {state.conversations.filter(item => !item.archived).map(item =>
          <button type="button" key={item.id} className="list-choice" onClick={direct(() => attachVideo(item.id))}>{item.title}</button>)}
      </div>
      <div className="button-line"><button className="button button--primary" onClick={direct(() => attachVideo(null, true))}>
        新建并挂载</button></div>
    </Modal>}
    {modal === 'rename' && rename && <Modal title="重命名会话" onClose={() => setModal(null)}>
      <form onSubmit={event => {
        event.preventDefault();
        call('conversation.rename', { id: rename.id, title: rename.title })
          .then(() => refresh()).then(() => setModal(null)).catch(display);
      }}><label>会话名称<input autoFocus value={rename.title} maxLength={120}
        onChange={event => setRename({ ...rename, title: event.target.value })} /></label>
      <div className="button-line justify-end"><button className="button button--primary" disabled={!rename.title.trim()}>保存名称</button></div></form>
    </Modal>}
    {approval && <Approval key={approval.approval_id} approval={approval}
      decide={async (approved,memory) => {
        await call('tool.decide', { approval_id: approval.approval_id, approved, memory });
        setApprovals(currentItems => currentItems.filter(item => item.approval_id !== approval.approval_id));
      }} />}
  </div></div>;
}
