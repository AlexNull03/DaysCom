import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';

export function IconButton({ label, icon: Icon, className = '', ...props }) {
  return <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} {...props}>
    <Icon size={17} strokeWidth={1.75} aria-hidden="true" />
  </button>;
}

export function Modal({ title, onClose, children, wide = false }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => { if (element.open) element.close(); };
  }, []);
  return <dialog className={wide ? 'dialog dialog--wide' : 'dialog'} ref={dialog}
    aria-label={title} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="dialog-head"><h2>{title}</h2><IconButton icon={X} label="关闭" onClick={onClose} /></header>
    <div className="dialog-body">{children}</div>
  </dialog>;
}

export function Popup({ name, label, open, setOpen, children, className = '' }) {
  const node = useRef(null);
  const button = useRef(null);
  const active = open === name;
  useLayoutEffect(() => {
    if (!active) return;
    const panel = node.current.querySelector('[data-popup-panel]');
    function place() {
      const anchor = button.current.getBoundingClientRect();
      const width = panel.offsetWidth, height = panel.offsetHeight;
      const roomAbove = anchor.top - 13;
      const roomBelow = window.innerHeight - anchor.bottom - 13;
      const up = roomAbove >= height || roomAbove >= roomBelow;
      panel.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))}px`;
      panel.style.top = `${Math.max(8, up ? anchor.top - height - 5 : anchor.bottom + 5)}px`;
    }
    const popupObserver = new ResizeObserver(place);
    popupObserver.observe(panel);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    place();
    return () => {
      popupObserver.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [active]);
  useEffect(() => {
    if (!active) return;
    node.current.querySelector('[data-popup-panel]')?.querySelector('button:not(:disabled), input, select')?.focus();
    function click(event) { if (!node.current?.contains(event.target)) setOpen(null); }
    function key(event) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(null);
        button.current?.focus();
      }
    }
    document.addEventListener('pointerdown', click);
    node.current.addEventListener('keydown', key);
    const element = node.current;
    return () => {
      document.removeEventListener('pointerdown', click);
      element.removeEventListener('keydown', key);
    };
  }, [active, setOpen]);
  return <div className={`popup ${className}`} ref={node}>
    <button type="button" className="toolbar-button" aria-expanded={active} ref={button}
      onClick={() => setOpen(active ? null : name)}>{label}</button>
    {active && <div className="popup-panel" data-popup-panel>{children}</div>}
  </div>;
}

export function ErrorNotice({ message, onClose }) {
  if (!message) return null;
  return <div className="notice notice--error" role="alert"><span>{message}</span>
    {onClose && <IconButton icon={X} label="收起提示" onClick={onClose} />}
  </div>;
}
