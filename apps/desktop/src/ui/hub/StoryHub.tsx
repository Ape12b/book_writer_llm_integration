import { useCallback, useEffect, useRef, useState } from 'react';
import type { EmblemStage, RoomId } from '@nocturne/domain';
import { Emblem } from '../pp/Emblem';
import { HubProjectStatus } from '../pp/HubProjectStatus';
import { CrewGallery } from './CrewGallery';
import { preloadCrewGallery } from './crewRuntime';
import { decayOf, useHauntingContext } from '../pp/hauntingContext';
import { MeditationSession } from './MeditationSession';
import { MeditationPicker } from './MeditationPicker';
import type { MeditationDuration } from './meditationPlan';
import { Reflection } from './Reflection';
import { HubDialog } from './HubDialog';
import { WhaleSwim } from './WhaleSwim';
import { BrigMeditationPicker, BrigRoom } from './BrigRoom';
import { ModelArrival } from '../components/ModelArrival';
import './hub.css';
import './pp-theme.css';
import './ship-hub.css';

type Panel = 'brig' | 'meditation' | 'reflection' | 'help' | 'notifications' | 'profile' | 'crew' | null;
function Icon({ kind }: { kind: string }) {
  const paths: Record<string, string> = {
    write: 'M4 21 17 5M7 16C1 7 14 1 22 2c-1 8-8 18-15 14Z',
    read: 'M12 5v16M12 6C9 3 5 3 2 4v15c4-1 7-1 10 2 3-3 6-3 10-2V4c-3-1-7-1-10 2Z',
    chart: 'M4 20v-6h3v6m4 0V8h3v12m4 0V3h3v17',
    spark: 'm12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6Z',
    home: 'm3 10 9-7 9 7v10H14v-7h-4v7H3Z',
    bell: 'M5 16h14l-2-3V9a5 5 0 0 0-10 0v4Zm5 4h4',
    help: 'M9 9a3 3 0 1 1 5 2c-2 1-2 2-2 3m0 3v.1M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20',
    windmill: 'M9 15 7 22h10l-2-7M12 12 4 2 1 5l9 7m2 0 8-10 3 3-9 7m-2 0L2 20l3 3 7-9m0-2 10 8-3 3-7-9',
    monk: 'M8 6a4 4 0 1 0 8 0 4 4 0 0 0-8 0M12 11v8M8 12l-3 6-4 3h22l-4-3-3-6'
  };
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[kind] ?? paths.spark} /></svg>;
}
export function StoryHub({ onEnter, onPreferences, onOpening, projectName, projectId, projectCount, connectionStatus, reduced, emblem }: {
  onEnter(room: RoomId): void; onPreferences(): void; onOpening(): void; projectName: string; projectId: string | null; projectCount: number; connectionStatus: string; reduced: boolean; emblem: EmblemStage;
}) {
  const [panel, setPanel] = useState<Panel>(null);
  const [sessionDuration, setSessionDuration] = useState<MeditationDuration | undefined>(undefined);
  const [whaleGame, setWhaleGame] = useState(false);
  const [shipBooted, setShipBooted] = useState(false);
  const shipFrame = useRef<HTMLIFrameElement>(null);
  const shipView = useRef<{ yaw:number; pitch:number; zoom:number; glow:number; manualPaused:boolean } | null>(null);
  const meditationFromBrig = useRef(false);
  const { overview } = useHauntingContext();
  const projectCondition = decayOf(overview, projectId);
  const hasProjectNotice = !!projectId && !!projectCondition;
  useEffect(() => { if (panel === 'crew' || whaleGame || sessionDuration !== undefined) setShipBooted(false); }, [panel, whaleGame, sessionDuration]);
  const close = useCallback(() => {
    if (meditationFromBrig.current) {
      meditationFromBrig.current = false;
      setPanel('brig');
    } else setPanel(null);
  }, []);
  const configureShip = useCallback(() => {
    shipFrame.current?.contentWindow?.postMessage({ type: 'plunder:ship-config', reduced, paused: panel !== null, view:shipView.current }, '*');
  }, [reduced, panel]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== shipFrame.current?.contentWindow) return;
      if (event.data?.type === 'plunder:ship-view') {
        const view = event.data.view;
        if (view && ['yaw','pitch','glow'].every(key => typeof view[key] === 'number' && Number.isFinite(view[key])) && typeof view.manualPaused === 'boolean') {
          shipView.current = { yaw:view.yaw, pitch:view.pitch, zoom:typeof view.zoom==='number'&&Number.isFinite(view.zoom)?view.zoom:1, glow:view.glow, manualPaused:view.manualPaused };
        }
        return;
      }
      if (event.data?.type === 'plunder:ship-ready') { configureShip(); return; }
      if (event.data?.type !== 'plunder:ship-enter' || panel !== null) return;
      switch (event.data.destination) {
        case 'read': case 'library': onEnter('library'); break;
        case 'write': onEnter('writing'); break;
        case 'crew': onEnter('grove'); break;
        case 'insights': onEnter('tower'); break;
        case 'meditate': setPanel('meditation'); break;
        case 'reflect': setPanel('brig'); break;
      }
    };
    window.addEventListener('message', receive);
    configureShip();
    return () => window.removeEventListener('message', receive);
  }, [configureShip, onEnter, panel]);
  if (whaleGame) return <WhaleSwim reduced={reduced} title="Reflect" backLabel={panel === 'brig' ? 'Back to brig' : 'Back to ship'} onClose={() => setWhaleGame(false)} />;
  if (sessionDuration !== undefined) return <MeditationSession duration={sessionDuration} reduced={reduced} backLabel={meditationFromBrig.current ? 'Back to brig' : undefined} onClose={() => {
    setSessionDuration(undefined);
    if (meditationFromBrig.current) { meditationFromBrig.current = false; setPanel('brig'); }
  }} />;
  return <div className="story-hub ship-hub" data-theme="plunder-prose">
    <header className="hub-header"><button className="hub-brand" onClick={onOpening} aria-label="Return to whale opening"><Emblem stage={emblem} /> Prose &amp; Plunder</button>
      <div className="hub-utilities"><button aria-label="Help" onClick={() => setPanel('help')}><Icon kind="help"/></button><button aria-label="Notifications" className="ship-notifications" data-has-notice={hasProjectNotice} onClick={() => setPanel('notifications')}><Icon kind="bell"/>{hasProjectNotice && <i aria-hidden="true"/>}</button><button className="hub-avatar" aria-label="Local profile" onClick={() => setPanel('profile')}>✦</button></div>
    </header>
    <main className="hub-main ship-hub-main">
      <div className="ship-hub-heading"><h1 id="academy-heading" tabIndex={-1}>Welcome aboard captain!</h1><p>Choose a place aboard.</p></div>
      <section className="ship-hub-stage" aria-label="Ship navigation">
        {panel !== 'crew' && <><iframe ref={shipFrame} title="Ship navigation" src="./ship/index.html" sandbox="allow-scripts allow-same-origin" onLoad={() => { setShipBooted(true); configureShip(); }} />
          {!shipBooted && <ModelArrival label="The Bloodforger gathers in the mist…" still={reduced}/>}</>}
        <button type="button" className="cursed-crew-entry" onClick={() => setPanel('crew')} onPointerEnter={() => { void preloadCrewGallery().catch(() => undefined); }} onFocus={() => { void preloadCrewGallery().catch(() => undefined); }} aria-haspopup="dialog" aria-controls="cursed-crew-gallery">
          <span className="cursed-crew-seal" aria-hidden="true"><Icon kind="spark"/></span><span><strong>The Cursed Crew</strong><small>Every soul aboard has a story.</small></span><span className="cursed-crew-arrow" aria-hidden="true">↗</span>
        </button>
      </section>
    </main>
    <footer className="hub-footer"><div className="hub-footer-right"><button onClick={onPreferences}>Preferences ↗</button></div></footer>
    {panel === 'crew' && <CrewGallery reduced={reduced} onClose={() => setPanel(null)} onEnter={room=>{setPanel(null);onEnter(room);}} onPreferences={()=>{setPanel(null);onPreferences();}}/>}
    {panel === 'brig' && <BrigRoom reduced={reduced} onClose={() => setPanel(null)} onEnter={room=>{setPanel(null);onEnter(room);}} onPreferences={()=>{setPanel(null);onPreferences();}} onSwim={() => setWhaleGame(true)} onMeditate={() => { meditationFromBrig.current = true; setPanel('meditation'); }} />}
    {panel === 'reflection' && <Reflection onClose={close}/>}
    {panel === 'meditation' && (meditationFromBrig.current
      ? <BrigMeditationPicker onClose={close} onChoose={duration => setSessionDuration(duration)} />
      : <HubDialog title="Quiet brig · Choose your meditation" onClose={close}><div className="ship-meditation-picker"><MeditationPicker reduced={reduced} onClose={close} onChoose={duration => setSessionDuration(duration)} /></div></HubDialog>)}
    {panel && !['brig', 'meditation', 'reflection', 'crew'].includes(panel) && <HubDialog title={{help:'Aboard the Bloodforger',notifications:'Your notices',profile:'Your local space'}[panel as 'help'|'notifications'|'profile']} onClose={close}>
      {panel === 'help' && <><p>Select a place aboard the ship. Captain’s Quarters opens writing, the Hold opens your library, the Main Deck opens AI Crew and the Lookout opens Insights. The Cursed Crew tells the story of the ship’s inhabitants.</p><p>In the Brig, the Prisoner is held in stone. Select the mat, then Meditate, to recall his practices. Reflect at the window: follow the whale through his memories.</p><details className="ship-help-practices"><summary>Take a breath</summary><p>Step away from the page. Your work waits for you.</p><div><button onClick={() => setPanel('meditation')}>Meditate</button><button onClick={() => { setPanel(null); setWhaleGame(true); }}>Reflect</button></div></details><p>In Reflect, use A/D or the arrow keys for the fins and Space for tail strokes. P or Escape pauses. Reduced-motion preferences reduce idle movement and extra effects.</p><button className="hub-gold" onClick={() => { close(); onPreferences(); }}>Display preferences</button></>}
      {panel === 'notifications' && <>{hasProjectNotice ? <section className="ship-project-notice" aria-label="Current project condition"><h3>Current project</h3><HubProjectStatus projectId={projectId} name={projectName}/></section> : <p>No new hub notices.</p>}<p className="hub-muted">AI connections: {connectionStatus}. Save and recovery alerts continue to appear in their workspaces.</p></>}
      {panel === 'profile' && <><p>This is a local workspace. No account or cloud profile is required.</p><p>Current project: <strong>{projectName}</strong></p><p>{projectCount} active {projectCount === 1 ? 'project' : 'projects'}</p><button className="hub-gold" onClick={() => { close(); onPreferences(); }}>Open preferences</button><button className="hub-text-button" onClick={onOpening}>Return to whale opening</button></>}
    </HubDialog>}
  </div>;
}
