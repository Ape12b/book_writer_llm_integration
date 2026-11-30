// Turns extracted text blocks into passages ("chunks") with a locator each. Pure: no storage, no network.
import { createHash } from 'node:crypto';
import { INDEX_LIMITS, locatorAt, type ChunkRef, type ExtractedBlock, type SourceLocator } from '@nocturne/domain';

export type { ExtractedBlock };

export interface Chunk {
  ordinal: number;
  ref: ChunkRef;
  sectionTitle: string;
  text: string;
  textHash: string;
  locator: SourceLocator;
}

export const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

const SENTENCE_END = /(?<=[.!?…。！？])["'”’)\]]*\s+/u;

/** Splits one long text into pieces of at most `max` characters, at sentence ends when possible, else at spaces, else hard. Returns [start, end) offsets. */
export function splitLong(text: string, max: number): [number, number][] {
  const out: [number, number][] = [];
  let pos = 0;
  while (pos < text.length) {
    if (text.length - pos <= max) { out.push([pos, text.length]); break; }
    const window = text.slice(pos, pos + max);
    let cut = -1;
    // Prefer the last sentence end in the second half of the window, then the last space, then a hard cut.
    let m: RegExpExecArray | null;
    const re = new RegExp(SENTENCE_END.source, 'gu');
    while ((m = re.exec(window)) !== null) { if (m.index + m[0].length > max * 0.4) cut = m.index + m[0].length; if (re.lastIndex === m.index) re.lastIndex++; }
    if (cut < 0) { const sp = window.lastIndexOf(' '); cut = sp > max * 0.4 ? sp + 1 : max; }
    out.push([pos, pos + cut]);
    pos += cut;
  }
  return out;
}

/**
 * Packs consecutive blocks of one section into chunks of about `chunkChars`. A block longer than that is split at sentence ends.
 * A short tail is merged into the previous chunk of the same section. Whitespace-only blocks are dropped.
 */
export function chunkBlocks(blocks: readonly ExtractedBlock[], chunkChars: number = INDEX_LIMITS.chunkChars, minChars: number = INDEX_LIMITS.minChunkChars): Chunk[] {
  const out: Chunk[] = [];
  let ordinal = 0;
  interface Open { block: ExtractedBlock; startOffset: number; text: string; blockLength: number }
  let open: Open | null = null;
  let lastKey = '';

  const flush = (): void => {
    if (!open) return;
    const text = open.text.trim();
    if (text.length > 0) {
      out.push({
        ordinal: ordinal++, ref: open.block.ref, sectionTitle: open.block.sectionTitle, text, textHash: sha256(text),
        locator: locatorAt(open.block.locator, open.startOffset, open.blockLength, text.slice(0, 160))
      });
    }
    open = null;
  };
  const keyOf = (b: ExtractedBlock): string => `${b.ref.kind}:${b.ref.id}:${b.ref.revision}:${b.sectionKey}`;

  for (const block of blocks) {
    const full = block.text.replace(/\r\n?/g, '\n');
    if (full.trim() === '') continue;
    const key = keyOf(block);
    if (key !== lastKey) flush();
    lastKey = key;
    const pieces = full.length > chunkChars ? splitLong(full, chunkChars) : ([[0, full.length]] as [number, number][]);
    for (const [s, e] of pieces) {
      const piece = full.slice(s, e).trim();
      if (piece === '') continue;
      const lead = full.slice(s, e).length - full.slice(s, e).trimStart().length;
      if (open && open.text.length + 1 + piece.length <= chunkChars) {
        open.text += '\n' + piece;
      } else {
        // A short tail of a long block stays with the previous chunk of the same section when it fits within a small margin.
        if (open && piece.length < minChars && open.text.length + 1 + piece.length <= chunkChars + minChars) {
          open.text += '\n' + piece;
          continue;
        }
        flush();
        open = { block, startOffset: s + lead, text: piece, blockLength: full.length };
      }
    }
  }
  flush();
  return out;
}
