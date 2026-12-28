import React, { useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const toolNames = {
  browser_action: '浏览器操作', browser_task: 'Browser Use 网页任务', browser_vision: '挂载模型读图',
  browser_act_view: '操作并查看新画面', browser_view: '查看当前网页画面', browser_analyze_image: '委派网页图片分析', video_position: '读取视频进度', video_analyze: '分析视频',
  document_analyze: '分析文档', video_companion: '视频伴看', document_companion: '文档伴读',
  research_summary: '联网整理', reader_current_page: '读取当前页', net_provider_search: '联网搜索',
  scene_capture:'提取场景素材', image_mask:'生成遮盖副本', scene_wait:'等待场景变化', web_companion:'网页伴览', recent_state:'状态管家', reader_pages:'读取 PDF 指定页',
};
const statuses = {superseded:'已更新', running:'运行中', completed:'已完成', interrupted:'已中断', failed:'失败'};
const visionRoutes = {
  local:'截图已保存', mounted_pending:'已准备交给挂载模型', mounted:'挂载模型读图',
  specialist:'图片用途模型读图', specialist_timeout:'图片用途模型读图超时', unavailable:'读图不可用',
};
const markdownComponents = {
  img: ({alt}) => <span>{alt || '图片'}</span>,
  a: ({children}) => <span className="message-source">{children}</span>,
};

// A web run has one answer record and may span several user messages.
// Render the stored speaker changes without copying messages into the answer.
export function chronologicalRows(rows) {
  const users=new Map(rows.filter(row=>row.role==='user').map(row=>[row.id,row]));
  const inline=new Set();
  for(const row of rows) {
    for(const b of row.blocks || []) if(b.kind==='followup' && users.has(b.key)) inline.add(b.key);
  }
  if(!inline.size) return rows;
  const result=[];
  for(const row of rows) {
    if(inline.has(row.id)) continue;
    if(!row.blocks?.some(b=>b.kind==='followup')) { result.push(row); continue; }
    let segment=[],offset=0;
    const complete=key=>{
      const body=segment.filter(b=>b.kind==='text').map(b=>b.text).join('');
      if(segment.length) result.push({...row,id:row.id+'-'+key,status:'completed',error:null,
        body,blocks:segment,run_id:null,usage:null});
      offset+=body.length;
      segment=[];
    };
    for(const block of row.blocks) {
      if(block.kind!=='followup') segment.push(block);
      else if(inline.delete(block.key)) {complete(block.key);result.push(users.get(block.key));}
    }
    result.push({...row,body:row.body.slice(offset),blocks:segment});
  }
  return result;
}

export function MessageBody({ row, conversation }) {
  const [problem,fail] = useState('');
  const [preview,setPreview]=useState(null);
  const blocks = [...(row.blocks || [])];
  const text=blocks.filter(item=>item.kind==='text').map(item=>item.text).join('');
  if (row.body && row.body.length>text.length && row.body.startsWith(text)) {
    // A final message can arrive with a timeline that still describes a prefix.
    const last=blocks.at(-1);
    const tail=row.body.slice(text.length);
    if (last?.kind==='text') blocks[blocks.length-1]={...last,text:last.text+tail};
    else blocks.push({kind:'text',text:tail});
  }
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
    if (item.kind === 'tool' || item.kind==='diagnostic') {
      const route=visionRoutes[item.output?.data?.vision_route];
      return <details className="message-step" key={item.key || index}>
      <summary>{item.role ? item.role+' · ' : ''}{item.name==='scene_capture' && item.inputs?.source==='browser' &&
        item.output?.data?.vision_route==='local' ? '保存网页截图' : toolNames[item.name] || item.name}<small>{statuses[item.status]}</small></summary>
      <p>{item.status==='superseded'?'画面更新':item.code || '执行状态'} · {statuses[item.status]}</p>
      {route && item.name!=='browser_vision' && <p>{route}</p>}
      {item.elapsed_ms != null && <p>耗时 {(item.elapsed_ms/1000).toFixed(2)} 秒</p>}
      {item.detail && <p>{item.detail}</p>}
      <dl className="tool-record"><dt>参数（脱敏）</dt><dd><pre>{item.inputs?JSON.stringify(item.inputs,null,2):'旧记录未保存'}</pre></dd>
        <dt>输出（脱敏）</dt><dd><pre>{item.output?JSON.stringify(item.output,null,2):item.status==='running'?'等待返回':'未记录'}</pre></dd></dl>
      </details>;
    }
    if (item.kind === 'summary' && item.text) return <details className="message-step" key={index}>
      <summary>思考摘要</summary><p>{item.text}</p>
    </details>;
    if (item.kind !== 'text' || !item.text) return null;
    return <div className="message-text" key={index}>
      {row.role === 'user' ? item.text : <Markdown skipHtml remarkPlugins={[remarkGfm]} components={markdownComponents}>{item.text}</Markdown>}
    </div>;
  });
}
