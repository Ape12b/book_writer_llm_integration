import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  AppError, MAX_BODY, STAGING_PLAN_VERSION, STAGING_RULES, nearestChapterAncestor, stagingItemsToApply, validateStagingPlan,
  type StagingItem, type StagingPlan
} from '@nocturne/domain';
import { buildZip } from '../fixtures';
import {
  buildStagingPlan, classifyFile, isInsideRoot, isSafeRelativePath, isSafeSegment, normalizeName, normalizeTitle, titleFromName,
  type StagingExistingData
} from './index';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '../../../../tests/fixtures');
const NOVEL = join(FIXTURES, 'staging/novel');
const OBSERVATORY_DOCX = join(FIXTURES, 'docx/observatory-notes.docx');

const base = mkdtempSync(join(tmpdir(), 'nocturne-staging-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let counter = 0;
const tmp = (): string => { const d = join(base, `t${++counter}`); mkdirSync(d, { recursive: true }); return d; };
/** A fresh writable copy of the committed novel tree. */
const novelCopy = (): string => { const d = join(tmp(), 'novel'); cpSync(NOVEL, d, { recursive: true }); return d; };
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const FIXED = { planId: '00000000-0000-4000-8000-000000000001', now: new Date('2026-11-26T00:00:00.000Z') } as const;

const MIN_DOCX = (body: string): Buffer => buildZip([
  { name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
  { name: 'word/document.xml', data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>` }
]);
const para = (t: string): string => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
const heading = (t: string, level = 1): string => `<w:p><w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>`;

const byPath = (plan: StagingPlan, rel: string, section: number | null = null): StagingItem => {
  const i = plan.items.find((x) => x.relativePath === rel && x.sectionIndex === section);
  if (!i) throw new Error(`no item for ${rel}`);
  return i;
};
const summary = (i: StagingItem): [string, string | null, string, string] => [i.target, i.loreType, i.confidence, i.reason.rule];

describe('classification rules', () => {
  it('normalizes names: ordering numbers, separators and case are ignored', () => {
    expect(normalizeName('02_Magic-System')).toBe('magic system');
    expect(normalizeName('  CHARACTERS ')).toBe('characters');
    expect(titleFromName('03_The Storm')).toBe('The Storm');
    expect(titleFromName('2024')).toBe('2024');
    expect(normalizeTitle('The  Storm!')).toBe(normalizeTitle('the storm'));
  });

  it('prefers front matter, then the nearest folder keyword, then the file name, then asks (low confidence note)', () => {
    expect(pick(classifyFile({ folders: ['Characters'], stem: 'x', frontMatterValue: 'place' }))).toEqual({ target: 'lore', loreType: 'place', confidence: 'high', rule: 'classify.front_matter' });
    expect(pick(classifyFile({ folders: ['Notes', 'Characters', 'Heroes'], stem: 'Tomas' }))).toMatchObject({ target: 'lore', loreType: 'character', rule: 'classify.folder_keyword' });
    expect(pick(classifyFile({ folders: ['Characters', 'Notes'], stem: 'Tomas' }))).toMatchObject({ target: 'note', rule: 'classify.folder_keyword' });
    expect(pick(classifyFile({ folders: [], stem: '07 Chapter Seven' }))).toMatchObject({ target: 'chapter', confidence: 'medium', rule: 'classify.filename_pattern' });
    expect(pick(classifyFile({ folders: [], stem: 'Notes on rain' }))).toMatchObject({ target: 'note', confidence: 'medium' });
    expect(pick(classifyFile({ folders: [], stem: 'Chat log' }))).toMatchObject({ target: 'note', confidence: 'low', rule: 'classify.fallback_note' });
    // An unknown front matter value falls through to the folder rule rather than guessing.
    expect(pick(classifyFile({ folders: ['Places'], stem: 'x', frontMatterValue: 'gadget' }))).toMatchObject({ loreType: 'place', rule: 'classify.folder_keyword' });
  });

  it('lists every rule id it can emit', () => {
    for (const c of [classifyFile({ folders: [], stem: 'z' }), classifyFile({ folders: ['Lore'], stem: 'z' })]) expect(STAGING_RULES).toContain(c.reason.rule);
  });
});
function pick(c: ReturnType<typeof classifyFile>): { target: string; loreType: string | null; confidence: string; rule: string } {
  return { target: c.kind === 'manuscript' ? 'chapter' : c.kind, loreType: c.loreType, confidence: c.confidence, rule: c.reason.rule };
}

describe('path safety helpers', () => {
  it('accepts plain relative paths and rejects traversal, absolute and drive paths', () => {
    for (const ok of ['a.md', 'Manuscript/01 Arrival.md', 'a b/c.txt']) expect(isSafeRelativePath(ok)).toBe(true);
    for (const bad of ['', '/etc/x', '../x', 'a/../b', 'a//b', './a', 'C:/x', 'C:x', 'a\\b', 'a/\0b']) expect(isSafeRelativePath(bad), bad).toBe(false);
    expect(isSafeSegment('..')).toBe(false);
    expect(isSafeSegment('ok.md')).toBe(true);
  });
  it('knows what is inside the root', () => {
    const root = tmp();
    expect(isInsideRoot(root, root)).toBe(true);
    expect(isInsideRoot(root, join(root, 'a', 'b'))).toBe(true);
    expect(isInsideRoot(root, dirname(root))).toBe(false);
    expect(isInsideRoot(root, `${root}-sibling`)).toBe(false);
    expect(isInsideRoot(root, join(root, '..', 'x'))).toBe(false);
  });
});

describe('plan for the committed novel fixture folder', () => {
  let plan: StagingPlan;
  it('classifies each file with the rule that decided it', async () => {
    plan = await buildStagingPlan({ path: NOVEL, ...FIXED });
    expect(plan.version).toBe(STAGING_PLAN_VERSION);
    expect(plan.input).toEqual({ mode: 'folder', rootName: 'novel' });
    const table = Object.fromEntries(plan.items.map((i) => [i.relativePath, summary(i)]));
    expect(table).toEqual({
      'Characters': ['group', null, 'high', 'structure.folder_group'],
      'Characters/Heroes': ['group', null, 'high', 'structure.folder_group'],
      'Characters/Heroes/Tomas.md': ['lore', 'character', 'high', 'classify.folder_keyword'],
      'Characters/Elena Marrow.md': ['lore', 'character', 'high', 'classify.folder_keyword'],
      'Lore': ['group', null, 'high', 'structure.folder_group'],
      'Lore/Guild Rules.md': ['lore', null, 'high', 'classify.folder_keyword'],
      'Lore/Star Calendar.md': ['lore', 'concept', 'high', 'classify.front_matter'],
      'Manuscript': ['group', null, 'high', 'structure.folder_group'],
      'Manuscript/01 The Long Night': ['chapter', null, 'high', 'structure.folder_chapter'],
      'Manuscript/01 The Long Night/01 Arrival.md': ['scene', null, 'high', 'classify.folder_keyword'],
      'Manuscript/01 The Long Night/02 The Lamp.md': ['scene', null, 'high', 'classify.folder_keyword'],
      'Manuscript/02_Morning.md': ['chapter', null, 'high', 'classify.folder_keyword'],
      'Manuscript/Chapter 3 - Departure.txt': ['chapter', null, 'high', 'classify.folder_keyword'],
      'Notes': ['group', null, 'high', 'structure.folder_group'],
      'Notes/ideas.txt': ['note', null, 'high', 'classify.folder_keyword'],
      'Notes/Rain scene.md': ['note', null, 'high', 'classify.folder_keyword'],
      'Old copies': ['group', null, 'high', 'structure.folder_group'],
      'Old copies/Arrival copy.md': ['note', null, 'low', 'classify.fallback_note'],
      'Places': ['group', null, 'high', 'structure.folder_group'],
      'Places/Observatory Hill.md': ['lore', 'place', 'high', 'classify.folder_keyword'],
      'Unsorted thoughts.txt': ['note', null, 'low', 'classify.fallback_note']
    });
  });

  it('builds hierarchy from folders, with parents before children and stable sibling positions', () => {
    const ids = new Map(plan.items.map((i, n) => [i.id, n]));
    for (const i of plan.items) if (i.parentId) expect(ids.get(i.parentId)!).toBeLessThan(ids.get(i.id)!);
    const arrival = byPath(plan, 'Manuscript/01 The Long Night/01 Arrival.md');
    expect(arrival.parentId).toBe(byPath(plan, 'Manuscript/01 The Long Night').id);
    expect(nearestChapterAncestor(plan.items, arrival)?.title).toBe('The Long Night');
    expect(byPath(plan, 'Manuscript/01 The Long Night/02 The Lamp.md').position).toBe(1);
    expect(plan.items.filter((i) => i.parentId === byPath(plan, 'Manuscript').id).map((i) => i.title)).toEqual(['The Long Night', 'Morning', 'Chapter 3 - Departure']);
    expect(plan.items.filter((i) => i.parentId === null).map((i) => i.title)).toEqual(['Characters', 'Lore', 'Manuscript', 'Notes', 'Old copies', 'Places', 'Unsorted thoughts']);
  });

  it('derives titles, hashes, counts and previews from the file, not the path', () => {
    const arrival = byPath(plan, 'Manuscript/01 The Long Night/01 Arrival.md');
    expect(arrival.title).toBe('Arrival'); // from the "# Arrival" heading
    expect(arrival.sourceHash).toBe(sha(readFileSync(join(NOVEL, 'Manuscript/01 The Long Night/01 Arrival.md'))));
    expect(arrival.wordCount).toBeGreaterThan(15);
    expect(arrival.preview.startsWith('Ines climbed')).toBe(true);
    expect(byPath(plan, 'Lore/Star Calendar.md').title).toBe('Star Calendar');
    expect(byPath(plan, 'Characters/Heroes/Tomas.md').title).toBe('Tomas');
    expect(byPath(plan, 'Characters').sourceHash).toBeNull();
    expect(plan.stats.files).toBe(13);
    expect(plan.stats.folders).toBe(8);
    expect(plan.stats.byTarget.chapter).toBe(3);
    expect(plan.stats.lowConfidence).toBe(2);
  });

  it('warns about an unrecognised front matter type and falls back to the folder', () => {
    const w = byPath(plan, 'Lore/Guild Rules.md').warnings;
    expect(w.map((x) => x.code)).toEqual(['front_matter_unreadable']);
  });

  it('flags the repeated file in the plan and leaves the decision to the user', () => {
    const copy = byPath(plan, 'Old copies/Arrival copy.md');
    expect(copy.duplicateOf).toEqual([{ kind: 'in-plan', itemId: byPath(plan, 'Manuscript/01 The Long Night/01 Arrival.md').id, title: 'Arrival' }]);
    expect(copy.duplicateResolution).toBeNull();
    expect(byPath(plan, 'Manuscript/01 The Long Night/01 Arrival.md').duplicateOf).toEqual([]);
    // The Lore folder item has no derivable type, which blocks apply until the user chooses one (refinement task 7).
    const guild = byPath(plan, 'Lore/Guild Rules.md');
    expect(validateStagingPlan(plan).map((x) => [x.code, x.itemId])).toEqual([['lore_type_missing', guild.id], ['duplicate_undecided', copy.id]]);
    const decided = { ...plan, items: plan.items.map((i) => (i.id === copy.id ? { ...i, duplicateResolution: 'skip' as const } : i.id === guild.id ? { ...i, loreType: 'concept' as const } : i)) };
    expect(validateStagingPlan(decided)).toEqual([]);
    expect(stagingItemsToApply(decided).some((i) => i.id === copy.id)).toBe(false);
  });

  it('is deterministic: same input, same plan, same ids', async () => {
    const again = await buildStagingPlan({ path: NOVEL, ...FIXED });
    expect(again).toEqual(plan);
    const copy = await buildStagingPlan({ path: novelCopy(), ...FIXED });
    expect(copy.items).toEqual(plan.items);
  });

  it('only contains safe relative paths and never an absolute one', () => {
    for (const i of plan.items) expect(isSafeRelativePath(i.relativePath), i.relativePath).toBe(true);
    expect(JSON.stringify(plan)).not.toContain(base.replace(/\\/g, '\\\\'));
    expect(JSON.stringify(plan)).not.toContain(NOVEL.replace(/\\/g, '\\\\'));
  });
});

describe('what cannot be imported is listed as excluded, never dropped', () => {
  it('excludes unsupported, empty, binary, hidden, oversized and corrupt files with a reason', async () => {
    const root = novelCopy();
    writeFileSync(join(root, 'map.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    writeFileSync(join(root, 'empty.txt'), '');
    writeFileSync(join(root, 'binary.txt'), Buffer.from([0x41, 0x00, 0x42, 0x00, 0x00, 0x01]));
    writeFileSync(join(root, '.hidden.md'), 'hidden');
    writeFileSync(join(root, '~$lock.docx'), 'x');
    writeFileSync(join(root, 'huge.md'), 'word '.repeat(1000));
    writeFileSync(join(root, 'broken.docx'), 'this is not a zip');
    writeFileSync(join(root, 'noext'), 'text');
    const plan = await buildStagingPlan({ path: root, limits: { maxTextBytes: 2000 }, ...FIXED });
    const ex = (rel: string): string | undefined => byPath(plan, rel).exclusion?.code;
    expect(ex('map.png')).toBe('unsupported_format');
    expect(ex('empty.txt')).toBe('empty');
    expect(ex('binary.txt')).toBe('not_text');
    expect(ex('.hidden.md')).toBe('ignored');
    expect(ex('~$lock.docx')).toBe('ignored');
    expect(ex('huge.md')).toBe('too_large');
    expect(ex('broken.docx')).toBe('parse_failed');
    expect(ex('noext')).toBe('unsupported_format');
    for (const rel of ['map.png', 'huge.md', 'broken.docx']) {
      const i = byPath(plan, rel);
      expect(i.target).toBe('excluded');
      expect(i.reason.rule).toBe(`exclude.${i.exclusion!.code}`);
      expect(i.reason.text.length).toBeGreaterThan(10);
    }
    expect(byPath(plan, 'huge.md').sourceHash).toBeNull(); // not read at all
    // An excluded item stays excluded: the plan check refuses a correction that includes it.
    const forced = { items: plan.items.map((i) => (i.relativePath === 'map.png' ? { ...i, target: 'note' as const } : i)) };
    expect(validateStagingPlan(forced).map((x) => x.code)).toContain('forced_exclusion');
    // Everything that was in the folder is in the plan: nothing silently dropped.
    expect(plan.stats.files).toBe(13 + 8);
  });

  it('excludes a Word file that is really something else, and one with an unsafe archive entry', async () => {
    const root = tmp();
    writeFileSync(join(root, 'slip.docx'), buildZip([
      { name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
      { name: 'word/document.xml', data: '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>' },
      { name: '../../evil.txt', data: 'owned' }
    ]));
    writeFileSync(join(root, 'pdf-in-disguise.docx'), '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\nstartxref\n0\n%%EOF\n');
    const plan = await buildStagingPlan({ path: root, ...FIXED });
    for (const rel of ['slip.docx', 'pdf-in-disguise.docx']) {
      expect(byPath(plan, rel).target, rel).toBe('excluded');
      expect(byPath(plan, rel).exclusion?.code, rel).toBe('parse_failed');
    }
  });

  it('does not follow a junction or symbolic link out of the chosen folder', async () => {
    const outside = join(tmp(), 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.md'), 'top secret text outside the chosen folder');
    const root = novelCopy();
    symlinkSync(outside, join(root, 'escape'), 'junction'); // junctions need no special privilege on Windows
    let fileLink = false;
    try { symlinkSync(join(outside, 'secret.md'), join(root, 'link.md'), 'file'); fileLink = true; } catch { /* needs privilege or developer mode on Windows */ }
    const plan = await buildStagingPlan({ path: root, ...FIXED });
    expect(byPath(plan, 'escape').exclusion?.code).toBe('link');
    expect(byPath(plan, 'escape').target).toBe('excluded');
    if (fileLink) expect(byPath(plan, 'link.md').exclusion?.code).toBe('link');
    expect(plan.items.some((i) => i.relativePath.startsWith('escape/'))).toBe(false);
    expect(JSON.stringify(plan)).not.toContain('top secret');
    expect(plan.items.some((i) => i.sourceHash === sha('top secret text outside the chosen folder'))).toBe(false);
  });

  it('accepts a root that is itself reached through a junction by reading the real folder', async () => {
    const real = novelCopy();
    const via = join(tmp(), 'via');
    symlinkSync(real, via, 'junction');
    const plan = await buildStagingPlan({ path: via, ...FIXED });
    expect(plan.items.length).toBe((await buildStagingPlan({ path: real, ...FIXED })).items.length);
  });
});

describe('limits and cancellation', () => {
  it('refuses a folder with too many entries instead of leaving some out', async () => {
    await expect(buildStagingPlan({ path: NOVEL, limits: { maxEntries: 5 }, ...FIXED })).rejects.toMatchObject({ code: 'VALIDATION', details: { limit: 5 } });
  });
  it('refuses when the files to read add up to too many bytes', async () => {
    await expect(buildStagingPlan({ path: NOVEL, limits: { maxTotalBytes: 300 }, ...FIXED })).rejects.toMatchObject({ code: 'VALIDATION' });
  });
  it('lists folders nested deeper than the limit as excluded', async () => {
    const root = tmp();
    mkdirSync(join(root, 'a/b/c'), { recursive: true });
    writeFileSync(join(root, 'a/b/c/deep.md'), 'deep text');
    const plan = await buildStagingPlan({ path: root, limits: { maxDepth: 2 }, ...FIXED });
    expect(byPath(plan, 'a/b/c').exclusion?.code).toBe('too_deep');
    expect(plan.items.some((i) => i.relativePath === 'a/b/c/deep.md')).toBe(false);
  });
  it('stops with CANCELLED when the signal is already aborted or aborts mid-scan', async () => {
    const pre = new AbortController();
    pre.abort();
    await expect(buildStagingPlan({ path: NOVEL, signal: pre.signal })).rejects.toMatchObject({ code: 'CANCELLED' });
    const mid = new AbortController();
    const err = await buildStagingPlan({ path: NOVEL, signal: mid.signal, onProgress: (n) => { if (n >= 4) mid.abort(); } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('CANCELLED');
  });
  it('rejects missing and unsupported chosen paths with typed errors', async () => {
    await expect(buildStagingPlan({ path: join(tmp(), 'nope') })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(buildStagingPlan({ path: 'relative/path' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const f = join(tmp(), 'a.png');
    writeFileSync(f, 'x');
    await expect(buildStagingPlan({ path: f })).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
  });
});

describe('Word files', () => {
  it('splits a single chosen DOCX at its top-level headings and reuses the conversion report', async () => {
    const plan = await buildStagingPlan({ path: OBSERVATORY_DOCX, ...FIXED });
    expect(plan.input).toEqual({ mode: 'file', rootName: 'observatory-notes.docx' });
    const file = plan.items.find((i) => i.kind === 'file')!;
    const sections = plan.items.filter((i) => i.kind === 'section');
    expect(file.target).toBe('group');
    expect(file.title).toBe('Notes from the Observatory');
    expect(sections.map((s) => [s.sectionIndex, s.title, s.target, s.parentId])).toEqual([
      [0, 'Beginning', 'chapter', file.id],
      [1, 'Chapter One: The Long Night', 'chapter', file.id],
      [2, 'Chapter Two: Morning', 'chapter', file.id]
    ]);
    const hash = sha(readFileSync(OBSERVATORY_DOCX));
    expect([file, ...sections].every((i) => i.sourceHash === hash)).toBe(true);
    expect(file.reason.rule).toBe('structure.docx_sections');
    const codes = file.warnings.map((w) => w.code);
    expect(codes).toEqual(expect.arrayContaining(['editable_tables', 'editable_images', 'editable_formatting']));
    expect(codes).not.toContain('not_print_layout');
    expect(codes).not.toContain('editable_split');
    expect(sections.every((s) => s.wordCount > 0 && s.preview.length > 0)).toBe(true);
    expect(validateStagingPlan(plan)).toEqual([]);
  });

  it('keeps a DOCX inside a chapter folder as scenes, and a lore DOCX as one record', async () => {
    const root = tmp();
    mkdirSync(join(root, 'Manuscript/Part One'), { recursive: true });
    mkdirSync(join(root, 'Characters'));
    mkdirSync(join(root, 'Manuscript/Chapter 9'), { recursive: true });
    cpSync(OBSERVATORY_DOCX, join(root, 'Manuscript/Chapter 9/notes.docx'));
    writeFileSync(join(root, 'Manuscript/Chapter 9/extra.md'), 'An extra scene that makes the folder a chapter.');
    writeFileSync(join(root, 'Manuscript/Part One/two.docx'), MIN_DOCX(heading('Only heading') + para('Words in one section only.')));
    writeFileSync(join(root, 'Characters/Elena.docx'), MIN_DOCX(heading('Elena') + para('She keeps the logbook.') + heading('Elena again') + para('Two headings, but this is lore.')));
    const plan = await buildStagingPlan({ path: root, ...FIXED });
    const docx = byPath(plan, 'Manuscript/Chapter 9/notes.docx');
    expect(docx.target).toBe('group');
    expect(plan.items.filter((i) => i.parentId === docx.id).every((i) => i.target === 'scene')).toBe(true);
    expect(byPath(plan, 'Manuscript/Chapter 9').target).toBe('chapter');
    // One heading: not split, titled by the heading, a chapter under the container folder.
    const two = byPath(plan, 'Manuscript/Part One/two.docx');
    expect(two.title).toBe('Only heading');
    expect(two.target).toBe('chapter');
    expect(plan.items.some((i) => i.parentId === two.id)).toBe(false);
    // A lore DOCX is not split, whatever its headings.
    const elena = byPath(plan, 'Characters/Elena.docx');
    expect(summary(elena)).toEqual(['lore', 'character', 'high', 'classify.folder_keyword']);
    expect(plan.items.some((i) => i.parentId === elena.id)).toBe(false);
    expect(validateStagingPlan(plan)).toEqual([]);
  });

  it('detects the same DOCX content twice in a plan', async () => {
    const root = tmp();
    mkdirSync(join(root, 'Manuscript'));
    cpSync(OBSERVATORY_DOCX, join(root, 'Manuscript/a.docx'));
    cpSync(OBSERVATORY_DOCX, join(root, 'Manuscript/b.docx'));
    const plan = await buildStagingPlan({ path: root, ...FIXED });
    const a = byPath(plan, 'Manuscript/a.docx');
    const b = byPath(plan, 'Manuscript/b.docx');
    expect(plan.items.filter((i) => i.parentId === a.id)).toHaveLength(3);
    expect([a, ...plan.items.filter((i) => i.parentId === a.id)].every((i) => i.duplicateOf.length === 0)).toBe(true);
    expect(b.duplicateOf.map((d) => d.kind)).toEqual(['in-plan']);
    expect(plan.items.filter((i) => i.parentId === b.id).every((i) => i.duplicateOf[0]?.kind === 'in-plan')).toBe(true);
  });
});

describe('text sources', () => {
  it('warns about invalid UTF-8 and handles BOMs, CRLF and UTF-16', async () => {
    const root = tmp();
    writeFileSync(join(root, 'bom.txt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Caf\u00e9 line one\r\nline two')]));
    writeFileSync(join(root, 'bad.txt'), Buffer.from([0x68, 0x69, 0xff, 0xfe, 0x20, 0x61]));
    writeFileSync(join(root, 'wide.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('wide text here', 'utf16le')]));
    const plan = await buildStagingPlan({ path: root, ...FIXED });
    expect(byPath(plan, 'bom.txt').preview).toBe('Café line one line two');
    expect(byPath(plan, 'wide.txt').preview).toBe('wide text here');
    expect(byPath(plan, 'wide.txt').wordCount).toBe(3);
    expect(byPath(plan, 'bad.txt').warnings.map((w) => w.code)).toEqual(['invalid_encoding']);
  });

  it('warns when a text is too long for a lore entry or note, and blocks it only as one', async () => {
    const root = tmp();
    mkdirSync(join(root, 'Notes'));
    writeFileSync(join(root, 'Notes/long.txt'), 'word '.repeat(Math.ceil((MAX_BODY + 10) / 5)));
    const plan = await buildStagingPlan({ path: root, ...FIXED });
    const long = byPath(plan, 'Notes/long.txt');
    expect(long.warnings).toMatchObject([{ code: 'too_long_for_record', severity: 'warning' }]);
    expect(validateStagingPlan(plan).map((x) => x.code)).toEqual(['body_too_long']);
    const asChapter = { items: plan.items.map((i) => (i.id === long.id ? { ...i, target: 'chapter' as const } : i)) };
    expect(validateStagingPlan(asChapter)).toEqual([]);
  });

  it('uses front matter title and keeps the single chosen Markdown file', async () => {
    const root = tmp();
    const f = join(root, 'x.md');
    writeFileSync(f, '---\ntitle: "Kept Title"\ntype: place\n---\n# Ignored heading\nBody words here.\n');
    const plan = await buildStagingPlan({ path: f, ...FIXED });
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]).toMatchObject({ title: 'Kept Title', target: 'lore', loreType: 'place', relativePath: 'x.md', parentId: null });
  });
});

describe('duplicates against what already exists', () => {
  const existing: StagingExistingData = {
    libraryByHash: (h) => (h === sha(readFileSync(join(NOVEL, 'Places/Observatory Hill.md'))) ? [{ itemId: 'lib-1', title: 'Hill (Library)', removed: true }] : []),
    projectRecords: [
      { recordKind: 'lore', id: 'l1', title: 'Someone', aliases: ['ELENA  marrow!'] },
      { recordKind: 'document', id: 'd1', title: 'MORNING.' },
      { recordKind: 'note', id: 'n1', title: 'Imported before', sourceHash: sha(readFileSync(join(NOVEL, 'Unsorted thoughts.txt'))) }
    ]
  };
  it('reports Library originals, project content by hash, and normalized titles and aliases', async () => {
    const plan = await buildStagingPlan({ path: NOVEL, existing, projectId: 'p1', ...FIXED });
    expect(plan.projectId).toBe('p1');
    expect(byPath(plan, 'Places/Observatory Hill.md').duplicateOf).toEqual([{ kind: 'library-original', itemId: 'lib-1', title: 'Hill (Library)', removed: true }]);
    expect(byPath(plan, 'Characters/Elena Marrow.md').duplicateOf).toEqual([{ kind: 'project-title', recordKind: 'lore', recordId: 'l1', title: 'Someone', via: 'alias' }]);
    expect(byPath(plan, 'Manuscript/02_Morning.md').duplicateOf).toEqual([{ kind: 'project-title', recordKind: 'document', recordId: 'd1', title: 'MORNING.', via: 'title' }]);
    expect(byPath(plan, 'Unsorted thoughts.txt').duplicateOf).toEqual([{ kind: 'project-content', recordKind: 'note', recordId: 'n1', title: 'Imported before' }]);
    // Folders and groups are never reported as duplicates.
    expect(plan.items.filter((i) => i.kind === 'folder').every((i) => i.duplicateOf.length === 0)).toBe(true);
    expect(plan.stats.withDuplicates).toBe(5);
  });
});

describe('validateStagingPlan after corrections', () => {
  it('catches a scene without a chapter, a chapter inside a chapter, missing parents and cycles', async () => {
    const plan = await buildStagingPlan({ path: NOVEL, ...FIXED });
    const set = (rel: string, patch: Partial<StagingItem>): StagingPlan => ({ ...plan, items: plan.items.map((i) => (i.relativePath === rel ? { ...i, ...patch } : i)) });
    const resolved = (p: StagingPlan): StagingPlan => ({ ...p, items: p.items.map((i) => ({ ...i, duplicateResolution: i.duplicateOf.length ? 'keep' as const : null, loreType: i.target === 'lore' && i.loreType === null ? 'custom' as const : i.loreType })) });
    const codes = (p: StagingPlan): string[] => validateStagingPlan(resolved(p)).map((x) => x.code);

    expect(codes(plan)).toEqual([]);
    expect(codes(set('Manuscript/02_Morning.md', { target: 'scene' }))).toEqual(['scene_without_chapter']);
    expect(codes(set('Manuscript/01 The Long Night/02 The Lamp.md', { target: 'chapter' }))).toEqual(['chapter_inside_chapter']);
    // Re-nesting: moving the scene under a chapter fixes it.
    const chapter = byPath(plan, 'Manuscript/01 The Long Night');
    expect(codes(set('Manuscript/02_Morning.md', { target: 'scene', parentId: chapter.id }))).toEqual([]);
    expect(codes(set('Notes/ideas.txt', { parentId: 'stg-missing' }))).toEqual(['missing_parent']);
    expect(codes(set('Notes', { parentId: byPath(plan, 'Notes/ideas.txt').id })).includes('parent_cycle')).toBe(true);
    expect(codes(set('Notes/ideas.txt', { title: '  ' }))).toEqual(['bad_title']);
    // Excluding a chapter leaves its scenes without one.
    expect(codes(set('Manuscript/01 The Long Night', { target: 'excluded' }))).toEqual(['scene_without_chapter', 'scene_without_chapter']);
  });
});

describe('the builder cannot write', () => {
  const dir = HERE;
  const sources = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const code = (f: string): string => readFileSync(join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');

  it('uses no file or database write API and only type imports from storage', () => {
    expect(sources.length).toBeGreaterThanOrEqual(6);
    const forbidden = /\b(writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|mkdtemp|rm|rmSync|rmdir|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|cp|cpSync|createWriteStream|truncate|ftruncate|symlink|link|chmod|chown|utimes|open|openSync|write|writeSync)\s*\(/;
    for (const f of sources) {
      const text = code(f);
      expect(forbidden.test(text), `${f} uses a write API`).toBe(false);
      expect(/\.prepare\(|\bDatabaseSync\b|\btransaction\(|\.run\(/.test(text), `${f} touches the database`).toBe(false);
      for (const line of text.split('\n')) if (/from '@nocturne\/storage'/.test(line)) expect(line.trimStart().startsWith('import type'), `${f}: ${line}`).toBe(true);
      for (const line of text.split('\n')) if (/from 'node:fs(\/promises)?'/.test(line)) expect(line).not.toMatch(/\b(write|append|mkdir|rm|unlink|rename|copy|symlink|truncate)/i);
    }
  });
});
