import { useEffect, useRef, type ReactNode } from 'react';
export function HubDialog({ title, children, onClose, side = false }: { title: string; children: ReactNode; onClose(): void; side?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; d?.showModal(); return () => d?.close(); }, []);
  return <dialog ref={ref} className={`hub-dialog${side ? ' hub-dialog-side' : ''}`} aria-labelledby="hub-dialog-title" onCancel={e => { e.preventDefault(); onClose(); }}>
    <div className="hub-dialog-top"><span className="hub-eyebrow">A MOMENT FOR YOU</span><button onClick={onClose} aria-label="Close panel">×</button></div>
    <h2 id="hub-dialog-title">{title}</h2>{children}
  </dialog>;
}
