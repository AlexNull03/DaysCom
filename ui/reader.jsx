import React, { useEffect, useRef, useState } from 'react';
import {
  ImagePlus, Move, BookOpen, ChevronLeft, ChevronRight, Download, Eraser, FolderOpen, Minus, Pencil, Plus, Redo2,
  Save, Type, Undo2, X,
} from 'lucide-react';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import createWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';
import { unwrap } from './api';
import { ErrorNotice, IconButton, Modal } from './controls';
import { RecentMedia } from './recent-media';

const colors = ['#da4644', '#4864c9', '#e5a62b', '#1e8762', '#25283b'];

function Page({ doc, page, zoom, marks, draft, action, pointer, continuous, notify, recover }) {
  const canvas = useRef(null), root = useRef(null);
  const [box, setBox] = useState(null);
  const [visible, setVisible] = useState(!continuous);
  useEffect(() => {
    if (!continuous) return;
    const observer = new IntersectionObserver(entries => {
      setVisible(entries.some(item => item.isIntersecting));
    }, { rootMargin: '100px' });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [continuous]);
  useEffect(() => {
    if (!continuous) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(item => item.isIntersecting)) notify(page);
    }, { threshold: 0.4 });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [continuous, page]);
  useEffect(() => {
    if (!visible) {
      canvas.current.width = 1;
      canvas.current.height = 1;
      return;
    }
    let cancelled = false, render;
    doc.getPage(page).then(item => {
      if (cancelled) return;
      const reference = item.getViewport({ scale: 1 });
      const ratio = Math.min(window.devicePixelRatio, 2);
      const scale = Math.min(zoom * ratio, 3800 / Math.max(reference.width, reference.height));
      const viewport = item.getViewport({ scale });
      const element = canvas.current;
      element.width = Math.ceil(viewport.width);
      element.height = Math.ceil(viewport.height);
      setBox({ width: reference.width, height: reference.height });
      render = item.render({ canvas: element, canvasContext: element.getContext('2d'), viewport });
      return render.promise;
    }).catch(error => {
      if (!cancelled && error.name !== 'RenderingCancelledException') recover('这一页无法显示。可继续查看其它页。');
    });
    return () => { cancelled = true; render?.cancel(); };
  }, [doc, page, zoom, visible]);

  const dimensions = box ?? { width: 595, height: 842 };
  function point(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    const normalized = (value, lo, size) => Math.min(1, Math.max(0, (value - lo) / size));
    return [normalized(event.clientX, rect.left, rect.width), normalized(event.clientY, rect.top, rect.height)];
  }
  const things = draft?.page === page ? [...marks, draft] : marks;
  return <div className={`pdf-page drawing-${action}`} ref={root} data-page={page}
    style={{ width: dimensions.width * zoom, height: dimensions.height * zoom }}>
    <canvas aria-label={`PDF 第 ${page} 页`} ref={canvas} />
    <svg className="pdf-layer" viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
      aria-label={`第 ${page} 页批注图层`}
      onPointerDown={event => {
        if (!box || action === 'view' || event.button !== 0) return;
        if (['ink','move'].includes(action)) event.currentTarget.setPointerCapture(event.pointerId);
        pointer('down', page, point(event), event.target.dataset.mark);
      }}
      onPointerMove={event => {
        if (['ink','move'].includes(action) && event.currentTarget.hasPointerCapture(event.pointerId)) pointer('move', page, point(event));
      }}
      onPointerUp={event => {
        if (['ink','move'].includes(action) && event.currentTarget.hasPointerCapture(event.pointerId)) pointer('up', page, point(event));
      }} onPointerCancel={() => pointer('cancel', page)}>
      {things.filter(item=>item.type!=='ocr').map(item => item.type === 'ink' ?
        <polyline key={item.id} data-mark={item.id} points={item.points.map(([x, y]) =>
          `${x * dimensions.width},${y * dimensions.height}`).join(' ')} fill="none" stroke={item.color}
          strokeWidth={item.width} strokeLinecap="round" strokeLinejoin="round" /> :
        item.type === 'image' ? <image key={item.id} data-mark={item.id} href={item.src} x={item.x*dimensions.width} y={item.y*dimensions.height}
          width={item.w*dimensions.width} height={item.h*dimensions.height} preserveAspectRatio="none"/> :
        <text key={item.id} fill={item.color} fontSize={item.size} data-mark={item.id}>
          {item.text.split('\n').map((line, index) => <tspan key={index} data-mark={item.id}
            x={item.x * dimensions.width} y={item.y * dimensions.height + index * item.size * 1.18}>{line}</tspan>)}
        </text>)}
    </svg>
  </div>;
}

export default function Reader({ shown, epoch, allowOpen, guard, reference, onResource, onActivity, openServices }) {
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    const refresh = event => { if (event.detail === 'reader') setRefreshKey(key => key + 1); };
    window.addEventListener('dayscom-refresh', refresh);
    return () => window.removeEventListener('dayscom-refresh', refresh);
  }, []);
  const [asset, setAsset] = useState(null), [pdf, setPdf] = useState(null);
  const [page, setPage] = useState(1), [pageInput, setPageInput] = useState('1');
  const [zoom, setZoom] = useState(1), [continuous, setContinuous] = useState(false);
  const [action, setAction] = useState('view'), [color, setColor] = useState(colors[0]);
  const [width, setWidth] = useState(3), [text, setText] = useState(null);
  const [layer, setLayer] = useState([]), [saved, setSaved] = useState([]);
  const [draft, setDraft] = useState(null), [past, setPast] = useState([]), [future, setFuture] = useState([]);
  const [problem, setProblem] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState('');
  const ink = useRef(null), scroller = useRef(null);
  const file = useRef(null), dragging = useRef(null);
  const [selected, select] = useState('');
  const [toolsVisible,setToolsVisible]=useState(true), [history,setHistory]=useState(false);
  const dirty = !!asset && layer !== saved && JSON.stringify(layer)!==JSON.stringify(saved);
  useEffect(() => {
    if (asset && pdf) onActivity?.({id:asset.id, page, pages:pdf.numPages});
  }, [asset, pdf, page]);
  useEffect(() => {
    reference.current = async () => {
      if (!pdf || !asset) throw new Error('请先打开可读的文档。');
      if (layer.length || saved.length) await call('share-marks',{id:asset.id,layer});
      const current = await pdf.getPage(page);
      const content = await current.getTextContent();
      const recognized=layer.find(item=>item.type==='ocr' && item.page===page);
      return { id:asset.id, page, pages:pdf.numPages, text:(recognized?recognized.words.map(word=>word.text).join(' '):content.items.map(item=>item.str).join(' ')).slice(0,12000),
        annotations:layer.filter(m=>m.page===page && m.type!=='ocr').slice(0,100).map(({src,...item}) => item.type==='ink' ? {type:'ink',color:item.color,points:item.points.slice(0,3)} : item) };
    };
    return () => { reference.current = null; };
  },[asset,pdf,page,layer]);
  const call = (operation, params) => window.desktop.reader(operation, params ?? {}, epoch).then(unwrap);

  useEffect(() => {
    if (!asset) return;
    GlobalWorkerOptions.workerPort ??= new createWorker();
    const job = getDocument({ data: asset.bytes.slice(), isEvalSupported: false, useSystemFonts: true });
    let active = true;
    job.onPassword = () => {
      if (active) setProblem('当前阅读器无法解锁有密码的 PDF。');
      void job.destroy().catch(() => {});
    };
    job.promise.then(doc => {
      if (!active) return;
      if (doc.numPages > 2500) throw new Error('当前最多打开 2500 页。');
      const position=Math.max(1,Math.min(asset.position || 1,doc.numPages));
      setPage(position); setPageInput(String(position)); setPdf(doc);
    }).catch(error => {
      if (active && !error.message.includes('destroy')) setProblem('PDF 无法加载。请检查文件是否加密、损坏或过大。');
    });
    return () => { active = false; void job.destroy().catch(() => {}); };
  }, [asset]);

  useEffect(()=>{
    if (asset?.historyId && pdf) call('position',{id:asset.historyId,position:page}).catch(()=>{});
  },[asset,pdf,page]);

  async function allowed() {
    if (!dirty) return true;
    return window.desktop.confirm('尚未保存的批注', '放弃本次未保存的批注？', '你可以取消此操作，然后点击保存批注。');
  }
  useEffect(()=>{
    guard.current=allowed;
    return ()=>{ if (guard.current===allowed) guard.current=null; };
  },[guard,dirty]);

  async function work(label, operation) {
    if (busy) return;
    setBusy(label); setProblem(''); setNotice('');
    try { await operation(); }
    catch (error) { setProblem(error.message); }
    finally { setBusy(''); }
  }

  function reset(next) {
    onResource(next?.id || null);
    const marks = next?.layer ?? [];
    ink.current = null;
    setDraft(null); setLayer(marks); setSaved(marks); setPast([]); setFuture([]);
    setPage(1); setPageInput('1'); setPdf(null); setAsset(next);
  }
  const open = () => work('正在打开…', async () => {
    if (!await allowed()) return;
    const next = await call('open');
    if (next) reset(next);
  });
  const close = () => work('正在关闭…', async () => {
    if (!await allowed()) return;
    await call('close', { id: asset.id });
    reset(null);
  });

  function apply(next) {
    setPast([...past.slice(-29), layer]);
    setFuture([]);
    setLayer(next);
  }

  function jump(number, scroll = true, useContinuous = continuous) {
    if (!pdf || !Number.isInteger(number) || number < 1 || number > pdf.numPages) {
      if (scroll && pdf) setProblem(`页码须在 1 到 ${pdf.numPages} 之间。`);
      return;
    }
    setPage(number);
    setPageInput(String(number));
    if (useContinuous && scroll) requestAnimationFrame(() => {
      const region = scroller.current;
      const item = region?.querySelector(`[data-page="${number}"]`);
      if (item) region.scrollTop = item.offsetTop - region.offsetTop - 12;
    });
    else if (scroll && scroller.current) scroller.current.scrollTop = 0;
  }

  function pointer(event, currentPage, point, id) {
    if (busy) return;
    if (action === 'move') {
      if (event === 'down') {
        const mark = layer.find(m=>m.id===id && m.type!=='ink');
        select(mark?.id || ''); dragging.current = mark ? {mark,point} : null;
      } else if (dragging.current && event === 'up') {
        const {mark,point:start} = dragging.current;
        const x = Math.max(0,Math.min(1-(mark.w || 0),mark.x + point[0]-start[0]));
        const y = Math.max(0,Math.min(1-(mark.h || 0),mark.y + point[1]-start[1]));
        apply(layer.map(m=>m.id === mark.id?{...m,x,y}:m));
        dragging.current = null;
      } else if (event === 'cancel') dragging.current = null;
      return;
    }
    if (event === 'cancel') { ink.current = null; setDraft(null); return; }
    if (action === 'erase' && event === 'down') {
      if (id) apply(layer.filter(mark => mark.id !== id));
    } else if (action === 'text' && event === 'down') {
      const original = layer.find(mark => mark.id === id && mark.type === 'text');
      setText(original ?? { id: crypto.randomUUID(), type: 'text', page: currentPage, x: point[0],
        y: point[1], size: 16, color, text: '' });
    } else if (action === 'ink') {
      if (event === 'down') {
        ink.current = { type: 'ink', id: crypto.randomUUID(), width, color, page: currentPage, points: [point] };
        setDraft(ink.current);
      } else if (ink.current && event === 'move' && ink.current.points.length < 1599) {
        ink.current = { ...ink.current, points: [...ink.current.points, point] };
        setDraft(ink.current);
      } else if (ink.current && event === 'up') {
        apply([...layer, { ...ink.current, points: [...ink.current.points, point] }]);
        ink.current = null;
        setDraft(null);
      }
    }
  }

  async function insertImage(source) {
    if (!source) return;
    await work('正在插入图片…', async () => {
      if (source.size>10*1024*1024 || !['image/png','image/jpeg','image/webp'].includes(source.type)) throw new Error('请选择 10 MiB 内的 PNG、JPEG 或 WebP。');
      const bitmap = await createImageBitmap(source);
      const scale = Math.min(1,900 / Math.max(bitmap.width,bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1,Math.round(bitmap.width*scale)); canvas.height = Math.max(1,Math.round(bitmap.height*scale));
      const ctx = canvas.getContext('2d'); ctx.fillStyle='white'; ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height); bitmap.close();
      const box = (await pdf.getPage(page)).getViewport({scale:1});
      const ratio = (canvas.height / canvas.width) * (box.width / box.height);
      const w=Math.min(.35,.55/ratio), h=w*ratio;
      const mark = {id:crypto.randomUUID(),page,type:'image',x:.12,y:.12,w,h,color,src:canvas.toDataURL('image/jpeg',.83)};
      if (new Blob([JSON.stringify([...layer,mark])]).size>1000000) throw new Error('图层已接近 1 MB 上限，请使用较小图片。');
      apply([...layer,mark]);select(mark.id);setAction('move');
    });
  }
  async function recognize() {
    await work('正在本机识别当前页…',async()=>{
      const current = await pdf.getPage(page);
      const text = await current.getTextContent();
      if (text.items.some(item=>item.str?.trim())) throw new Error('当前页已有文字层，可直接使用。');
      const canvas=document.createElement('canvas');
      const box=current.getViewport({scale:1});
      const viewport=current.getViewport({scale:Math.min(3,2400/Math.max(box.width,box.height))});
      canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
      await current.render({canvas,canvasContext:canvas.getContext('2d'),viewport}).promise;
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const words=await call('ocr',{id:asset.id,bytes:new Uint8Array(await blob.arrayBuffer())});
      if(!words?.length) throw new Error('这一页未识别到文字，请检查语言包和扫描清晰度。');
      const next=[...layer.filter(item=>item.type!=='ocr'||item.page!==page),{type:'ocr',id:crypto.randomUUID(),page,color,words}];
      if(new Blob([JSON.stringify(next)]).size>1000000) throw new Error('识别层超出存储上限，请分批导出。');
      apply(next);setNotice('已生成本页文字层，导出 PDF 后可搜索和复制。');
    });
  }
  const recognized=layer.find(item=>item.type==='ocr' && item.page===page);
  const selectedMark=layer.find(m=>m.id===selected && m.page===page);
  function resize(scale) {
    const m=selectedMark;
    if (!m) return;
    const factor=m.type==='image'?Math.min(scale,(1-m.x)/m.w,(1-m.y)/m.h):scale;
    const updated=m.type==='image'?{...m,w:m.w*factor,h:m.h*factor}:{...m,size:Math.min(32,Math.max(9,m.size*scale))};
    apply(layer.map(item=>item.id===m.id?updated:item));
  }
  const pages = pdf ? continuous ? Array.from({ length: pdf.numPages }, (_, i) => i + 1) : [page] : [];
  const actions = [['view', '阅读'], ['ink', '手写', Pencil], ['erase', '擦除笔画或文本', Eraser], ['text', '文本批注', Type], ['move','移动对象',Move]];
  return <section className="reader-pane" hidden={!shown} aria-label="PDF 阅读">
    <div className="reader-top">
      <div className="header-leading"><BookOpen size={17} /><strong className="ellipsis" title={asset?.name}>{asset?.name ?? '本地文档'}</strong></div>
      <div className="button-line"><button className="button button--small" type="button" onClick={open} disabled={!!busy || !allowOpen}>
        <FolderOpen size={16} />打开文档</button>
        <button className="button button--small" disabled={!allowOpen || !!busy} onClick={()=>setHistory(true)}>阅读历史</button>
        {asset && <IconButton icon={X} label="关闭文档" onClick={close} disabled={!!busy} />}</div>
    </div>
    <ErrorNotice message={problem} onClose={() => setProblem('')} />
    {busy && <p className="muted" role="status">{busy}</p>}
    {notice && <p className="text-ok" role="status">{notice}</p>}
    {pdf ? <>
      <div className="reader-tools" aria-label="阅读控件">
        <IconButton icon={ChevronLeft} label="上一页" disabled={page <= 1} onClick={() => jump(page - 1)} />
        <form onSubmit={e => { e.preventDefault(); jump(Number(pageInput)); }}>
          <input className="page-field" aria-label="页码" inputMode="numeric" value={pageInput} onChange={e => setPageInput(e.target.value)} />
        </form><span className="muted">/ {pdf.numPages}</span>
        <IconButton icon={ChevronRight} label="下一页" disabled={page >= pdf.numPages} onClick={() => jump(page + 1)} />
        <IconButton icon={Minus} label="缩小 PDF" onClick={() => setZoom(Math.max(.35, zoom - .15))} />
        <button className="quiet-button" onClick={() => setZoom(1)} title="恢复 100%">{Math.round(zoom * 100)}%</button>
        <IconButton icon={Plus} label="放大 PDF" onClick={() => setZoom(Math.min(3, zoom + .15))} />
        <button className="button button--small" onClick={() => {
          setContinuous(!continuous);
          jump(page, true, !continuous);
        }}>{continuous ? '逐页翻页' : '连续滚动'}</button>
        <button className="button button--small" aria-expanded={toolsVisible} onClick={()=>setToolsVisible(!toolsVisible)}>
          {toolsVisible?'折叠批注工具':'展开批注工具'}</button>
      </div>
      {toolsVisible && <div className="reader-tools" aria-label="批注控件">
        {actions.map(([key, label, Icon]) => <button className="button button--small" aria-pressed={key === action}
          key={key} type="button" onClick={() => setAction(key)}>{Icon && <Icon size={14} />}{label}</button>)}
        <button className="button button--small" title="在 Windows 本机识别扫描页" disabled={!!busy || !!recognized} onClick={recognize}>识别本页文字</button>
        <button className="quiet-button" type="button" onClick={openServices}>文档解析设置</button>
        <input type="file" hidden accept="image/png,image/jpeg,image/webp" ref={file} onChange={e=>{insertImage(e.target.files[0]);e.target.value='';}}/>
        <button className="button button--small" onClick={()=>file.current.click()}><ImagePlus size={14}/>插入图片</button>
        {action==='move' && selectedMark && <><button className="button button--small" onClick={()=>resize(1.15)}>放大对象</button>
          <button className="button button--small" onClick={()=>resize(.85)}>缩小对象</button></>}
        {action !== 'view'  && action !== 'erase' && <label><span className="sr-only">颜色</span>
          <select value={color} onChange={e => setColor(e.target.value)}>
            {colors.map((value, index) => <option value={value} key={value}>{['红', '蓝', '金', '绿', '墨'][index]}</option>)}
          </select></label>}
        {action === 'ink' && <label><span className="sr-only">笔宽</span><select value={width} onChange={e => setWidth(Number(e.target.value))}>
          {[1, 3, 5, 9].map(value => <option key={value} value={value}>{value} pt</option>)}</select></label>}
        <IconButton icon={Undo2} label="撤回" disabled={!past.length || !!busy} onClick={() => {
          setFuture([layer, ...future]); setLayer(past.at(-1)); setPast(past.slice(0, -1));
        }} />
        <IconButton icon={Redo2} label="反撤回" disabled={!future.length || !!busy} onClick={() => {
          setPast([...past, layer]); setLayer(future[0]); setFuture(future.slice(1));
        }} />
        <button className="button button--small" disabled={!!busy || !dirty} onClick={() => work('正在保存批注…', async () => {
          await call('save', { id: asset.id, layer }); setSaved(layer); setNotice('批注已保存。');
        })}><Save size={15} />保存批注</button>
        <button className="button button--small" disabled={!!busy} onClick={() => work('正在合成 PDF…', async () => {
          const out = await call('export', { id: asset.id, layer });
          if (out) setNotice(`已导出 ${out.name}`);
        })}><Download size={15} />导出带批注的 PDF</button>
        <button className="button button--small" disabled={!!busy} onClick={()=>work('正在导出工程…',async()=>{
          const result=await call('save-project',{id:asset.id,layer}); if (result) setNotice('已导出 '+result.name);
        })}>导出批注工程</button>
        <button className="button button--small" disabled={!!busy} onClick={()=>work('正在导入工程…',async()=>{
          const result=await call('load-project',{id:asset.id}); if (result) apply(result);
        })}>导入批注工程</button>
        {dirty && <small className="muted">批注未保存</small>}
      </div>}
      {recognized && <details className="ocr-text"><summary>查看识别结果 · 第 {page} 页</summary><p>{recognized.words.map(w=>w.text).join(' ')}</p></details>}
      <div className="pdf-scroll" ref={scroller}>
        {pages.map(number => <Page key={`${asset.id}/${continuous}/${number}/${refreshKey}`} doc={pdf} page={number} zoom={zoom}
          marks={layer.filter(mark => mark.page === number)} draft={draft} action={action} pointer={pointer}
          notify={number => jump(number, false)} recover={setProblem} continuous={continuous} />)}
      </div>
    </> : <div className="video-empty"><BookOpen size={35} /><h1>阅读文档与图片</h1>
      <p>{asset && !problem ? '正在载入文档…' : '支持 PDF、Office 文档、文本和常见图片。'}</p></div>}
    {history && <RecentMedia kind="reader" call={call} close={()=>setHistory(false)} reopen={async id=>{
      if (!await allowed()) return false;
      const next=await call('reopen',{id}); if (next) reset(next); return !!next;
    }}/>}
    {text && <Modal title="文本批注" onClose={() => setText(null)}>
      <form onSubmit={e => {
        e.preventDefault();
        if (!text.text.trim()) return;
        apply([...layer.filter(mark => mark.id !== text.id), text]); setText(null);
      }}>
        <label>批注内容<textarea rows={4} value={text.text} maxLength={500} onChange={e => setText({ ...text, text: e.target.value })} /></label>
        <div className="button-line justify-end"><button className="button button--primary" disabled={!text.text.trim()}>插入文字</button></div>
      </form>
    </Modal>}
  </section>;
}
