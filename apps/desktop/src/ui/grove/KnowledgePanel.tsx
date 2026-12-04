import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DESTINATION_EXPLANATIONS, DESTINATION_LABELS, INDEX_STATE_LABELS, RUNNING_STATES, formatRoute,
  type AssistantView, type Citation, type ConnectionView, type Destination, type EmbeddingView, type IndexUnitView, type RetrievalResult, type RetrievedPassage
} from '@nocturne/domain';
import { call, CommandError } from '../app/api';
import { useApp } from '../app/AppState';
import { useDirtyForm } from '../app/navGuard';
import { getKnowledgeSession, setJump, setKnowledgeSession } from '../knowledge/jump';
import { ModalDialog } from '../library/LibraryDialogs';
import { openInTab } from '../lore/LoreView';
import { CapabilityPill, DestinationBadge, Field, errText, hostOf } from './shared';

const RETURN_PATH = formatRoute({ name: 'grove', tab: 'knowledge' });
const isRunning = (u: IndexUnitView): boolean => (RUNNING_STATES as readonly string[]).includes(u.state);

function ResolutionBadge({ c }: { c: Citation }) {
  // "Passage found" = the passage still exists where the citation points. Whether it answers the question is for the reader to judge.
  const label = c.resolution === 'resolved' ? 'Passage found' : c.resolution === 'stale' ? 'Source changed since indexing' : 'Source missing';
  return <span className="status-pill" data-resolution={c.resolution}>{label}</span>;
}

/**
 * Knowledge: the embedding model (separate from any chat model), which approved sources are indexed, and a retrieval check with
 * real citations. Nothing here sends anything until an embedding service is chosen, the assistant is approved for the source and
 * the user confirmed the destination. The service enforces all of that; this screen only shows it and asks.
 */
export function KnowledgePanel({ active, assistants, connections, refreshConnections, refreshAssistants, go }: {
  /** True while the Knowledge tab is shown (the panel stays mounted, so it re-reads the sources each time it is shown). */
  active: boolean;
  assistants: AssistantView[];
  connections: ConnectionView[];
  refreshConnections(): Promise<ConnectionView[]>;
  refreshAssistants(): Promise<AssistantView[]>;
  go(path: string): void;
}) {
  const app = useApp();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // ---- the embedding service --------------------------------------------------------------------------------------------------
  const [embedding, setEmbedding] = useState<EmbeddingView | null>(null);
  const [connId, setConnId] = useState('');
  const [modelId, setModelId] = useState('');
  const [embError, setEmbError] = useState<string | null>(null);
  const [embNotice, setEmbNotice] = useState<string | null>(null);
  const [embBusy, setEmbBusy] = useState<'save' | 'test' | null>(null);

  const loadEmbedding = useCallback(async (resetForm: boolean) => {
    const v = await call('embedding:get');
    if (!mounted.current) return v;
    setEmbedding(v);
    if (resetForm) { setConnId(v.config.connectionId ?? ''); setModelId(v.config.modelId); }
    return v;
  }, []);
  useEffect(() => { void loadEmbedding(true).catch((e) => setEmbError(errText(e))); }, [loadEmbedding]);

  const saved = embedding?.config ?? null;
  const embDirty = saved !== null && (connId !== (saved.connectionId ?? '') || (connId !== '' && modelId.trim() !== saved.modelId) || (connId === '' && saved.connectionId !== null));
  const embValid = connId === '' || modelId.trim() !== '';
  const chosen = connections.find((c) => c.connection.id === connId)?.connection ?? null;

  async function saveEmbedding(): Promise<string | null> {
    if (!saved) return 'The embedding settings are still loading.';
    setEmbBusy('save'); setEmbError(null); setEmbNotice(null);
    try {
      const v = await call('embedding:save', { connectionId: connId === '' ? null : connId, modelId: connId === '' ? '' : modelId.trim(), expectedRevision: saved.revision });
      if (!mounted.current) return null;
      setEmbedding(v);
      setConnId(v.config.connectionId ?? ''); setModelId(v.config.modelId);
      setEmbNotice(v.config.connectionId === null ? 'Embedding is switched off. Nothing will be sent for indexing or searching.' : 'Saved. Indexes made with another model need a rebuild before they can be searched.');
      void refreshUnits();
      return null;
    } catch (e) {
      if (mounted.current) setEmbError(errText(e));
      return errText(e);
    } finally {
      if (mounted.current) setEmbBusy(null);
    }
  }

  async function testEmbedding() {
    if (!saved?.connectionId) return;
    setEmbBusy('test'); setEmbError(null); setEmbNotice(null);
    try {
      await call('connection:testEmbedding', { id: saved.connectionId, modelId: saved.modelId });
      await refreshConnections().catch(() => undefined);
      await loadEmbedding(false);
    } catch (e) {
      if (mounted.current) setEmbError(errText(e));
    } finally {
      if (mounted.current) setEmbBusy(null);
    }
  }
  async function cancelEmbeddingTest() {
    if (saved?.connectionId) await call('connection:cancelTest', { id: saved.connectionId }).catch(() => undefined);
  }

  useDirtyForm('grove-embedding', 'Embedding settings', embDirty,
    async () => (embValid ? saveEmbedding() : 'Enter the embedding model name, or choose “None”.'),
    () => { if (saved) { setConnId(saved.connectionId ?? ''); setModelId(saved.modelId); } setEmbError(null); });

  // ---- sources and indexes ----------------------------------------------------------------------------------------------------------
  const [profileId, setProfileId] = useState(() => getKnowledgeSession().profileId);
  useEffect(() => {
    if (assistants.length === 0) { if (profileId) setProfileId(''); return; }
    if (!assistants.some((a) => a.profile.id === profileId)) setProfileId(assistants[0]!.profile.id);
  }, [assistants, profileId]);
  const assistant = assistants.find((a) => a.profile.id === profileId) ?? null;

  const [units, setUnits] = useState<IndexUnitView[] | null>(null);
  const [unitError, setUnitError] = useState<string | null>(null);
  const [unitNotice, setUnitNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ destination: Destination } | null>(null);

  const refreshUnits = useCallback(async () => {
    if (!profileId) { setUnits(null); return [] as IndexUnitView[]; }
    try {
      const u = await call('knowledge:units', { profileId });
      if (mounted.current) { setUnits(u); setUnitError(null); }
      return u;
    } catch (e) {
      if (mounted.current) setUnitError(errText(e));
      return [] as IndexUnitView[];
    }
  }, [profileId]);
  useEffect(() => { void refreshUnits(); }, [refreshUnits, embedding?.config.revision, assistant?.profile.revision, active]);

  // Progress: poll while anything is running.
  const anyRunning = (units ?? []).some(isRunning);
  useEffect(() => {
    if (!anyRunning) return;
    const t = window.setInterval(() => { void refreshUnits(); }, 600);
    return () => window.clearInterval(t);
  }, [anyRunning, refreshUnits]);

  async function act(fn: () => Promise<unknown>, notice?: string) {
    setUnitError(null); setUnitNotice(null);
    try { await fn(); if (notice) setUnitNotice(notice); } catch (e) { setUnitError(errText(e)); }
    await refreshUnits();
    void refreshAssistants().catch(() => undefined);
  }
  const indexUnit = (u: IndexUnitView, rebuild: boolean) => act(() => call('knowledge:index', { profileId, kind: u.ref.kind, targetId: u.ref.targetId, ...(u.ref.part ? { part: u.ref.part } : {}), rebuild }));
  const cancelUnit = (u: IndexUnitView) => act(() => call('knowledge:cancel', { kind: u.ref.kind, targetId: u.ref.targetId, ...(u.ref.part ? { part: u.ref.part } : {}) }));
  const removeUnit = (u: IndexUnitView) => act(() => call('knowledge:removeIndex', { kind: u.ref.kind, targetId: u.ref.targetId, ...(u.ref.part ? { part: u.ref.part } : {}) }), 'Index removed. The source itself was not changed.');

  // ---- retrieval -------------------------------------------------------------------------------------------------------------------------
  const [query, setQuery] = useState(() => getKnowledgeSession().query);
  const [result, setResult] = useState<RetrievalResult | null>(() => getKnowledgeSession().result);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [openNote, setOpenNote] = useState<Record<string, string>>({});
  useEffect(() => { setKnowledgeSession({ profileId, query, result }); }, [profileId, query, result]);

  async function search() {
    setSearching(true); setSearchError(null); setOpenNote({});
    try {
      const r = await call('knowledge:retrieve', { profileId, query });
      if (mounted.current) setResult(r);
    } catch (e) {
      if (mounted.current) { setSearchError(errText(e)); setResult(null); }
    } finally {
      if (mounted.current) setSearching(false);
    }
  }

  async function openPassage(p: RetrievedPassage) {
    setOpenNote((n) => ({ ...n, [p.citation.id]: '' }));
    try {
      const t = await call('knowledge:openCitation', { chunkId: p.citation.id });
      // Show what the live check found (it may have changed since the search).
      setResult((r) => (r ? { ...r, passages: r.passages.map((x) => (x.citation.id === t.citation.id ? { ...x, citation: { ...t.citation, n: x.citation.n } } : x)) } : r));
      if (t.open.to === 'none') { setOpenNote((n) => ({ ...n, [p.citation.id]: `Cannot open: ${t.open.to === 'none' ? t.open.why : ''}` })); return; }
      if (t.open.to === 'reader') {
        setJump({ itemId: t.open.itemId, locator: t.open.locator, label: 'Knowledge results', returnTo: RETURN_PATH });
        go(formatRoute({ name: 'reader', itemId: t.open.itemId }));
        return;
      }
      setJump({ recordId: t.open.recordId, blockId: t.open.blockId, quote: t.open.quote, label: 'Knowledge results', returnTo: RETURN_PATH });
      app.selectProject(t.open.projectId);
      await openInTab(t.open.projectId, t.open.tab, t.open.recordId, go);
    } catch (e) {
      const gone = e instanceof CommandError && e.safe.details.kind === 'chunk_gone';
      setOpenNote((n) => ({ ...n, [p.citation.id]: gone ? 'This passage is no longer in the index (the source was re-indexed). Search again.' : errText(e) }));
    }
  }

  const embeddingOn = saved?.connectionId != null;
  const needConfirm = useMemo(() => (units ?? []).find((u) => u.needsEmbeddingConfirmation !== null)?.needsEmbeddingConfirmation ?? null, [units]);
  const cap = embedding?.capability ?? null;

  return (
    <div className="knowledge" data-testid="knowledge-panel">
      <section aria-labelledby="emb-heading" className="knowledge-section" data-testid="embedding-section">
        <h2 id="emb-heading">Embedding model</h2>
        <p className="muted small">
          Used to index and search your approved sources. It is chosen separately from any chat model. Nothing is sent to it until you choose one here,
          and source text never leaves this computer unless you confirm that destination for the assistant below.
        </p>
        {!embedding ? <p role="status" className="muted">Loading…</p> : (
          <form onSubmit={(e) => { e.preventDefault(); if (embDirty && embValid) void saveEmbedding(); }} noValidate>
            <div className="field-grid">
              <Field id="emb-conn" label="Connection">
                <select id="emb-conn" value={connId} onChange={(e) => { setConnId(e.target.value); setEmbNotice(null); }}>
                  <option value="">None (nothing is sent)</option>
                  {connections.map((c) => <option key={c.connection.id} value={c.connection.id}>{c.connection.name} — {DESTINATION_LABELS[c.connection.destination]}</option>)}
                </select>
                {embedding.connectionMissing && <span className="warn small">The connection you chose was deleted, so embedding is off.</span>}
                {chosen && <DestinationBadge destination={chosen.destination} host={hostOf(chosen.endpoint)} long />}
              </Field>
              <Field id="emb-model" label="Embedding model" hint="The model name exactly as the server lists it, for example a model made for embeddings. A chat model usually cannot embed.">
                <input id="emb-model" type="text" list="emb-model-options" value={modelId} disabled={connId === ''} spellCheck={false} autoComplete="off" onChange={(e) => { setModelId(e.target.value); setEmbNotice(null); }} />
                <datalist id="emb-model-options">{(connections.find((c) => c.connection.id === connId)?.status.models ?? []).map((m) => <option key={m} value={m} />)}</datalist>
              </Field>
            </div>
            {embError && <p role="alert" className="error" data-grove-error>{embError}</p>}
            {embNotice && <p role="status" className="ok small" data-grove-notice>{embNotice}</p>}
            <div className="dialog-actions">
              <button type="submit" data-action="save-embedding" disabled={!embDirty || !embValid || embBusy !== null}>{embBusy === 'save' ? 'Saving…' : 'Save embedding settings'}</button>
              {embDirty && <button type="button" className="secondary" onClick={() => { setConnId(saved?.connectionId ?? ''); setModelId(saved?.modelId ?? ''); setEmbError(null); }}>Discard changes</button>}
              {cap?.state === 'testing'
                ? <button type="button" className="secondary" data-action="cancel-embedding-test" onClick={() => void cancelEmbeddingTest()}>Cancel test</button>
                : <button type="button" data-action="test-embedding-config" disabled={!embeddingOn || embDirty || embBusy !== null} title={!embeddingOn ? 'Choose a connection and model first.' : embDirty ? 'Save first.' : 'Sends two short fixed phrases (not your text) to this model.'} onClick={() => void testEmbedding()}>Test embedding</button>}
            </div>
            {embeddingOn && embedding.connection && (
              <div className="capability-box" data-testid="embedding-capability" data-cap-state={cap?.state}>
                <p><strong>Embeddings</strong> {cap && <CapabilityPill result={cap} />}</p>
                <p className="small">{cap?.state === 'verified' ? cap.detail : 'Not verified for this model. Listing the model on the server does not show that it can embed; press Test embedding.'}</p>
                <p className="small">Source text for indexing would go to <DestinationBadge destination={embedding.connection.destination} host={hostOf(embedding.connection.endpoint)} long /></p>
              </div>
            )}
            {!embeddingOn && <p className="small" data-testid="embedding-off">Embedding is off. Nothing is indexed or searched, and nothing is sent anywhere.</p>}
          </form>
        )}
      </section>

      <section aria-labelledby="src-heading" className="knowledge-section" data-testid="sources-section">
        <h2 id="src-heading">Indexed sources</h2>
        {assistants.length === 0 ? (
          <p data-empty="knowledge-assistants">No assistants yet. Create one in the Assistants tab and approve the sources it may use; only approved sources can be indexed.</p>
        ) : (
          <>
            <div className="field-grid">
              <Field id="kn-assistant" label="Assistant" hint="Indexing and searching follow this assistant's approvals and its connection.">
                <select id="kn-assistant" value={profileId} onChange={(e) => { setProfileId(e.target.value); setResult(null); setUnits(null); }}>
                  {assistants.map((a) => <option key={a.profile.id} value={a.profile.id}>{a.profile.name}</option>)}
                </select>
              </Field>
            </div>
            {unitError && <p role="alert" className="error" data-grove-error>{unitError}</p>}
            {unitNotice && <p role="status" className="ok small">{unitNotice}</p>}
            {needConfirm && embedding?.connection && (
              <div className="callout warn-box" role="alert" data-needs-embedding-confirmation>
                <p><strong>Waiting for your confirmation.</strong> This assistant&rsquo;s approved sources have not been confirmed for the embedding service at <DestinationBadge destination={embedding.connection.destination} host={hostOf(embedding.connection.endpoint)} />. {DESTINATION_EXPLANATIONS[embedding.connection.destination]} Nothing is sent until you confirm.</p>
                <button type="button" data-action="confirm-embedding-destination" onClick={() => setConfirm({ destination: needConfirm })}>Review and confirm</button>
              </div>
            )}
            {units === null ? <p role="status" className="muted">Loading…</p> : units.length === 0 ? (
              <p data-empty="knowledge-units">This assistant has no approved sources that can be used right now. Approve a project or an imported book in the Assistants tab. Imported books are never included unless you approve them.</p>
            ) : (
              <ul className="index-list" aria-label="Approved sources and their indexes">
                {units.map((u) => (
                  <li key={u.key} data-index-key={u.key} data-index-state={u.state}>
                    <div className="index-head">
                      <strong>{u.title}</strong> <span className="muted small">{u.partLabel}</span>{' '}
                      <span className="status-pill" data-index-pill={u.state}>{INDEX_STATE_LABELS[u.state]}</span>
                    </div>
                    {isRunning(u) && u.progress && (
                      <p className="small" role="status">
                        {INDEX_STATE_LABELS[u.state]}{u.progress.total > 0 ? ` · ${u.progress.done} of ${u.progress.total} passages` : ''}
                        {u.progress.total > 0 && <> <progress max={u.progress.total} value={u.progress.done} aria-label={`${u.title} progress`} /></>}
                      </p>
                    )}
                    {!isRunning(u) && u.hasIndex && <p className="muted small">{u.chunkCount} passages · {u.dimension} numbers each · {u.embeddingIdentity ? `model ${u.embeddingIdentity.split('|').pop()}` : ''}{u.indexedAt ? ` · ${new Date(u.indexedAt).toLocaleString()}` : ''}</p>}
                    {u.state === 'stale' && <p className="warn small" data-stale>The source changed after it was indexed. Changed passages are left out of searches until you reindex.</p>}
                    {u.state === 'incompatible' && <p className="warn small" data-incompatible>This index was made with another embedding model or address. Its vectors are never compared with the current model&rsquo;s; rebuild it to search it.</p>}
                    {u.state === 'missing' && <p className="warn small" data-missing>The source or its stored file is missing. Citations to it are marked missing.</p>}
                    {u.limitationMessage && <p className="warn small" data-limitation={u.limitation}>{u.limitationMessage}</p>}
                    {u.error && !u.limitationMessage && u.jobState !== 'ready' && <p className="error small" data-index-error>{u.error.message}</p>}
                    {u.blockedReason && !isRunning(u) && u.state !== 'missing' && <p className="muted small" data-blocked>{u.blockedReason}</p>}
                    <div className="grant-actions">
                      {isRunning(u) && <button type="button" className="secondary" data-action="cancel-index" onClick={() => void cancelUnit(u)}>Cancel</button>}
                      {!isRunning(u) && !u.hasIndex && u.state !== 'missing' && (
                        <button type="button" data-action="index" disabled={u.blockedReason !== null || u.limitation === 'no_text_layer'} onClick={() => void indexUnit(u, false)}>
                          {u.jobState === 'cancelled' || (u.state === 'failed' && (u.progress?.done ?? 0) > 0) ? 'Resume indexing' : 'Index'}
                        </button>
                      )}
                      {!isRunning(u) && u.hasIndex && u.state !== 'missing' && (
                        <button type="button" data-action="reindex" disabled={u.blockedReason !== null} className={u.state === 'ready' ? 'secondary' : undefined} onClick={() => void indexUnit(u, true)}>
                          {u.state === 'stale' ? 'Reindex (source changed)' : u.state === 'incompatible' ? 'Rebuild with the current model' : 'Rebuild'}
                        </button>
                      )}
                      {!isRunning(u) && (u.hasIndex || u.jobState !== null) && <button type="button" className="secondary" data-action="remove-index" onClick={() => void removeUnit(u)}>Remove index</button>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="muted small">At most one source is indexed at a time. Nothing is indexed when Prose & Plunder starts. Scanned or image-only PDFs have no text to read, and Prose & Plunder does not do OCR.</p>
          </>
        )}
      </section>

      <section aria-labelledby="ret-heading" className="knowledge-section" data-testid="retrieval-section">
        <h2 id="ret-heading">Check what the assistant can find</h2>
        <p className="muted small">Searches only this assistant&rsquo;s approved, indexed and unchanged sources. Only your question is sent, and only to the embedding service. No chat reply is generated here.</p>
        <form onSubmit={(e) => { e.preventDefault(); if (profileId && query.trim() !== '' && !searching) void search(); }}>
          <div className="field-grid">
            <Field id="kn-query" label="Question">
              <input id="kn-query" type="text" value={query} maxLength={2000} autoComplete="off" disabled={!assistant} onChange={(e) => setQuery(e.target.value)} />
            </Field>
          </div>
          <div className="dialog-actions">
            <button type="submit" data-action="search-sources" disabled={!assistant || query.trim() === '' || searching || !embeddingOn}>{searching ? 'Searching…' : 'Search sources'}</button>
            {!embeddingOn && <span className="muted small">Choose an embedding model first.</span>}
          </div>
        </form>
        {searchError && <p role="alert" className="error" data-search-error>{searchError}</p>}
        {result && (
          <div className="results" data-testid="retrieval-results" role="region" aria-label="Search results">
            <p role="status" data-retrieval-summary>{result.summary}</p>
            {result.passages.length > 0 && (
              <ol className="citation-list">
                {result.passages.map((p) => (
                  <li key={p.citation.id} data-citation={p.citation.id} data-resolution={p.citation.resolution}>
                    <p><strong>[{p.citation.n}] {p.citation.sourceTitle}</strong> <span className="muted small">{p.citation.locationLabel}</span> <ResolutionBadge c={p.citation} /></p>
                    <blockquote className="excerpt">{p.citation.excerpt}</blockquote>
                    {p.citation.reason && <p className="warn small">{p.citation.reason}</p>}
                    <p className="muted small">Match {Math.round(p.score * 100)}% · revision {p.citation.sourceRevision} · content hash {p.citation.contentHash.slice(0, 12)}…</p>
                    <button type="button" data-action="open-passage" onClick={() => void openPassage(p)}>Open this passage</button>
                    {openNote[p.citation.id] && <p role="alert" className="warn small" data-open-note>{openNote[p.citation.id]}</p>}
                  </li>
                ))}
              </ol>
            )}
            {result.skipped.length > 0 && (
              <details open={result.passages.length === 0}>
                <summary>{result.skipped.length} approved source{result.skipped.length === 1 ? '' : 's'} not searched</summary>
                <ul>
                  {result.skipped.map((s, i) => (
                    <li key={i}>
                      {s.title}: {s.kind === 'not_indexed' ? 'not indexed yet' : s.kind === 'incompatible' ? 'indexed with another embedding model: rebuild needed' : s.kind === 'stale_excluded' ? `${s.chunks} changed passage${s.chunks === 1 ? '' : 's'} left out (source changed since indexing)` : s.kind === 'needs_confirmation' ? 'waiting for your confirmation to send to the embedding service' : 'not currently allowed'}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </section>

      {confirm && embedding?.connection && assistant && (
        <ModalDialog title="Send approved sources to the embedding service?" titleId="confirm-embedding-title" onClose={() => setConfirm(null)}>
          <p>To index, text from <strong>{assistant.profile.name}</strong>&rsquo;s approved sources is sent to <strong>{embedding.connection.name}</strong>.</p>
          <p><DestinationBadge destination={confirm.destination} host={hostOf(embedding.connection.endpoint)} /> {DESTINATION_EXPLANATIONS[confirm.destination]}</p>
          <ul>{assistant.profile.grants.filter((g) => g.allowed && g.targetTitle !== null).map((g) => <li key={g.id}>{g.targetTitle}</li>)}</ul>
          <p className="muted small">Only passages of the sources you index are sent, in small batches, never the whole library at once. You can revoke an approval at any time.</p>
          <div className="dialog-actions">
            <button type="button" data-action="confirm-embedding-yes" onClick={() => { const d = confirm.destination; setConfirm(null); void act(() => call('embedding:confirmDestination', { profileId, destination: d }), 'Confirmed. You can index now.'); }}>Confirm sending to {DESTINATION_LABELS[confirm.destination].toLowerCase()}</button>
            <button type="button" className="secondary" data-action="confirm-embedding-no" onClick={() => setConfirm(null)}>Not now</button>
          </div>
        </ModalDialog>
      )}
    </div>
  );
}
