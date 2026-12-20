import type { ChatMessage, SessionView } from '@dayscom/contracts';
import { useState } from 'react';

export function ExportDialog({ session, messages, onClose }: { session: SessionView; messages: ChatMessage[]; onClose: () => void }) {
  const [selected, setSelected] = useState(new Set(messages.map((message) => message.id)));
  const [format, setFormat] = useState<'json' | 'txt' | 'markdown' | 'xlsx' | 'csv'>('markdown');
  const [result, setResult] = useState('');
  const toggle = (id: string) => setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const run = async () => {
    const exported = await window.daysCom.exportSession(session.id, [...selected], format);
    if (exported) setResult(`已导出 ${exported.count} 条消息：${exported.path}`);
  };
  return <div className="dialog-backdrop"><section className="feature-editor export-dialog" role="dialog" aria-label="导出会话"><header><h3>导出“{session.title}”</h3><button className="icon-button" onClick={onClose}>×</button></header><label>格式<select value={format} onChange={(event) => setFormat(event.target.value as typeof format)}>{['json','txt','markdown','xlsx','csv'].map((value) => <option key={value}>{value}</option>)}</select></label><div className="export-message-list">{messages.map((message) => <label key={message.id}><input type="checkbox" checked={selected.has(message.id)} onChange={() => toggle(message.id)} /><span>{message.role === 'user' ? '你' : 'AI'} · {message.contentMarkdown.slice(0,100)}</span></label>)}</div>{result && <p className="form-notice">{result}</p>}<footer><span /><button className="secondary-button" onClick={onClose}>关闭</button><button className="primary-button" disabled={!selected.size} onClick={run}>导出所选消息</button></footer></section></div>;
}
