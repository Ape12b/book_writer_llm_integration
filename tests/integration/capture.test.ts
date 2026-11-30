// NF-10 capture through the real store (refinement task 13): a reading selection or an assistant idea becomes a brainstorming note with
// provenance in ONE transaction; idempotent retry; failure leaves nothing; migration 14; the read side reports source ok / stale / missing and
// answer deleted; delete/restore of the note; nothing is ever sent over the network.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { AnswerCitation, EpubLocator, SentContext } from '@nocturne/domain';
import { MIGRATIONS, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, expectAppError, newStore } from './helpers';
afterEach(cleanupTempDirs);

const count = (s: Store, table: string): number => (s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

function world() {
  const { store, dir } = newStore();
  const projectId = store.projects.create({ title: 'The Lantern Gate' }).project.id;
  const itemId = randomUUID();
  const sourceId = randomUUID();
  store.files.writeAtomic('originals/x/a.epub', 'not a real book; the catalog row is what matters here');
  store.library.createImported({
    itemId, sourceId, title: 'The Lantern Orchard', author: 'A. Reader', format: 'epub', contentHash: 'a'.repeat(64), originalName: 'a.epub',
    managedPath: 'originals/x/a.epub', mediaType: 'application/epub+zip', byteSize: 1, originalModifiedAt: null, metadata: { notices: [] }
  });
  const locator: EpubLocator = { v: 1, kind: 'epub', sourceId, sourceRevision: 1, spineIndex: 2, spineId: 'ch3', anchor: 5, offset: 10, progression: 0.4, quote: 'The orchard keeps its own hours' };
  const reading = (over: Record<string, unknown> = {}) => ({
    kind: 'reading' as const, bookId: itemId, bookRevision: 1, contentHash: 'a'.repeat(64), locator,
    quote: 'The orchard keeps its own hours.', prefix: 'At dusk, ', suffix: ' and the lamps agree.', ...over
  });
  const req = (over: Record<string, unknown> = {}) => ({
    projectId, title: 'Orchard time', body: 'An idea: the gate keeps its own hours too.', tags: ['time', 'gate'], source: reading(), idempotencyKey: randomUUID(), ...over
  });
  return { store, dir, projectId, itemId, sourceId, locator, reading, req };
}
type World = ReturnType<typeof world>;

/** An assistant with one stored complete answer that cites one passage. */
function answer(w: World, opts: { status?: 'complete' | 'running' | 'failed'; role?: 'assistant' | 'user' } = {}) {
  const profile = w.store.assistants.create({ name: 'Helper', role: 'Test helper' });
  const thread = w.store.chat.ensureThread(profile.id, { kind: 'book', itemId: w.itemId }, 'The Lantern Orchard');
  const chunkId = randomUUID();
  const citation: AnswerCitation = { n: 1, chunkId, sourceTitle: 'The Lantern Orchard', locationLabel: 'Chapter 3', excerpt: 'x', resolution: 'resolved', reason: null };
  const sent = { destination: 'loopback', host: '127.0.0.1:1234', adapterType: 'openai-compatible', connectionName: 'Local LM', modelId: 'm1' } as unknown as SentContext;
  const messageId = w.store.chat.addMessage(thread, {
    role: opts.role ?? 'assistant', text: 'The gate could keep its own hours.', status: opts.status ?? 'complete', citations: [citation], sent,
    meta: { mode: 'ask', modelId: 'm1', destination: 'loopback' }
  });
  return { profile, thread, chunkId, messageId };
}

describe('capture from reading', () => {
  it('saves the note and its provenance together, and both survive a restart', () => {
    const w = world();
    const r = w.store.capture.saveIdea(w.req());
    expect(r.created).toBe(true);
    expect(r.note).toMatchObject({ projectId: w.projectId, title: 'Orchard time', body: 'An idea: the gate keeps its own hours too.', tags: ['time', 'gate'], revision: 1 });
    expect(r.provenance).toMatchObject({
      noteId: r.note.id, kind: 'reading', assistant: null, backTo: { to: 'writing', projectId: w.projectId, tab: 'brainstorm', recordId: r.note.id },
      reading: { bookId: w.itemId, bookTitle: 'The Lantern Orchard', bookRevision: 1, contentHash: 'a'.repeat(64), state: 'ok', reason: null, quote: 'The orchard keeps its own hours.', prefix: 'At dusk, ', suffix: ' and the lamps agree.', open: { to: 'reader', itemId: w.itemId, locator: w.locator } }
    });
    expect(w.store.notes.list(w.projectId)).toHaveLength(1);
    expect(count(w.store, 'note_provenance')).toBe(1);
    w.store.close();
    const again = openStore(w.dir);
    expect(again.capture.provenance(r.note.id)).toMatchObject({ kind: 'reading', reading: { state: 'ok', quote: 'The orchard keeps its own hours.' } });
    expect(again.notes.get(r.note.id).title).toBe('Orchard time');
    again.close();
  });

  it('a note written by hand has no provenance; an unknown note is NOT_FOUND', async () => {
    const w = world();
    const n = w.store.notes.create({ projectId: w.projectId, title: 'By hand', body: '' });
    expect(w.store.capture.provenance(n.id)).toBeNull();
    await expectAppError(() => w.store.capture.provenance(randomUUID()), 'NOT_FOUND');
    w.store.close();
  });

  it('refuses a book that changed, a location for another copy, a wrong hash, a missing book and an unknown project, and writes nothing', async () => {
    const w = world();
    const ok = w.req();
    w.store.db.prepare('UPDATE source_files SET source_revision = 2 WHERE id = ?').run(w.sourceId);
    expect((await expectAppError(() => w.store.capture.saveIdea(ok), 'CONFLICT')).kind).toBe('book_changed');
    w.store.db.prepare('UPDATE source_files SET source_revision = 1 WHERE id = ?').run(w.sourceId);
    await expectAppError(() => w.store.capture.saveIdea(w.req({ source: w.reading({ contentHash: 'b'.repeat(64) }) })), 'CONFLICT');
    await expectAppError(() => w.store.capture.saveIdea(w.req({ source: w.reading({ locator: { ...w.locator, sourceId: randomUUID() } }) })), 'CONFLICT');
    await expectAppError(() => w.store.capture.saveIdea(w.req({ source: w.reading({ locator: { v: 1, kind: 'pdf', sourceId: w.sourceId, sourceRevision: 1, pageIndex: 0, pageCount: 3, offset: 0, quote: '' } }) })), 'VALIDATION');
    await expectAppError(() => w.store.capture.saveIdea(w.req({ source: w.reading({ bookId: randomUUID() }) })), 'NOT_FOUND');
    await expectAppError(() => w.store.capture.saveIdea(w.req({ projectId: randomUUID() })), 'NOT_FOUND');
    expect(count(w.store, 'brainstorm_notes')).toBe(0);
    expect(count(w.store, 'note_provenance')).toBe(0);
    w.store.close();
  });
});

describe('capture from an assistant answer', () => {
  it('records the assistant, model, connection and destination from the stored answer, and keeps the book selection the answer was about', () => {
    const w = world();
    const a = answer(w);
    const r = w.store.capture.saveIdea(w.req({ source: { kind: 'assistant', messageId: a.messageId, citedChunkIds: [a.chunkId], reading: w.reading() } }));
    expect(r.provenance).toMatchObject({
      kind: 'assistant',
      assistant: { messageId: a.messageId, profileId: a.profile.id, profileName: 'Helper', modelId: 'm1', connectionName: 'Local LM', destination: 'loopback', citedChunkIds: [a.chunkId], state: 'ok', reason: null, profileExists: true },
      reading: { bookId: w.itemId, state: 'ok' }
    });
    w.store.close();
  });

  it('works without a book selection, and rejects a foreign cited passage, a user message, an unfinished answer and an unknown answer', async () => {
    const w = world();
    const a = answer(w);
    const ok = w.store.capture.saveIdea(w.req({ source: { kind: 'assistant', messageId: a.messageId } }));
    expect(ok.provenance).toMatchObject({ kind: 'assistant', reading: null, assistant: { citedChunkIds: [] } });
    const before = count(w.store, 'brainstorm_notes');
    await expectAppError(() => w.store.capture.saveIdea(w.req({ source: { kind: 'assistant', messageId: a.messageId, citedChunkIds: [randomUUID()] } })), 'VALIDATION');
    await expectAppError(() => w.store.capture.saveIdea(w.req({ source: { kind: 'assistant', messageId: randomUUID() } })), 'NOT_FOUND');
    await expectAppError(() => w.store.capture.saveIdea(w.req({ source: { kind: 'assistant', messageId: answer(w, { role: 'user' }).messageId } })), 'VALIDATION');
    await expectAppError(() => w.store.capture.saveIdea(w.req({ source: { kind: 'assistant', messageId: answer(w, { status: 'running' }).messageId } })), 'VALIDATION');
    expect(count(w.store, 'brainstorm_notes')).toBe(before);
    w.store.close();
  });

  it('grants no source approval and implies none: grants, scope and the book index are untouched', () => {
    const w = world();
    const a = answer(w);
    const grants = JSON.stringify(w.store.db.prepare('SELECT * FROM source_grants').all());
    const scope = JSON.stringify(w.store.assistants.effectiveScope(a.profile.id));
    const units = count(w.store, 'index_units');
    w.store.capture.saveIdea(w.req({ source: { kind: 'assistant', messageId: a.messageId, citedChunkIds: [a.chunkId], reading: w.reading() } }));
    expect(JSON.stringify(w.store.db.prepare('SELECT * FROM source_grants').all())).toBe(grants);
    expect(JSON.stringify(w.store.assistants.effectiveScope(a.profile.id))).toBe(scope);
    expect(count(w.store, 'index_units')).toBe(units);
    w.store.close();
  });

  it('keeps the note when the conversation or the assistant is deleted, and says so on read', () => {
    const w = world();
    const a = answer(w);
    const r = w.store.capture.saveIdea(w.req({ source: { kind: 'assistant', messageId: a.messageId, reading: w.reading() } }));
    w.store.chat.deleteThread(a.thread);
    expect(w.store.capture.provenance(r.note.id)!.assistant).toMatchObject({ state: 'message-deleted', profileName: 'Helper', modelId: 'm1', profileExists: true, reason: expect.stringMatching(/conversation/) });
    w.store.assistants.delete(a.profile.id);
    expect(w.store.capture.provenance(r.note.id)!.assistant).toMatchObject({ state: 'message-deleted', profileExists: false });
    expect(w.store.notes.get(r.note.id).body).toBe('An idea: the gate keeps its own hours too.');
    w.store.close();
  });
});

describe('idempotency and duplicates', () => {
  it('the same key and content returns the first result and writes nothing; the same key with other content is refused', async () => {
    const w = world();
    const req = w.req();
    const first = w.store.capture.saveIdea(req);
    const second = w.store.capture.saveIdea(structuredClone(req));
    expect(second.created).toBe(false);
    expect(second.note.id).toBe(first.note.id);
    expect(count(w.store, 'brainstorm_notes')).toBe(1);
    expect(count(w.store, 'note_provenance')).toBe(1);
    const d = await expectAppError(() => w.store.capture.saveIdea({ ...req, title: 'Edited after the first try' }), 'CONFLICT');
    expect(d.kind).toBe('idempotency_key_reused');
    expect(count(w.store, 'brainstorm_notes')).toBe(1);
    expect(w.store.notes.get(first.note.id).title).toBe('Orchard time');
    w.store.close();
  });

  it('a retry still returns the first result when the book was removed or the note was deleted in between (nothing is recreated)', () => {
    const w = world();
    const req = w.req();
    const first = w.store.capture.saveIdea(req);
    w.store.library.remove(w.itemId, 'catalog');
    w.store.notes.softDelete(first.note.id);
    const again = w.store.capture.saveIdea(req);
    expect(again).toMatchObject({ created: false, note: { id: first.note.id } });
    expect(again.note.deletedAt).not.toBeNull();
    expect(count(w.store, 'brainstorm_notes')).toBe(1);
    w.store.close();
  });

  it('a different key with identical content makes a second note and reports the first as a possible duplicate; a deleted first note is not reported', () => {
    const w = world();
    const first = w.store.capture.saveIdea(w.req());
    expect(first.possibleDuplicates).toEqual([]);
    const second = w.store.capture.saveIdea(w.req());
    expect(second.created).toBe(true);
    expect(second.note.id).not.toBe(first.note.id);
    expect(second.possibleDuplicates).toEqual([{ noteId: first.note.id, title: 'Orchard time' }]);
    expect(w.store.notes.list(w.projectId)).toHaveLength(2);
    w.store.notes.softDelete(first.note.id);
    expect(w.store.capture.saveIdea(w.req()).possibleDuplicates).toEqual([{ noteId: second.note.id, title: 'Orchard time' }]);
    w.store.close();
  });

  it('the same key in another project is a different save', () => {
    const w = world();
    const other = w.store.projects.create({ title: 'Other' }).project.id;
    const req = w.req();
    const a = w.store.capture.saveIdea(req);
    const b = w.store.capture.saveIdea({ ...req, projectId: other });
    expect(b.created).toBe(true);
    expect(b.note.id).not.toBe(a.note.id);
    w.store.close();
  });
});

describe('failure leaves nothing', () => {
  it('a failure while writing the provenance rolls the note back too, and the same key can be retried afterwards', async () => {
    const w = world();
    w.store.db.exec(`CREATE TRIGGER fail_provenance BEFORE INSERT ON note_provenance BEGIN SELECT RAISE(ABORT, 'injected failure'); END`);
    const req = w.req();
    expect(() => w.store.capture.saveIdea(req)).toThrow(/injected failure/);
    expect(count(w.store, 'brainstorm_notes')).toBe(0);
    expect(count(w.store, 'note_provenance')).toBe(0);
    expect(w.store.notes.list(w.projectId)).toEqual([]);
    w.store.db.exec('DROP TRIGGER fail_provenance');
    const ok = w.store.capture.saveIdea(req);
    expect(ok.created).toBe(true);
    expect(count(w.store, 'brainstorm_notes')).toBe(1);
    w.store.close();
  });

  it('a failure while creating the note leaves no provenance', () => {
    const w = world();
    w.store.db.exec(`CREATE TRIGGER fail_note BEFORE INSERT ON brainstorm_notes BEGIN SELECT RAISE(ABORT, 'injected note failure'); END`);
    expect(() => w.store.capture.saveIdea(w.req())).toThrow(/injected note failure/);
    expect(count(w.store, 'note_provenance')).toBe(0);
    w.store.close();
  });
});

describe('the source as it is now', () => {
  it('missing when the book is removed (restorable) or purged, ok again after restore; the quote stays on the note', () => {
    const w = world();
    const r = w.store.capture.saveIdea(w.req());
    w.store.library.remove(w.itemId, 'catalog');
    const gone = w.store.capture.provenance(r.note.id)!.reading!;
    expect(gone).toMatchObject({ state: 'missing', quote: 'The orchard keeps its own hours.', open: { to: 'none' }, reason: expect.stringMatching(/Restore it/) });
    expect(w.store.notes.get(r.note.id).title).toBe('Orchard time');
    w.store.library.restore(w.itemId);
    expect(w.store.capture.provenance(r.note.id)!.reading).toMatchObject({ state: 'ok', open: { to: 'reader', itemId: w.itemId } });
    w.store.library.remove(w.itemId, 'original');
    w.store.library.purge(w.itemId, true);
    const purged = w.store.capture.provenance(r.note.id)!.reading!;
    expect(purged).toMatchObject({ state: 'missing', bookTitle: 'The Lantern Orchard', open: { to: 'none' }, reason: expect.stringMatching(/permanently/) });
    expect(w.store.notes.get(r.note.id).id).toBe(r.note.id);
    w.store.close();
  });

  it('stale when the stored revision or content changed; the reader still opens the book, with the reason', () => {
    const w = world();
    const r = w.store.capture.saveIdea(w.req());
    w.store.db.prepare('UPDATE source_files SET source_revision = 2 WHERE id = ?').run(w.sourceId);
    expect(w.store.capture.provenance(r.note.id)!.reading).toMatchObject({ state: 'stale', bookRevision: 1, open: { to: 'reader', itemId: w.itemId, locator: w.locator }, reason: expect.stringMatching(/changed/) });
    w.store.db.prepare('UPDATE source_files SET source_revision = 1, content_hash = ? WHERE id = ?').run('c'.repeat(64), w.sourceId);
    expect(w.store.capture.provenance(r.note.id)!.reading).toMatchObject({ state: 'stale' });
    w.store.db.prepare('UPDATE source_files SET content_hash = ? WHERE id = ?').run('a'.repeat(64), w.sourceId);
    expect(w.store.capture.provenance(r.note.id)!.reading).toMatchObject({ state: 'ok' });
    w.store.close();
  });
});

describe('deleting and restoring the note', () => {
  it('the provenance stays with a deleted note and is back, unchanged, after restore', () => {
    const w = world();
    const r = w.store.capture.saveIdea(w.req());
    const before = JSON.stringify(w.store.capture.provenance(r.note.id));
    w.store.notes.softDelete(r.note.id);
    expect(w.store.notes.list(w.projectId)).toEqual([]);
    expect(w.store.notes.listDeleted(w.projectId).map((n) => n.id)).toEqual([r.note.id]);
    expect(JSON.stringify(w.store.capture.provenance(r.note.id))).toBe(before);
    w.store.notes.restore(r.note.id);
    expect(w.store.notes.list(w.projectId).map((n) => n.id)).toEqual([r.note.id]);
    expect(JSON.stringify(w.store.capture.provenance(r.note.id))).toBe(before);
    expect(count(w.store, 'note_provenance')).toBe(1);
    w.store.close();
  });
});

describe('migration 14', () => {
  it('upgrades a version 13 database in place: existing notes kept, the table is new and empty, capture works, running again is harmless', () => {
    const w = world();
    const manual = w.store.notes.create({ projectId: w.projectId, title: 'Old note', body: 'kept' });
    w.store.db.exec('DROP TABLE note_provenance; PRAGMA user_version = 13');
    w.store.close();
    const up = openStore(w.dir);
    expect(up.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(up.notes.get(manual.id).body).toBe('kept');
    expect(up.capture.provenance(manual.id)).toBeNull();
    expect(count(up, 'note_provenance')).toBe(0);
    const r = up.capture.saveIdea(w.req());
    expect(r.created).toBe(true);
    up.db.exec('PRAGMA user_version = 13');
    up.close();
    const again = openStore(w.dir);
    expect(again.capture.provenance(r.note.id)).toMatchObject({ kind: 'reading' });
    expect(count(again, 'note_provenance')).toBe(1);
    again.close();
  });
});

describe('capture sends nothing', () => {
  it('makes zero network requests for reading capture, assistant capture, retry and reading provenance', () => {
    const w = world();
    const a = answer(w);
    const real = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = (async () => { requests++; throw new Error('capture must not use the network'); }) as typeof fetch;
    try {
      const r1 = w.store.capture.saveIdea(w.req());
      const req2 = w.req({ source: { kind: 'assistant', messageId: a.messageId, citedChunkIds: [a.chunkId], reading: w.reading() } });
      const r2 = w.store.capture.saveIdea(req2);
      w.store.capture.saveIdea(req2);
      w.store.capture.provenance(r1.note.id);
      w.store.capture.provenance(r2.note.id);
    } finally { globalThis.fetch = real; }
    expect(requests).toBe(0);
    w.store.close();
  });

  it('the capture modules import no network module and call no fetch', () => {
    for (const rel of ['../../packages/storage/src/capture.ts', '../../packages/domain/src/capture.ts']) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
      expect(src, rel).not.toMatch(/node:(http|https|net|tls|dgram|dns)|\bfetch\s*\(|XMLHttpRequest|WebSocket|@nocturne\/ai/);
    }
  });
});
