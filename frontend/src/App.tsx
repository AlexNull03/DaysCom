import type { ApprovalRequest, ChatEvent, ChatMessage, ProviderConfig, ProviderTemplate, SessionView } from '@dayscom/contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { applyChatEvent, estimateContextTokens, mergeMessages } from './chatState';
import { SettingsDialog } from './SettingsDialog';
import { SchedulePage } from './SchedulePage';
import { DiaryPage } from './DiaryPage';
import { FeatureAiControls } from './FeatureAiControls';
import { ReaderPage } from './ReaderPage';
import { VideoPage } from './VideoPage';
import { BrowserPage } from './BrowserPage';
import { BrowserAiControls } from './BrowserAiControls';
import { ExportDialog } from './ExportDialog';
import { MemoryDialog } from './MemoryDialog';

const futureFeatures = [
  { name: '阅读', enabled: true, id: 'reader' as const }, { name: '视频', enabled: true, id: 'video' as const }, { name: '浏览器', enabled: true, id: 'browser' as const },
  { name: '日程', enabled: true, id: 'schedule' as const }, { name: '日记', enabled: true, id: 'diary' as const },
];

export default function App() {
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [activeFeature, setActiveFeature] = useState<'chat' | 'reader' | 'video' | 'browser' | 'schedule' | 'diary'>('chat');
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [exportContext, setExportContext] = useState<{ session: SessionView; messages: ChatMessage[] } | null>(null);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [templates, setTemplates] = useState<ProviderTemplate[]>([]);
  const [sessions, setSessions] = useState<SessionView[]>([]);
  const [sessionId, setSessionId] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuSession, setMenuSession] = useState('');
  const [error, setError] = useState('');
  const [toolStatus, setToolStatus] = useState('');
  const activeProvider = providers.find((provider) => provider.isActive);
  const currentSession = sessions.find((session) => session.id === sessionId);
  const activeModel = activeProvider?.models.find((model) => model.externalModelId === activeProvider.selectedModelId);

  const refreshSessions = useCallback(async (archived = showArchived) => {
    const list = await window.daysCom.listSessions(archived);
    setSessions(list);
    return list;
  }, [showArchived]);

  const selectSession = useCallback(async (id: string) => {
    setSessionId(id);
    setMenuSession('');
    setError('');
    const fetched = await window.daysCom.getMessages(id);
    setMessages((current) => mergeMessages(fetched, current.filter((message) => message.sessionId === id)));
  }, []);

  useEffect(() => {
    void Promise.all([
      window.daysCom.listProviders(),
      window.daysCom.listProviderTemplates(),
      window.daysCom.listSessions(false),
    ]).then(async ([providerList, templateList, sessionList]) => {
      setProviders(providerList);
      setTemplates(templateList);
      let sessionsToShow = sessionList;
      if (!sessionList.length) {
        const created = await window.daysCom.createSession();
        sessionsToShow = [created];
      }
      setSessions(sessionsToShow);
      if (sessionsToShow[0]) await selectSession(sessionsToShow[0].id);
    }).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, [selectSession]);

  useEffect(() => window.daysCom.subscribe((event: ChatEvent) => {
    if (event.type === 'approval.requested') {
      setApproval(event);
      return;
    }
    if (event.type === 'tool.status') {
      setToolStatus(event.status === 'running' ? `正在使用 ${event.name}` : '工具调用完成');
      if (event.status === 'completed') window.setTimeout(() => setToolStatus(''), 1200);
      return;
    }
    if (event.sessionId !== sessionId) return;
    setMessages((current) => applyChatEvent(current, event));
    if (event.type !== 'message.delta') {
      setSending(false);
      void refreshSessions();
    }
  }), [sessionId, refreshSessions]);

  const createSession = async () => {
    const created = await window.daysCom.createSession();
    setSessions((current) => [created, ...current]);
    await selectSession(created.id);
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || !sessionId || sending) return;
    setError('');
    setSending(true);
    setDraft('');
    try {
      await window.daysCom.sendMessage(sessionId, text);
      const fetched = await window.daysCom.getMessages(sessionId);
      setMessages((current) => mergeMessages(fetched, current));
      await refreshSessions();
    } catch (reason) {
      setSending(false);
      setDraft(text);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const switchProvider = async (providerId: string) => {
    const updated = await window.daysCom.setActiveProvider(providerId);
    setProviders(updated);
  };

  const switchModel = async (modelId: string, reasoning: string) => {
    if (!activeProvider) return;
    const target = activeProvider.models.find((model) => model.externalModelId === modelId);
    const nextReasoning = target?.reasoningOptions.includes(reasoning) ? reasoning : target?.defaultReasoning || 'default';
    const updated = await window.daysCom.selectModel(activeProvider.id, modelId, nextReasoning);
    setProviders(updated);
  };

  const sessionAction = async (action: 'rename' | 'archive' | 'delete', session: SessionView) => {
    setMenuSession('');
    if (action === 'rename') {
      const title = window.prompt('重命名会话', session.title);
      if (title?.trim()) await window.daysCom.renameSession(session.id, title);
    } else if (action === 'archive') {
      await window.daysCom.archiveSession(session.id, true);
      if (session.id === sessionId) {
        setSessionId('');
        setMessages([]);
      }
    } else if (window.confirm(`确定删除会话“${session.title}”吗？此操作会删除其中的消息。`)) {
      await window.daysCom.deleteSession(session.id);
      if (session.id === sessionId) {
        setSessionId('');
        setMessages([]);
      }
    }
    const list = await refreshSessions();
    if (!sessionId || session.id === sessionId) {
      if (list[0]) await selectSession(list[0].id);
    }
  };

  const contextTokens = useMemo(() => estimateContextTokens(messages), [messages]);

  return <div className="app-shell">
    <aside className="activity-rail" aria-label="功能导航">
      <div className="brand-mark" title="DaysCom">D</div>
      <button className={`rail-button ${activeFeature === 'chat' ? 'active' : ''}`} onClick={() => setActiveFeature('chat')} aria-label="聊天">聊</button>
      {futureFeatures.map((feature) => <button key={feature.name} className={`rail-button ${'id' in feature && activeFeature === feature.id ? 'active' : ''}`} disabled={!feature.enabled} onClick={() => { if ('id' in feature && feature.id) setActiveFeature(feature.id); }} title={feature.enabled ? feature.name : `${feature.name}将在后续里程碑开放`} aria-label={feature.name}>{feature.name.slice(0, 1)}</button>)}
      <button className="rail-button settings-rail" onClick={() => setSettingsOpen(true)} aria-label="设置">设</button>
    </aside>

    <aside className="session-sidebar">
      <header className="sidebar-header"><div><span className="eyebrow">DAYSCOM</span><h1>会话</h1></div><button className="icon-button" onClick={createSession} aria-label="新建会话">＋</button></header>
      <div className="session-filter"><button className={!showArchived ? 'selected' : ''} onClick={() => { setShowArchived(false); void refreshSessions(false); }}>进行中</button><button className={showArchived ? 'selected' : ''} onClick={async () => { setShowArchived(true); const list = await window.daysCom.listSessions(true); setSessions(list.filter((session) => session.archivedAt)); }}>已归档</button></div>
      <div className="session-list">
        {sessions.map((session) => <div key={session.id} className={`session-row ${session.id === sessionId ? 'active' : ''}`}>
          <button className="session-main" onClick={() => selectSession(session.id)}><span>{session.title}</span><small>{session.lastMessage || '开始一段新的对话'}</small></button>
          <button className="more-button" aria-label={`${session.title}的更多操作`} onClick={() => setMenuSession(menuSession === session.id ? '' : session.id)}>•••</button>
          {menuSession === session.id && <div className="session-menu"><button onClick={() => sessionAction('rename', session)}>重命名</button><button onClick={() => sessionAction('archive', session)}>归档</button><button onClick={async () => { setExportContext({ session, messages: await window.daysCom.getMessages(session.id) }); setMenuSession(''); }}>导出</button><button className="danger" onClick={() => sessionAction('delete', session)}>删除</button></div>}
        </div>)}
      </div>
      <button className="profile-settings" onClick={() => setSettingsOpen(true)}><span className="avatar">我</span><span><strong>本地用户</strong><small>模型与配置</small></span><span>›</span></button>
    </aside>

    {activeFeature === 'chat' ? <main className="chat-main">
      <header className="chat-header"><div><h2>{currentSession?.title || '新会话'}</h2><p>{activeProvider ? `${activeProvider.name} · ${activeProvider.selectedModelId}` : '配置一个模型，开始聊天'}</p></div><button className="secondary-button" onClick={() => setSettingsOpen(true)}>模型设置</button></header>
      {error && <div className="error-banner" role="alert"><span>{error}</span><button onClick={() => setError('')}>×</button></div>}
      <section className="message-scroll" aria-label="会话消息">
        {!messages.length && <div className="welcome"><div className="welcome-symbol">D</div><h2>今天想聊点什么？</h2><p>可以是正在经历的事、一个想法，或只是随便聊聊。</p></div>}
        {messages.map((message) => <article key={message.id} className={`message ${message.role}`}>
          <div className="message-author">{message.role === 'user' ? '你' : 'DaysCom'}</div>
          <div className="message-content">{message.contentMarkdown || (message.status === 'streaming' ? '正在思考…' : '')}</div>
          {message.status === 'interrupted' && <small>已停止</small>}
          {message.status === 'error' && <small>生成失败 · {message.errorCode}</small>}
        </article>)}
        {toolStatus && <div className="tool-status"><span className="pulse" />{toolStatus}</div>}
      </section>
      <footer className="composer-wrap">
        <div className="composer">
          <textarea aria-label="给 DaysCom 写消息" placeholder="给 DaysCom 写消息…" value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }} rows={3} />
          <div className="composer-toolbar">
            <button className="toolbar-button" onClick={() => setMemoryOpen(true)}>记忆整理</button>
            {activeProvider && <select aria-label="模型" value={activeProvider.selectedModelId || ''} onChange={(event) => switchModel(event.target.value, activeProvider.selectedReasoning)}>{activeProvider.models.filter((model) => model.enabled).map((model) => <option key={model.id} value={model.externalModelId}>{model.displayName}</option>)}</select>}
            {activeModel && <select aria-label="思考强度" value={activeProvider?.selectedReasoning} onChange={(event) => activeProvider && switchModel(activeProvider.selectedModelId || '', event.target.value)}>{activeModel.reasoningOptions.map((option) => <option key={option}>{option}</option>)}</select>}
            <span className="context-count">上下文约 {contextTokens}</span>
            <button className="toolbar-button" disabled title="M2 开放">联网</button>
            {sending ? <button className="send-button stop" onClick={() => sessionId && window.daysCom.cancelRun(sessionId)} aria-label="停止生成">■</button> : <button className="send-button" disabled={!draft.trim()} onClick={send} aria-label="发送消息">↑</button>}
          </div>
        </div>
        <p className="composer-hint">Enter 发送 · Shift + Enter 换行</p>
      </footer>
    </main> : activeFeature === 'reader' ? <ReaderPage /> : activeFeature === 'video' ? <VideoPage /> : activeFeature === 'browser' ? <BrowserPage /> : activeFeature === 'schedule' ? <SchedulePage /> : <DiaryPage />}

    <aside className="ai-sidebar">
      <header><span className="eyebrow">COMPANION</span><h3>陪伴设置</h3></header>
      {activeFeature === 'chat' ? <>
      <section className="ai-card"><div className="switch-row"><span><strong>AI 对话</strong><small>当前主聊天</small></span><span className="status-pill">已开启</span></div></section>
      <section className="ai-card"><div className="switch-row"><span><strong>主动聊天</strong><small>将在 M6 开放</small></span><span className="status-pill muted">关闭</span></div></section>
      </> : activeFeature === 'browser' ? <BrowserAiControls /> : <FeatureAiControls feature={activeFeature} />}
      <label className="side-label">供应商<select value={activeProvider?.id || ''} onChange={(event) => switchProvider(event.target.value)}><option value="" disabled>未配置</option>{providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}</select></label>
      <div className="provider-detail"><span>模型</span><strong>{activeProvider?.selectedModelId || '未选择'}</strong><span>思考强度</span><strong>{activeProvider?.selectedReasoning || '默认'}</strong></div>
      <button className="secondary-button full-width" onClick={() => setSettingsOpen(true)}>管理供应商</button>
    </aside>

    {approval && <div className="dialog-backdrop"><section className="approval-dialog" role="alertdialog" aria-label="工具操作确认"><span className="eyebrow">APPROVAL</span><h3>允许这次工具操作吗？</h3><p>Agent 请求执行 <strong>{approval.toolName}</strong>。请检查参数，本次允许只对此调用生效。</p><pre>{JSON.stringify(approval.arguments, null, 2)}</pre><footer><button className="danger-button" onClick={async () => { await window.daysCom.resolveApproval(approval.approvalId, false); setApproval(null); }}>拒绝</button><button className="primary-button" onClick={async () => { await window.daysCom.resolveApproval(approval.approvalId, true); setApproval(null); }}>允许本次操作</button></footer></section></div>}
    {exportContext && <ExportDialog session={exportContext.session} messages={exportContext.messages} onClose={() => setExportContext(null)} />}
    {memoryOpen && <MemoryDialog onClose={() => setMemoryOpen(false)} />}
    {settingsOpen && <SettingsDialog providers={providers} templates={templates} onClose={() => setSettingsOpen(false)} onSaved={(updated, closeAfter) => { setProviders(updated); if (closeAfter) setSettingsOpen(false); }} />}
  </div>;
}
