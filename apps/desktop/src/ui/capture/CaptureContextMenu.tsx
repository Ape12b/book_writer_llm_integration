import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { CaptureSeed } from './captureLogic';
import { openCapture } from './captureStore';
import './capture-menu.css';
import type { HostSelection } from '../assistant/AssistantSidebar';

export type Capturable = { seed: CaptureSeed; text: string; selection?:HostSelection };
type OpenMenu = Capturable & { x: number; y: number; opener: HTMLElement | null };

/** A selection is snapshotted before menu focus changes it, including EPUB section documents. */
export function CaptureContextMenu({ root, describe, onExplain }: {
  root: RefObject<HTMLElement | null>; describe(): Capturable | null; onExplain?(passage:Capturable):void;
}) {
  const latest = useRef(describe); latest.current = describe;
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [message, setMessage] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!message) return; const timer = setTimeout(() => setMessage(''), 4000); return () => clearTimeout(timer); }, [message]);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const documents = new Map<Document, () => void>();
    const frameLoads = new Map<HTMLIFrameElement, () => void>();
    const close = () => setMenu(null);
    const show = (event: MouseEvent | KeyboardEvent, frame?: HTMLIFrameElement) => {
      if (document.querySelector('dialog[open]')) return;
      const snapshot = latest.current();
      if (!snapshot) return;
      event.preventDefault();
      const offset = frame?.getBoundingClientRect();
      const sel = (frame?.contentDocument ?? document).getSelection();
      const rect = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
      const mouse = 'clientX' in event;
      const x = (mouse && event.clientX ? event.clientX : rect?.left ?? 16) + (offset?.left ?? 0);
      const y = (mouse && event.clientY ? event.clientY : rect?.bottom ?? 16) + (offset?.top ?? 0);
      setMessage('');
      setMenu({ ...snapshot, x: Math.max(8, Math.min(x, innerWidth - 276)), y: Math.max(8, Math.min(y, innerHeight - 158)),
        opener: document.activeElement instanceof HTMLElement ? document.activeElement : null });
    };
    const attach = (doc: Document, frame?: HTMLIFrameElement) => {
      if (documents.has(doc)) return;
      const onContext = (event: MouseEvent) => {
        if (!frame && !element.contains(event.target as Node)) return;
        show(event, frame);
      };
      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape') close();
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          if (frame || element.contains(event.target as Node)) show(event, frame);
        }
      };
      const onPointer = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) close(); };
      doc.addEventListener('contextmenu', onContext);
      doc.addEventListener('keydown', onKey);
      doc.addEventListener('pointerdown', onPointer);
      documents.set(doc, () => { doc.removeEventListener('contextmenu', onContext); doc.removeEventListener('keydown', onKey); doc.removeEventListener('pointerdown', onPointer); });
    };
    const scan = () => {
      for (const frame of element.querySelectorAll('iframe')) {
        if (!frameLoads.has(frame)) {
          const load = () => scan();
          frame.addEventListener('load', load); frameLoads.set(frame, () => frame.removeEventListener('load', load));
        }
        if (frame.contentDocument) attach(frame.contentDocument, frame);
      }
      for (const [doc, remove] of documents) if (doc !== document && ![...element.querySelectorAll('iframe')].some(f => f.contentDocument === doc)) { remove(); documents.delete(doc); }
      for (const [frame, remove] of frameLoads) if (!element.contains(frame)) { remove(); frameLoads.delete(frame); }
    };
    attach(document); scan();
    const observer = new MutationObserver(scan); observer.observe(element, { childList: true, subtree: true });
    window.addEventListener('resize', close); element.addEventListener('scroll', close, true);
    return () => { observer.disconnect(); for (const remove of documents.values()) remove(); for (const remove of frameLoads.values()) remove(); window.removeEventListener('resize', close); element.removeEventListener('scroll', close, true); };
  }, [root]);
  useEffect(() => { if (menu) menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true }); }, [menu]);
  return <>{message && <p role="status" className="capture-copy-status">{message}</p>}{menu && createPortal(
    <div ref={menuRef} className="capture-context-menu" role="menu" aria-label="Selected passage" style={{ left: menu.x, top: menu.y }} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); setMenu(null); menu.opener?.focus({ preventScroll: true }); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault(); const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
      }
      if (event.key === 'Tab') setMenu(null);
    }}>
      {onExplain&&<button type="button" role="menuitem" onClick={()=>{const passage={seed:menu.seed,text:menu.text,selection:menu.selection};setMenu(null);onExplain(passage);}}>Explain selection</button>}
      <button type="button" role="menuitem" onClick={() => { const { seed, opener } = menu; setMenu(null); openCapture(seed, opener); }}>Add to story…</button>
      <button type="button" role="menuitem" onClick={() => { void navigator.clipboard.writeText(menu.text).then(() => setMessage('Passage copied.')).catch(() => setMessage('Copy was unavailable. Select the passage and use Ctrl+C.')); setMenu(null); menu.opener?.focus({preventScroll:true}); }}>Copy selected text</button>
    </div>, document.body)}</>;
}
