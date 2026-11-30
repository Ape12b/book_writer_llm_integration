// Evidence drill-down of the Astronomy Tower (NF-02 + NF-03, refinement tasks 18 and 19): the passages behind one count of the Lore usage table, each
// re-found in the document as it is now, with the honest state (found, moved, changed, ambiguous, document deleted), the freshness of the index and
// "Open passage". Opening goes through `evidenceNav` (Writing Hall landing with a highlight and a way Back). Nothing here edits anything.
//
// Ids are per-revision keys: after a save the index is re-extracted and an id held by this list disappears. Before a passage is opened, and when the
// window regains focus, the held ids are asked for again (`unknownIds`); if any is gone the list is reloaded and the user is told.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CountItem, EvidenceKind, EvidenceScope, MentionEvidenceItem, MentionEvidencePage } from '@nocturne/domain';
import { call } from '../app/api';
import { openEvidence } from './evidenceNav';
import { rememberScroll } from './towerState';
import type { DrillState } from './towerPrefs';
import { errorText } from './useAnalytics';

const PAGE = 50;
export const KIND_LABEL: Record<EvidenceKind, string> = { all: 'All mentions', explicit: 'Explicit (@ mentions)', alias: 'Alias matches', name: 'Title matches', derived: 'Alias and title matches' };
const MATCH_LABEL: Record<MentionEvidenceItem['mentionKind'], string> = { explicit: 'explicit @ mention', alias: 'alias match', name: 'title match' };
const INDEX_REASON = { missing: 'not indexed yet', contract: 'indexed with older rules', revision: 'the document changed after indexing', lore: 'the lore changed after indexing' } as const;

export function resolutionLabel(item: Pick<MentionEvidenceItem, 'resolution'>): string {
  const r = item.resolution;
  if (r.state === 'ok') return 'Found';
  if (r.state === 'moved') return 'Moved';
  if (r.state === 'missing') return 'Document deleted';
  return r.reason === 'ambiguous' ? 'Ambiguous' : 'Changed';
}

const scopeKey = (s: EvidenceScope | null): string => (s ? `${s.kind}:${s.id}` : '');

export interface EvidencePanelProps {
  projectId: string;
  drill: DrillState;
  /** Acts, chapters and scenes for the "Where" filter, in manuscript order (from the word-count result). */
  structure: readonly Pick<CountItem, 'id' | 'kind' | 'title' | 'order'>[];
  /** Changes whenever the mention index was recalculated; the list is reloaded then. */
  indexVersion: string;
  go(path: string): void;
  onChange(next: DrillState): void;
  onClose(): void;
  /** Focus goes to the heading of the list when it appears (the user chose a count, or came back from a passage). */
  focusOnMount: boolean;
  /** Coming back from a passage: focus without scrolling, the page was already put back where it was. */
  keepScroll: boolean;
  /** Called once the first page of passages has loaded (or failed), so the page can be put back where it was. */
  onLoaded(): void;
}

export function EvidencePanel({ projectId, drill, structure, indexVersion, go, onChange, onClose, focusOnMount, keepScroll, onLoaded }: EvidencePanelProps) {
  const [page, setPage] = useState<MentionEvidencePage | null>(null);
  const [items, setItems] = useState<MentionEvidenceItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const alive = useRef(true);
  const seq = useRef(0);
  const itemsRef = useRef<MentionEvidenceItem[]>([]);
  itemsRef.current = items;
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async (offset: number): Promise<void> => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const p = await call('analytics:mentionEvidence', { projectId, loreId: drill.loreId, kind: drill.kind, ...(drill.scope ? { scope: drill.scope } : {}), offset, limit: PAGE });
      if (!alive.current || mine !== seq.current) return;
      setPage(p);
      setItems((old) => (offset === 0 ? p.items : [...old, ...p.items]));
      setError(null);
    } catch (e) {
      if (alive.current && mine === seq.current) setError(errorText(e));
    } finally {
      if (alive.current && mine === seq.current) { setLoading(false); if (offset === 0) onLoadedRef.current(); }
    }
  }, [projectId, drill.loreId, drill.kind, drill.scope]);

  useEffect(() => { void load(0); }, [load, indexVersion]);

  // The heading of the list takes focus when the list appears, so the keyboard and screen-reader user lands on it.
  // Two frames later: arriving in a room moves focus to the workspace heading on the next frame (Shell), and the list must win over that.
  useEffect(() => {
    if (!focusOnMount) return;
    let second = 0;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => heading.current?.focus({ preventScroll: keepScroll })); });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [focusOnMount, keepScroll]);

  /** Asks again for the ids this list holds. Returns true when every one is still known. */
  const revalidate = useCallback(async (): Promise<boolean> => {
    const held = itemsRef.current.slice(0, 100).map((i) => i.mentionId);
    if (held.length === 0) return true;
    const r = await call('analytics:mentionEvidence', { projectId, mentionIds: held });
    if (!alive.current) return true;
    if (r.unknownIds.length === 0) return true;
    setNotice('The text was saved after this list was made, so some passages no longer match. The list was refreshed.');
    await load(0);
    return false;
  }, [projectId, load]);

  useEffect(() => {
    const onFocus = (): void => { void revalidate().catch(() => undefined); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [revalidate]);

  const open = async (item: MentionEvidenceItem): Promise<void> => {
    setNotice('');
    try {
      // Look the passage up again right now: a save since the list was made replaced its id.
      const r = await call('analytics:mentionEvidence', { projectId, mentionIds: [item.mentionId] });
      if (!alive.current) return;
      const fresh = r.items[0];
      if (r.unknownIds.includes(item.mentionId) || !fresh) {
        setNotice('This passage changed after the list was made, so it was not opened. The list was refreshed; choose the passage again.');
        await load(0);
        return;
      }
      // Keep the Back target of the list (entry, kind, part of the manuscript), which a lookup by id does not know.
      const target = { ...fresh, target: { ...fresh.target, back: item.target.back } };
      rememberScroll(projectId);
      if (!(await openEvidence(target, go))) setNotice(target.target.notice ?? 'This passage cannot be opened.');
    } catch (e) { setError(errorText(e)); }
  };

  const scopeValue = scopeKey(drill.scope);
  const asScope = (key: string): EvidenceScope | null => {
    if (!key) return null;
    const [kind, id] = key.split(':') as [EvidenceScope['kind'], string];
    return { kind, id };
  };

  return (
    <section className="tower-evidence" aria-labelledby="evidence-heading" data-testid="tower-evidence" data-lore-id={drill.loreId} data-kind={drill.kind}>
      <div className="tower-evidence-head">
        <h3 id="evidence-heading" tabIndex={-1} ref={heading}>Passages: {drill.title || 'this entry'} — {KIND_LABEL[drill.kind].toLowerCase()}</h3>
        <button type="button" className="secondary" data-action="close-evidence" onClick={onClose}>Close passages</button>
      </div>
      <div className="evidence-controls">
        <label>Show{' '}
          <select id="evidence-kind" value={drill.kind} onChange={(e) => onChange({ ...drill, kind: e.target.value as EvidenceKind })}>
            {(Object.keys(KIND_LABEL) as EvidenceKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </label>
        <label>Where{' '}
          <select id="evidence-scope" value={scopeValue} onChange={(e) => onChange({ ...drill, scope: asScope(e.target.value) })}>
            <option value="">Everywhere</option>
            {structure.map((s) => (
              <option key={s.id} value={`${s.kind === 'scene' ? 'document' : s.kind}:${s.id}`}>
                {s.kind === 'act' ? 'Act' : s.kind === 'chapter' ? 'Chapter (with its scenes)' : 'Scene'}: {s.title || 'Untitled'}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p role="alert" className="error" data-testid="evidence-error">{error} <button type="button" data-action="retry-evidence" onClick={() => void load(0)}>Retry</button></p>}
      <p role="status" aria-live="polite" className={notice ? 'tower-notice' : 'sr-only'} data-testid="evidence-notice">{notice}</p>
      {page && page.state !== 'fresh' && (
        <p role="status" className="muted small" data-testid="evidence-index-state">
          The mention index is {page.state === 'rebuilding' ? 'being refreshed' : page.state === 'neverComputed' ? 'not built yet' : 'out of date for some documents'}. Passages below are still looked up in the current text.
        </p>
      )}
      {loading && items.length === 0 && !error && <p role="status" aria-busy="true">Loading passages…</p>}
      {page && (
        <p className="muted small" data-testid="evidence-total">
          {page.total === 0 ? 'No mentions of this kind here.' : `${page.total} ${page.total === 1 ? 'mention' : 'mentions'}`}
          {page.targetState && page.targetState !== 'live' ? ` (the entry is ${page.targetState === 'deleted' ? 'in Recently deleted' : 'not in this project'})` : ''}
        </p>
      )}
      {items.length > 0 && (
        <ol className="evidence-list" data-testid="evidence-list" aria-label="Passages">
          {items.map((it) => {
            const x = it.excerpt;
            return (
              <li key={it.mentionId} data-mention-id={it.mentionId} data-state={it.resolution.state} data-reason={it.resolution.reason ?? ''} data-index={it.index.fresh ? 'fresh' : 'stale'} data-kind={it.mentionKind}>
                <p className="muted small">
                  {it.location.label || it.document?.title || 'Unknown place'}{' · '}
                  <span className="status-pill" data-resolution={it.resolution.state === 'ok' ? 'resolved' : it.resolution.state}>{resolutionLabel(it)}</span>{' · '}{MATCH_LABEL[it.mentionKind] ?? it.mentionKind}
                  {!it.index.fresh && <span data-testid="index-stale"> · index out of date ({it.index.reason ? INDEX_REASON[it.index.reason] : 'unknown'})</span>}
                </p>
                {x && (
                  <p className="evidence-excerpt" data-source={x.source}>
                    {x.moreBefore ? '… ' : ''}{x.before}<mark>{x.match}</mark>{x.after}{x.moreAfter ? ' …' : ''}
                  </p>
                )}
                {x?.source === 'indexed' && <p className="muted small">This is the text as it was when indexed, not what the document says now.</p>}
                <p className="muted small">{it.resolution.note}</p>
                <div className="dialog-actions">
                  {it.target.kind === 'passage' && <button type="button" data-action="open-evidence" onClick={() => void open(it)}>Open passage</button>}
                  {it.target.kind === 'document' && <button type="button" className="secondary" data-action="open-evidence" onClick={() => void open(it)}>Open document</button>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {page?.truncated && <button type="button" data-action="more-evidence" disabled={loading} onClick={() => void load(items.length)}>Show more</button>}
    </section>
  );
}
