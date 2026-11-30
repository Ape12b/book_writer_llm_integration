// Shared chart data shape of the Astronomy Tower (NF-03, refinement task 19). Pure: no React, no storage. A chart is only ever built FROM the rows
// of the table next to it (see wordsModel.ts, loreModel.ts), so the picture and the table cannot disagree; `chartText` is the text alternative.

export interface ChartSegment { key: string; label: string; value: number }
export interface ChartBar {
  id: string;
  label: string;
  segments: ChartSegment[];
  /** Sum of the segment values (the number the table shows for this row). */
  total: number;
  /** The row's number is not known to be current: drawn hatched and named in the text alternative. */
  stale: boolean;
}

/** Bars drawn at most; the table always lists every row. */
export const MAX_CHART_BARS = 40;

export interface ChartData { bars: ChartBar[]; truncated: boolean; totalRows: number }

export function limitBars(all: readonly ChartBar[], max: number = MAX_CHART_BARS): ChartData {
  return { bars: all.slice(0, max), truncated: all.length > max, totalRows: all.length };
}

/** The largest bar total, at least 1 (so an all-zero chart has a scale). */
export const chartMax = (bars: readonly ChartBar[]): number => Math.max(1, ...bars.map((b) => b.total));

/**
 * The text alternative: what the chart shows, in words, with every drawn bar's numbers. When the chart is cut to the first MAX_CHART_BARS rows the
 * text says so and points to the table, which lists every row; nothing is only visible as a picture.
 */
export function chartText(title: string, unit: string, data: ChartData, stale: boolean): string {
  if (data.bars.length === 0) return `${title}: no bars to draw.`;
  const parts = data.bars.map((b) => {
    const seg = b.segments.length > 1 ? ` (${b.segments.map((s) => `${s.value} ${s.label.toLowerCase()}`).join(', ')})` : '';
    return `${b.label}: ${b.total} ${b.total === 1 ? unit.replace(/s$/, '') : unit}${seg}${b.stale ? ', out of date' : ''}`;
  });
  const more = data.truncated ? ` The chart shows the first ${data.bars.length} of ${data.totalRows} rows; the table lists all of them.` : '';
  return `${title}. ${data.bars.length} ${data.bars.length === 1 ? 'bar' : 'bars'}${stale ? ', some numbers out of date' : ''}. ${parts.join('; ')}.${more} The same numbers are in the table.`;
}
