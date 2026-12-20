import React from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const toolNames = {
  browser_action: '浏览器操作', video_position: '读取视频进度', video_analyze: '分析视频',
  document_analyze: '分析文档', video_companion: '视频伴看', document_companion: '文档伴读',
  research_summary: '联网整理', reader_current_page: '读取当前页', net_provider_search: '联网搜索',
};
const statuses = {running:'运行中', completed:'已完成', interrupted:'已中断', failed:'失败'};
const markdownComponents = {
  img: ({alt}) => <span>{alt || '图片'}</span>,
  a: ({children}) => <span className="message-source">{children}</span>,
};

export function MessageBody({ row }) {
  const blocks = row.blocks?.some(item => item.kind === 'text')
    ? row.blocks : [...(row.blocks || []), ...(row.body ? [{kind:'text',text:row.body}] : [])];
  return blocks.map((item, index) => {
    if (item.kind === 'tool') return <details className="message-step" key={index}>
      <summary>{toolNames[item.name] || item.name}<small>{statuses[item.status]}</small></summary>
      <p>{item.code || '执行状态'} · {statuses[item.status]}</p>
    </details>;
    if (item.kind === 'summary' && item.text) return <details className="message-step" key={index}>
      <summary>思考摘要</summary><p>{item.text}</p>
    </details>;
    if (item.kind !== 'text' || !item.text) return null;
    return <div className="message-text" key={index}>
      {row.role === 'user' ? item.text : <Markdown skipHtml remarkPlugins={[remarkGfm]} components={markdownComponents}>{item.text}</Markdown>}
    </div>;
  });
}
