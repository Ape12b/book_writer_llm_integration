import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';

export interface WhaleCompanionHandle { pointer(clientX: number, clientY: number): void; select(selected: boolean): void }
interface Props {
  islandUrl: string; reduced: boolean; paused: boolean;
  onNotice(message: string): void; onSelection(selected: boolean): void; onTarget(): void;
}

export const WhaleCompanion = forwardRef<WhaleCompanionHandle, Props>(function WhaleCompanion(
  { islandUrl, reduced, paused, onNotice, onSelection, onTarget }, ref,
) {
  const frame = useRef<HTMLIFrameElement>(null), hit = useRef<HTMLButtonElement>(null);
  const selection = useRef(false), [ready, setReady] = useState(false), [selected, setSelected] = useState(false);
  const send = (type: string, data: Record<string, unknown> = {}) => frame.current?.contentWindow?.postMessage({ type, ...data }, '*');
  useImperativeHandle(ref, () => ({
    pointer(clientX, clientY) {
      const bounds = frame.current?.getBoundingClientRect();
      if (!ready || paused || !bounds || clientX < bounds.left || clientX > bounds.right || clientY < bounds.top || clientY > bounds.bottom) return;
      send('storysutra:whale-pointer', { x: (clientX - bounds.left) / bounds.width, y: (clientY - bounds.top) / bounds.height });
    },
    select(value) { send('storysutra:whale-select', { selected: value }); },
  }), [ready, paused]);
  useEffect(() => {
    const configure = () => {
      const element = frame.current, island = element?.closest('.hub-world')?.querySelector('.hub-island-image');
      if (!element || !island) return;
      const bounds = element.getBoundingClientRect(), image = island.getBoundingClientRect();
      if (!bounds.width || !bounds.height || !image.width) return;
      send('storysutra:whale-config', { config: { reduced, paused, islandUrl: new URL(islandUrl, document.baseURI).href,
        islandRect: { left: (image.left - bounds.left) / bounds.width, top: (image.top - bounds.top) / bounds.height,
          width: image.width / bounds.width, height: image.height / bounds.height } } });
    };
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const data = event.data;
      if (data?.type === 'storysutra:whale-frame' || data?.type === 'storysutra:whale-ready') {
        configure(); if (data.type.endsWith('ready')) setReady(true);
      } else if (data?.type === 'storysutra:whale-status') {
        selection.current = Boolean(data.selected); setSelected(selection.current); onSelection(selection.current);
        if (typeof data.message === 'string') onNotice(data.message);
      } else if (data?.type === 'storysutra:whale-target') onTarget();
      else if (data?.type === 'storysutra:whale-error') { setReady(false); onNotice(String(data.message)); }
      else if (data?.type === 'storysutra:whale-position' && hit.current) {
        const bounds = frame.current!.getBoundingClientRect(), nose = data.nose, tail = data.tail;
        if (![nose?.x, nose?.y, tail?.x, tail?.y].every(Number.isFinite)) return;
        hit.current.style.left = `${(nose.x + tail.x) * 50}%`;
        hit.current.style.top = `${(nose.y + tail.y) * 50}%`;
        hit.current.style.width = `${Math.max(55, Math.hypot((nose.x - tail.x) * bounds.width, (nose.y - tail.y) * bounds.height))}px`;
      }
    };
    const key = (event: KeyboardEvent) => {
      if (!selection.current || paused || (event.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return;
      if (event.key === 'Escape') send('storysutra:whale-select', { selected: false });
      // Keyboard travel is explicit and shares the forward-only reachability check.
      if ((event.key === 'Enter' || event.key === ' ') && event.target === hit.current) {
        event.preventDefault(); send('storysutra:whale-key', { key: event.key });
      }
    };
    addEventListener('message', receive); addEventListener('resize', configure); addEventListener('keydown', key);
    const observer = new ResizeObserver(configure);
    if (frame.current) observer.observe(frame.current);
    const image = frame.current?.closest('.hub-world')?.querySelector('.hub-island-image'); if (image) observer.observe(image);
    configure();
    return () => { observer.disconnect(); removeEventListener('message', receive); removeEventListener('resize', configure); removeEventListener('keydown', key); };
  }, [islandUrl, reduced, paused, onNotice, onSelection, onTarget]);
  return <div className="hub-whale-flight" data-ready={ready} data-selected={selected}>
    <iframe ref={frame} title="Island whale orbit" src="./whale/island-companion.html" sandbox="allow-scripts allow-same-origin" aria-hidden="true" tabIndex={-1} />
    <button ref={hit} className="hub-whale-focus" aria-label={selected ? 'Whale selected; press Enter to send it through mist ahead' : 'Select orbiting whale'}
      aria-pressed={selected} disabled={!ready || paused} onClick={() => { if (!selected) send('storysutra:whale-select', { selected: true }); }}>
      <span className="sr-only">Select whale, then click a point ahead. Escape deselects.</span>
    </button>
  </div>;
});
