import { AppError, assertSetting, toSafeError, type AppInfo, type CommandName, type Result } from '@nocturne/domain';
import { createDemoProject, type Store } from '@nocturne/storage';

type Payload = Record<string, unknown>;

function obj(v: unknown): Payload {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new AppError('VALIDATION', 'Invalid request');
  return v as Payload;
}
function optString(p: Payload, key: string, max: number): string | undefined {
  const v = p[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > max) throw new AppError('VALIDATION', `Invalid ${key}`);
  return v;
}

export interface CommandContext {
  store: Store;
  appInfo: () => Omit<AppInfo, 'schemaVersion'>;
}

/** Validated command handlers. All payloads come from an untrusted renderer. */
export function createCommands(ctx: CommandContext): Record<CommandName, (payload: unknown) => unknown> {
  const { store } = ctx;
  return {
    'app:info': () => ({ ...ctx.appInfo(), schemaVersion: store.schemaVersion }),
    'project:list': (raw) => store.projects.list({ includeArchived: obj(raw).includeArchived === true }),
    'project:create': (raw) => {
      const p = obj(raw);
      const r = store.projects.create({
        title: p.title as string,
        author: optString(p, 'author', 300),
        synopsis: optString(p, 'synopsis', 20_000),
        clientRequestId: optString(p, 'clientRequestId', 100)
      });
      return { project: r.project, firstDocumentId: r.firstDocumentId };
    },
    'project:createDemo': (raw) => {
      const r = createDemoProject(store, optString(obj(raw), 'clientRequestId', 100));
      return { project: r.project, firstDocumentId: r.firstDocumentId };
    },
    'settings:getAll': () => store.settings.all(),
    'workspace:get': (raw) => store.settings.getWorkspace(obj(raw).workspace as string),
    'workspace:set': (raw) => {
      const p = obj(raw);
      if (!p.state || typeof p.state !== 'object' || Array.isArray(p.state)) throw new AppError('VALIDATION', 'Invalid state');
      store.settings.setWorkspace(p.workspace as string, p.state as Record<string, unknown>);
      return null;
    },
    'settings:set': (raw) => {
      const p = obj(raw);
      assertSetting(p.key, p.value);
      store.settings.set(p.key, p.value as never);
      return store.settings.all();
    }
  };
}

export function dispatch(commands: ReturnType<typeof createCommands>, name: CommandName, payload: unknown): Result<unknown> {
  try {
    return { ok: true, data: commands[name](payload) };
  } catch (err) {
    const safe = toSafeError(err);
    // Log only the code; never payloads (they may contain manuscript text).
    console.error(`[command ${name}] ${safe.code}`);
    return { ok: false, error: safe };
  }
}