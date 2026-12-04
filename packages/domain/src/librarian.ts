// Ghost Librarian: pure matching over the entries the real Library already lists (library:list), and the validated Google Books search address.
// No storage, clock, DOM or network. Nothing here claims a book does not exist: a miss only means "not in this library".
import { AppError } from './errors';

/** ---------- Matching ---------- */
export interface MatchableEntry { id: string; title: string; author: string; tags: readonly string[] }
export const MATCH_KINDS = ['exact', 'contains', 'words', 'similar'] as const;
/** exact: the whole title; contains: the phrase inside title/author/tag; words: every word found; similar: spelling variants only. */
export type MatchKind = (typeof MATCH_KINDS)[number];
export interface LibraryMatch<T extends MatchableEntry = MatchableEntry> { entry: T; kind: MatchKind; distance: number }
export const MAX_LIBRARIAN_QUERY = 200;

/** Lower case, accents and marks removed, punctuation to single spaces. "  Éowyn’s  TALE! " -> "eowyn s tale". */
export function normalizeText(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ø/g, 'o').replace(/ł/g, 'l').replace(/đ/g, 'd')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Optimal-string-alignment distance (insert, delete, substitute, adjacent swap), giving up once it must exceed `max` (returns max + 1). */
export function boundedDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const x = [...a], y = [...b];
  let prev2: number[] = [], prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= y.length; j++) {
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return Math.min(prev[y.length]!, max + 1);
}

/** Words shorter than 4 letters must match exactly, 4 to 7 may differ by one edit, longer by two. Keeps "cat" from finding "car". */
export const allowedEdits = (word: string): number => (word.length < 4 ? 0 : word.length < 8 ? 1 : 2);

/** The best match of one query word against a set of words: 0 exact, 0.5 prefix of a longer word, n edits, or null. */
function wordDistance(q: string, words: readonly string[]): number | null {
  let best: number | null = null;
  for (const w of words) {
    let d: number | null = null;
    if (w === q) d = 0;
    else if (q.length >= 3 && w.startsWith(q)) d = 0.5;
    else { const e = allowedEdits(q); if (e > 0) { const k = boundedDistance(q, w, e); if (k <= e) d = k; } }
    if (d !== null && (best === null || d < best)) best = d;
  }
  return best;
}

/**
 * Ranks the entries that plausibly are what the user typed. Empty or whitespace-only queries match nothing (the caller asks the user to type).
 * Rank: exact title, phrase contained, every word found, then spelling variants; ties by distance, then title. Every result carries its kind so
 * the UI never presents a variant as an exact find.
 */
export function matchLibrary<T extends MatchableEntry>(rawQuery: string, entries: readonly T[], limit = 25): LibraryMatch<T>[] {
  const q = normalizeText(rawQuery.slice(0, MAX_LIBRARIAN_QUERY));
  if (!q) return [];
  const qWords = q.split(' ');
  const out: LibraryMatch<T>[] = [];
  for (const entry of entries) {
    const title = normalizeText(entry.title);
    const fields = [title, normalizeText(entry.author), ...entry.tags.map(normalizeText)].filter(Boolean);
    if (title === q) { out.push({ entry, kind: 'exact', distance: 0 }); continue; }
    if (fields.some((f) => ` ${f} `.includes(` ${q} `))) { out.push({ entry, kind: 'contains', distance: 0 }); continue; }
    const words = fields.flatMap((f) => f.split(' '));
    let total = 0, edits = 0, ok = true;
    for (const w of qWords) { const d = wordDistance(w, words); if (d === null) { ok = false; break; } total += d; if (Number.isInteger(d) && d > 0) edits++; }
    if (ok) out.push({ entry, kind: edits > 0 ? 'similar' : 'words', distance: total });
  }
  const rank = (m: LibraryMatch<T>) => MATCH_KINDS.indexOf(m.kind);
  return out.sort((a, b) => rank(a) - rank(b) || a.distance - b.distance || a.entry.title.localeCompare(b.entry.title)).slice(0, limit);
}

/** ---------- External book search (Google Books) ---------- */
export const BOOKS_SEARCH_HOSTS = ['www.google.com', 'books.google.com'] as const;
export const MAX_BOOKS_URL = 2048;
const CONTROL = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const BAD_CHARS = { test: (s: string): boolean => CONTROL.test(s) || LONE_SURROGATE.test(s) };

/** The only text that ever leaves the app: what the user typed, trimmed and with runs of spaces collapsed. Throws VALIDATION. */
export function parseBooksQuery(v: unknown): string {
  if (typeof v !== 'string') throw new AppError('VALIDATION', 'Type a title or author to search for.');
  if (BAD_CHARS.test(v)) throw new AppError('VALIDATION', 'The search contains characters that cannot be sent.');
  const q = v.trim().replace(/\s+/g, ' ');
  if (!q) throw new AppError('VALIDATION', 'Type a title or author to search for.');
  if (q.length > MAX_LIBRARIAN_QUERY) throw new AppError('VALIDATION', `Keep the search under ${MAX_LIBRARIAN_QUERY} characters.`);
  return q;
}

/** https://www.google.com/search?tbm=bks&q=<encoded query> (Google's Books search). */
export function buildBooksSearchUrl(query: unknown): string {
  const q = parseBooksQuery(query);
  let url: string;
  try { url = `https://www.google.com/search?${new URLSearchParams([['tbm', 'bks'], ['q', q]]).toString()}`; } catch { throw new AppError('VALIDATION', 'The search could not be encoded.'); }
  return validateBooksSearchUrl(url);
}

/** Accepts only an https Books search address on a fixed host with no credentials, port, fragment or extra parameters. Returns the canonical address. */
export function validateBooksSearchUrl(raw: unknown): string {
  const refuse = (): never => { throw new AppError('VALIDATION', 'That address is not a permitted book search.'); };
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_BOOKS_URL || BAD_CHARS.test(raw)) return refuse();
  let u: URL;
  try { u = new URL(raw); } catch { return refuse(); }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) return refuse();
  if (!(BOOKS_SEARCH_HOSTS as readonly string[]).includes(u.hostname)) return refuse();
  const keys = [...u.searchParams.keys()].sort().join(',');
  const books = u.hostname === 'books.google.com' ? u.pathname === '/books' && keys === 'q' : u.pathname === '/search' && keys === 'q,tbm' && u.searchParams.get('tbm') === 'bks';
  if (!books) return refuse();
  parseBooksQuery(u.searchParams.get('q'));
  return u.href.length > MAX_BOOKS_URL ? refuse() : u.href;
}
