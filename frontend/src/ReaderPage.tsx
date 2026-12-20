import type { ReaderDocument } from '@dayscom/contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Document as PdfDocument, Page as PdfPage, pdfjs } from 'react-pdf';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'react-pdf/dist/Page/TextLayer.css';
import 'react-pdf/dist/Page/AnnotationLayer.css';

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
      const [opened, payload] = await Promise.all([
        window.daysCom.openReaderDocument(documentId),
        window.daysCom.getReaderPdf(documentId),
      ]);
      setDocument(opened.document);
      setInstanceId(opened.instanceId);
      setPage(opened.document.currentPage);
      setZoom(opened.document.zoom);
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
      void window.daysCom.setReaderState(instanceId, page, zoom).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [instanceId, document, page, zoom]);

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
    await refresh();
  };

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
    <header className="reader-toolbar"><button className="icon-button" aria-label="返回文档库" onClick={backToLibrary}>‹</button><div className="reader-title"><strong>{document.name}</strong><small>{document.converter}</small></div><div className="reader-controls"><button aria-label="上一页" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>‹</button><label><input aria-label="当前页码" type="number" min={1} max={document.pageCount} value={page} onChange={(event) => setPage(Math.min(document.pageCount, Math.max(1, Number(event.target.value))))} /> / {document.pageCount}</label><button aria-label="下一页" disabled={page >= document.pageCount} onClick={() => setPage((value) => Math.min(document.pageCount, value + 1))}>›</button><span className="toolbar-divider" /><button aria-label="缩小" onClick={() => changeZoom(zoom - 0.1)}>−</button><select aria-label="阅读缩放" value={zoom} onChange={(event) => changeZoom(Number(event.target.value))}>{[0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3].map((value) => <option key={value} value={value}>{Math.round(value * 100)}%</option>)}{![0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3].includes(zoom) && <option value={zoom}>{Math.round(zoom * 100)}%</option>}</select><button aria-label="放大" onClick={() => changeZoom(zoom + 0.1)}>＋</button></div></header>
    {error && <div className="error-banner">{error}</div>}
    <div className="pdf-scroll"><div className="pdf-page-wrap"><PdfDocument file={file} loading={<div className="pdf-loading">正在加载 PDF…</div>} onLoadError={(reason) => setError(`PDF 加载失败：${reason.message}`)}><PdfPage key={`${document.id}-${page}`} pageNumber={page} scale={zoom} renderAnnotationLayer={false} renderTextLayer={true} onRenderError={(reason) => setError(`页面渲染失败：${reason.message}`)} /></PdfDocument></div></div>
    <footer className="reader-status"><span>第 {page} 页，共 {document.pageCount} 页</span><span>文本层可选择 · 批注将在本阶段后续步骤开放</span></footer>
  </section>;
}
