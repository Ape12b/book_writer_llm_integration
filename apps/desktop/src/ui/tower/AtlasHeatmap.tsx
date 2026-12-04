import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { CountItem, LoreMentionEntry } from '@nocturne/domain';
import { call } from '../app/api';
import { errorText } from './useAnalytics';
import { chapterMentionCounts, STAR_LIMIT } from './starModel';
import { readIndexedMentions } from './atlasModel';
import './star-chart.css';

type AtlasRow = { entry: LoreMentionEntry; counts: Map<string, number>; total: number };
type AtlasData = { chapters: CountItem[]; rows: AtlasRow[]; maximum: number; stale: boolean; outside: number };
const shades = ['#142f36', '#24505a', '#326b76', '#4d9aab', '#65c3cf', '#a2e9e5'];

/** Optional, on-demand aggregation of existing indexed mentions. No history or new index is created. */
export function AtlasHeatmap({ projectId, entries, indexVersion, onSelect }: {
  projectId: string; entries: readonly LoreMentionEntry[]; indexVersion: string;
  onSelect(loreId: string, chapterId: string): void;
}) {
  const visible = entries.slice(0, STAR_LIMIT);
  const entityKey = visible.map(entry => `${entry.loreId}:${entry.total}`).join('|');
  const serial = useRef(0);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'cancelled' | 'error'>('idle');
  const [data, setData] = useState<AtlasData | null>(null);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(0);
  useEffect(() => { serial.current++; setState('idle'); setData(null); setLoaded(0); setError(''); return () => { serial.current++; }; }, [projectId, entityKey, indexVersion]);

  async function load(): Promise<void> {
    const mine = ++serial.current;
    setState('loading'); setData(null); setError(''); setLoaded(0);
    const current = () => serial.current === mine;
    try {
      const words = await call('analytics:wordCounts', { projectId });
      if (!current()) return;
      const chapters = words.counts.items.filter(item => item.kind === 'chapter').sort((a, b) => a.order - b.order);
      const chapterIds = new Set(chapters.map(chapter => chapter.id));
      const rows: AtlasRow[] = [];
      let stale = words.state !== 'fresh', outside = 0, maximum = 0;
      for (const entry of visible) {
        const complete = await readIndexedMentions(offset => call('analytics:loreMentionList', { projectId, loreId: entry.loreId, kind: 'all', offset, limit: 2000 }), current);
        if (!complete) return;
        const { mentions } = complete;
        stale ||= complete.stale;
        const counts = chapterMentionCounts(mentions);
        for (const [chapterId, count] of counts) {
          if (chapterIds.has(chapterId)) maximum = Math.max(maximum, count); else outside += count;
        }
        rows.push({ entry, counts, total: mentions.length });
        if (!current()) return;
        setLoaded(rows.length);
      }
      if (!current()) return;
      setData({ chapters, rows, maximum, stale, outside }); setState('ready');
    } catch (e) { if (current()) { setError(errorText(e)); setState('error'); } }
  }

  return <section className="atlas-panel" aria-labelledby="atlas-heading" data-testid="lore-atlas">
    <div className="atlas-heading"><h3 id="atlas-heading">The Atlas</h3>{state === 'ready' && <button type="button" onClick={() => void load()}>Reload Atlas</button>}</div>
    <p className="star-chart-note">Mentions by chapter for {visible.length} matching {visible.length === 1 ? 'entry' : 'entries'}, in manuscript order. Select a nonzero cell to see its passages.</p>
    {entries.length > STAR_LIMIT && <p className="star-chart-note">The Atlas uses the first {STAR_LIMIT} entries in the selected sort order. Filter the list to inspect others.</p>}
    {state === 'idle' || state === 'cancelled' ? <div className="atlas-load"><button type="button" disabled={visible.length === 0} onClick={() => void load()}>Load chapter mentions</button><span className="muted">{state === 'cancelled' ? 'Loading cancelled. No incomplete counts are shown.' : 'Loads the complete indexed mention list for these entries.'}</span></div> : null}
    {state === 'loading' && <div className="atlas-load" role="status"><progress max={Math.max(1, visible.length)} value={loaded}/><span>Loading entries: {loaded} of {visible.length}</span><button type="button" onClick={() => { serial.current++; setState('cancelled'); }}>Cancel</button></div>}
    {state === 'error' && <div role="alert" className="error"><p>{error}</p><button type="button" onClick={() => void load()}>Retry</button></div>}
    {state === 'ready' && data && <>
      {data.stale && <p className="tower-notice" role="note">Some index or word counts are out of date. The Atlas shows the existing indexed data; refresh the counts to update it.</p>}
      {data.outside > 0 && <p className="tower-notice" role="note">{data.outside.toLocaleString()} indexed mentions refer to chapters outside the current structure and are not shown in the grid.</p>}
      {data.chapters.length > 0 && data.maximum === 0 && <p className="empty">No indexed mentions of these entries occur in the current chapters.</p>}
      {data.chapters.length === 0 ? <p className="empty">No chapters are available for this manuscript yet.</p> : <>
        <div className="atlas-scroll" role="region" aria-label="Chapter mention heatmap, horizontally scrollable" tabIndex={0}>
          <table className="atlas-table"><caption>Exact mention counts. Column numbers follow manuscript chapter order; hover a heading for its full title.</caption>
            <thead><tr><th scope="col">Entity / Chapter</th>{data.chapters.map((chapter, index) => <th key={chapter.id} scope="col" title={chapter.title} aria-label={`Chapter ${index + 1}: ${chapter.title}`}>{index + 1}</th>)}</tr></thead>
            <tbody>{data.rows.map(row => <tr key={row.entry.loreId}><th scope="row" title={row.entry.title}><span>{row.entry.title}</span></th>{data.chapters.map(chapter => {
              const count = row.counts.get(chapter.id) ?? 0;
              const level = count === 0 ? 0 : Math.max(1, Math.ceil(Math.sqrt(count / Math.max(1, data.maximum)) * 5));
              const label = `${row.entry.title} · ${chapter.title}: ${count.toLocaleString()} ${count === 1 ? 'mention' : 'mentions'}`;
              const style = { '--atlas-color': shades[level], '--atlas-text': level >= 3 ? '#061419' : '#e2ebe8' } as CSSProperties;
              return <td key={chapter.id}>{count > 0 ? <button type="button" className="atlas-cell" title={label} aria-label={label} style={style} onClick={() => onSelect(row.entry.loreId, chapter.id)}>{count.toLocaleString()}</button>
                : <span className="atlas-cell" title={label} aria-label={label} style={style}>0</span>}</td>;
            })}</tr>)}</tbody>
          </table>
        </div>
        <div className="atlas-legend"><span>Fewer mentions</span>{shades.map(color => <i key={color} style={{ background: color }} aria-hidden="true"/>)}<span>More mentions · Maximum {data.maximum.toLocaleString()}</span></div>
      </>}
    </>}
  </section>;
}
