// Vector helpers for the bounded, exact search over stored embeddings (no external vector database; see docs/TECH_DECISIONS.md).

/** Unit-length copy as Float32. A zero vector stays zero (it matches nothing). */
export function normalizeVector(v: readonly number[]): Float32Array {
  let sum = 0;
  for (const x of v) sum += x * x;
  const len = Math.sqrt(sum);
  const out = new Float32Array(v.length);
  if (len === 0 || !Number.isFinite(len)) return out;
  for (let i = 0; i < v.length; i++) out[i] = v[i]! / len;
  return out;
}

/** Little-endian bytes of a Float32 vector, for a BLOB column. */
export function encodeVector(v: Float32Array): Uint8Array {
  const out = new Uint8Array(v.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < v.length; i++) view.setFloat32(i * 4, v[i]!, true);
  return out;
}

/** Reads a stored vector. Returns null when the byte length is not `dimension` floats (a damaged or foreign row is never compared). */
export function decodeVector(bytes: Uint8Array, dimension: number): Float32Array | null {
  if (bytes.byteLength !== dimension * 4) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(dimension);
  for (let i = 0; i < dimension; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** Dot product of two unit vectors = cosine similarity. Throws on different lengths: vectors of different models are never compared. */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new Error('Vectors of different lengths cannot be compared');
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

/** Keeps the best `k` items by score without sorting everything. */
export class TopK<T> {
  private items: { score: number; item: T }[] = [];
  constructor(private readonly k: number) {}
  push(score: number, item: T): void {
    if (this.items.length < this.k) { this.items.push({ score, item }); return; }
    let worst = 0;
    for (let i = 1; i < this.items.length; i++) if (this.items[i]!.score < this.items[worst]!.score) worst = i;
    if (score > this.items[worst]!.score) this.items[worst] = { score, item };
  }
  /** Best first. */
  result(): { score: number; item: T }[] {
    return [...this.items].sort((a, b) => b.score - a.score);
  }
}
