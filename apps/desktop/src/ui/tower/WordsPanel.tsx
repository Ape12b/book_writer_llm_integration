// Words view of the Astronomy Tower (NF-03, refinement task 19): a chart and an accessible table of the words per act, chapter and scene in manuscript
// order, with the project total, filters, sorting and a freshness badge on every row. All numbers come from `analytics:wordCounts` (persisted counts,
// aggregated without double counting by the counting module); this file only presents them.
import { useMemo, useState } from 'react';
import { formatRoute } from '@nocturne/domain';
import { BarChart } from './BarChart';
import { VoyageChart } from './VoyageChart';
import { AnalyticsStatus } from './AnalyticsStatus';
import { useTowerView } from './towerContext';
import { describeStatus } from './towerStatus';
import type { TowerModuleProps } from './modules';
import { useWordCounts } from './useAnalytics';
import { DEFAULT_WORDS_FILTERS, buildWordsView, freshnessLabel, wordsStaleWhy, type WordsFilters, type WordsSort } from './wordsModel';

const KIND_LABEL = { act: 'Act', chapter: 'Chapter', scene: 'Scene' } as const;
const SORT_LABEL: Record<WordsSort, string> = { order: 'Manuscript order', wordsDesc: 'Most words first', wordsAsc: 'Fewest words first' };
const n = (v: number): string => v.toLocaleString();

export function WordsPanel({ projectId, go }: TowerModuleProps) {
  const q = useWordCounts(projectId);
  const { state: saved, update } = useTowerView();
  const { filters, sort } = saved.words;
  const [sortNote, setSortNote] = useState('');
  const setFilters = (patch: Partial<WordsFilters>): void => update((s) => ({ words: { ...s.words, filters: { ...s.words.filters, ...patch } } }));
  const setSort = (next: WordsSort): void => {
    update((s) => ({ words: { ...s.words, sort: next } }));
    setSortNote(`Sorted by ${SORT_LABEL[next].toLowerCase()}.`);
  };
  const model = useMemo(() => (q.data ? buildWordsView(q.data, filters, sort) : null), [q.data, filters, sort]);

  const status = q.data
    ? describeStatus({
      what: 'word counts', state: q.data.state, staleCount: q.data.staleCount, documents: q.data.documents.length, rebuild: q.data.rebuild,
      requested: q.requested, cancelled: q.cancelled, lastError: q.data.lastRebuildError, loadFailed: !!q.error,
      why: wordsStaleWhy(q.data)
    })
    : null;

  return (
    <section aria-labelledby="tower-words-heading" data-testid="tower-words" data-state={q.data?.state ?? 'loading'}>
      <h2 id="tower-words-heading" className="sr-only">The Voyage</h2>

      {q.loading && !q.data && <p role="status" aria-busy="true" data-testid="words-loading">Loading word counts…</p>}
      {!q.data && !q.loading && q.error && (
        <div role="alert" className="error" data-testid="words-error">
          <p>Word counts could not be loaded. {q.error}</p>
          <button type="button" data-action="retry-analytics" onClick={() => void q.reload()}>Retry</button>
        </div>
      )}

      {q.data && model && status && (
        <>
          <div className="voyage-freshness" data-tone={status.tone}><span>{status.headline}</span><span>{q.data.computedAt ? `Counted ${new Date(q.data.computedAt).toLocaleString()}` : 'Not counted yet'}</span></div>
          {!model.empty && <VoyageChart data={q.data} projectId={projectId} go={go}/>}
          <details className="voyage-controls" open={model.empty || undefined}>
          <summary>Data &amp; controls<span>Filters, refresh and detailed counts</span></summary>
          <p className="muted small">Words in each act, chapter and scene, counted the way the editor counts them. The voyage shows chapter totals including scenes; the table lists each document’s own text separately.</p>
          <AnalyticsStatus testId="words-status" status={status} error={q.error} announcement={q.announcement || sortNote} onRefresh={() => void q.refresh()} onCancel={() => void q.cancel()} onRetry={() => void q.reload()} />

          {model.empty ? (
            <div className="empty" data-testid="words-empty">
              <h3>No chapters or scenes yet</h3>
              <p>This project has nothing to count. Add a chapter in the Captain’s Quarters and write; the numbers appear here.</p>
              <button type="button" onClick={() => go(formatRoute({ name: 'writing', projectId, tab: 'manuscript' }))}>Open the manuscript</button>
            </div>
          ) : (
            <>
              {model.noWordsYet && <p className="muted" role="note" data-testid="words-nowords">No words have been written yet. Every row below shows 0.</p>}

              <form className="tower-filters" role="search" aria-label="Filter and sort the word counts" onSubmit={(e) => e.preventDefault()}>
                {model.hasActs && (
                  <label>Act{' '}
                    <select id="words-act" value={filters.act} onChange={(e) => setFilters({ act: e.target.value })}>
                      <option value="all">All acts</option>
                      <option value="none">Chapters in no act</option>
                      {model.acts.map((a) => <option key={a.id} value={a.id}>{a.title || 'Untitled act'}</option>)}
                    </select>
                  </label>
                )}
                <label>Show{' '}
                  <select id="words-kind" value={filters.kind} onChange={(e) => setFilters({ kind: e.target.value as WordsFilters['kind'] })}>
                    <option value="all">Chapters and scenes</option>
                    <option value="chapter">Chapters only</option>
                    <option value="scene">Scenes only</option>
                  </select>
                </label>
                <label>Minimum words{' '}
                  <input id="words-min" type="number" min={0} step={1} inputMode="numeric" value={filters.minWords === 0 ? '' : filters.minWords} placeholder="0"
                    onChange={(e) => setFilters({ minWords: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
                </label>
                <label>Search titles{' '}
                  <input id="words-search" type="search" value={filters.search} onChange={(e) => setFilters({ search: e.target.value })} autoComplete="off" />
                </label>
                <label>Sort{' '}
                  <select id="words-sort" value={sort} onChange={(e) => setSort(e.target.value as WordsSort)}>
                    {(Object.keys(SORT_LABEL) as WordsSort[]).map((k) => <option key={k} value={k}>{SORT_LABEL[k]}</option>)}
                  </select>
                </label>
                <button type="button" className="secondary" data-action="clear-filters" disabled={!model.filtered} onClick={() => setFilters(DEFAULT_WORDS_FILTERS)}>Clear filters</button>
              </form>
              {model.actsHidden && <p className="muted small" data-testid="words-acts-hidden">Act rows are hidden while the table is sorted by words. Choose Manuscript order to see act totals.</p>}

              <BarChart id="words-chart" testId="words-chart" title="Own words per chapter and scene" unit="words" data={model.chart} stale={model.totals.staleRows > 0} />

              <div className="tower-table-wrap" role="region" aria-label="Word counts table" tabIndex={0} data-testid="words-table-wrap">
                <table className="tower-table" data-testid="words-table">
                  <caption>
                    Words per act, chapter and scene in {sort === 'order' ? 'manuscript order' : SORT_LABEL[sort].toLowerCase()}.
                    {' '}{model.totals.rowsShown} of {model.totals.rowsTotal} rows shown. Own words count a document's own text; the next column adds everything below it.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col" aria-sort={sort === 'order' ? 'ascending' : 'none'}>
                        <button type="button" className="th-sort" data-action="sort-order" onClick={() => setSort('order')}>Order<span className="sr-only">{sort === 'order' ? ', sorted, manuscript order' : ', activate to sort by manuscript order'}</span></button>
                      </th>
                      <th scope="col">Title</th>
                      <th scope="col">Kind</th>
                      <th scope="col">In</th>
                      <th scope="col" aria-sort={sort === 'wordsDesc' ? 'descending' : sort === 'wordsAsc' ? 'ascending' : 'none'} className="num">
                        <button type="button" className="th-sort" data-action="sort-words" onClick={() => setSort(sort === 'wordsDesc' ? 'wordsAsc' : 'wordsDesc')}>
                          Own words<span className="sr-only">{sort === 'wordsDesc' ? ', sorted, most first; activate for fewest first' : sort === 'wordsAsc' ? ', sorted, fewest first; activate for most first' : ', activate to sort, most first'}</span>
                        </button>
                      </th>
                      <th scope="col" className="num">With everything below</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {model.rows.length === 0 && (
                      <tr><td colSpan={7} data-testid="words-no-rows">No rows match these filters. <button type="button" className="linkish" onClick={() => setFilters(DEFAULT_WORDS_FILTERS)}>Clear filters</button></td></tr>
                    )}
                    {model.rows.map((r) => (
                      <tr key={r.id} data-row-id={r.id} data-kind={r.kind} data-fresh={r.freshness.state} data-own={r.ownWords ?? ''} data-total={r.totalWords ?? ''}>
                        <td className="num">{r.order}</td>
                        <th scope="row" style={{ paddingLeft: `${8 + (sort === 'order' ? r.depth : 0) * 18}px` }}>{r.title || 'Untitled'}</th>
                        <td>{KIND_LABEL[r.kind]}</td>
                        <td>{r.where || '—'}</td>
                        <td className="num" data-col="own">{r.ownWords === null ? <span aria-label="not applicable">—</span> : n(r.ownWords)}</td>
                        <td className="num" data-col="total">{r.totalWords === null ? <span aria-label="not applicable">—</span> : n(r.totalWords)}</td>
                        <td><span className="status-pill" data-freshness={r.freshness.state} data-recounting={r.freshness.recounting ? 'true' : 'false'}>{freshnessLabel(r.freshness)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr data-testid="words-project-total">
                      <th scope="row" colSpan={4}>Project total (every chapter and scene once)</th>
                      <td className="num" data-col="project-total">{n(model.totals.projectWords)}</td>
                      <td />
                      <td><span className="status-pill" data-freshness={model.totals.staleRows > 0 ? 'stale' : 'fresh'}>{model.totals.staleRows > 0 ? `${model.totals.staleRows} out of date` : 'Up to date'}</span></td>
                    </tr>
                    {model.filtered && (
                      <tr data-testid="words-shown-total">
                        <th scope="row" colSpan={4}>Own words of the {model.totals.rowsShown} rows shown</th>
                        <td className="num" data-col="shown-total">{n(model.totals.shownOwnWords)}</td>
                        <td colSpan={2} />
                      </tr>
                    )}
                  </tfoot>
                </table>
              </div>
            </>
          )}
          </details>
        </>
      )}
    </section>
  );
}
