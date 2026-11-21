import { useEffect, useRef, useState } from 'react';
import { ROOMS, type RoomId } from '@nocturne/domain';
import { SCENE_ASSETS } from './assets';
import { CARD_ANCHORS, SCENE_HEIGHT, SCENE_WIDTH, clipPath, polygonPoints } from './rooms';
import { AcademyScene as SceneController, type SceneStatus } from './scene/controller';

export interface AcademyProps {
  onEnter(room: RoomId): void;
  prefs: { paused: boolean; reducedMotion: boolean; speed: number };
  groveStatus: string;
  onStatus?(s: SceneStatus | 'art-unavailable'): void;
}

export function AcademyHome({ onEnter, prefs, groveStatus, onStatus }: AcademyProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const skyRef = useRef<HTMLDivElement>(null);
  const waterRef = useRef<HTMLDivElement>(null);
  const animalsRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SceneController | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  // Most recent interaction wins: moving keyboard focus overrides a resting pointer and vice versa.
  const hoveredRef = useRef<RoomId | null>(null);
  const focusedRef = useRef<RoomId | null>(null);
  const [active, setActive] = useState<RoomId | null>(null);
  const [artFailed, setArtFailed] = useState(false);
  // Chromium re-dispatches pointer events after layout/focus changes without real movement.
  // Such events must not take the highlight away from a newly keyboard-focused building.
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const onHover = (id: RoomId, e: { clientX: number; clientY: number }) => {
    const p = lastPointer.current;
    const moved = !p || p.x !== e.clientX || p.y !== e.clientY;
    lastPointer.current = { x: e.clientX, y: e.clientY };
    if (!moved && hoveredRef.current === id) return;
    hoveredRef.current = id;
    setActive(id);
  };
  const onUnhover = (id: RoomId) => { if (hoveredRef.current === id) hoveredRef.current = null; setActive((a) => (a === id ? focusedRef.current : a)); };
  const onFocusRoom = (id: RoomId) => { focusedRef.current = id; setActive(id); };
  const onBlurRoom = (id: RoomId) => { if (focusedRef.current === id) focusedRef.current = null; setActive((a) => (a === id ? hoveredRef.current : a)); };

  // Mount once per visit to the Academy; dispose on leave so no loop or listener outlives the view.
  useEffect(() => {
    const slots = { sky: skyRef.current!, water: waterRef.current!, animals: animalsRef.current!, stage: stageRef.current! };
    const scene = new SceneController(slots, (s) => onStatus?.(s));
    sceneRef.current = scene;
    scene.mount(prefsRef.current);
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    sceneRef.current?.setPrefs(prefs);
  }, [prefs.paused, prefs.reducedMotion, prefs.speed]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (artFailed) onStatus?.('art-unavailable');
  }, [artFailed]); // eslint-disable-line react-hooks/exhaustive-deps

  const statusFor = (id: RoomId) => (id === 'grove' ? ` Status: ${groveStatus}.` : '');
  const activeRoom = ROOMS.find((r) => r.id === active) ?? null;
  const fail = () => setArtFailed(true);

  return (
    <section className="academy" aria-labelledby="academy-heading">
      <h1 id="academy-heading" tabIndex={-1} className="sr-only">Nocturne Academy</h1>
      <div className="stage-wrap">
        {artFailed && (
          <div className="art-fallback" role="status">
            <p><strong>The academy artwork could not be loaded.</strong> You can still open every section:</p>
            <ul>
              {ROOMS.map((r) => (
                <li key={r.id}><button type="button" data-destination={r.id} onClick={() => onEnter(r.id)}>{r.name}</button> <span className="muted">{r.purpose}</span></li>
              ))}
            </ul>
          </div>
        )}
        <div className="stage" ref={stageRef} hidden={artFailed} data-active={active ?? ''}>
          <div className="layer" ref={skyRef} />
          <img className="scene-img layer" src={SCENE_ASSETS.mountains} alt="" aria-hidden="true" onError={fail} />
          <div className="layer" ref={waterRef} />
          <img className="scene-img layer" src={SCENE_ASSETS.terrain} alt="" aria-hidden="true" onError={fail} />
          <img className="scene-img layer" src={SCENE_ASSETS.buildings} alt="" aria-hidden="true" onError={fail} />
          <div className="layer" ref={animalsRef} />
          <svg className="layer highlights" viewBox={`0 0 ${SCENE_WIDTH} ${SCENE_HEIGHT}`} aria-hidden="true">
            <defs>
              <filter id="room-glow">
                <feColorMatrix type="matrix" values="1.25 0 0 0 .06  0 1.25 0 0 .04  0 0 1.3 0 .08  0 0 0 1 0" />
                <feDropShadow dx="0" dy="0" stdDeviation="8" floodColor="#e2b7ff" floodOpacity=".9" />
              </filter>
              {ROOMS.map((r) => (
                <clipPath id={`room-clip-${r.id}`} key={r.id}><polygon points={polygonPoints(r.id)} /></clipPath>
              ))}
            </defs>
            {ROOMS.map((r) => (
              <g key={r.id} className={`glow${active === r.id ? ' active' : ''}`} data-room={r.id}>
                <g filter="url(#room-glow)">
                  <image href={SCENE_ASSETS.buildings} width={SCENE_WIDTH} height={SCENE_HEIGHT} clipPath={`url(#room-clip-${r.id})`} />
                </g>
                <polygon className="room-outline" points={polygonPoints(r.id)} vectorEffect="non-scaling-stroke" />
              </g>
            ))}
          </svg>
          <div className="layer hotspots" hidden={artFailed}>
            {ROOMS.map((r) => (
              <button
                key={r.id}
                type="button"
                className="hotspot"
                data-destination={r.id}
                style={{ clipPath: clipPath(r.id) }}
                aria-label={r.name}
                aria-describedby={`role-${r.id}`}
                onPointerEnter={(e) => onHover(r.id, e)}
                onPointerMove={(e) => onHover(r.id, e)}
                onPointerLeave={() => onUnhover(r.id)}
                onFocus={() => onFocusRoom(r.id)}
                onBlur={() => onBlurRoom(r.id)}
                onClick={() => onEnter(r.id)}
              />
            ))}
          </div>
          <div className="layer labels" aria-hidden="true">
            {ROOMS.map((r) => (
              <span key={r.id} className="room-label" style={{ left: `${CARD_ANCHORS[r.id].x * 100}%`, top: `${CARD_ANCHORS[r.id].y * 100}%` }}>{r.name}</span>
            ))}
            {activeRoom && (
              <div className="role-card" style={{ left: `${CARD_ANCHORS[activeRoom.id].x * 100}%`, top: `${CARD_ANCHORS[activeRoom.id].y * 100}%` }} data-room={activeRoom.id}>
                <strong>{activeRoom.name}</strong>
                <span>{activeRoom.purpose}{statusFor(activeRoom.id)}</span>
                <em>Click or press Enter to open</em>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="sr-only">
        {ROOMS.map((r) => (
          <span id={`role-${r.id}`} key={r.id}>{r.purpose}{statusFor(r.id)} Press Enter to open.</span>
        ))}
      </div>
    </section>
  );
}