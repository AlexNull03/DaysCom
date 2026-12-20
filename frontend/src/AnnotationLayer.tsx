import type { ReaderAnnotation } from '@dayscom/contracts';
import { useEffect, useRef, useState } from 'react';

export type AnnotationTool = 'select' | 'ink' | 'eraser' | 'text';

interface Props {
  documentId: string;
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  zoom: number;
  tool: AnnotationTool;
  color: string;
  strokeWidth: number;
  annotations: ReaderAnnotation[];
  onSave: (annotation: ReaderAnnotation) => void;
  onErase: (annotation: ReaderAnnotation) => void;
}

export function AnnotationLayer({ documentId, pageNumber, pageWidth, pageHeight, zoom, tool, color, strokeWidth, annotations, onSave, onErase }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [stroke, setStroke] = useState<ReaderAnnotation | null>(null);
  const strokeRef = useRef<ReaderAnnotation | null>(null);
  const pageAnnotations = annotations.filter((annotation) => annotation.pageNumber === pageNumber);

  const draw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(pageWidth * zoom * ratio);
    canvas.height = Math.round(pageHeight * zoom * ratio);
    canvas.style.width = `${pageWidth * zoom}px`;
    canvas.style.height = `${pageHeight * zoom}px`;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(ratio * zoom, 0, 0, ratio * zoom, 0, 0);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    for (const annotation of [...pageAnnotations.filter((item) => item.type === 'ink'), ...(stroke ? [stroke] : [])]) {
      const points = annotation.data.points || [];
      if (points.length < 2) continue;
      context.beginPath();
      context.strokeStyle = annotation.data.color || '#4f46e5';
      context.globalAlpha = annotation.data.opacity ?? 1;
      context.lineWidth = annotation.data.width || 2;
      points.forEach((point, index) => {
        const y = pageHeight - point[1];
        if (index === 0) context.moveTo(point[0], y);
        else context.lineTo(point[0], y);
      });
      context.stroke();
    }
    context.globalAlpha = 1;
  };

  useEffect(draw, [annotations, stroke, pageWidth, pageHeight, zoom, pageNumber]);

  const position = (event: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect();
    return [(event.clientX - rect.left) / zoom, pageHeight - (event.clientY - rect.top) / zoom];
  };

  const pointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const point = position(event);
    if (tool === 'ink') {
      event.currentTarget.setPointerCapture(event.pointerId);
      const annotation: ReaderAnnotation = {
        id: `ann_${crypto.randomUUID()}`, documentId, pageNumber, type: 'ink',
        data: { points: [point], color, width: strokeWidth, opacity: 0.9 },
      };
      strokeRef.current = annotation;
      setStroke(annotation);
    } else if (tool === 'eraser') {
      const hit = [...pageAnnotations].reverse().find((annotation) => hitAnnotation(annotation, point, pageHeight, zoom));
      if (hit) onErase(hit);
    } else if (tool === 'text') {
      onSave({
        id: `ann_${crypto.randomUUID()}`, documentId, pageNumber, type: 'text',
        data: { x: point[0], y: point[1], width: 220, height: 70, text: '文本批注', fontSize: 16, color: '#7c2d12', background: '#fef3c7' },
      });
    }
  };

  const pointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const current = strokeRef.current;
    if (!current || tool !== 'ink') return;
    const point = position(event);
    const points = current.data.points || [];
    const previous = points.at(-1);
    if (previous && Math.hypot(point[0] - previous[0], point[1] - previous[1]) < 0.8) return;
    const updated = { ...current, data: { ...current.data, points: [...points, point] } };
    strokeRef.current = updated;
    setStroke(updated);
  };

  const pointerUp = () => {
    const current = strokeRef.current;
    if (current && (current.data.points?.length || 0) >= 2) onSave(current);
    strokeRef.current = null;
    setStroke(null);
  };

  return <div className="annotation-layer" style={{ width: pageWidth * zoom, height: pageHeight * zoom }}>
    {pageAnnotations.filter((annotation) => annotation.type !== 'ink').map((annotation) => {
      const data = annotation.data;
      const style = {
        left: (data.x || 0) * zoom,
        top: (pageHeight - (data.y || 0) - (data.height || 0)) * zoom,
        width: (data.width || 200) * zoom,
        height: (data.height || 100) * zoom,
      };
      return annotation.type === 'text'
        ? <div key={annotation.id} className="text-annotation" contentEditable={tool === 'select'} suppressContentEditableWarning onBlur={(event) => onSave({ ...annotation, data: { ...data, text: event.currentTarget.textContent || '' } })} style={{ ...style, color: data.color, background: data.background, fontSize: (data.fontSize || 16) * zoom, pointerEvents: tool === 'select' ? 'auto' : 'none' }}>{data.text}</div>
        : <img key={annotation.id} className="image-annotation" style={style} src={data.dataUrl || `data:image/png;base64,${data.base64}`} alt="图片批注" />;
    })}
    <canvas ref={canvasRef} data-testid="annotation-canvas" className={`annotation-canvas tool-${tool}`} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} />
  </div>;
}

function hitAnnotation(annotation: ReaderAnnotation, point: [number, number], pageHeight: number, zoom: number): boolean {
  const data = annotation.data;
  if (annotation.type === 'ink') {
    const points = data.points || [];
    for (let index = 1; index < points.length; index += 1) {
      if (distanceToSegment(point, points[index - 1]!, points[index]!) <= Math.max(5, (data.width || 2) + 4 / zoom)) return true;
    }
    return false;
  }
  const x = data.x || 0;
  const y = data.y || 0;
  return point[0] >= x && point[0] <= x + (data.width || 200) && point[1] >= y && point[1] <= y + (data.height || 100);
}

function distanceToSegment(point: [number, number], start: [number, number], end: [number, number]): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  if (dx === 0 && dy === 0) return Math.hypot(point[0] - start[0], point[1] - start[1]);
  const amount = Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(point[0] - (start[0] + amount * dx), point[1] - (start[1] + amount * dy));
}
