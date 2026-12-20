import type { AnnotationState, ReaderAnnotation, ReaderDocument } from '@dayscom/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Document as PdfDocument, Page as PdfPage, pdfjs } from 'react-pdf';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'react-pdf/dist/Page/TextLayer.css';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import { AnnotationLayer, type AnnotationTool } from './AnnotationLayer';
import { ContinuousPages } from './ContinuousPages';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

function decodeBase64(value: string): Uint8Array {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function ReaderPage() {
  const [documents, setDocuments] = useState<ReaderDocument[]>([]);
  const [document, setDocument] = useState<ReaderDocument | null>(null);
  const [instanceId, setInstanceId] = useState('');
  const [pdfData, setPdfData] = useState<Uint8Array | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [annotationState, setAnnotationState] = useState<AnnotationState>({ annotations: [], version: 0, cursor: 0, canUndo: false, canRedo: false });
  const [tool, setTool] = useState<AnnotationTool>('select');
  const [strokeColor, setStrokeColor] = useState('#7c3aed');
  const [strokeWidth, setStrokeWidth] = useState(3);
  const [pageSize, setPageSize] = useState({ width: 0, height: 0 });
  const [notice, setNotice] = useState('');
  const [viewMode, setViewMode] = useState<'single' | 'continuous'>('single');
  const visiblePagesRef = useRef<{ page: number; visibleRatio: number }[]>([]);
  const restorePageRef = useRef<number | null>(null);
  const scrollContainer = useRef<HTMLDivElement>(null);
  const versionRef = useRef(0);
  const annotationQueue = useRef<Promise<void>>(Promise.resolve());
  const imageInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try { setDocuments(await window.daysCom.listReaderDocuments()); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const openDocument = useCallback(async (documentId: string) => {
    setBusy(true);
    setError('');
    try {
      if (instanceId) await window.daysCom.closeReaderDocument(instanceId);
      const [opened, payload, annotations] = await Promise.all([
        window.daysCom.openReaderDocument(documentId),
        window.daysCom.getReaderPdf(documentId),
        window.daysCom.getReaderAnnotations(documentId),
      ]);
      versionRef.current = annotations.version;
      setAnnotationState(annotations);
      setDocument(opened.document);
      setInstanceId(opened.instanceId);
      setPage(opened.document.currentPage);
      setZoom(opened.document.zoom);
      setViewMode(opened.document.viewMode);
      restorePageRef.current = opened.document.viewMode === 'continuous' ? opened.document.currentPage : null;
      setPdfData(decodeBase64(payload.base64));
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }, [instanceId]);

  useEffect(() => () => {
    if (instanceId) void window.daysCom.closeReaderDocument(instanceId);
  }, [instanceId]);

  useEffect(() => {
    if (!instanceId || !document) return;
    const timer = window.setTimeout(() => {
      void window.daysCom.setReaderState(instanceId, page, zoom, viewMode, visiblePagesRef.current).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [instanceId, document, page, zoom, viewMode]);

  const importFiles = async () => {
    setBusy(true);
    setError('');
    try {
      const paths = await window.daysCom.chooseDocuments();
      let lastId = '';
      for (const path of paths) {
        const imported = await window.daysCom.importReaderDocument(path);
        lastId = imported.id;
      }
      await refresh();
      if (lastId) await openDocument(lastId);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };

  const backToLibrary = async () => {
    if (instanceId) await window.daysCom.closeReaderDocument(instanceId);
    setInstanceId('');
    setDocument(null);
    setPdfData(null);
    setAnnotationState({ annotations: [], version: 0, cursor: 0, canUndo: false, canRedo: false });
    versionRef.current = 0;
    setTool('select');
    setNotice('');
    await refresh();
  };

  const acceptAnnotationState = (state: AnnotationState) => {
    versionRef.current = state.version;
    setAnnotationState(state);
  };

  const queueAnnotation = (operation: (version: number) => Promise<AnnotationState>) => {
    annotationQueue.current = annotationQueue.current.then(async () => {
      acceptAnnotationState(await operation(versionRef.current));
      setError('');
    }).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
    return annotationQueue.current;
  };

  const saveAnnotation = (annotation: ReaderAnnotation) => queueAnnotation(
    (version) => window.daysCom.applyReaderAnnotation(annotation.documentId, 'upsert', annotation, version),
  );
  const eraseAnnotation = (annotation: ReaderAnnotation) => queueAnnotation(
    (version) => window.daysCom.applyReaderAnnotation(annotation.documentId, 'delete', annotation, version),
  );
  const undoAnnotation = () => document && queueAnnotation(() => window.daysCom.undoReaderAnnotation(document.id));
  const redoAnnotation = () => document && queueAnnotation(() => window.daysCom.redoReaderAnnotation(document.id));

  const insertImage = (file: File | undefined) => {
    if (!file || !document || !pageSize.width) return;
    if (file.size > 5 * 1024 * 1024) { setError('单张批注图片不能超过 5 MB'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      saveAnnotation({
        id: `ann_${crypto.randomUUID()}`, documentId: document.id, pageNumber: page, type: 'image',
        data: {
          x: Math.max(0, pageSize.width / 2 - 100), y: Math.max(0, pageSize.height / 2 - 75),
          width: 200, height: 150, base64: dataUrl.split(',')[1], dataUrl,
        },
      });
    };
    reader.readAsDataURL(file);
  };

  const makeSearchable = async () => {
    if (!document) return;
    setBusy(true);
    try {
      const result = await window.daysCom.makeReaderSearchable(document.id);
      setNotice(`文字层已生成，共写入 ${result.textBlocks} 个文字块。`);
      await openDocument(document.id);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };

  const exportCombined = async () => {
    if (!document) return;
    setBusy(true);
    try {
      await annotationQueue.current;
      const rendered = await window.daysCom.renderReaderCombined(document.id);
      await window.daysCom.showFileInFolder(rendered.path);
      setNotice(rendered.warnings.length ? `已生成，警告：${rendered.warnings.join('；')}` : '共同渲染 PDF 已生成，并在文件管理器中显示。');
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };

  const scrollToPage = (pageNumber: number) => {
    window.document.querySelector(`[data-reader-page="${pageNumber}"]`)?.scrollIntoView({ block: 'start' });
  };
  const changePage = (pageNumber: number) => {
    setPage(pageNumber);
    if (viewMode === 'continuous') requestAnimationFrame(() => scrollToPage(pageNumber));
  };
  const changeViewMode = (mode: 'single' | 'continuous') => {
    restorePageRef.current = mode === 'continuous' ? page : null;
    setViewMode(mode);
  };
  const onVisiblePages = useCallback((visible: { page: number; visibleRatio: number }[]) => {
    if (restorePageRef.current !== null) return;
    visiblePagesRef.current = visible;
    const best = [...visible].sort((a, b) => b.visibleRatio - a.visibleRatio)[0];
    if (best) setPage((current) => current === best.page ? current : best.page);
  }, []);

  useEffect(() => {
    if (viewMode !== 'continuous' || !pdfData || restorePageRef.current === null) return;
    const target = restorePageRef.current;
    let release = 0;
    const timer = window.setTimeout(() => {
      scrollToPage(target);
      release = window.setTimeout(() => { restorePageRef.current = null; }, 250);
    }, 180);
    return () => { window.clearTimeout(timer); if (release) window.clearTimeout(release); };
  }, [viewMode, pdfData, document?.id]);

  const file = useMemo(() => pdfData ? { data: pdfData } : null, [pdfData]);
  const changeZoom = (value: number) => setZoom(Math.min(3, Math.max(0.5, value)));

  if (!document || !file) return <section className="feature-page reader-library">
    <header className="feature-header"><div><span className="eyebrow">READER</span><h2>阅读</h2><p>所有文档转换为 PDF 后阅读，原文件保持不变</p></div><button className="primary-button" disabled={busy} onClick={importFiles}>{busy ? '正在转换…' : '＋ 导入文档'}</button></header>
    {error && <div className="error-banner">{error}</div>}
    <div className="reader-library-content">
      {documents.length ? <div className="document-grid">{documents.map((item) => <button className="document-card" key={item.id} onClick={() => openDocument(item.id)}><div className="document-cover"><span>PDF</span><strong>{item.name}</strong></div><div className="document-info"><strong>{item.name}</strong><small>{item.pageCount} 页 · 读至第 {item.currentPage} 页</small><small>{item.converter}</small></div></button>)}</div> : <div className="empty-state"><div className="welcome-symbol">阅</div><h3>导入一本书或一份文档</h3><p>支持 PDF、Office、文本、HTML 和常见图片。</p></div>}
    </div>
  </section>;

  return <section className="feature-page reader-page">
    <header className="reader-toolbar"><button className="icon-button" aria-label="返回文档库" onClick={backToLibrary}>‹</button><div className="reader-title"><strong>{document.name}</strong><small>{document.converter}</small></div><div className="reader-controls"><button aria-label="上一页" disabled={page <= 1} onClick={() => changePage(Math.max(1, page - 1))}>‹</button><label><input aria-label="当前页码" type="number" min={1} max={document.pageCount} value={page} onChange={(event) => changePage(Math.min(document.pageCount, Math.max(1, Number(event.target.value))))} /> / {document.pageCount}</label><button aria-label="下一页" disabled={page >= document.pageCount} onClick={() => changePage(Math.min(document.pageCount, page + 1))}>›</button><span className="toolbar-divider" /><button aria-label="缩小" onClick={() => changeZoom(zoom - 0.1)}>−</button><select aria-label="阅读缩放" value={zoom} onChange={(event) => changeZoom(Number(event.target.value))}>{[0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3].map((value) => <option key={value} value={value}>{Math.round(value * 100)}%</option>)}{![0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3].includes(zoom) && <option value={zoom}>{Math.round(zoom * 100)}%</option>}</select><button aria-label="放大" onClick={() => changeZoom(zoom + 0.1)}>＋</button></div></header>
    <div className="reader-annotation-toolbar"><div className="view-tabs">{(['select', 'ink', 'eraser', 'text'] as AnnotationTool[]).map((item) => <button key={item} className={tool === item ? 'selected' : ''} onClick={() => setTool(item)}>{{ select: '选择', ink: '手写', eraser: '擦除', text: '文本' }[item]}</button>)}</div><input aria-label="笔迹颜色" type="color" value={strokeColor} onChange={(event) => setStrokeColor(event.target.value)} /><label>粗细<input aria-label="笔迹粗细" type="range" min={1} max={12} value={strokeWidth} onChange={(event) => setStrokeWidth(Number(event.target.value))} /></label><button onClick={() => imageInput.current?.click()}>插入图片</button><input ref={imageInput} hidden type="file" accept="image/*" onChange={(event) => { insertImage(event.target.files?.[0]); event.target.value = ''; }} /><span className="toolbar-divider" /><button disabled={!annotationState.canUndo} onClick={undoAnnotation}>撤回</button><button disabled={!annotationState.canRedo} onClick={redoAnnotation}>反撤回</button><div className="view-tabs reader-mode-tabs"><button className={viewMode === 'single' ? 'selected' : ''} onClick={() => changeViewMode('single')}>单页</button><button className={viewMode === 'continuous' ? 'selected' : ''} onClick={() => changeViewMode('continuous')}>连续</button></div><span className="annotation-count">本页 {annotationState.annotations.filter((item) => item.pageNumber === page).length} 个批注</span><button className="secondary-button" disabled={busy} onClick={makeSearchable}>扫描件文字识别</button><button className="secondary-button" disabled={busy} onClick={exportCombined}>导出批注 PDF</button></div>
    {notice && <div className="reader-notice">{notice}<button onClick={() => setNotice('')}>×</button></div>}
    {error && <div className="error-banner">{error}</div>}
    <div className="pdf-scroll" ref={scrollContainer}><div className="pdf-page-wrap"><PdfDocument file={file} loading={<div className="pdf-loading">正在加载 PDF…</div>} onLoadError={(reason) => setError(`PDF 加载失败：${reason.message}`)}>{viewMode === 'single' ? <div className="annotation-stage" style={pageSize.width ? { width: pageSize.width * zoom, height: pageSize.height * zoom } : undefined}><PdfPage key={`${document.id}-${page}`} pageNumber={page} scale={zoom} renderAnnotationLayer={false} renderTextLayer={true} onLoadSuccess={(loadedPage) => setPageSize({ width: loadedPage.width, height: loadedPage.height })} onRenderError={(reason) => setError(`页面渲染失败：${reason.message}`)} />{pageSize.width > 0 && <AnnotationLayer documentId={document.id} pageNumber={page} pageWidth={pageSize.width} pageHeight={pageSize.height} zoom={zoom} tool={tool} color={strokeColor} strokeWidth={strokeWidth} annotations={annotationState.annotations} onSave={saveAnnotation} onErase={eraseAnnotation} />}</div> : <ContinuousPages documentId={document.id} pageCount={document.pageCount} currentPage={page} zoom={zoom} tool={tool} color={strokeColor} strokeWidth={strokeWidth} annotations={annotationState.annotations} scrollContainer={scrollContainer} onVisiblePages={onVisiblePages} onSave={saveAnnotation} onErase={eraseAnnotation} />}</PdfDocument></div></div>
    <footer className="reader-status"><span>第 {page} 页，共 {document.pageCount} 页</span><span>文本层可选择 · 批注独立保存，原 PDF 不修改</span></footer>
  </section>;
}
