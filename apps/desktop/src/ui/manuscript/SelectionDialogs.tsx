// Confirm dialogs of the selection actions (NF-09, refinement task 12). Nothing is created or changed until the author confirms; every field
// is editable first. The dialogs call the confirmed commands `lore:createFromSelection` and `lore:appendFromSelection`; one request id per
// opened dialog makes a double click or a repeated Enter harmless (and the buttons are disabled while the request runs).
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  LORE_TYPES, LORE_TYPE_LABELS, MAX_BODY, appendToLoreBody, isLoreType, parseListField,
  type LoreEntry, type LoreType, type SelectionLoreResult, type SelectionSource
} from '@nocturne/domain';
import { call } from '../app/api';
import { drafts } from '../lore/registry';
import { findLoreToAppend, mentionableQuote, titleFromQuote } from './selectionLogic';

const message = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

/** What the editor knew when the author started the action. */
export interface SelectionAction {
  source: SelectionSource;
  documentTitle: string;
  /** True when the selection holds nothing but text, so it could also become one mention. */
  plainText: boolean;
}

function useModal(onCancel: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return { ref, props: { className: 'dialog selection-dialog', onCancel: (e: { preventDefault(): void }) => { e.preventDefault(); onCancel(); } } };
}

export function CreateLoreDialog({ projectId, action, onClose, onDone }: {
  projectId: string;
  action: SelectionAction;
  onClose(): void;
  onDone(r: SelectionLoreResult, opts: { asMention: boolean }): void;
}) {
  const quote = action.source.quote;
  const [title, setTitle] = useState(() => titleFromQuote(quote));
  const [type, setType] = useState<LoreType>('character');
  const [customType, setCustomType] = useState('');
  const [aliases, setAliases] = useState('');
  const [body, setBody] = useState(quote);
  const [asMention, setAsMention] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  // One id per opened dialog: submitting twice (double click, Enter then click) can only create one entry.
  const requestId = useRef(crypto.randomUUID());
  const mention = mentionableQuote(quote, action.plainText);
  const cancel = () => { if (!inFlight.current) onClose(); };
  const modal = useModal(cancel);

  const valid = title.trim() !== '' && isLoreType(type) && (type !== 'custom' || customType.trim() !== '');
  async function submit(): Promise<void> {
    if (inFlight.current || !valid) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const r = await call('lore:createFromSelection', {
        requestId: requestId.current, projectId, source: action.source,
        draft: { type, ...(type === 'custom' ? { customType: customType.trim() } : {}), title: title.trim(), aliases: parseListField(aliases), body }
      });
      onDone(r, { asMention: asMention && mention.ok });
    } catch (e) {
      setError(message(e));
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <dialog ref={modal.ref} {...modal.props} aria-labelledby="sel-create-title" data-testid="create-lore-dialog">
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h2 id="sel-create-title">Create lore from selection</h2>
        <p className="muted">From “{action.documentTitle}”. Nothing is created until you choose Create entry. You can change everything below first.</p>
        <label htmlFor="sel-create-name">Title</label>
        <input id="sel-create-name" type="text" autoFocus maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} aria-invalid={title.trim() === ''} />
        <label htmlFor="sel-create-type">Type</label>
        <select id="sel-create-type" value={type} onChange={(e) => setType(e.target.value as LoreType)}>
          {LORE_TYPES.map((t) => <option key={t} value={t}>{LORE_TYPE_LABELS[t]}</option>)}
        </select>
        {type === 'custom' && (
          <>
            <label htmlFor="sel-create-custom">Custom type name</label>
            <input id="sel-create-custom" type="text" maxLength={60} value={customType} onChange={(e) => setCustomType(e.target.value)} aria-invalid={customType.trim() === ''} />
          </>
        )}
        <label htmlFor="sel-create-aliases">Aliases (comma separated, optional)</label>
        <input id="sel-create-aliases" type="text" value={aliases} onChange={(e) => setAliases(e.target.value)} />
        <label htmlFor="sel-create-body">Description (starts with the selected text)</label>
        <textarea id="sel-create-body" rows={6} maxLength={MAX_BODY} value={body} onChange={(e) => setBody(e.target.value)} />
        <p className="muted small">The entry keeps a link to this quote (document, paragraph and position), so you can open it from the entry later.</p>
        <label className="check-row" htmlFor="sel-create-mention">
          <input id="sel-create-mention" type="checkbox" checked={asMention && mention.ok} disabled={!mention.ok} onChange={(e) => setAsMention(e.target.checked)} />{' '}
          Also turn the selected text into a mention of this entry
        </label>
        <p className="muted small">{mention.ok ? 'The words stay exactly as you wrote them. Undo in the editor takes the mention back.' : mention.why}</p>
        {error && <p role="alert" className="error" data-testid="selection-error">{error}</p>}
        <div className="dialog-actions">
          <button type="submit" disabled={busy || !valid} data-action="confirm-create">{busy ? 'Creating…' : 'Create entry'}</button>
          <button type="button" className="secondary" disabled={busy} onClick={cancel}>Cancel</button>
        </div>
      </form>
    </dialog>
  );
}

export function AppendLoreDialog({ projectId, action, onClose, onDone }: {
  projectId: string;
  action: SelectionAction;
  onClose(): void;
  onDone(r: SelectionLoreResult): void;
}) {
  const quote = action.source.quote;
  const [entries, setEntries] = useState<LoreEntry[] | null>(null);
  const [query, setQuery] = useState('');
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [text, setText] = useState(quote);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const requestId = useRef(crypto.randomUUID());
  const cancel = () => { if (!inFlight.current) onClose(); };
  const modal = useModal(cancel);

  // Lore edits that are still waiting to be saved are saved first, so the revision shown here is the real one.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        await drafts.flushAll();
        const list = await call('lore:list', { projectId });
        if (alive) setEntries(list);
      } catch (e) { if (alive) setError(message(e)); }
    })();
    return () => { alive = false; };
  }, [projectId]);

  const shown = useMemo(() => findLoreToAppend(entries ?? [], query), [entries, query]);
  const picked = entries?.find((e) => e.id === pickedId) ?? null;
  const blocked = picked ? drafts.unresolved().includes(`lore:${picked.id}`) : false;
  const nextBody = picked ? appendToLoreBody(picked.body, text) : null;
  const tooLong = nextBody !== null && nextBody.length > MAX_BODY;
  const ready = picked !== null && nextBody !== null && !tooLong && !blocked;

  async function submit(): Promise<void> {
    if (inFlight.current || !ready || !picked) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      onDone(await call('lore:appendFromSelection', { requestId: requestId.current, loreId: picked.id, expectedRevision: picked.revision, text, source: action.source }));
    } catch (e) {
      setError(message(e));
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <dialog ref={modal.ref} {...modal.props} aria-labelledby="sel-append-title" data-testid="append-lore-dialog">
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h2 id="sel-append-title">Append selection to lore</h2>
        <p className="muted">From “{action.documentTitle}”. Nothing changes until you choose Append.</p>
        <label htmlFor="sel-append-search">Find a lore entry</label>
        <input id="sel-append-search" type="search" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} aria-describedby="sel-append-count" />
        <p id="sel-append-count" className="muted small" role="status">{entries === null ? 'Loading lore entries…' : `${shown.length} ${shown.length === 1 ? 'entry' : 'entries'}${query.trim() ? ' match' : ''}`}</p>
        <fieldset className="sel-pick">
          <legend>Entry to extend</legend>
          {entries !== null && shown.length === 0 && <p className="muted">{entries.length === 0 ? 'This project has no lore entries yet. Use “Create lore from selection” instead.' : 'No entry matches.'}</p>}
          {shown.map((e) => (
            <label key={e.id} className="sel-pick-row">
              <input type="radio" name="sel-append-entry" value={e.id} checked={e.id === pickedId} onChange={() => setPickedId(e.id)} />{' '}
              <strong>{e.title}</strong> <span className="muted">{e.type === 'custom' ? e.customType || 'Custom' : LORE_TYPE_LABELS[e.type]}{e.aliases.length ? `, also ${e.aliases.join(', ')}` : ''}</span>
            </label>
          ))}
        </fieldset>
        <label htmlFor="sel-append-text">Text to append (starts with the selected text)</label>
        <textarea id="sel-append-text" rows={4} maxLength={MAX_BODY} value={text} onChange={(e) => setText(e.target.value)} />
        <label htmlFor="sel-append-preview">Preview: the description after appending</label>
        <textarea id="sel-append-preview" rows={7} readOnly value={picked ? (nextBody ?? picked.body) : 'Choose an entry to see the result.'} data-testid="append-preview" />
        {blocked && <p role="alert" className="error">This entry has edits in the Lore tab that are not saved yet. Resolve them there first.</p>}
        {tooLong && <p role="alert" className="error">The entry would become too long.</p>}
        {error && <p role="alert" className="error" data-testid="selection-error">{error}</p>}
        <div className="dialog-actions">
          <button type="submit" disabled={busy || !ready} data-action="confirm-append">{busy ? 'Appending…' : 'Append to entry'}</button>
          <button type="button" className="secondary" disabled={busy} onClick={cancel}>Cancel</button>
        </div>
      </form>
    </dialog>
  );
}
