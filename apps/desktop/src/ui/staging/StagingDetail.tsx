import { useMemo } from 'react';
import {
  LORE_TYPES, LORE_TYPE_LABELS, allowedParents, allowedTargets, descendantIds, reattachTarget, scenesOfChapter,
  type LoreType, type StagingIssue, type StagingItem, type StagingTarget
} from '@nocturne/domain';
import { CONFIDENCE_HINT, CONFIDENCE_LABEL, SELECTABLE_TARGETS, bytes, describeDuplicate, targetLabel } from './stagingText';

export interface StagingDetailProps {
  item: StagingItem;
  items: StagingItem[];
  issues: readonly StagingIssue[];
  onRename(title: string): void;
  onTarget(target: Exclude<StagingTarget, 'excluded'>): void;
  onLoreType(type: LoreType | null): void;
  onMove(parentId: string | null): void;
  onExcludeToggle(): void;
  onDuplicate(r: 'skip' | 'keep'): void;
  onScenes(r: 'skip' | 'reattach'): void;
}

/** Everything about one item and the controls to correct it. All controls are ordinary labelled form fields (no drag needed). */
export function StagingDetail({ item, items, issues, onRename, onTarget, onLoreType, onMove, onExcludeToggle, onDuplicate, onScenes }: StagingDetailProps) {
  const excluded = item.target === 'excluded';
  const forced = !!item.exclusion;
  const hasSections = items.some((i) => i.parentId === item.id && i.kind === 'section');
  const targets = useMemo(() => allowedTargets(item, items).filter((t): t is Exclude<StagingTarget, 'excluded'> => t !== 'excluded'), [item, items]);
  const parents = useMemo(() => (excluded || item.target === 'lore' || item.target === 'note' ? [] : allowedParents(items, item)), [items, item, excluded]);
  const mine = issues.filter((i) => i.itemId === item.id && i.severity === 'error');
  const insideCount = descendantIds(items, item.id).size;
  const scenes = item.target === 'chapter' ? scenesOfChapter(items, item) : [];
  const reattach = item.target === 'chapter' ? reattachTarget(item) : null;
  const canChooseTarget = !forced && !excluded && targets.length > 1;
  const canMove = parents.length > 0 || item.parentId !== null;
  const parentById = new Map(items.map((i) => [i.id, i]));

  return (
    <section className="staging-detail" aria-label={`Details of ${item.title}`} data-testid="staging-detail" data-item-id={item.id}>
      <h3>{item.title || '(no title)'}</h3>
      <p className="muted">
        {item.kind === 'folder' ? 'Folder' : item.kind === 'section' ? `Section ${item.sectionIndex! + 1} of a Word file` : item.format === 'docx' ? 'Word file' : item.format === 'markdown' ? 'Markdown file' : 'Text file'}
        {' · '}<span data-testid="staging-path">{item.relativePath}</span>
        {item.kind !== 'folder' && <> · {item.wordCount.toLocaleString('en-US')} words · {bytes(item.byteSize)}</>}
      </p>

      {mine.length > 0 && (
        <ul className="staging-problems" role="alert" data-testid="staging-item-problems">
          {mine.map((p, n) => <li key={n} className="error">{p.message}</li>)}
        </ul>
      )}

      <div className="staging-why" data-testid="staging-why">
        <p><strong>Why this proposal.</strong> {item.reason.text}</p>
        <p className="muted">Rule <code>{item.reason.rule}</code>. Confidence: <strong>{CONFIDENCE_LABEL[item.confidence]}</strong>. {CONFIDENCE_HINT[item.confidence]}</p>
      </div>

      {forced && <p className="error" data-testid="staging-forced">This item cannot be imported: {item.exclusion!.message}</p>}

      {!forced && (
        <form className="staging-form" onSubmit={(e) => e.preventDefault()}>
          <label>
            <span>Title</span>
            <input id="staging-title" type="text" value={item.title} disabled={excluded || item.target === 'group'} aria-describedby="staging-title-hint"
              onChange={(e) => onRename(e.target.value)} />
          </label>
          <span id="staging-title-hint" className="muted">{item.target === 'group' ? 'A folder that only organises has no title in your project.' : 'The name the chapter, scene, entry or note gets.'}</span>

          {canChooseTarget && (
            <label>
              <span>Import as</span>
              <select id="staging-target" value={item.target} onChange={(e) => onTarget(e.target.value as Exclude<StagingTarget, 'excluded'>)}>
                {targets.map((t) => <option key={t} value={t}>{SELECTABLE_TARGETS[t]}</option>)}
              </select>
            </label>
          )}

          {item.target === 'lore' && !excluded && (
            <label>
              <span>Lore type</span>
              <select id="staging-loretype" value={item.loreType ?? ''} onChange={(e) => onLoreType(e.target.value === '' ? null : (e.target.value as LoreType))}>
                {item.loreType === null && <option value="">Choose a type…</option>}
                {LORE_TYPES.map((t) => <option key={t} value={t}>{LORE_TYPE_LABELS[t]}</option>)}
              </select>
            </label>
          )}

          {canMove && !excluded && (item.target === 'chapter' || item.target === 'scene' || item.target === 'group') && (
            <label>
              <span>Inside</span>
              <select id="staging-parent" value={item.parentId ?? ''} onChange={(e) => onMove(e.target.value === '' ? null : e.target.value)}>
                <option value="">Top level</option>
                {item.parentId !== null && !parents.some((p) => p.item.id === item.parentId) && parentById.get(item.parentId) && (
                  <option value={item.parentId}>{parentById.get(item.parentId)!.title} (current)</option>
                )}
                {parents.map(({ item: p, level }) => (
                  <option key={p.id} value={p.id}>{`${'– '.repeat(level - 1)}${p.title} (${targetLabel(p)})`}</option>
                ))}
              </select>
            </label>
          )}
        </form>
      )}

      {!forced && (
        <p>
          <button type="button" className={excluded ? '' : 'secondary'} data-action="staging-exclude-toggle" onClick={onExcludeToggle}>
            {excluded ? 'Import this again' : insideCount > 0 ? `Do not import this or the ${insideCount} item${insideCount === 1 ? '' : 's'} inside it` : 'Do not import this'}
          </button>
        </p>
      )}

      {item.duplicateOf.length > 0 && !excluded && item.target !== 'group' && (
        <fieldset className="staging-duplicates" data-testid="staging-duplicates">
          <legend>This may already exist</legend>
          <ul>{item.duplicateOf.map((d, n) => <li key={n}>{describeDuplicate(d)}</li>)}</ul>
          <label><input type="radio" name="staging-dup" checked={item.duplicateResolution === 'skip'} onChange={() => onDuplicate('skip')} /> Skip it (do not import this item)</label>
          <label><input type="radio" name="staging-dup" checked={item.duplicateResolution === 'keep'} onChange={() => onDuplicate('keep')} /> Keep both (import it anyway)</label>
          {item.duplicateResolution === null && <p className="muted">Nothing is chosen for you. Apply stays off until you decide.</p>}
        </fieldset>
      )}

      {item.target === 'chapter' && item.duplicateResolution === 'skip' && scenes.length > 0 && (
        <fieldset className="staging-scenes" data-testid="staging-scenes">
          <legend>{`This chapter is skipped, but it holds ${scenes.length} scene${scenes.length === 1 ? '' : 's'}`}</legend>
          <label><input type="radio" name="staging-scenes" checked={item.sceneResolution === 'skip'} onChange={() => onScenes('skip')} /> Skip the scenes too</label>
          <label>
            <input type="radio" name="staging-scenes" disabled={!reattach} checked={item.sceneResolution === 'reattach'} onChange={() => onScenes('reattach')} />
            {' '}{reattach ? `Add the scenes to the existing chapter “${reattach.title}”` : 'Add the scenes to the existing chapter (not available: no existing chapter matches)'}
          </label>
        </fieldset>
      )}

      {item.warnings.length > 0 && (
        <div className="staging-warnings" data-testid="staging-warnings">
          <h4>What may not carry over</h4>
          <ul>{item.warnings.map((w, n) => <li key={n} data-code={w.code}><strong>{w.severity === 'warning' ? 'Warning' : 'Note'}:</strong> {w.message}</li>)}</ul>
        </div>
      )}

      {item.preview && (
        <div className="staging-preview">
          <h4>Start of the text</h4>
          <blockquote data-testid="staging-text-preview">{item.preview}</blockquote>
        </div>
      )}
      {hasSections && <p className="muted">This Word file is split at its top-level headings; each section appears below it and can be corrected on its own.</p>}
    </section>
  );
}
