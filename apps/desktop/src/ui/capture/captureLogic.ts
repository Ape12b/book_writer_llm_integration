// NF-10 capture dialog: the pure parts (what the dialog starts with, when it counts as edited, which idempotency key a save uses, how a
// request is built). No React, no network, no storage, so it is unit-tested directly (captureLogic.test.ts).
import { CAPTURE_LIMITS, parseListField, type CaptureReadingSource, type CaptureRequest, type CaptureSource, type NotePlacementTarget, type ReaderLocator } from '@nocturne/domain';

/** A passage the user selected in an imported book, described well enough to find it again. */
export interface ReadingSelection {
  reading: CaptureReadingSource;
  bookTitle: string;
  /** Plain words for where it is ("Chapter 2 · 40%", "Page 7", "Paragraph 12"). */
  locationLabel: string;
}

/** What the reader says when it cannot describe the current selection. */
export type SelectionResult = { ok: true; selection: ReadingSelection } | { ok: false; reason: string };

export type CaptureSeed =
  | { kind: 'reading'; selection: ReadingSelection }
  | { kind:'manuscript'; source:Extract<CaptureSource, { kind:'manuscript' }>; sourceTitle:string; locationLabel:string }
  | { kind:'pdf-region'; source:Extract<CaptureSource, { kind:'pdf-region' }>; sourceTitle:string; locationLabel:string }
  | {
      kind: 'assistant';
      messageId: string;
      answerText: string;
      citedChunkIds: string[];
      assistantName: string;
      modelId: string | null;
      /** Where the answer was produced (the book or project the sidebar belongs to). */
      placeTitle: string;
      /** The book selection the question was about, when the reader still knows it. */
      selection: ReadingSelection | null;
      /** The project to offer first (the Writing Hall's own project). */
      preferredProjectId: string | null;
    };

export interface CaptureForm {
  projectId: string; title: string; body: string; tags: string;
  purpose?:'idea'|'reference'; adaptation?:string; placements?:NotePlacementTarget[]; loreIds?:string[];
}

/** Associations belong to the chosen story; changing stories never carries foreign targets along. */
export function changeCaptureProject(form:CaptureForm, projectId:string):CaptureForm {
  return form.projectId === projectId ? form : {...form,projectId,placements:[],loreIds:[]};
}
const normalizedLoreIds = (ids:readonly string[] = []):string[] => [...new Set(ids)].sort();

export const DEFAULT_TITLE = 'Idea from my reading';
const TITLE_SHOWN = 80;

/** A sensible title from a passage or an answer: its first sentence, cut at a word, never empty. */
export function deriveTitle(text: string, fallback = DEFAULT_TITLE): string {
  const flat = text.replace(/[#>*_`]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!flat) return fallback;
  const sentence = /^(.+?[.!?])(\s|$)/.exec(flat)?.[1] ?? flat;
  if (sentence.length <= TITLE_SHOWN) return sentence.replace(/[.]+$/, '') || fallback;
  const cut = sentence.slice(0, TITLE_SHOWN);
  const at = cut.lastIndexOf(' ');
  return (at > 30 ? cut.slice(0, at) : cut).replace(/[\s,;:.-]+$/, '') + '…';
}

export function initialForm(seed: CaptureSeed, projectId: string): CaptureForm {
  if (seed.kind === 'reading') return { projectId, title: deriveTitle(seed.selection.reading.quote), body: '', tags: '', purpose:'reference' };
  if (seed.kind === 'manuscript') return { projectId, title:deriveTitle(seed.source.quote), body:'', tags:'', purpose:'reference' };
  if (seed.kind === 'pdf-region') return { projectId, title:deriveTitle(seed.source.extraction.correctedText || seed.source.extraction.rawText, 'Reference from a selected region'), body:'', tags:'', purpose:'reference' };
  return { projectId, title: deriveTitle(seed.answerText, 'Idea from the assistant'), body: seed.answerText, tags: '', purpose:'idea' };
}

/** The project the dialog opens on: the last one used (when it still exists), else the one the page belongs to, else the active one, else the only one. */
export function chooseProject(projectIds: readonly string[], opts: { last?: string | null; preferred?: string | null; active?: string | null }): string {
  const has = (id: string | null | undefined): id is string => !!id && projectIds.includes(id);
  if (has(opts.preferred)) return opts.preferred;
  if (has(opts.last)) return opts.last;
  if (has(opts.active)) return opts.active;
  return projectIds.length === 1 ? projectIds[0]! : '';
}

export const isEdited = (a: CaptureForm, b: CaptureForm): boolean => a.projectId !== b.projectId || a.title !== b.title || a.body !== b.body || a.tags !== b.tags
  || a.purpose !== b.purpose || (a.adaptation ?? '') !== (b.adaptation ?? '') || JSON.stringify(a.placements ?? []) !== JSON.stringify(b.placements ?? [])
  || JSON.stringify(normalizedLoreIds(a.loreIds)) !== JSON.stringify(normalizedLoreIds(b.loreIds));

export interface FormProblems { project?: string; title?: string; body?: string; tags?: string; adaptation?:string; loreIds?:string }

export function validateForm(f: CaptureForm): FormProblems {
  const p: FormProblems = {};
  if (!f.projectId) p.project = 'Choose the project to save to.';
  if (!f.title.trim()) p.title = 'Give the note a title.';
  else if (f.title.trim().length > CAPTURE_LIMITS.maxTitle) p.title = `A title can have at most ${CAPTURE_LIMITS.maxTitle} characters.`;
  if (f.body.length > CAPTURE_LIMITS.maxBody) p.body = `The text can have at most ${CAPTURE_LIMITS.maxBody.toLocaleString()} characters (it has ${f.body.length.toLocaleString()}).`;
  if ((f.adaptation?.length ?? 0) > CAPTURE_LIMITS.maxBody) p.adaptation = `The adaptation can have at most ${CAPTURE_LIMITS.maxBody.toLocaleString()} characters.`;
  if (normalizedLoreIds(f.loreIds).length > 50) p.loreIds = 'Connect at most 50 lore entries.';
  const tags = f.tags.split(/[,;\n]/).map((t) => t.trim()).filter(Boolean);
  if (tags.length > CAPTURE_LIMITS.maxTags) p.tags = `Use at most ${CAPTURE_LIMITS.maxTags} tags.`;
  else if (tags.some((t) => t.length > CAPTURE_LIMITS.maxTagLength)) p.tags = `A tag can have at most ${CAPTURE_LIMITS.maxTagLength} characters.`;
  return p;
}
export const hasProblems = (p: FormProblems): boolean => Object.keys(p).length > 0;

/** Identifies the source: the same source with the same form content is the same save. */
export function sourceKey(seed: CaptureSeed): string {
  if (seed.kind === 'manuscript' || seed.kind === 'pdf-region') return `${seed.kind}:${JSON.stringify(seed.source)}`;
  const r = seed.kind === 'reading' ? seed.selection.reading : seed.selection?.reading;
  const reading = r ? [r.bookId, r.bookRevision, JSON.stringify(r.locator), r.quote].join('|') : '';
  return seed.kind === 'reading' ? `r:${reading}` : `a:${seed.messageId}:${seed.citedChunkIds.join(',')}:${reading}`;
}

/** What a save means. Two signatures are equal exactly when the request would be identical. */
export function signature(seed: CaptureSeed, f: CaptureForm): string {
  return JSON.stringify([sourceKey(seed), f.projectId, f.title.trim(), f.body, parseListField(f.tags), f.adaptation ?? '', f.placements ?? [], f.purpose ?? null, normalizedLoreIds(f.loreIds)]);
}

/**
 * One idempotency key per distinct dialog content (task 13: the same key with different content is refused, so a changed dialog gets a
 * new key; the same content again, for example a second click or a retry after an error, keeps its key and so can never create a
 * second note).
 */
export class IdempotencyKeys {
  private lastSignature: string | null = null;
  private lastKey: string | null = null;
  constructor(private readonly make: () => string = () => crypto.randomUUID()) {}
  keyFor(sig: string): string {
    if (this.lastKey === null || this.lastSignature !== sig) { this.lastSignature = sig; this.lastKey = this.make(); }
    return this.lastKey;
  }
}

export function toRequest(seed: CaptureSeed, f: CaptureForm, key: string): CaptureRequest {
  const tags = parseListField(f.tags);
  const fields = { projectId:f.projectId, title:f.title.trim(), body:f.body, tags, idempotencyKey:key,
    ...(f.adaptation !== undefined ? { adaptation:f.adaptation } : {}), ...(f.placements?.length ? { placements:f.placements } : {}),
    ...(f.purpose !== undefined ? {purpose:f.purpose} : {}), ...(f.loreIds?.length ? {loreIds:normalizedLoreIds(f.loreIds)} : {}) };
  if (seed.kind === 'manuscript' || seed.kind === 'pdf-region') return { ...fields, source:seed.source };
  if (seed.kind === 'reading') return { ...fields, source: { kind: 'reading', ...seed.selection.reading } };
  return {
    ...fields,
    source: { kind: 'assistant', messageId: seed.messageId, citedChunkIds: seed.citedChunkIds.slice(0, CAPTURE_LIMITS.maxCitedPassages), reading: seed.selection?.reading ?? null }
  };
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
/** Text that can be saved: whitespace collapsed, control characters removed. */
export const cleanQuote = (s: string): string => s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();

/** Plain words for a stored place in a book (the note shows these; the reader opens the exact place). */
export function locatorLabel(l: ReaderLocator): string {
  if (l.kind === 'pdf') return `Page ${l.pageIndex + 1} of ${l.pageCount}`;
  if (l.kind === 'docx') return `Paragraph ${l.blockIndex + 1}`;
  return `Section ${l.spineIndex + 1} · ${Math.round(l.progression * 100)}% through it`;
}

/** Context text next to a passage: control characters removed, spacing kept. */
export const cleanContext = (s: string): string => s.replace(CONTROL, ' ');

/** Why a selection cannot be saved, or null. A longer passage is refused, never cut (the user chooses a shorter one). */
export function quoteProblem(quote: string): string | null {
  if (!quote) return 'Select some text in the book first.';
  if (quote.length > CAPTURE_LIMITS.maxQuote) return `The selection has ${quote.length.toLocaleString()} characters. Select at most ${CAPTURE_LIMITS.maxQuote.toLocaleString()} to save it.`;
  return null;
}
