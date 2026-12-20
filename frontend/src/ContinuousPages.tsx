import type { ReaderAnnotation } from '@dayscom/contracts';
import { useEffect, useRef, useState } from 'react';
import { Page as PdfPage } from 'react-pdf';
import { AnnotationLayer, type AnnotationTool } from './AnnotationLayer';

interface Props {
  documentId: string;
  pageCount: number;
  currentPage: number;
  zoom: number;
  tool: AnnotationTool;
  color: string;
  strokeWidth: number;
  annotations: ReaderAnnotation[];
  scrollContainer: React.RefObject<HTMLDivElement | null>;
  onVisiblePages: (pages: { page: number; visibleRatio: number }[]) => void;
  onSave: (annotation: ReaderAnnotation) => void;
  onErase: (annotation: ReaderAnnotation) => void;
}

export function ContinuousPages(props: Props) {
  const containers = useRef(new Map<number, HTMLDivElement>());
  useEffect(() => {
    const scroller = props.scrollContainer.current;
    if (!scroller) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const root = scroller.getBoundingClientRect();
        const visible = [];
        for (const [page, element] of containers.current) {
          const rect = element.getBoundingClientRect();
          const height = Math.max(0, Math.min(rect.bottom, root.bottom) - Math.max(rect.top, root.top));
          const ratio = rect.height > 0 ? Math.min(1, height / rect.height) : 0;
          if (ratio > 0) visible.push({ page, visibleRatio: ratio });
        }
        props.onVisiblePages(visible.sort((a, b) => a.page - b.page));
      });
    };
    update();
    scroller.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [props.scrollContainer, props.pageCount, props.zoom]);

  return <div className="continuous-pages">{Array.from({ length: props.pageCount }, (_, index) => index + 1).map((page) => <ContinuousPage
    key={`${props.documentId}-${page}`} {...props} pageNumber={page}
    ref={(element) => { if (element) containers.current.set(page, element); else containers.current.delete(page); }}
  />)}</div>;
}

interface PageProps extends Props {
  pageNumber: number;
  ref: (element: HTMLDivElement | null) => void;
}

function ContinuousPage({ pageNumber, currentPage, zoom, scrollContainer, ...props }: PageProps) {
  const container = useRef<HTMLDivElement>(null);
  const [render, setRender] = useState(Math.abs(pageNumber - currentPage) <= 1);
  const [size, setSize] = useState({ width: 612, height: 792 });
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]) setRender(entries[0].isIntersecting);
    }, { root: scrollContainer.current, rootMargin: '800px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollContainer]);

  return <div className="continuous-page" data-reader-page={pageNumber} ref={(element) => { container.current = element; props.ref(element); }} style={{ minHeight: size.height * zoom + 20 }}>
    {render ? <div className="annotation-stage" style={{ width: size.width * zoom, height: size.height * zoom }}>
      <PdfPage pageNumber={pageNumber} scale={zoom} renderAnnotationLayer={false} renderTextLayer={true} onLoadSuccess={(page) => setSize({ width: page.width, height: page.height })} />
      <AnnotationLayer documentId={props.documentId} pageNumber={pageNumber} pageWidth={size.width} pageHeight={size.height} zoom={zoom} tool={props.tool} color={props.color} strokeWidth={props.strokeWidth} annotations={props.annotations} onSave={props.onSave} onErase={props.onErase} />
    </div> : <div className="page-placeholder">第 {pageNumber} 页</div>}
  </div>;
}
