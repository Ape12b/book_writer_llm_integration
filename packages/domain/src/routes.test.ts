import { describe, expect, it } from 'vitest';
import { formatRoute, parseRoute, resolveEntry, retargetProject, roomOf } from './index';

const P1 = '3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b';
const P2 = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';

describe('routes', () => {
  it('round-trips every canonical route', () => {
    for (const p of ['/academy', '/library', '/library/read/abc-123', `/writing/${P1}/lore`, `/writing/${P1}/brainstorm`,
      `/tower/${P1}`, '/grove/connections', '/grove/assistants', '/grove/knowledge', '/grove/chat']) {
      expect(formatRoute(parseRoute(p)!)).toBe(p);
    }
  });
  it('accepts section roots and defaults', () => {
    expect(parseRoute('/')).toEqual({ name: 'academy' });
    expect(parseRoute('/writing')).toEqual({ name: 'writing', projectId: null, tab: 'manuscript' });
    expect(parseRoute(`/writing/${P1}`)).toEqual({ name: 'writing', projectId: P1, tab: 'manuscript' });
    expect(parseRoute('/grove')).toEqual({ name: 'grove', tab: 'connections' });
  });
  it('rejects malformed or unknown paths', () => {
    for (const p of ['/nope', '/writing/not-a-uuid/lore', `/writing/${P1}/other`, `/writing/${P1}/lore/x`, '/grove/secret',
      '/library/read/../x', '/library/read/', `/tower/${P1}/x`, '/academy/x']) {
      expect(parseRoute(p)).toBeNull();
    }
  });
  it('maps routes to rooms', () => {
    expect(roomOf(parseRoute('/library/read/x')!)).toBe('library');
    expect(roomOf({ name: 'academy' })).toBeNull();
    expect(roomOf(parseRoute('/grove/chat')!)).toBe('grove');
  });
});

describe('entry resolution (A05-A07)', () => {
  const base = { lastByRoom: {}, activeProjectId: null, projectIds: new Set<string>() };
  it('Library and Grove never need a project', () => {
    expect(resolveEntry('library', base)).toEqual({ path: '/library' });
    expect(resolveEntry('grove', base)).toEqual({ path: '/grove/connections' });
  });
  it('Writing and Tower ask for a project when none exists', () => {
    expect(resolveEntry('writing', base)).toEqual({ needsProject: true });
    expect(resolveEntry('tower', base)).toEqual({ needsProject: true });
  });
  it('restores remembered context, including the Writing tab and the reader', () => {
    const ctx = { lastByRoom: { writing: `/writing/${P1}/lore`, library: '/library/read/book-1' }, activeProjectId: P1, projectIds: new Set([P1]) };
    expect(resolveEntry('writing', ctx)).toEqual({ path: `/writing/${P1}/lore` });
    expect(resolveEntry('library', ctx)).toEqual({ path: '/library/read/book-1' });
  });
  it('ignores remembered context for a project that no longer exists', () => {
    const ctx = { lastByRoom: { writing: `/writing/${P2}/lore` }, activeProjectId: P1, projectIds: new Set([P1]) };
    expect(resolveEntry('writing', ctx)).toEqual({ path: `/writing/${P1}/manuscript` });
    expect(resolveEntry('writing', { ...ctx, activeProjectId: null })).toEqual({ needsProject: true });
  });
  it('retargets Writing and Tower contexts when the project switches', () => {
    const out = retargetProject({ writing: `/writing/${P1}/lore`, library: '/library' }, P2);
    expect(out).toEqual({ writing: `/writing/${P2}/lore`, tower: `/tower/${P2}`, library: '/library' });
  });
});