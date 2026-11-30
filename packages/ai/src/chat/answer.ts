// Checks on model output (Task 13a). The model is not trusted: whatever it says about sources is verified against what was really sent.

/** Removes <think>…</think> blocks that some models put into the normal content stream. Works across chunk boundaries. */
export class ThinkFilter {
  private inThink = false;
  private hold = '';

  private static partial(s: string, tag: string): number {
    const max = Math.min(s.length, tag.length - 1);
    for (let k = max; k > 0; k--) if (tag.startsWith(s.slice(s.length - k))) return k;
    return 0;
  }

  push(chunk: string): { visible: string; hidden: number } {
    let s = this.hold + chunk;
    this.hold = '';
    let visible = '';
    let hidden = 0;
    for (;;) {
      if (!this.inThink) {
        const i = s.indexOf('<think>');
        if (i >= 0) { visible += s.slice(0, i); s = s.slice(i + 7); this.inThink = true; continue; }
        const keep = ThinkFilter.partial(s, '<think>');
        visible += s.slice(0, s.length - keep);
        this.hold = s.slice(s.length - keep);
        break;
      }
      const i = s.indexOf('</think>');
      if (i >= 0) { hidden += i; s = s.slice(i + 8); this.inThink = false; continue; }
      const keep = ThinkFilter.partial(s, '</think>');
      hidden += s.length - keep;
      this.hold = s.slice(s.length - keep);
      break;
    }
    return { visible, hidden };
  }

  /** The stream ended: whatever was held back is released. */
  end(): { visible: string; hidden: number } {
    const h = this.hold;
    this.hold = '';
    return this.inThink ? { visible: '', hidden: h.length } : { visible: h, hidden: 0 };
  }
}

export const UNVERIFIED_MARKER = '[unverified source]';

export interface CitationCheck {
  /** The answer with every marker that does not match a supplied passage replaced by UNVERIFIED_MARKER. */
  text: string;
  /** Numbers that name a supplied passage, ascending. */
  valid: number[];
  /** Numbers the model wrote that name nothing that was supplied (fabricated or confused). */
  unverified: number[];
}

/**
 * Validates [n], [n][m] and [n, m] markers against the passages that were really put into the request. A marker for a number that was
 * not supplied is replaced, never kept: the app does not show a citation that points at nothing. Only these numeric markers are checked;
 * a title or quotation the model writes in prose is not a verified citation and the UI says so.
 */
export function checkAnswerCitations(answer: string, suppliedNumbers: readonly number[]): CitationCheck {
  const have = new Set(suppliedNumbers);
  const valid = new Set<number>();
  const unverified = new Set<number>();
  const text = answer.replace(/\[(\d{1,3}(?:\s*[,;]\s*\d{1,3})*)\]/g, (_m, group: string) => {
    const nums = group.split(/[,;]/).map((x) => Number(x.trim()));
    let out = '';
    let bad = false;
    for (const n of nums) {
      if (have.has(n)) { valid.add(n); out += `[${n}]`; } else { unverified.add(n); bad = true; }
    }
    return out + (bad ? UNVERIFIED_MARKER : '');
  });
  return { text, valid: [...valid].sort((a, b) => a - b), unverified: [...unverified].sort((a, b) => a - b) };
}

/**
 * Turns an answer to a "rewrite" request into the replacement text: removes a wrapping code fence or pair of quotation marks and
 * surrounding blank space. It does not interpret anything else; the author reviews the result as a diff before anything changes.
 */
export function cleanReplacement(answer: string): string {
  let t = answer.replace(/\r\n?/g, '\n').trim();
  const fence = /^```[A-Za-z0-9_-]*\n([\s\S]*?)\n?```$/.exec(t);
  if (fence) t = fence[1]!.trim();
  const quoted = /^(["“„«])([\s\S]*)(["”»])$/.exec(t);
  if (quoted && !quoted[2]!.includes(quoted[1]!)) t = quoted[2]!.trim();
  return t;
}
