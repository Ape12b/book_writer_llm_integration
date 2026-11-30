// Reading plain-text sources for staging: decoding, front matter and previews. Pure functions.
import { FRONT_MATTER_KEYS } from './rules';

export interface DecodedText { text: string; invalidEncoding: boolean }

/**
 * Decodes UTF-8 (with or without BOM) or UTF-16 with a BOM. A NUL byte in other data means a binary file: returns null.
 * Invalid UTF-8 sequences become U+FFFD and are reported, not hidden.
 */
export function decodeText(buf: Buffer): DecodedText | null {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.subarray(2).toString('utf16le').replace(/\r\n?/g, '\n'), invalidEncoding: false };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    if (swapped.length % 2 === 1) return { text: '', invalidEncoding: true };
    swapped.swap16();
    return { text: swapped.toString('utf16le').replace(/\r\n?/g, '\n'), invalidEncoding: false };
  }
  if (buf.includes(0)) return null;
  const start = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 3 : 0;
  const text = buf.subarray(start).toString('utf8');
  return { text: text.replace(/\r\n?/g, '\n'), invalidEncoding: text.includes('\ufffd') };
}

export interface FrontMatter {
  /** True when the file starts with a `---` block that closes. */
  present: boolean;
  fields: Record<string, string>;
  /** Text after the front matter (the whole text when there is none). */
  body: string;
}

/** A minimal `key: value` reader for a leading `---` block. It does not interpret YAML beyond single-line scalars. */
export function parseFrontMatter(text: string): FrontMatter {
  if (!text.startsWith('---\n')) return { present: false, fields: {}, body: text };
  const end = text.indexOf('\n---', 4);
  if (end < 0 || end > 8192) return { present: false, fields: {}, body: text };
  const after = text.indexOf('\n', end + 4);
  if (after < 0 ? text.length !== end + 4 : text.slice(end + 4, after).trim() !== '') return { present: false, fields: {}, body: text };
  const fields: Record<string, string> = {};
  for (const line of text.slice(4, end).split('\n')) {
    const m = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    if (key in fields) continue;
    fields[key] = m[2]!.trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return { present: true, fields, body: after < 0 ? '' : text.slice(after + 1) };
}

export function frontMatterType(fm: FrontMatter): string | null {
  for (const k of FRONT_MATTER_KEYS) if (fm.fields[k]) return fm.fields[k]!;
  return null;
}

/** First ATX level-1 heading ("# Title") in the text, and the text without that line. */
export function takeLeadingHeading(body: string): { title: string | null; rest: string } {
  const m = /^\s*#[ \t]+(.+?)[ \t]*#*[ \t]*(?:\n|$)/.exec(body);
  if (!m) return { title: null, rest: body };
  return { title: m[1]!.trim() || null, rest: body.slice(m[0].length) };
}

export function previewOf(text: string, max = 240): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
