import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ROOMS, formatRoute, resolveEntry, roomOf, summarizeConnections, type Project, type RecordRecoveryList, type RecoveryDraftInfo, type RoomId } from '@nocturne/domain';
import { AcademyHome } from '../academy/AcademyScene';
import { CaptureHost } from '../capture/CaptureDialog';
import { combinedSaves } from './combinedSaves';
import { dirtyForms } from './navGuard';
import { call } from './api';
import { useApp } from './AppState';
import { PreferencesDialog } from './PreferencesDialog';
import { ProjectPicker } from './ProjectPicker';
import { RecoveryDialog } from './RecoveryDialog';
import { RecordRecoveryDialog } from './RecordRecoveryDialog';
import { SaveStatus } from './SaveStatus';
import { UnsavedChangesDialog } from './UnsavedChangesDialog';
import { ReturnBar } from '../knowledge/ReturnBar';
import { Workspace } from './Workspaces';
import { useRoute } from './useRoute';

type PickerMode = { kind: 'entry'; room: RoomId } | { kind: 'route' } | null;

function useReducedMotion(setting: 'system' | 'on' | 'off'): boolean {
  const [system, setSystem] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = (e: MediaQueryListEvent) => setSystem(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return setting === 'on' || (setting === 'system' && system);
}

export function Shell() {
  const app = useApp();
  const { path, route, go } = useRoute();
  const [picker, setPicker] = useState<PickerMode>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [sceneStatus, setSceneStatus] = useState<string>('loading');
  // What the Grove portal says: derived from saved connections and this session's test results, never assumed.
  const [groveStatus, setGroveStatus] = useState('not configured');
  const [recovery, setRecovery] = useState<RecoveryDraftInfo[] | null>(null);
  const closeRecovery = useCallback(() => setRecovery(null), []);
  const [recordRecovery, setRecordRecovery] = useState<RecordRecoveryList | null>(null);
  const closeRecordRecovery = useCallback(() => setRecordRecovery(null), []);
  const reduced = useReducedMotion(app.settings['ui.reducedMotion']);
  const originRoom = useRef<RoomId | null>(null);
  const prevRoom = useRef<RoomId | null | undefined>(undefined);

  const projectIds = useMemo(() => new Set(app.projects.map((p) => p.id)), [app.projects]);
  const room = route ? roomOf(route) : null;

  // Closing the window: save everything first, then report what is still unsaved (the main process asks the user).
  useEffect(() => {
    window.nocturne.onCloseRequest(async () => {
      // Task 14 fix: unsaved forms (Grove connection, assistant, embedding and relevance settings) were lost without a word when the
      // window was closed, although in-app navigation asked first. They are now reported too, so the user is asked.
      return { unresolved: await combinedSaves.flushAllAndCount(), forms: dirtyForms().map((f) => f.label) };
    });
  }, []);

  // Edits that survived only in the recovery journal (for example after a failed save and a restart) are offered back.
  useEffect(() => {
    if (app.status !== 'ready') return;
    void call('recovery:list').then((d) => { if (d.length > 0) setRecovery(d); }).catch(() => undefined);
    // Same for lore entries, notes and scene notes. Shown after the manuscript dialog, never on top of it.
    void call('recordRecovery:list').then((l) => { if (l.items.length > 0 || l.corrupt.length > 0) setRecordRecovery(l); }).catch(() => undefined);
  }, [app.status]);

  // The Academy shows the Grove's real state whenever it is on screen.
  const onAcademyNow = !route || route.name === 'academy';
  useEffect(() => {
    if (app.status !== 'ready' || !onAcademyNow) return;
    let live = true;
    void call('connection:list').then((v) => { if (live) setGroveStatus(summarizeConnections(v.map((c) => c.status))); }).catch(() => { if (live) setGroveStatus('unknown'); });
    return () => { live = false; };
  }, [app.status, onAcademyNow]);

  // Unknown or malformed deep links fall back to the Academy.
  useEffect(() => {
    if (app.status === 'ready' && !route) go('/academy', { replace: true });
  }, [app.status, route, go]);

  // Remember the context of each room so re-entering restores it (A05).
  useEffect(() => {
    if (!route || !room || app.status !== 'ready') return;
    if ((route.name === 'writing' || route.name === 'tower') && !route.projectId) return;
    app.rememberRoute(room, formatRoute(route));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, app.status]);

  // Project-scoped routes: sync the active project with the URL, or recover from a missing one.
  useEffect(() => {
    if (app.status !== 'ready' || !route || (route.name !== 'writing' && route.name !== 'tower')) return;
    if (route.projectId && projectIds.has(route.projectId)) {
      if (app.settings['nav.activeProjectId'] !== route.projectId) app.selectProject(route.projectId);
      return;
    }
    const entry = resolveEntry(route.name, { lastByRoom: {}, activeProjectId: app.settings['nav.activeProjectId'], projectIds });
    if ('path' in entry) go(entry.path, { replace: true });
    else setPicker((cur) => cur ?? { kind: 'route' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, app.status, projectIds]);

  // Focus: workspace heading on entering a room; the originating building when returning home (A08).
  useEffect(() => {
    if (app.status !== 'ready' || !route) return;
    const prev = prevRoom.current;
    prevRoom.current = room;
    if (prev === undefined || prev === room) return;
    if (room) {
      originRoom.current = room;
      requestAnimationFrame(() => document.getElementById(route.name === 'reader' ? 'workspace-heading' : 'workspace-heading')?.focus());
    } else {
      const target = originRoom.current ?? prev;
      requestAnimationFrame(() => {
        const el = target ? document.querySelector<HTMLElement>(`.hotspot[data-destination="${target}"]`) : null;
        (el ?? document.getElementById('academy-heading'))?.focus();
      });
    }
  }, [room, route, app.status]);

  const enterRoom = useCallback((target: RoomId) => {
    const entry = resolveEntry(target, {
      lastByRoom: app.lastByRoom, activeProjectId: app.settings['nav.activeProjectId'], projectIds
    });
    if ('path' in entry) go(entry.path);
    else setPicker({ kind: 'entry', room: target });
  }, [app.lastByRoom, app.settings, projectIds, go]);

  const openProject = useCallback((p: Project) => {
    const mode = picker;
    setPicker(null);
    app.selectProject(p.id);
    if (mode?.kind === 'entry') {
      go(mode.room === 'tower' ? `/tower/${p.id}` : `/writing/${p.id}/${'manuscript'}`);
    } else if (route && (route.name === 'writing' || route.name === 'tower')) {
      go(route.name === 'tower' ? `/tower/${p.id}` : `/writing/${p.id}/${route.tab}`, { replace: true });
    }
  }, [picker, app, route, go]);

  if (app.status === 'loading') return <div className="boot" role="status">Opening your academy…</div>;
  if (app.status === 'error') {
    return (
      <div className="boot" role="alert">
        <h1>Nocturne could not open your data</h1>
        <p>{app.error}</p>
        <p className="muted">Your files were not changed. Restart the app; if this repeats, restore from a backup.</p>
      </div>
    );
  }

  const onAcademy = !route || route.name === 'academy';
  const projectName = app.activeProject ? app.activeProject.title : 'No project';

  return (
    <div className="shell" data-reduced={reduced ? 'true' : 'false'}>
      <header className="topbar">
        <button type="button" className="academy-button" aria-current={onAcademy ? 'page' : undefined} onClick={() => go('/academy')}>
          Academy
        </button>
        <span className="brand" aria-hidden="true">NOCTURNE</span>
        <nav aria-label="Sections" className="sections">
          {ROOMS.map((r) => (
            <button key={r.id} type="button" aria-current={room === r.id ? 'page' : undefined} onClick={() => enterRoom(r.id)}>{r.name}</button>
          ))}
        </nav>
        <div className="spacer" />
        <SaveStatus />
        <button type="button" className="project-chip" onClick={() => setPicker({ kind: 'route' })} aria-label={`Project: ${projectName}. Change project`}>
          {projectName}
        </button>
        <button type="button" onClick={() => setPrefsOpen(true)}>Preferences</button>
      </header>
      <ReturnBar path={path} go={go} />
      <main className="content">
        {onAcademy ? (
          <AcademyHome
            onEnter={enterRoom}
            prefs={{ paused: app.settings['ui.animationPaused'], reducedMotion: reduced, speed: app.settings['ui.animationSpeed'] }}
            groveStatus={groveStatus}
            onStatus={setSceneStatus}
          />
        ) : (
          route && <Workspace route={route} go={go} openPicker={() => setPicker({ kind: 'route' })} />
        )}
      </main>
      {onAcademy && (
        <footer className="statusbar" role="status" data-scene-status={sceneStatus}>
          {sceneStatus === 'loading' && 'Loading scene…'}
          {sceneStatus === 'ready' && (reduced ? 'Motion reduced: static scene.' : app.settings['ui.animationPaused'] ? 'Scene paused.' : 'Scene running.')}
          {sceneStatus === 'failed' && 'Some animation art could not load. Navigation still works.'}
          {sceneStatus === 'art-unavailable' && 'Artwork unavailable. Use the section buttons above.'}
        </footer>
      )}
      {picker && (
        <ProjectPicker
          onOpen={openProject}
          onDismiss={() => setPicker(null)}
          onCancel={() => { setPicker(null); if (!onAcademy) go('/academy'); }}
        />
      )}
      {recovery && <RecoveryDialog drafts={recovery} onDone={closeRecovery} />}
      {!recovery && recordRecovery && <RecordRecoveryDialog list={recordRecovery} onDone={closeRecordRecovery} />}
      {prefsOpen && <PreferencesDialog onClose={() => setPrefsOpen(false)} />}
      <CaptureHost go={go} />
      <UnsavedChangesDialog />
    </div>
  );
}