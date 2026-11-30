import { ModalDialog } from '../library/LibraryDialogs';
import { answerNavigation, usePendingNavigation } from './navGuard';

/** Shown when the user leaves a screen that has unsaved form edits. It is a native modal dialog: focus stays inside, Escape means "Stay". */
export function UnsavedChangesDialog() {
  const p = usePendingNavigation();
  if (!p || p.hidden) return null; // hidden: the form is asking its own question first (one dialog at a time)
  const sw = p.kind === 'switch';
  // Corrections that exist only in a preview (the import preview) have nothing to save: only Discard and Stay are offered.
  const previewOnly = p.forms.length > 0 && p.forms.every((f) => f.noSave);
  if (previewOnly) {
    const first = p.forms[0]!.noSave!;
    return (
      <ModalDialog title="Discard this import preview?" titleId="unsaved-title" onClose={() => { void answerNavigation('stay'); }}>
        <div data-testid="unsaved-dialog" data-kind="preview-only">
          {p.forms.map((f) => <p key={f.id}>{f.noSave!.explanation}</p>)}
          <div className="dialog-actions">
            <button type="button" className="danger" data-action="unsaved-discard" onClick={() => void answerNavigation('discard')}>{first.discardLabel}</button>
            <button type="button" className="secondary" data-action="unsaved-stay" autoFocus onClick={() => void answerNavigation('stay')}>Stay on the preview</button>
          </div>
        </div>
      </ModalDialog>
    );
  }
  return (
    <ModalDialog title="You have unsaved changes" titleId="unsaved-title" onClose={() => { if (!p.busy) void answerNavigation('stay'); }}>
      <div data-testid="unsaved-dialog">
        <p>{sw ? 'Switching would lose your edits in:' : 'Leaving this page would lose your edits in:'}</p>
        <ul>{p.forms.map((f) => <li key={f.id}>{f.label}</li>)}</ul>
        {p.error && <p role="alert" className="error" data-unsaved-error>{p.error}</p>}
        <div className="dialog-actions">
          <button type="button" data-action="unsaved-save" disabled={p.busy} autoFocus onClick={() => void answerNavigation('save')}>{p.busy ? 'Saving…' : sw ? 'Save and switch' : 'Save and leave'}</button>
          <button type="button" className="danger" data-action="unsaved-discard" disabled={p.busy} onClick={() => void answerNavigation('discard')}>{sw ? 'Discard changes and switch' : 'Discard changes and leave'}</button>
          <button type="button" className="secondary" data-action="unsaved-stay" disabled={p.busy} onClick={() => void answerNavigation('stay')}>{sw ? 'Stay on this form' : 'Stay on this page'}</button>
        </div>
      </div>
    </ModalDialog>
  );
}
