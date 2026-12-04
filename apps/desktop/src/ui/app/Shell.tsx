import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatRoute, resolveEntry, roomOf, summarizeConnections, type Project, type RecordRecoveryList, type RecoveryDraftInfo, type RoomId } from '@nocturne/domain';
import { StoryHub } from '../hub/StoryHub';
import { Opening } from '../hub/Opening';
import { HoldHeader, WorkspaceMenu } from '../library/HoldHeader';
import { NavigationButton } from '../components/Navigation';
import { useHaunting } from '../pp/useHaunting';
import { useReducedMotion } from '../pp/useReducedMotion';
import { TakeABreath } from '../pp/TakeABreath';
import { RefugeLayer, type RefugeMode } from '../pp/RefugeLayer';
import { captureContext, restoreContext, setRefuge, type RefugeContext } from '../pp/refuge';
import { stopAllShrieks } from '../pp/shriek';
import { HauntingContext, type HauntingValue, type PendingAction } from '../pp/hauntingContext';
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
import { BansheeHost } from '../assistant/BansheeHost';
import { useBansheeState } from '../assistant/bansheeStore';

type PickerMode = { kind: 'entry'; room: RoomId } | { kind: 'route' } | null;

export function Shell() {
  const app = useApp();
  const spirit=useBansheeState();
  const { path, route, go } = useRoute();
  const [picker, setPicker] = useState<PickerMode>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  // Deep links still open the requested workspace. A normal launch begins with the whale.
  const [opening, setOpening] = useState(() => !window.location.hash || window.location.hash === '#/academy');
  // What the Grove portal says: derived from saved connections and this session's test results, never assumed.
  const [groveStatus, setGroveStatus] = useState('not configured');
  const [recovery, setRecovery] = useState<RecoveryDraftInfo[] | null>(null);
  const closeRecovery = useCallback(() => setRecovery(null), []);
  const [recordRecovery, setRecordRecovery] = useState<RecordRecoveryList | null>(null);
  const closeRecordRecovery = useCallback(() => setRecordRecovery(null), []);
  const reduced = useReducedMotion(app.settings['ui.reducedMotion']);
  // Emblem decay is computed on open and when the window regains focus; real use (entering a workspace) restores it.
  const haunting = useHaunting(app.status === 'ready', app.settings['atmosphere.emblemDecay']);
  const [pending, setPending] = useState<PendingAction>(null);
  const { refresh: refreshHaunting } = haunting;
  const hauntingValue = useMemo<HauntingValue>(() => ({
    overview: haunting.overview, refresh: refreshHaunting, pending, setPending,
    setHold: async (projectId, paused) => { await call('haunting:setPaused', { projectId, paused }); await refreshHaunting(); }
  }), [haunting.overview, refreshHaunting, pending]);
  // Take a breath: the refuge is an overlay, so the workspace stays mounted. What the user sees (route, scroll, selection) is recorded when it opens and put back when it closes.
  const [refugeMode, setRefugeMode] = useState<RefugeMode | null>(null);
  const refugeContext = useRef<RefugeContext | null>(null);
  const beginRefuge = useCallback(() => { refugeContext.current = captureContext(); stopAllShrieks(); setRefuge({ open: true }); }, []);
  const endRefuge = useCallback(() => {
    setRefugeMode(null);
    setRefuge({ open: false });
    const ctx = refugeContext.current;
    refugeContext.current = null;
    if (ctx) requestAnimationFrame(() => restoreContext(ctx, (p) => go(p)));
  }, [go]);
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
        const el = target ? document.querySelector<HTMLElement>(`button[data-destination="${target}"]`) : null;
        (el ?? document.getElementById('academy-heading'))?.focus();
      });
    }
  }, [room, route, app.status]);

  const inWorkspace = !!route && route.name !== 'academy';
  const { touch } = haunting;
  useEffect(() => { if (app.status === 'ready' && inWorkspace) void touch(); }, [app.status, inWorkspace, touch]);
  const enterRoom = useCallback((target: RoomId) => {
    const entry = resolveEntry(target, {
      lastByRoom: app.lastByRoom, activeProjectId: app.settings['nav.activeProjectId'], projectIds
    });
    if ('path' in entry) go(entry.path);
    else setPicker({ kind: 'entry', room: target });
  }, [app.lastByRoom, app.settings, projectIds, go]);

  const openProject = useCallback((p: Project, action?: 'session' | 'goal') => {
    const mode = picker;
    setPicker(null);
    app.selectProject(p.id);
    if (action) {
      setPending({ projectId: p.id, action });
      go(`/writing/${p.id}/manuscript`);
    } else if (mode?.kind === 'entry') {
      go(mode.room === 'tower' ? `/tower/${p.id}` : `/writing/${p.id}/${'manuscript'}`);
    } else if (route && (route.name === 'writing' || route.name === 'tower')) {
      go(route.name === 'tower' ? `/tower/${p.id}` : `/writing/${p.id}/${route.tab}`, { replace: true });
    }
  }, [picker, app, route, go]);

  if (app.status === 'loading') return <div className="boot" role="status">Opening the harbour…</div>;
  if (app.status === 'error') {
    return (
      <div className="boot" role="alert">
        <h1>Prose &amp; Plunder could not open your data</h1>
        <p>{app.error}</p>
        <p className="muted">Your files were not changed. Restart the app; if this repeats, restore from a backup.</p>
      </div>
    );
  }

  const onAcademy = !route || route.name === 'academy';
  const inHold = route?.name === 'library';
  const inCaptain = route?.name === 'writing';
  const projectName = app.activeProject ? app.activeProject.title : 'No project';

  return (
    <HauntingContext.Provider value={hauntingValue}>
    <div className={`shell workspace-shell${onAcademy ? ' hub-shell' : ''}${inHold ? ' hold-shell' : ''}${inCaptain ? ' captain-shell' : ''}${route?.name === 'reader' ? ' reader-route-shell' : ''}`} data-banshee-open={spirit.open&&!spirit.inlineCount} data-reduced={reduced ? 'true' : 'false'} data-atmosphere={app.settings['atmosphere.prefs'].level}>
      {!onAcademy && <HoldHeader onReturn={() => go('/academy')} navigationLabel="Workspace navigation">
        <WorkspaceMenu onEnter={enterRoom} current={room}/>
        <SaveStatus />
        <TakeABreath onOpen={beginRefuge} onClose={endRefuge} onMeditate={() => setRefugeMode('meditation')} onReflect={() => setRefugeMode('reflection')} />
        <NavigationButton icon="preferences" onClick={() => setPrefsOpen(true)}>Preferences</NavigationButton>
      </HoldHeader>}
      <ReturnBar path={path} go={go} />
      <main className="content">
        {onAcademy ? (
          opening ? <Opening reduced={reduced || app.settings['ui.animationPaused']} onStart={() => { setOpening(false); requestAnimationFrame(() => document.getElementById('academy-heading')?.focus()); }} /> :
          <StoryHub onEnter={enterRoom} onPreferences={() => setPrefsOpen(true)} onOpening={() => setOpening(true)}
            projectName={projectName} projectId={app.activeProject?.id ?? null} projectCount={app.projects.length} connectionStatus={groveStatus} emblem={haunting.emblem}
            reduced={reduced || app.settings['ui.animationPaused']} />
        ) : (
          route && <Workspace route={route} go={go} openPicker={() => setPicker({ kind: 'route' })} />
        )}
      </main>
      {refugeMode && !onAcademy && <RefugeLayer mode={refugeMode} reduced={reduced || app.settings['ui.animationPaused']} onClose={endRefuge} />}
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
      {(!onAcademy||!opening)&&<BansheeHost path={path} go={go}/>}
      <UnsavedChangesDialog />
    </div>
    </HauntingContext.Provider>
  );
}
