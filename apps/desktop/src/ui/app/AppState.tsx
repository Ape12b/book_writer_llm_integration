import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  SETTING_DEFAULTS, retargetProject,
  type LastByRoom, type NocturneCommands, type Project, type RoomId, type SettingKey, type SettingsSchema
} from '@nocturne/domain';
import { call } from './api';

interface AppValue {
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  projects: Project[];
  settings: SettingsSchema;
  lastByRoom: LastByRoom;
  activeProject: Project | null;
  setSetting<K extends SettingKey>(key: K, value: SettingsSchema[K]): Promise<void>;
  createProject(title: string, clientRequestId: string): Promise<Project>;
  createDemo(clientRequestId: string): Promise<Project>;
  /** Changes when stored manuscript data changed outside an editor (for example after recovery). */
  dataVersion: number;
  bumpData(): void;
  updateProject(id: string, expectedRevision: number, patch: NocturneCommands['project:update']['request']['patch']): Promise<Project>;
  selectProject(id: string): void;
  /** Re-reads the project list (after a project was removed from or restored to the Library). */
  reloadProjects(): Promise<void>;
  rememberRoute(room: RoomId, path: string): void;
}

const Ctx = createContext<AppValue | null>(null);
export const useApp = (): AppValue => {
  const v = useContext(Ctx);
  if (!v) throw new Error('AppProvider missing');
  return v;
};

const NAV_WORKSPACE = 'nav';

export function AppProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AppValue['status']>('loading');
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [settings, setSettings] = useState<SettingsSchema>(SETTING_DEFAULTS);
  const [lastByRoom, setLastByRoom] = useState<LastByRoom>({});
  const lastRef = useRef<LastByRoom>({});
  const [dataVersion, setDataVersion] = useState(0);

  useEffect(() => {
    void (async () => {
      try {
        const [p, s, nav] = await Promise.all([call('project:list'), call('settings:getAll'), call('workspace:get', { workspace: NAV_WORKSPACE })]);
        setProjects(p);
        setSettings(s);
        const saved = (nav?.lastByRoom ?? {}) as LastByRoom;
        lastRef.current = saved;
        setLastByRoom(saved);
        setStatus('ready');
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load your data');
        setStatus('error');
      }
    })();
  }, []);

  const persistNav = useCallback((next: LastByRoom) => {
    lastRef.current = next;
    setLastByRoom(next);
    void call('workspace:set', { workspace: NAV_WORKSPACE, state: { lastByRoom: next } }).catch(() => undefined);
  }, []);

  const setSetting = useCallback(async <K extends SettingKey>(key: K, value: SettingsSchema[K]) => {
    const next = await call('settings:set', { key, value } as never);
    setSettings(next);
  }, []);

  const addProject = useCallback((p: Project) => setProjects((cur) => (cur.some((x) => x.id === p.id) ? cur : [p, ...cur])), []);

  const value = useMemo<AppValue>(() => {
    const activeId = settings['nav.activeProjectId'];
    return {
      status, error, projects, settings, lastByRoom, dataVersion,
      bumpData: () => setDataVersion((v) => v + 1),
      updateProject: async (id, expectedRevision, patch) => {
        const p = await call('project:update', { id, expectedRevision, patch });
        setProjects((cur) => (p.status === 'archived' ? cur.filter((x) => x.id !== id) : cur.map((x) => (x.id === id ? p : x))));
        return p;
      },
      activeProject: projects.find((p) => p.id === activeId) ?? null,
      setSetting,
      createProject: async (title, clientRequestId) => {
        const r = await call('project:create', { title, clientRequestId });
        addProject(r.project);
        return r.project;
      },
      createDemo: async (clientRequestId) => {
        const r = await call('project:createDemo', { clientRequestId });
        addProject(r.project);
        return r.project;
      },
      reloadProjects: async () => { setProjects(await call('project:list')); },
      selectProject: (id) => {
        persistNav(retargetProject(lastRef.current, id));
        void setSetting('nav.activeProjectId', id).catch(() => undefined);
      },
      rememberRoute: (room, path) => {
        if (lastRef.current[room] === path) return;
        persistNav({ ...lastRef.current, [room]: path });
      }
    };
  }, [status, error, projects, settings, lastByRoom, dataVersion, setSetting, persistNav, addProject]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}