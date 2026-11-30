// Independent cross-check for refinement task 20 (NF-03 integrated QA). NOT a product test: it runs only when NOCTURNE_QA_VERIFY_DIR (a data directory used
// by the real app) and NOCTURNE_QA_SCRAPE (a JSON file written by scripts/qa/s20-*.mjs from the Tower's own tables) are set.
// It recomputes every number from the raw database rows with the DOMAIN functions only (countWords/extractText on `documents.editor_json`,
// extractMentions over the live lore), NOT through the analytics services, the persisted count tables, IPC or the UI, and compares them with what the Tower
// displayed. It also compares a hand-counted manifest (tests/integration/qa-seed-tower.test.ts) when the scrape carries one.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { buildLoreIndex, countWords, extractMentions, extractText, type EditorDoc } from '@nocturne/domain';

const DIR = process.env.NOCTURNE_QA_VERIFY_DIR;
const SCRAPE = process.env.NOCTURNE_QA_SCRAPE;
interface WRow { id: string; kind: string; title: string; own: number | null; total: number | null }
interface LRow { id: string; title: string; explicit: number; alias: number; name: number; total: number; scenes: number; chapters: number }
interface Scrape { projectId: string; words: WRow[]; projectTotal: number; lore: LRow[]; hand?: { projectWords: number; own: Record<string, number>; total: Record<string, number>; order: string[]; lore: Record<string, { explicit: number; alias: number; name: number; total: number }> } }

describe.skipIf(!DIR || !SCRAPE)('Tower numbers recomputed independently (opt-in)', () => {
  it('every number the Tower displayed equals the recomputation from the raw rows', () => {
    const scrape = JSON.parse(readFileSync(SCRAPE!, 'utf8')) as Scrape;
    const db = new DatabaseSync(join(DIR!, 'catalog.sqlite'), { readOnly: true });
    const docs = db.prepare('SELECT id, kind, parent_id, act_id, title, editor_json, revision FROM documents WHERE project_id = ? AND deleted_at IS NULL').all(scrape.projectId) as { id: string; kind: string; parent_id: string | null; act_id: string | null; title: string; editor_json: string; revision: number }[];
    const loreRows = db.prepare('SELECT id, title, aliases_json, deleted_at FROM lore_entries WHERE project_id = ?').all(scrape.projectId) as { id: string; title: string; aliases_json: string; deleted_at: string | null }[];
    const own = new Map<string, number>();
    for (const d of docs) own.set(d.id, countWords(extractText(JSON.parse(d.editor_json) as EditorDoc)));
    const chapterTotal = new Map<string, number>();
    for (const d of docs) if (d.kind === 'chapter') chapterTotal.set(d.id, own.get(d.id)!);
    for (const d of docs) if (d.kind === 'scene' && d.parent_id) chapterTotal.set(d.parent_id, (chapterTotal.get(d.parent_id) ?? 0) + own.get(d.id)!);
    const actTotal = new Map<string, number>();
    for (const d of docs) if (d.kind === 'chapter' && d.act_id) actTotal.set(d.act_id, (actTotal.get(d.act_id) ?? 0) + chapterTotal.get(d.id)!);
    const projectWords = [...own.values()].reduce((a, b) => a + b, 0);
    const byId = new Map(docs.map((d) => [d.id, d]));

    const problems: string[] = [];
    let compared = 0;
    for (const r of scrape.words) {
      if (r.kind === 'act') { compared++; if (r.total !== (actTotal.get(r.id) ?? 0)) problems.push(`act ${r.title}: shown ${r.total}, recomputed ${actTotal.get(r.id) ?? 0}`); continue; }
      const d = byId.get(r.id);
      if (!d) { problems.push(`row ${r.title} (${r.id}) has no live document`); continue; }
      compared++;
      if (r.kind === 'scene' ? r.own !== own.get(r.id) : (r.own !== own.get(r.id) || r.total !== chapterTotal.get(r.id))) problems.push(`${r.kind} ${r.title}: shown ${r.own}/${r.total}, recomputed ${own.get(r.id)}/${chapterTotal.get(r.id)}`);
    }
    expect(scrape.projectTotal, 'project total').toBe(projectWords);
    const shownIds = new Set(scrape.words.map((r) => r.id));
    for (const d of docs) if (!shownIds.has(d.id)) problems.push(`live document ${d.title} is missing from the table`);

    // mentions: recomputed with the NF-13 extractor over the live lore
    const live = loreRows.filter((l) => !l.deleted_at).map((l) => ({ id: l.id, title: l.title, aliases: JSON.parse(l.aliases_json) as string[], deletedAt: null as string | null }));
    const index = buildLoreIndex(loreRows.map((l) => ({ id: l.id, title: l.title, aliases: JSON.parse(l.aliases_json) as string[], deletedAt: l.deleted_at })));
    const per = new Map<string, { explicit: number; alias: number; name: number; scenes: Set<string>; chapters: Set<string> }>();
    for (const l of live) per.set(l.id, { explicit: 0, alias: 0, name: 0, scenes: new Set(), chapters: new Set() });
    for (const d of docs) {
      const res = extractMentions(JSON.parse(d.editor_json) as EditorDoc, { documentId: d.id, revision: d.revision, deletedAt: null }, index);
      for (const m of res.mentions) {
        const e = m.target?.loreId ? per.get(m.target.loreId) : undefined;
        if (!e) continue;
        e[m.kind]++;
        if (d.kind === 'scene') { e.scenes.add(d.id); if (d.parent_id) e.chapters.add(d.parent_id); } else e.chapters.add(d.id);
      }
    }
    for (const r of scrape.lore) {
      const e = per.get(r.id);
      if (!e) { problems.push(`lore row ${r.title} has no live entry`); continue; }
      compared++;
      const exp = { explicit: e.explicit, alias: e.alias, name: e.name, total: e.explicit + e.alias + e.name, scenes: e.scenes.size, chapters: e.chapters.size };
      const got = { explicit: r.explicit, alias: r.alias, name: r.name, total: r.total, scenes: r.scenes, chapters: r.chapters };
      if (JSON.stringify(exp) !== JSON.stringify(got)) problems.push(`lore ${r.title}: shown ${JSON.stringify(got)}, recomputed ${JSON.stringify(exp)}`);
    }
    // The hand-counted fixture
    if (scrape.hand) {
      const h = scrape.hand;
      expect(projectWords, 'hand count of the project').toBe(h.projectWords);
      for (const [title, n] of Object.entries(h.own)) { const row = scrape.words.find((r) => r.title === title); if (!row || row.own !== n) problems.push(`hand count ${title}: shown ${row?.own}, counted by hand ${n}`); }
      for (const [title, n] of Object.entries(h.total)) { const row = scrape.words.find((r) => r.title === title); if (!row || row.total !== n) problems.push(`hand total ${title}: shown ${row?.total}, counted by hand ${n}`); }
      if (JSON.stringify(scrape.words.map((r) => r.title)) !== JSON.stringify(h.order)) problems.push('manuscript order differs from the hand-written order: ' + scrape.words.map((r) => r.title).join(' | '));
      for (const [title, c] of Object.entries(h.lore)) { const row = scrape.lore.find((r) => r.title === title); if (!row || row.explicit !== c.explicit || row.alias !== c.alias || row.name !== c.name || row.total !== c.total) problems.push(`hand mention count ${title}: shown ${JSON.stringify(row)}, counted by hand ${JSON.stringify(c)}`); }
    }
    console.log('QA_VERIFY ' + JSON.stringify({ compared, projectWords, wordRows: scrape.words.length, loreRows: scrape.lore.length, problems: problems.length }));
    db.close();
    expect(problems).toEqual([]);
  }, 300_000);
});
