import { forwardRef, useEffect, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import '../theme/components.css';

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'quiet' }>(function Button({ variant = 'secondary', className = '', type = 'button', ...props }, ref) {
  return <button ref={ref} type={type} className={`pp-button pp-button-${variant} ${className}`} {...props} />;
});
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className = '', ...props }, ref) {
  return <input ref={ref} className={`pp-input ${className}`} {...props} />;
});
export function Panel({ className = '', ...props }: HTMLAttributes<HTMLElement>) {
  return <section className={`pp-panel ${className}`} {...props} />;
}

/** Native modal semantics, focus restoration and one scroll region for all workspace drawers. */
export function Drawer({ open, onClose, title, id, className = '', keepMounted = false, header, children }: {
  open: boolean; onClose(): void; title: string; id: string; className?: string; keepMounted?: boolean; header?: ReactNode; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open) {
      restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!element.open) element.showModal();
    } else if (element.open) element.close();
    return () => {
      if (element.open) element.close();
      const target = restoreFocus.current;
      if (target?.isConnected) target.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open && !keepMounted) return null;
  return <dialog ref={dialog} id={id} className={`pp-drawer ${className}`} aria-labelledby={`${id}-heading`} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => {
    if (event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
  }}>
    {header ?? <header className="pp-drawer-header"><h2 id={`${id}-heading`}>{title}</h2><Button variant="quiet" aria-label={`Close ${title}`} onClick={onClose}>Close <span aria-hidden="true">×</span></Button></header>}
    <div className="pp-drawer-body">{children}</div>
  </dialog>;
}

/** A keyboard-operable disclosure menu; Escape and outside clicks dismiss without losing context. */
export function Popover({ label, children, className = '', align = 'end', action, closeOnAction = false, icon, chevron, summaryClassName = '' }: { label: string; children: ReactNode; className?: string; align?: 'start' | 'end'; action?: string; closeOnAction?: boolean; icon?:ReactNode; chevron?:ReactNode; summaryClassName?:string }) {
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => { if (details.current?.open && !details.current.contains(event.target as Node)) details.current.open = false; };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && details.current?.open) { event.preventDefault(); event.stopPropagation(); details.current.open = false; details.current.querySelector('summary')?.focus(); } };
    document.addEventListener('pointerdown', dismiss);
    details.current?.addEventListener('keydown', escape);
    const element = details.current;
    return () => { document.removeEventListener('pointerdown', dismiss); element?.removeEventListener('keydown', escape); };
  }, []);
  return <details ref={details} className={`pp-popover ${className}`} data-align={align}><summary className={summaryClassName||undefined} data-action={action}>{icon}{label}{chevron??<span aria-hidden="true">⌄</span>}</summary><div className="pp-popover-panel" onClick={event => {
    const button = (event.target as HTMLElement).closest('button');
    if (closeOnAction && button && !button.disabled && details.current) details.current.open = false;
  }}>{children}</div></details>;
}
