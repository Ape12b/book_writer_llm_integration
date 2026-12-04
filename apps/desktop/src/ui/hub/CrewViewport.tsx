import { useEffect, useRef, useState } from 'react';
import type { CrewId, CrewStatus } from './crewData';
import { crewAssetBase, loadCrewViewer, type CrewViewer } from './crewRuntime';
import '../public/crew/scene.css';

/** One native canvas survives character and film tabs; closing the gallery releases its renderer. */
export function CrewViewport({ character, reduced, paused, onStatus }: {
  character: CrewId; reduced: boolean; paused: boolean; onStatus(status: CrewStatus): void;
}) {
  const root = useRef<HTMLDivElement>(null), viewer = useRef<CrewViewer | null>(null);
  const latest = useRef({ character, reduced, paused, onStatus }); latest.current = { character, reduced, paused, onStatus };
  const initial = useRef(character);
  const [bootError, setBootError] = useState(false), [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    setBootError(false);
    // Also lets an outgoing ship iframe finish its pagehide cleanup before WebGL allocation.
    const ticket = requestAnimationFrame(() => {
      void loadCrewViewer().then(module => {
        if (!alive || !root.current) return;
        const current = latest.current;
        const instance = module.createCrewViewer(root.current, {
          character: current.character, reduced: current.reduced, paused: current.paused, baseUrl: crewAssetBase(),
          onStatus(status) { if (alive && status.character === latest.current.character) latest.current.onStatus(status); }
        });
        if (!alive) { instance.destroy(); return; }
        viewer.current = instance;
      }).catch(() => {
        if (!alive) return;
        setBootError(true);
        latest.current.onStatus({ character: latest.current.character, status: 'error', message: 'The 3D viewer could not start. You can try again.' });
      });
    });
    return () => { alive = false; cancelAnimationFrame(ticket); viewer.current?.destroy(); viewer.current = null; };
  }, [retry]);
  useEffect(() => { viewer.current?.configure({ character, reduced, paused }); }, [character, reduced, paused]);
  return <div ref={root} className="crew-viewer" data-crew-viewport data-character={initial.current} data-status="loading" data-reduced={String(reduced)} data-paused={String(paused)} aria-label="Crew character viewer" aria-busy="true">
    <canvas id="crew-canvas" tabIndex={-1} role="img" aria-hidden="true" aria-label="Petrified member of the Cursed Crew. Drag to rotate. Scroll to zoom." aria-describedby="view-hint" />
    <div className="crew-atmosphere" aria-hidden="true"><span className="crew-mist crew-mist-far" /><span className="crew-mist crew-mist-near" /><span className="crew-loading-seal" /></div>
    <p id="view-hint" className="view-hint">Drag to rotate · Scroll to zoom · Arrow keys · + / −</p>
    <div id="viewer-status" className="viewer-status" role="status" aria-live="polite"><p id="status-message">Summoning the {initial.current}…</p><button id="retry-model" type="button" hidden>Try again</button></div>
    <div className="view-controls" role="group" aria-label="Character view">
      {(['left', 'right', 'in', 'out', 'reset'] as const).map(action => <button key={action} type="button" data-view={action} disabled>{({ left: 'Rotate left', right: 'Rotate right', in: 'Zoom in', out: 'Zoom out', reset: 'Reset view' })[action]}</button>)}
    </div>
    <div id="render-state" hidden aria-hidden="true" data-character={initial.current} data-status="loading" data-model-count="0" data-first-frame-committed="false" data-reduced={String(reduced)} data-paused={String(paused)} data-yaw="0" data-pitch="0" data-zoom="1" data-render-count="0" />
    {bootError && <div className="crew-boot-error" role="alert"><p>The 3D viewer could not start.</p><button type="button" onClick={() => setRetry(value => value + 1)}>Try again</button></div>}
  </div>;
}
