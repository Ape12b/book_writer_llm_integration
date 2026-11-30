import { isUuid } from './settings';
import type { RoomId } from './rooms';

export const WRITING_TABS = ['manuscript', 'lore', 'brainstorm', 'import'] as const;
export type WritingTab = (typeof WRITING_TABS)[number];
export const GROVE_TABS = ['connections', 'assistants', 'knowledge', 'chat'] as const;
export type GroveTab = (typeof GROVE_TABS)[number];

export type Route =
  | { name: 'academy' }
  | { name: 'library' }
  | { name: 'reader'; itemId: string }
  | { name: 'writing'; projectId: string | null; tab: WritingTab }
  | { name: 'tower'; projectId: string | null }
  | { name: 'grove'; tab: GroveTab };

const ITEM_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Parses an in-app path such as `/writing/<uuid>/lore`. Returns null for anything unknown or malformed. */
export function parseRoute(path: string): Route | null {
  if (typeof path !== 'string' || path.length > 512) return null;
  const parts = path.split(/[?#]/)[0]!.split('/').filter((p, i) => !(p === '' && i === 0));
  const [a, b, c, d] = parts;
  if (a === undefined || (a === '' && parts.length === 1)) return { name: 'academy' };
  switch (a) {
    case 'academy':
      return parts.length === 1 ? { name: 'academy' } : null;
    case 'library':
      if (parts.length === 1) return { name: 'library' };
      if (b === 'read' && c && ITEM_ID.test(c) && parts.length === 3) return { name: 'reader', itemId: c };
      return null;
    case 'writing': {
      if (parts.length === 1) return { name: 'writing', projectId: null, tab: 'manuscript' };
      if (!isUuid(b) || parts.length > 3) return null;
      const tab = c ?? 'manuscript';
      return (WRITING_TABS as readonly string[]).includes(tab) ? { name: 'writing', projectId: b, tab: tab as WritingTab } : null;
    }
    case 'tower':
      if (parts.length === 1) return { name: 'tower', projectId: null };
      return parts.length === 2 && isUuid(b) ? { name: 'tower', projectId: b } : null;
    case 'grove': {
      if (parts.length === 1) return { name: 'grove', tab: 'connections' };
      if (parts.length !== 2 || d !== undefined) return null;
      return (GROVE_TABS as readonly string[]).includes(b ?? '') ? { name: 'grove', tab: b as GroveTab } : null;
    }
    default:
      return null;
  }
}

export function formatRoute(r: Route): string {
  switch (r.name) {
    case 'academy': return '/academy';
    case 'library': return '/library';
    case 'reader': return `/library/read/${r.itemId}`;
    case 'writing': return r.projectId ? `/writing/${r.projectId}/${r.tab}` : '/writing';
    case 'tower': return r.projectId ? `/tower/${r.projectId}` : '/tower';
    case 'grove': return `/grove/${r.tab}`;
  }
}

/** The academy destination a route belongs to (null for the academy itself). */
export function roomOf(r: Route): RoomId | null {
  switch (r.name) {
    case 'academy': return null;
    case 'library':
    case 'reader': return 'library';
    default: return r.name;
  }
}

export type LastByRoom = Partial<Record<RoomId, string>>;

export interface EntryContext {
  lastByRoom: LastByRoom;
  activeProjectId: string | null;
  projectIds: ReadonlySet<string>;
}

export type EntryResolution = { path: string } | { needsProject: true };

/**
 * Where entering a room should go: its remembered context if still valid, else the room's default.
 * Writing and Tower need a project; without one the caller shows a picker instead of navigating.
 */
export function resolveEntry(room: RoomId, ctx: EntryContext): EntryResolution {
  const last = ctx.lastByRoom[room];
  const parsed = last ? parseRoute(last) : null;
  if (parsed && roomOf(parsed) === room) {
    if (parsed.name === 'writing' || parsed.name === 'tower') {
      if (parsed.projectId && ctx.projectIds.has(parsed.projectId)) return { path: formatRoute(parsed) };
    } else {
      return { path: formatRoute(parsed) };
    }
  }
  switch (room) {
    case 'library': return { path: '/library' };
    case 'grove': return { path: '/grove/connections' };
    case 'writing':
      return ctx.activeProjectId && ctx.projectIds.has(ctx.activeProjectId)
        ? { path: `/writing/${ctx.activeProjectId}/manuscript` } : { needsProject: true };
    case 'tower':
      return ctx.activeProjectId && ctx.projectIds.has(ctx.activeProjectId)
        ? { path: `/tower/${ctx.activeProjectId}` } : { needsProject: true };
  }
}

/** Re-targets remembered Writing/Tower contexts to another project, keeping the Writing tab. */
export function retargetProject(last: LastByRoom, projectId: string): LastByRoom {
  const out: LastByRoom = { ...last };
  const w = last.writing ? parseRoute(last.writing) : null;
  out.writing = formatRoute({ name: 'writing', projectId, tab: w?.name === 'writing' ? w.tab : 'manuscript' });
  out.tower = formatRoute({ name: 'tower', projectId });
  return out;
}