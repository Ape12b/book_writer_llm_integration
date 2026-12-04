import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_ASSISTANT_ID, DEFAULT_RELEVANCE, formatRoute, type AssistantView, type ChatMessageView, type ChatThreadSummary, type RelevancePolicy } from '@nocturne/domain';
import { call } from '../app/api';
import { useDirtyForm } from '../app/navGuard';
import { errText } from './shared';
import { openBanshee } from '../assistant/bansheeStore';
import { SafeText } from '../assistant/SafeText';

const same = (a: RelevancePolicy, b: RelevancePolicy): boolean => a.minTopScore === b.minTopScore && a.band === b.band;

/**
 * Chat in the Grove: where stored conversations are managed, and where the relevance rule is set. The conversations themselves happen in
 * the reader and Captain’s Quarters (the Assistant button), next to the text they are about.
 */
export function ChatPanel({ assistants, active, go }: { assistants: AssistantView[]; active: boolean; go(path: string): void }) {
  const [threads, setThreads] = useState<ChatThreadSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null); // thread id, or 'all:<profile id>'
  const [policy, setPolicy] = useState<RelevancePolicy>(DEFAULT_RELEVANCE);
  const [saved, setSaved] = useState<RelevancePolicy>(DEFAULT_RELEVANCE);
  const [clearProfile, setClearProfile] = useState('');
  const [busy, setBusy] = useState(false);
  const savedRef = useRef<RelevancePolicy>(DEFAULT_RELEVANCE);

  const load = useCallback(async () => {
    try {
      const [t, s] = await Promise.all([call('chat:threads', {}), call('settings:getAll')]);
      setThreads(t);
      const next = s['ai.relevance'];
      setPolicy((cur) => (same(cur, savedRef.current) ? next : cur)); // unsaved edits are never overwritten
      savedRef.current = next;
      setSaved(next);
      setError(null);
    } catch (e) { setError(errText(e)); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (active) void load(); }, [active, load]);

  const dirty = !same(policy, saved);
  const valid = Number.isFinite(policy.minTopScore) && policy.minTopScore >= 0 && policy.minTopScore <= 1 && Number.isFinite(policy.band) && policy.band >= 0 && policy.band <= 1;
  async function savePolicy(): Promise<string | null> {
    if (!valid) return 'Both numbers must be between 0 and 1.';
    try {
      const s = await call('settings:set', { key: 'ai.relevance', value: policy });
      savedRef.current = s['ai.relevance']; setSaved(s['ai.relevance']); setPolicy(s['ai.relevance']); setNotice('Saved. It applies to the next question.');
      return null;
    } catch (e) { return errText(e); }
  }
  useDirtyForm('grove-relevance', 'Source relevance settings', dirty, savePolicy, () => setPolicy(saved));

  async function act(fn: () => Promise<string>): Promise<void> {
    if (busy) return;
    setBusy(true);
    try { setNotice(await fn()); setError(null); } catch (e) { setError(errText(e)); } finally { setBusy(false); setConfirm(null); await load(); }
  }

  return (
    <section className="chat-panel" data-testid="chat-panel" aria-label="Chat settings and history">
      <p className="muted">
        Open <strong>Banshee</strong> anywhere for a general conversation, or beside a book or manuscript for contextual help. Conversations are saved on this computer.
        Recent turns can be sent with your next question; you can turn history off in the conversation settings. Source permissions still apply.
      </p>
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="muted" data-grove-notice>{notice}</p>}

      <h2 id="chat-history-h">Saved conversations</h2>
      {threads === null ? <p className="muted">Loading…</p> : threads.length === 0 ? <p className="muted" data-testid="no-threads">No conversations are stored.</p> : (
        <ul className="thread-list" aria-labelledby="chat-history-h">
          {threads.map((t) => (
            <li key={t.id} data-thread={t.id}>
              <span><strong>{t.profileName ?? 'Deleted assistant'}</strong> · {t.title || (t.placeKind === 'book' ? 'a book' : t.placeKind === 'project' ? 'a project' : 'General chat')} <span className="muted small">({t.placeKind === 'workspace' ? 'general chat' : t.placeKind}, {t.messageCount} messages, {new Date(t.updatedAt).toLocaleString()})</span></span>
              {t.profileId !== DEFAULT_ASSISTANT_ID ? <SavedConversation thread={t} /> : <button type="button" className="secondary" onClick={() => {
                if (t.placeKind === 'workspace') openBanshee({ place: { kind: 'workspace' }, placeTitle: 'General chat', mode: 'discuss' });
                else go(t.placeKind === 'book' ? formatRoute({ name: 'reader', itemId: t.placeId }) : formatRoute({ name: 'writing', projectId: t.placeId, tab: 'manuscript' }));
              }}>Open</button>}
              {confirm === t.id ? (
                <>
                  <button type="button" data-action="thread-delete-confirm" disabled={busy} onClick={() => void act(async () => { await call('chat:deleteThread', { threadId: t.id }); return 'Conversation deleted.'; })}>Delete for good</button>
                  <button type="button" className="secondary" onClick={() => setConfirm(null)}>Keep</button>
                </>
              ) : <button type="button" className="secondary" data-action="thread-delete" onClick={() => setConfirm(t.id)}>Delete…</button>}
            </li>
          ))}
        </ul>
      )}
      <div className="field-grid">
        <label htmlFor="chat-clear-profile">Delete every conversation of</label>
        <div className="field-control">
          <select id="chat-clear-profile" value={clearProfile} onChange={(e) => { setClearProfile(e.target.value); setConfirm(null); }}>
            <option value="">All assistants</option>
            {assistants.map((a) => <option key={a.profile.id} value={a.profile.id}>{a.profile.name}</option>)}
          </select>
          {confirm === `all:${clearProfile}` ? (
            <>
              <button type="button" data-action="clear-all-confirm" disabled={busy} onClick={() => void act(async () => { const r = await call('chat:clearAll', clearProfile ? { profileId: clearProfile } : {}); return `${r.deleted} conversation${r.deleted === 1 ? '' : 's'} deleted.`; })}>Delete them for good</button>
              <button type="button" className="secondary" onClick={() => setConfirm(null)}>Keep</button>
            </>
          ) : <button type="button" className="secondary" data-action="clear-all" disabled={!threads || threads.length === 0} onClick={() => setConfirm(`all:${clearProfile}`)}>Delete…</button>}
        </div>
      </div>
      <p className="muted small">Each answer also stores what was sent with it (the passages and your selected text). Withdrawing an approval removes the stored text of that source from those records.</p>

      <details className="pp-disclosure chat-advanced">
      <summary>Advanced source matching</summary>
      <h2 id="relevance-h">What counts as supporting sources</h2>
      <p className="muted small">
        When you ask with sources, the search returns the closest passages. If even the best one scores below the first number, the assistant says &ldquo;no supporting sources found&rdquo; and sends nothing to the chat model.
        Other passages must score within the second number of the best one. Scores are the cosine similarity of the embedding vectors.
      </p>
      <p className="warn-box small" role="note" data-testid="relevance-caveat">
        <strong>PROVISIONAL: the default of 0.58 comes from one small test and is not a validated setting.</strong> One embedding model (nomic-embed-text v1.5), 11 invented passages, 12 questions: the answerable questions scored 0.62 to 0.77 at best, the one unanswerable question 0.53. The default sits between them.
        A later check on three other invented documents (26 questions, same model) kept every answerable question above it, but it only screened out questions on unrelated topics: questions about the same subject that the documents do not answer still scored 0.59 to 0.88 and were passed to the model.
        So this number keeps clearly off-topic questions away from the model; it does not decide whether a passage answers the question.
        Another embedding model, another language or a large library will score differently, so check a few questions you know the answer to and adjust. A threshold that is too high hides real support; one that is too low shows weak matches.
      </p>
      <form className="field-grid" onSubmit={(e) => { e.preventDefault(); void savePolicy().then((p) => { if (p) setError(p); }); }}>
        <label htmlFor="rel-min">Best passage must score at least</label>
        <div className="field-control"><input id="rel-min" type="number" step="0.01" min={0} max={1} value={Number.isFinite(policy.minTopScore) ? policy.minTopScore : ''} onChange={(e) => { setNotice(null); setPolicy({ ...policy, minTopScore: e.target.valueAsNumber }); }} /></div>
        <label htmlFor="rel-band">Other passages within</label>
        <div className="field-control"><input id="rel-band" type="number" step="0.01" min={0} max={1} value={Number.isFinite(policy.band) ? policy.band : ''} onChange={(e) => { setNotice(null); setPolicy({ ...policy, band: e.target.valueAsNumber }); }} /></div>
        <span />
        <div className="dialog-actions">
          <button type="submit" data-action="save-relevance" disabled={!dirty || !valid}>Save</button>
          <button type="button" className="secondary" data-action="reset-relevance" disabled={same(policy, DEFAULT_RELEVANCE)} onClick={() => setPolicy(DEFAULT_RELEVANCE)}>Use the defaults</button>
          {dirty && <span className="muted small">Unsaved changes</span>}
        </div>
      </form>
      </details>
    </section>
  );
}

/** Preserve access to earlier per-preset conversations without sending or migrating them. */
function SavedConversation({ thread }: { thread: ChatThreadSummary }) {
  const [messages, setMessages] = useState<ChatMessageView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loading = useRef(false);
  async function read(open: boolean) {
    if (!open || messages !== null || loading.current) return;
    loading.current = true; setError(null);
    try {
      const place = thread.placeKind === 'workspace' ? { kind: 'workspace' as const } : thread.placeKind === 'book' ? { kind: 'book' as const, itemId: thread.placeId } : { kind: 'project' as const, projectId: thread.placeId };
      setMessages((await call('chat:thread', { profileId: thread.profileId, place })).messages);
    } catch (e) { setError(errText(e)); }
    finally { loading.current = false; }
  }
  return <details className="saved-conversation" onToggle={event => void read(event.currentTarget.open)}>
    <summary>Read saved conversation</summary>
    <p className="muted small">Earlier conversation · read only. Opening it sends nothing to a model.</p>
    {error ? <p className="error" role="alert">{error}</p> : messages === null ? <p>Loading…</p> : messages.map(message => <article key={message.id} className={`msg msg-${message.role}`}>
      <strong>{message.role === 'user' ? 'You' : thread.profileName ?? 'Assistant'}</strong>
      <SafeText text={message.text} citations={new Set<number>()} />
      {message.note && <p className="muted small">{message.note}</p>}
    </article>)}
  </details>;
}
