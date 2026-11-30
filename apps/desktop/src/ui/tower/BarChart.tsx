// Horizontal bar chart (SVG) of the Astronomy Tower (NF-03, refinement task 19). No chart library: the chart is a few rectangles, drawn from the same
// rows as the table next to it, with a text alternative that lists every bar. It has no animation and no hover-only information (the numbers are
// printed next to each bar). Segments differ by pattern as well as colour; a number that is out of date is hatched and the text says so.
import { chartMax, chartText, type ChartData } from './chart';

const W = 720, LABEL = 190, VALUE = 70, ROW = 26, PAD = 8;
const SEG_CLASS: Record<string, string> = { words: 'seg-words', explicit: 'seg-explicit', alias: 'seg-alias', name: 'seg-name' };
const SEG_PATTERN: Record<string, string> = { explicit: 'solid', alias: 'dots', name: 'lines' };

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export interface BarChartProps {
  /** Unique within the page (ids of the SVG parts). */
  id: string;
  title: string;
  unit: string;
  data: ChartData;
  stale: boolean;
  testId: string;
}

export function BarChart({ id, title, unit, data, stale, testId }: BarChartProps) {
  const { bars } = data;
  const max = chartMax(bars);
  const plot = W - LABEL - VALUE - PAD;
  const h = Math.max(1, bars.length) * ROW + PAD * 2;
  const keys = [...new Set(bars.flatMap((b) => b.segments.map((s) => s.key)))];
  const text = chartText(title, unit, data, stale);
  const summary = `${title}: ${bars.length} ${bars.length === 1 ? 'bar' : 'bars'}${data.truncated ? ` of ${data.totalRows} rows` : ''}${stale ? ', some numbers out of date' : ''}.`;
  return (
    <figure className="tower-chart" data-testid={testId} data-stale={stale ? 'true' : 'false'} data-bars={bars.length}>
      <figcaption id={`${id}-cap`}><strong>{title}</strong> <span className="muted small">{data.truncated ? `First ${bars.length} of ${data.totalRows} rows. ` : ''}The table below lists every number.</span></figcaption>
      {bars.length === 0 ? (
        <p className="muted" data-testid={`${testId}-none`}>Nothing to draw for the rows shown.</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${h}`} width="100%" role="img" aria-label={summary} aria-describedby={`${id}-text`} focusable="false" className="tower-chart-svg">
          <defs>
            <pattern id={`${id}-hatch`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="6" fill="#0e0c24" opacity=".75" /></pattern>
            <pattern id={`${id}-dots`} width="6" height="6" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="1.4" fill="#0e0c24" opacity=".7" /></pattern>
            <pattern id={`${id}-lines`} width="6" height="6" patternUnits="userSpaceOnUse"><rect y="2" width="6" height="2" fill="#0e0c24" opacity=".7" /></pattern>
          </defs>
          {bars.map((b, i) => {
            const y = PAD + i * ROW;
            let x = LABEL;
            return (
              <g key={b.id} data-bar-id={b.id} data-value={b.total} data-stale={b.stale ? 'true' : 'false'}>
                <text x={LABEL - 8} y={y + ROW / 2 + 4} textAnchor="end" className="tower-chart-label">{clip(b.label, 26)}<title>{b.label}</title></text>
                {b.segments.map((s) => {
                  const w = (s.value / max) * plot;
                  const rect = w > 0 ? (
                    <g key={s.key}>
                      <rect x={x} y={y + 3} width={w} height={ROW - 8} className={SEG_CLASS[s.key] ?? 'seg-words'} />
                      {SEG_PATTERN[s.key] && SEG_PATTERN[s.key] !== 'solid' && <rect x={x} y={y + 3} width={w} height={ROW - 8} fill={`url(#${id}-${SEG_PATTERN[s.key]})`} />}
                      {b.stale && <rect x={x} y={y + 3} width={w} height={ROW - 8} fill={`url(#${id}-hatch)`} />}
                    </g>
                  ) : null;
                  x += w;
                  return rect;
                })}
                {b.total === 0 && <rect x={LABEL} y={y + 3} width={1.5} height={ROW - 8} className="seg-zero" />}
                <text x={x + 6} y={y + ROW / 2 + 4} className="tower-chart-value">{b.total.toLocaleString()}{b.stale ? ' (out of date)' : ''}</text>
              </g>
            );
          })}
        </svg>
      )}
      {keys.length > 1 && (
        <ul className="tower-chart-legend" aria-hidden="true">
          {keys.map((k) => <li key={k}><span className={`swatch ${SEG_CLASS[k] ?? ''}`} data-pattern={SEG_PATTERN[k] ?? 'solid'} />{bars[0]?.segments.find((s) => s.key === k)?.label ?? k}</li>)}
        </ul>
      )}
      <p id={`${id}-text`} className="sr-only" data-testid={`${testId}-text`}>{text}</p>
    </figure>
  );
}
