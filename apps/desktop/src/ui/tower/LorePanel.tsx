// Lore usage view of the Astronomy Tower (NF-03, refinement task 19): a chart and an accessible table of how often each lore entry is mentioned,
// with explicit (@) mentions, alias matches and title matches apart, distinct scenes and chapters, ambiguous spans apart (never added to a total) and
// every live entry listed, including those with zero mentions. A count opens the passages behind it (EvidencePanel). All numbers come from
// `analytics:loreMentions`; this file only presents them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LORE_TYPE_LABELS, formatRoute, type CountItem, type EvidenceKind, type LoreMentionEntry } from '@nocturne/domain';
import { call } from '../app/api';
import { openInTab } from '../lore/LoreView';
import { AnalyticsStatus } from './AnalyticsStatus';
import { StarChart } from './StarChart';
import { AtlasHeatmap } from './AtlasHeatmap';
import { EvidencePanel } from './EvidencePanel';
import { DEFAULT_LORE_FILTERS, buildLoreView, staleReasonSummary, type LoreFilters, type LoreFreshness, type LoreSort } from './loreModel';
import type { TowerModuleProps } from './modules';
import { useTowerView } from './towerContext';
import type { DrillState } from './towerPrefs';
import { describeStatus } from './towerStatus';
import { restoreScroll } from './towerState';
import { useLoreMentions } from './useAnalytics';

const SORT_LABEL: Record<LoreSort, string> = { name: 'Name (A to Z)', totalDesc: 'Most mentions first', explicitDesc: 'Most explicit mentions first', scenesDesc: 'Most scenes first' };
const FRESH_LABEL: Record<LoreFreshness, string> = { fresh: 'Up to date', stale: 'Out of date', recounting: 'Out of date (refreshing)' };
const num = (v: number): string => v.toLocaleString();

/** A count that opens its passages. A zero opens nothing (there is no passage), so it is plain text. */
function CountCell({ id, title, kind, value, label, open, onDrill }: { id: string; title: string; kind: EvidenceKind; value: number; label: string; open: boolean; onDrill(kind: EvidenceKind): void }) {
  if (value === 0) return <span data-count={0}>0</span>;
  return (
    <button type="button" className="count-button" data-drill={`${id}:${kind}`} data-count={value} aria-expanded={open} aria-controls="tower-evidence-region"
      aria-label={`${title}: ${value} ${label}. Show the passages`} onClick={() => onDrill(kind)}>
      {num(value)}
    </button>
  );
}

export function LorePanel({ projectId, go }: TowerModuleProps) {
  const q = useLoreMentions(projectId);
  const view = useTowerView();
  const { state: saved, update, returning, markReturned } = view;
  const { filters, sort } = saved.lore;
  const drill = saved.drill;
  const drillOrigin = useRef<HTMLElement | SVGElement | null>(null);
  const [structure, setStructure] = useState<Pick<CountItem, 'id' | 'kind' | 'title' | 'order'>[]>([]);
  const [focusEvidence, setFocusEvidence] = useState<boolean>(returning !== null);
  const [cameBack, setCameBack] = useState<boolean>(returning !== null);
  const [sortNote, setSortNote] = useState('');
  const [visualization, setVisualization] = useState<'stars' | 'atlas'>('stars');
  const [selectedStar, setSelectedStar] = useState<string | null>(null);
  const setFilters = (patch: Partial<LoreFilters>): void => update((s) => ({ lore: { ...s.lore, filters: { ...s.lore.filters, ...patch } } }));
  const setSort = (next: LoreSort): void => { update((s) => ({ lore: { ...s.lore, sort: next } })); setSortNote(`Sorted by ${SORT_LABEL[next].toLowerCase()}.`); };
  const model = useMemo(() => (q.data ? buildLoreView(q.data, filters, sort) : null), [q.data, filters, sort]);

  // Coming back from a passage: the same entry, kind and part of the manuscript are open, the page is scrolled where it was and focus is on the list.
  const restored = useRef(false);
  useEffect(() => {
    if (!returning || !returning.loreId || drill) return;
    update({ drill: { loreId: returning.loreId, title: '', kind: returning.kind, scope: returning.scope } });
  }, [returning, drill, update]);
  const [listReady, setListReady] = useState(false);
  useLayoutEffect(() => {
    if (!returning || restored.current || !model) return;
    if (returning.loreId && !listReady) return; // the list is part of the page height: wait for it, or the position would be cut short
    restored.current = true;
    restoreScroll(projectId);
    markReturned();
  }, [returning, model, listReady, projectId, markReturned]);

  // The manuscript structure, for the "Where" choice of the open list.
  useEffect(() => {
    if (!drill) return;
    let live = true;
    void call('analytics:wordCounts', { projectId }).then((v) => { if (live) setStructure(v.counts.items.map((i) => ({ id: i.id, kind: i.kind, title: i.title, order: i.order }))); }).catch(() => undefined);
    return () => { live = false; };
  }, [projectId, drill?.loreId]); // eslint-disable-line react-hooks/exhaustive-deps

  const titleOf = useCallback((loreId: string): string => {
    const e = q.data?.entries.find((x) => x.loreId === loreId); if (e) return e.title;
    const u = q.data?.unresolved.find((x) => x.loreId === loreId); return u?.title ?? 'Unknown entry';
  }, [q.data]);

  const onDrill = (loreId: string, kind: EvidenceKind): void => {
    drillOrigin.current = document.activeElement as HTMLElement | SVGElement | null;
    setFocusEvidence(true);
    setCameBack(false);
    update({ drill: { loreId, title: titleOf(loreId), kind, scope: null } });
  };
  const onClose = (): void => {
    const d = drill;
    const origin = drillOrigin.current;
    update({ drill: null });
    setFocusEvidence(false);
    if (d) requestAnimationFrame(() => (origin?.isConnected ? origin : document.querySelector<SVGElement>(`[data-lore-star="${d.loreId}"]`) ?? document.querySelector<HTMLElement>(`[data-drill="${d.loreId}:${d.kind}"]`))?.focus());
  };
  const selectStar = (entry: LoreMentionEntry): void => {
    setSelectedStar(entry.loreId);
    if (entry.total > 0) onDrill(entry.loreId, 'all');
    else { update({ drill: null }); setFocusEvidence(false); }
  };
  const selectChapterCell = (loreId: string, chapterId: string): void => {
    drillOrigin.current = document.activeElement as HTMLElement | SVGElement | null;
    setSelectedStar(loreId); setFocusEvidence(true); setCameBack(false);
    update({ drill: { loreId, title: titleOf(loreId), kind: 'all', scope: { kind: 'chapter', id: chapterId } } });
  };

  const status = q.data
    ? describeStatus({
      what: 'lore mention counts', state: q.data.state, staleCount: q.data.staleCount, documents: q.data.countedDocuments, rebuild: q.data.rebuild,
      requested: q.requested, cancelled: q.cancelled, lastError: q.data.lastRebuildError, loadFailed: !!q.error, why: staleReasonSummary(q.data)
    })
    : null;
  const reindexing = q.data?.state === 'rebuilding' && q.data.staleDocuments.some((d) => d.reason === 'lore') && !q.requested;
  const indexVersion = q.data ? `${q.data.computedAt ?? ''}|${q.data.state}|${q.data.staleCount}` : '';
  const drillTitle = drill ? (drill.title || titleOf(drill.loreId)) : '';

  return (
    <section aria-labelledby="tower-lore-heading" data-testid="tower-lore" data-state={q.data?.state ?? 'loading'}>
      <h2 id="tower-lore-heading" className="sr-only">Star Chart</h2>

      {q.loading && !q.data && <p role="status" aria-busy="true" data-testid="lore-loading">Loading lore mention counts…</p>}
      {!q.data && !q.loading && q.error && (
        <div role="alert" className="error" data-testid="lore-error">
          <p>Lore mention counts could not be loaded. {q.error}</p>
          <button type="button" data-action="retry-analytics" onClick={() => void q.reload()}>Retry</button>
        </div>
      )}

      {q.data && model && status && (
        <>
          <div className="star-section-overview" aria-label="Lore overview"><span><strong>{num(model.totals.entriesTotal)}</strong> lore entries</span><span><strong>{num(model.totals.explicit + model.totals.derived)}</strong> indexed mentions</span><span><strong>{num(model.totals.entriesWithoutMentions)}</strong> never mentioned</span><span className="star-freshness" data-tone={status.tone}>{status.headline}</span><details className="star-index-tools pp-disclosure"><summary>Index details</summary><div className="star-index-details"><AnalyticsStatus testId="lore-status" status={status} error={q.error} announcement={q.announcement || sortNote} onRefresh={() => void q.refresh()} onCancel={() => void q.cancel()} onRetry={() => void q.reload()} /><p className="muted small">Explicit mentions are the @ mentions you inserted; alias and title matches come from plain text. Ambiguous spans are listed separately and never added to an entry.</p></div></details></div>
          {reindexing && <p className="tower-notice" role="note" data-testid="lore-reindexing">The lore changed, so the manuscript is being indexed again. The numbers below are the old ones until it finishes.</p>}

          {model.empty && model.unresolved.length === 0 ? (
            <div className="empty" data-testid="lore-empty">
              <h3>No lore entries yet</h3>
              <p>Add characters, places and other entries in the Captain’s Quarters; their mentions are counted here.</p>
              <button type="button" onClick={() => go(formatRoute({ name: 'writing', projectId, tab: 'lore' }))}>Open the lore</button>
            </div>
          ) : (
            <>
              <div className="star-primary-tools">
                <label>Type{' '}
                  <select id="lore-type" value={filters.type} onChange={(e) => setFilters({ type: e.target.value as LoreFilters['type'] })}>
                    <option value="all">All types</option>
                    {model.types.map((t) => <option key={t} value={t}>{LORE_TYPE_LABELS[t]}</option>)}
                  </select>
                </label>
                <label>Search names{' '}<input id="lore-search" type="search" value={filters.search} onChange={(e) => setFilters({ search: e.target.value })} autoComplete="off" /></label>
                <div className="star-view-toggle" role="group" aria-label="Lore visualization"><button type="button" aria-pressed={visualization === 'stars'} aria-controls="lore-primary-visualization" onClick={() => setVisualization('stars')}>Stars</button><button type="button" aria-pressed={visualization === 'atlas'} aria-controls="lore-primary-visualization" onClick={() => setVisualization('atlas')}>The Atlas</button></div>
                <details className="star-secondary-tools pp-disclosure"><summary>More filters &amp; sorting</summary>
                <form className="tower-filters" role="search" aria-label="Filter and sort the lore usage" onSubmit={(e) => e.preventDefault()}>
                <label>Kind of match{' '}
                  <select id="lore-match" value={filters.match} onChange={(e) => setFilters({ match: e.target.value as LoreFilters['match'] })}>
                    <option value="any">Any</option>
                    <option value="explicit">Has explicit mentions</option>
                    <option value="alias">Has alias matches</option>
                    <option value="name">Has title matches</option>
                  </select>
                </label>
                <label>Minimum mentions{' '}
                  <input id="lore-min" type="number" min={0} step={1} inputMode="numeric" value={filters.minMentions === 0 ? '' : filters.minMentions} placeholder="0"
                    onChange={(e) => setFilters({ minMentions: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
                </label>
                <label className="check"><input id="lore-zero" type="checkbox" checked={filters.zeroOnly} onChange={(e) => setFilters({ zeroOnly: e.target.checked })} /> Only entries never mentioned</label>
                <label>Sort{' '}
                  <select id="lore-sort" value={sort} onChange={(e) => setSort(e.target.value as LoreSort)}>
                    {(Object.keys(SORT_LABEL) as LoreSort[]).map((k) => <option key={k} value={k}>{SORT_LABEL[k]}</option>)}
                  </select>
                </label>
                <button type="button" className="secondary" data-action="clear-filters" disabled={!model.filtered} onClick={() => setFilters(DEFAULT_LORE_FILTERS)}>Clear filters</button>
              </form>
                </details>
              </div>

              <div id="lore-primary-visualization">{visualization === 'stars'
                ? <StarChart entries={model.rows} selectedId={drill?.loreId ?? selectedStar} onSelect={selectStar} onOpenEntry={entry => void openInTab(projectId, 'lore', entry.loreId, go).catch(() => undefined)}/>
                : <AtlasHeatmap projectId={projectId} entries={model.rows} indexVersion={indexVersion} onSelect={selectChapterCell}/>}</div>

              <details className="star-data-disclosure pp-disclosure"><summary>Exact counts &amp; unresolved mentions</summary>
              <div className="tower-table-wrap" role="region" aria-label="Lore usage table" tabIndex={0} data-testid="lore-table-wrap">
                <table className="tower-table" data-testid="lore-table">
                  <caption>
                    Mentions per lore entry. {model.totals.entriesShown} of {model.totals.entriesTotal} entries shown, {model.totals.entriesWithoutMentions} never mentioned.
                    Choose a count to see the passages behind it. Ambiguous spans are not part of any total.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col" aria-sort={sort === 'name' ? 'ascending' : 'none'}>
                        <button type="button" className="th-sort" data-action="sort-name" onClick={() => setSort('name')}>Entry<span className="sr-only">{sort === 'name' ? ', sorted by name' : ', activate to sort by name'}</span></button>
                      </th>
                      <th scope="col">Type</th>
                      <th scope="col" className="num">Explicit (@)</th>
                      <th scope="col" className="num">Alias matches</th>
                      <th scope="col" className="num">Title matches</th>
                      <th scope="col" className="num" aria-sort={sort === 'totalDesc' ? 'descending' : 'none'}>
                        <button type="button" className="th-sort" data-action="sort-total" onClick={() => setSort('totalDesc')}>Total<span className="sr-only">{sort === 'totalDesc' ? ', sorted, most first' : ', activate to sort, most first'}</span></button>
                      </th>
                      <th scope="col" className="num">Scenes</th>
                      <th scope="col" className="num">Chapters</th>
                      <th scope="col" className="num">Ambiguous spans</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {model.rows.length === 0 && (
                      <tr><td colSpan={10} data-testid="lore-no-rows">No entries match these filters. <button type="button" className="linkish" onClick={() => setFilters(DEFAULT_LORE_FILTERS)}>Clear filters</button></td></tr>
                    )}
                    {model.rows.map((r) => {
                      const open = (k: EvidenceKind): boolean => drill?.loreId === r.loreId && drill.kind === k;
                      return (
                        <tr key={r.loreId} data-lore-id={r.loreId} data-zero={r.total === 0 ? 'true' : 'false'} data-fresh={r.freshness}
                          data-explicit={r.explicit} data-alias={r.alias} data-name={r.name} data-total={r.total} data-scenes={r.scenes} data-chapters={r.chapters} data-ambiguous={r.ambiguous}>
                          <th scope="row">{r.title}</th>
                          <td>{r.type === 'custom' && r.customType ? r.customType : LORE_TYPE_LABELS[r.type]}</td>
                          <td className="num"><CountCell id={r.loreId} title={r.title} kind="explicit" value={r.explicit} label="explicit mentions" open={open('explicit')} onDrill={(k) => onDrill(r.loreId, k)} /></td>
                          <td className="num"><CountCell id={r.loreId} title={r.title} kind="alias" value={r.alias} label="alias matches" open={open('alias')} onDrill={(k) => onDrill(r.loreId, k)} /></td>
                          <td className="num"><CountCell id={r.loreId} title={r.title} kind="name" value={r.name} label="title matches" open={open('name')} onDrill={(k) => onDrill(r.loreId, k)} /></td>
                          <td className="num"><CountCell id={r.loreId} title={r.title} kind="all" value={r.total} label="mentions in all" open={open('all')} onDrill={(k) => onDrill(r.loreId, k)} /></td>
                          <td className="num">{num(r.scenes)}</td>
                          <td className="num">{num(r.chapters)}</td>
                          <td className="num" data-col="ambiguous">{num(r.ambiguous)}</td>
                          <td><span className="status-pill" data-freshness={r.freshness === 'fresh' ? 'fresh' : 'stale'}>{FRESH_LABEL[r.freshness]}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr data-testid="lore-totals">
                      <th scope="row" colSpan={2}>{model.filtered ? 'All entries (not only those shown)' : 'All entries'}</th>
                      <td className="num">{num(model.totals.explicit)}</td>
                      <td className="num" colSpan={2}>{num(model.totals.derived)} alias and title</td>
                      <td className="num">{num(model.totals.explicit + model.totals.derived)}</td>
                      <td colSpan={2} />
                      <td className="num">{num(model.totals.ambiguousSpans)}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>

              {model.unresolved.length > 0 && (
                <div className="tower-table-wrap" role="region" aria-label="Mentions of deleted or missing entries" tabIndex={0} data-testid="lore-unresolved-wrap">
                  <table className="tower-table" data-testid="lore-unresolved">
                    <caption>Explicit mentions of entries that are deleted or not in this project. They are not counted for any entry above.</caption>
                    <thead><tr><th scope="col">Entry</th><th scope="col">State</th><th scope="col" className="num">Mentions</th><th scope="col" className="num">Scenes</th><th scope="col" className="num">Chapters</th><th scope="col">Status</th></tr></thead>
                    <tbody>
                      {model.unresolved.map((u) => (
                        <tr key={u.loreId} data-lore-id={u.loreId} data-state={u.state} data-total={u.mentions}>
                          <th scope="row">{u.title ?? 'Unknown entry'}</th>
                          <td>{u.state === 'deleted' ? 'In Recently deleted' : 'Not in this project'}</td>
                          <td className="num"><CountCell id={u.loreId} title={u.title ?? 'Unknown entry'} kind="explicit" value={u.mentions} label="explicit mentions" open={drill?.loreId === u.loreId && drill.kind === 'explicit'} onDrill={(k) => onDrill(u.loreId, k)} /></td>
                          <td className="num">{num(u.scenes)}</td>
                          <td className="num">{num(u.chapters)}</td>
                          <td><span className="status-pill" data-freshness={u.freshness === 'fresh' ? 'fresh' : 'stale'}>{FRESH_LABEL[u.freshness]}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              </details>

              <div id="tower-evidence-region">
                {drill && (
                  <EvidencePanel key={drill.loreId} projectId={projectId} drill={{ ...drill, title: drillTitle }} structure={structure} indexVersion={indexVersion} go={go}
                    focusOnMount={focusEvidence} keepScroll={cameBack} onLoaded={() => setListReady(true)} onChange={(next) => update({ drill: next })} onClose={onClose} />
                )}
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
