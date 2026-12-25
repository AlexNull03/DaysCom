import React, { useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const toolNames = {
  browser_action: '浏览器操作', video_position: '读取视频进度', video_analyze: '分析视频',
  document_analyze: '分析文档', video_companion: '视频伴看', document_companion: '文档伴读',
  research_summary: '联网整理', reader_current_page: '读取当前页', net_provider_search: '联网搜索',
  scene_capture:'提取场景素材', image_mask:'生成遮盖副本', scene_wait:'等待场景变化', web_companion:'网页伴览', recent_state:'状态管家', reader_pages:'读取 PDF 指定页',
};
const statuses = {running:'运行中', completed:'已完成', interrupted:'已中断', failed:'失败'};
const markdownComponents = {
  img: ({alt}) => <span>{alt || '图片'}</span>,
  a: ({children}) => <span className="message-source">{children}</span>,
};

export function MessageBody({ row, conversation }) {
  const [problem,fail] = useState('');
  const [preview,setPreview]=useState(null);
  const blocks = row.blocks?.some(item => item.kind === 'text')
    ? row.blocks : [...(row.blocks || []), ...(row.body ? [{kind:'text',text:row.body}] : [])];
  return blocks.map((item, index) => {
    if (item.kind === 'move') return <p className="binding-label" key={'move-'+item.key}>{item.text}</p>;
    if (item.kind === 'proactive') return <small className="binding-label" key={index}>主动对话唤起</small>;
    if (item.kind === 'scene') return <small className="binding-label" key={index}>共享内容总结</small>;
    if (item.kind === 'evidence') return <div className="message-step" key={index}>
      <button type="button" className="quiet-button" onClick={async () => {
        fail('');
        if (preview?.key===item.key) {setPreview(null);return;}
        try {
          const reply = window.floating ? await window.floating.action('evidence', item.key)
            : await window.desktop.evidence(conversation || row.conversation_id,item.key);
          if (!reply?.ok) fail(reply?.message || '素材无法打开。');
          else if (reply.image) setPreview({key:item.key,url:reply.image,width:reply.width,height:reply.height});
        } catch { fail('素材无法打开。'); }
      }}>{preview?.key===item.key?'收起图片':'查看素材'} · {item.text}</button>
      {preview?.key===item.key && <figure className="evidence-image">
        <img src={preview.url} alt={item.text} />
        <figcaption>{preview.width} × {preview.height} 像素</figcaption>
      </figure>}
      {problem && <small role="alert">{problem}</small>}
    </div>;
    if (item.kind === 'tool' || item.kind==='diagnostic') return <details className="message-step" key={item.key || index}>
      <summary>{item.role ? item.role+' · ' : ''}{toolNames[item.name] || item.name}<small>{statuses[item.status]}</small></summary>
      <p>{item.code || '执行状态'} · {statuses[item.status]}</p>
      {item.elapsed_ms != null && <p>耗时 {(item.elapsed_ms/1000).toFixed(2)} 秒</p>}
      {item.detail && <p>{item.detail}</p>}
      <dl className="tool-record"><dt>参数（脱敏）</dt><dd><pre>{item.inputs?JSON.stringify(item.inputs,null,2):'旧记录未保存'}</pre></dd>
        <dt>输出（脱敏）</dt><dd><pre>{item.output?JSON.stringify(item.output,null,2):item.status==='running'?'等待返回':'未记录'}</pre></dd></dl>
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
