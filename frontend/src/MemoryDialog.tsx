import { useEffect, useState } from 'react';

export function MemoryDialog({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<any[]>([]);
  const refresh = () => window.daysCom.listMemories().then(setItems);
  useEffect(() => { void refresh(); }, []);
  return <div className="dialog-backdrop"><section className="feature-editor" role="dialog" aria-label="记忆管理"><header><h3>三级记忆</h3><button className="icon-button" onClick={onClose}>×</button></header><p className="settings-note">Agent 保存的长期偏好和共同经历。层级为 latest / former1 / former2，记忆不会随会话导出。</p><div className="memory-list">{items.map((item) => <article key={item.id}><span>{item.layer} · 重要度 {item.importance}</span><p>{item.summary}</p><button className="text-button danger" onClick={async () => { await window.daysCom.deleteMemory(item.id); await refresh(); }}>删除</button></article>)}{!items.length && <div className="empty-state">还没有长期记忆。</div>}</div><footer><span /><button className="primary-button" onClick={onClose}>完成</button></footer></section></div>;
}
