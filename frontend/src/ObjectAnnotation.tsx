import type { ReaderAnnotation } from '@dayscom/contracts';
import { useEffect, useRef, useState } from 'react';
import type { AnnotationTool } from './AnnotationLayer';

interface Props {
  annotation: ReaderAnnotation;
  pageHeight: number;
  zoom: number;
  tool: AnnotationTool;
  onSave: (annotation: ReaderAnnotation) => void;
}

type Action = 'drag' | 'resize';

export function ObjectAnnotation({ annotation, pageHeight, zoom, tool, onSave }: Props) {
  const [current, setCurrent] = useState(annotation);
  const currentRef = useRef(annotation);
  const cleanup = useRef<(() => void) | null>(null);
  const action = useRef<{ type: Action; x: number; y: number; data: ReaderAnnotation['data'] } | null>(null);
  useEffect(() => { setCurrent(annotation); currentRef.current = annotation; }, [annotation]);
  useEffect(() => () => cleanup.current?.(), []);
  const data = current.data;
  const rotation = data.rotation || 0;
  const style = {
    left: (data.x || 0) * zoom,
    top: (pageHeight - (data.y || 0) - (data.height || 0)) * zoom,
    width: (data.width || 200) * zoom,
    height: (data.height || 100) * zoom,
    transform: `rotate(${-rotation}deg)`,
    pointerEvents: tool === 'select' ? 'auto' as const : 'none' as const,
  };

  const start = (event: React.PointerEvent<HTMLButtonElement>, type: Action) => {
    if (tool !== 'select') return;
    event.preventDefault();
    event.stopPropagation();
    cleanup.current?.();
    action.current = { type, x: event.clientX, y: event.clientY, data: { ...current.data } };
    const move = (pointer: PointerEvent) => {
      const active = action.current;
      if (!active) return;
      const dx = (pointer.clientX - active.x) / zoom;
      const dy = (pointer.clientY - active.y) / zoom;
      const initial = active.data;
      const nextData = active.type === 'drag'
        ? { ...initial, x: (initial.x || 0) + dx, y: (initial.y || 0) - dy }
        : { ...initial, width: Math.max(30, (initial.width || 200) + dx), height: Math.max(24, (initial.height || 100) + dy), y: (initial.y || 0) - dy };
      setCurrent((value) => {
        const next = { ...value, data: nextData };
        currentRef.current = next;
        return next;
      });
    };
    const finish = () => {
      if (!action.current) return;
      action.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      cleanup.current = null;
      onSave(currentRef.current);
    };
    cleanup.current = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const rotate = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const next = { ...current, data: { ...current.data, rotation: (rotation + 90) % 360 } };
    setCurrent(next);
    currentRef.current = next;
    onSave(next);
  };

  return <div className={`object-annotation ${annotation.type === 'text' ? 'text-annotation' : 'image-annotation'}`} style={style}>
    {annotation.type === 'text'
      ? <div className="text-annotation-content" contentEditable={tool === 'select'} suppressContentEditableWarning onBlur={(event) => {
          const next = { ...current, data: { ...current.data, text: event.currentTarget.textContent || '' } };
          setCurrent(next);
          currentRef.current = next;
          onSave(next);
        }} style={{ color: data.color, background: data.background, fontSize: (data.fontSize || 16) * zoom }}>{data.text}</div>
      : <img src={data.dataUrl || `data:image/png;base64,${data.base64}`} alt="图片批注" draggable={false} />}
    {tool === 'select' && <>
      <button className="object-handle drag-handle" aria-label={`拖动${annotation.type === 'text' ? '文本' : '图片'}批注`} onPointerDown={(event) => start(event, 'drag')}>↕</button>
      <button className="object-handle rotate-handle" aria-label={`旋转${annotation.type === 'text' ? '文本' : '图片'}批注`} onClick={rotate}>↻</button>
      <button className="object-handle resize-handle" aria-label={`调整${annotation.type === 'text' ? '文本' : '图片'}批注大小`} onPointerDown={(event) => start(event, 'resize')}>◢</button>
    </>}
  </div>;
}
