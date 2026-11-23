import { useState } from 'react';
import { FORMAT_LABELS, type Collection, type ImportFormat, type LibraryEntry, type ProjectStatus } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';

export const STATUS_LABELS: Record<ProjectStatus, string> = { draft: 'Draft', inProgress: 'In progress', completed: 'Completed', archived: 'Archived' };

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
const date = (iso: string | null): string => (iso ? new Date(iso).toLocaleString() : 'not recorded');
export const formatLabel = (e: LibraryEntry): string => (e.kind === 'authored' ? 'Your writing' : FORMAT_LABELS[e.format as ImportFormat] ?? e.format.toUpperCase());

export interface LibraryDetailsProps {
  entry: LibraryEntry;
  collections: Collection[];
  go(path: string): void;
  onChanged(): void;
  onRemove(): void;
  onError(message: string): void;
}

/** Facts and actions for the selected item. Authored entries show project facts; imported ones show the preserved original. */
export function LibraryDetails({ entry, collections, go, onChanged, onRemove, onError }: LibraryDetailsProps) {
  const app = useApp();
  const imported = entry.kind === 'imported';
  const [title, setTitle] = useState(entry.title);
  const [author, setAuthor] = useState(entry.author);
  const [tags, setTags] = useState(entry.tags.join(', '));
  const [busy, setBusy] = useState(false);

  const guard = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); onChanged(); } catch (e) { onError(e instanceof Error ? e.message : 'That did not work'); onChanged(); } finally { setBusy(false); }
  };

  const save = () => guard(() => call('library:update', {
    itemId: entry.id, expectedRevision: entry.revision,
    patch: { ...(imported ? { title, author } : {}), tags: tags.split(',').map((t) => t.trim()).filter(Boolean) }
  }));

  const src = entry.source;
  return (
    <aside className="library-details" aria-label={`Details: ${entry.title}`} data-item-id={entry.id}>
      <h2 className="details-title">{entry.title}</h2>
      <p className="muted">{formatLabel(entry)}{entry.author ? ` · ${entry.author}` : ''}</p>
      <div className="details-actions">
        <button type="button" data-action="details-read" onClick={() => go(`/library/read/${entry.id}`)}>{imported ? 'Open' : 'Read'}</button>
        {!imported && entry.projectId && (
          <button type="button" data-action="details-edit" disabled={entry.projectStatus === 'archived'}
            onClick={() => { app.selectProject(entry.projectId!); go(`/writing/${entry.projectId}/manuscript`); }}>Edit in Writing Hall</button>
        )}
        <button type="button" className="secondary" data-action="remove" onClick={onRemove}>Remove…</button>
      </div>

      {!imported && entry.projectId && entry.projectRevision !== null && entry.projectStatus && (
        <div className="field">
          <label htmlFor="library-status">Status</label>
          <select id="library-status" value={entry.projectStatus} disabled={busy}
            onChange={(e) => void guard(() => app.updateProject(entry.projectId!, entry.projectRevision!, { status: e.target.value as ProjectStatus }))}>
            {(['draft', 'inProgress', 'completed'] as const).map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
            {entry.projectStatus === 'archived' && <option value="archived">{STATUS_LABELS.archived}</option>}
          </select>
          <p className="muted">Marking a work completed does not lock it. You can keep editing.</p>
        </div>
      )}

      <form className="details-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {imported && (
          <>
            <div className="field"><label htmlFor="library-title">Title</label><input id="library-title" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} /></div>
            <div className="field"><label htmlFor="library-author">Author</label><input id="library-author" value={author} maxLength={300} onChange={(e) => setAuthor(e.target.value)} /></div>
          </>
        )}
        <div className="field">
          <label htmlFor="library-tags">Tags (comma separated)</label>
          <input id="library-tags" value={tags} onChange={(e) => setTags(e.target.value)} />
        </div>
        <button type="submit" data-action="save-details" disabled={busy || (imported && !title.trim())}>Save details</button>
      </form>

      <fieldset className="field collection-membership">
        <legend>Collections</legend>
        {collections.length === 0 && <p className="muted">No collections yet. Create one from the left panel.</p>}
        {collections.map((c) => (
          <label key={c.id}>
            <input type="checkbox" checked={entry.collectionIds.includes(c.id)} disabled={busy}
              onChange={(e) => void guard(() => (e.target.checked
                ? call('collection:addItem', { collectionId: c.id, itemId: entry.id })
                : call('collection:removeItem', { collectionId: c.id, itemId: entry.id })))} />
            <span>{c.name}</span>
          </label>
        ))}
        <p className="muted">Taking an item out of a collection never deletes it.</p>
      </fieldset>

      <dl className="facts">
        {!imported && (<><dt>Words</dt><dd>{entry.wordCount.toLocaleString()}</dd></>)}
        {src && (
          <>
            <dt>Original file</dt><dd data-fact="original-name">{src.originalName}</dd>
            <dt>Size</dt><dd>{formatSize(src.byteSize)}</dd>
            <dt>Imported</dt><dd>{date(src.importedAt)}</dd>
            <dt>File modified</dt><dd>{date(src.originalModifiedAt)}</dd>
            <dt>Content hash</dt><dd title={src.contentHash}>{src.contentHash.slice(0, 16)}…</dd>
            {src.metadata.language && (<><dt>Language</dt><dd>{src.metadata.language}</dd></>)}
            {src.metadata.publisher && (<><dt>Publisher</dt><dd>{src.metadata.publisher}</dd></>)}
          </>
        )}
        <dt>Last opened</dt><dd>{entry.lastOpenedAt ? date(entry.lastOpenedAt) : 'never'}</dd>
      </dl>
      {src && src.metadata.notices.length > 0 && (
        <ul className="notices" aria-label="Notices">{src.metadata.notices.map((n) => <li key={n}>{n}</li>)}</ul>
      )}
    </aside>
  );
}
