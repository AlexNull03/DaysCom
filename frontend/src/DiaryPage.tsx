import type { DiaryEntry } from '@dayscom/contracts';
import { useCallback, useEffect, useState } from 'react';

const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

export function DiaryPage() {
  const [entries, setEntries] = useState<DiaryEntry[]>([]);
  const [selected, setSelected] = useState<DiaryEntry | null>(null);
  const [entryDate, setEntryDate] = useState(today());
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');
  const [agentAccess, setAgentAccess] = useState<'inherit' | 'allow' | 'deny'>('inherit');
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(false);
  const [revisions, setRevisions] = useState<DiaryEntry[]>([]);
  const [error, setError] = useState('');

  const refresh = useCallback(async (search = query) => {
    try {
      const list = await window.daysCom.listDiary(undefined, undefined, search);
      setEntries(list);
      setError('');
      return list;
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); return []; }
  }, [query]);

  useEffect(() => { void refresh(''); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const openEntry = (entry: DiaryEntry) => {
    setSelected(entry);
    setEntryDate(entry.entryDate);
    setTitle(entry.title);
    setContent(entry.contentMarkdown);
    setTags(entry.tags.join(', '));
    setAgentAccess(entry.agentAccess);
    setRevisions([]);
    setError('');
  };

  const newEntry = () => {
    setSelected(null);
    setEntryDate(today());
    setTitle('');
    setContent('');
    setTags('');
    setAgentAccess('inherit');
    setRevisions([]);
  };

  const save = async () => {
    try {
      const payload = { entryDate, title: title.trim() || '未命名日记', contentMarkdown: content, tags: tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean), agentAccess };
      const saved = selected ? await window.daysCom.updateDiary(selected.id, selected.version, payload) : await window.daysCom.createDiary(payload);
      openEntry(saved);
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };

  const remove = async () => {
    if (!selected || !window.confirm('确定删除这篇日记吗？')) return;
    try {
      await window.daysCom.deleteDiary(selected.id, selected.version);
      newEntry();
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };

  const loadRevisions = async () => {
    if (!selected) return;
    setRevisions(await window.daysCom.getDiaryRevisions(selected.id));
  };

  return <section className="feature-page diary-page">
    <header className="feature-header"><div><span className="eyebrow">DIARY</span><h2>日记</h2><p>把今天留在自己的文字里</p></div><button className="primary-button" onClick={newEntry}>＋ 写日记</button></header>
    <div className="diary-workspace">
      <aside className="diary-list-panel"><input className="diary-search" aria-label="搜索日记" placeholder="搜索标题、正文或标签" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void refresh(); }} />
        <div className="diary-list">{entries.map((entry) => <button key={entry.id} className={`diary-list-item ${selected?.id === entry.id ? 'active' : ''}`} onClick={() => openEntry(entry)}><time>{entry.entryDate}</time><strong>{entry.title}</strong><small>{entry.contentMarkdown || '空白日记'}</small><span>{entry.authorType === 'ai' ? 'AI 记录' : '我的文字'}{entry.agentAccess === 'deny' ? ' · 私密' : ''}</span></button>)}</div>
      </aside>
      <div className="diary-editor"><div className="diary-meta"><input aria-label="日记日期" type="date" value={entryDate} onChange={(event) => setEntryDate(event.target.value)} /><input aria-label="日记标题" className="diary-title" placeholder="给今天一个标题" value={title} onChange={(event) => setTitle(event.target.value)} /></div>
        <div className="diary-options"><input aria-label="日记标签" placeholder="标签，用逗号分隔" value={tags} onChange={(event) => setTags(event.target.value)} /><label>AI 访问<select value={agentAccess} onChange={(event) => setAgentAccess(event.target.value as typeof agentAccess)}><option value="inherit">跟随全局</option><option value="allow">允许</option><option value="deny">禁止</option></select></label><div className="view-tabs"><button className={!preview ? 'selected' : ''} onClick={() => setPreview(false)}>编辑</button><button className={preview ? 'selected' : ''} onClick={() => setPreview(true)}>预览</button></div></div>
        {preview ? <article className="markdown-preview">{content || '开始书写后，可在这里预览正文。'}</article> : <textarea aria-label="日记正文" className="diary-content" placeholder="今天发生了什么？此刻你在想什么？" value={content} onChange={(event) => setContent(event.target.value)} />}
        {error && <div className="form-error">{error}</div>}
        <footer className="diary-footer"><span>{selected ? `${selected.authorType === 'ai' ? 'AI 作者' : '用户作者'} · 版本 ${selected.version}` : '尚未保存'}</span><div>{selected && <button className="text-button" onClick={loadRevisions}>历史版本</button>}{selected && <button className="text-button danger" onClick={remove}>删除</button>}<button className="primary-button" onClick={save}>保存日记</button></div></footer>
        {revisions.length > 0 && <div className="revision-list"><strong>历史版本</strong>{revisions.map((revision) => <details key={`${revision.id}-${revision.version}`}><summary>版本 {revision.version} · {new Date(revision.updatedAt).toLocaleString('zh-CN')}</summary><p>{revision.contentMarkdown}</p></details>)}</div>}
      </div>
    </div>
  </section>;
}
