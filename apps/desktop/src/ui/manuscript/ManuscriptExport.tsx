// Export of the saved manuscript to DOCX or EPUB (L12, W07). The file name and folder come from the native Save dialog in the
// main process. Progress is polled, cancelling is always safe (nothing is written to the chosen file unless the export
// completes), and the finished export shows what could not be carried over.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExportFormat, ExportJob, Project } from '@nocturne/domain';
import { call } from '../app/api';
import { saves } from './registry';
import './export-feedback.css';

const msg = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');
const size = (n: number): string => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);

export function ManuscriptExport({ project }: { project: Project }) {
  const [job, setJob] = useState<ExportJob | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const poll = useCallback(async (first: ExportJob) => {
    let cur = first;
    while (alive.current && cur.state === 'running') {
      await new Promise((r) => setTimeout(r, 200));
      try { cur = await call('export:status', { jobId: cur.id }); } catch (e) { setNote(`Could not read the export progress: ${msg(e)}`); return; }
      if (alive.current) setJob(cur);
    }
  }, []);

  const start = async (format: ExportFormat): Promise<void> => {
    if (starting || job?.state === 'running') return;
    setStarting(true);
    setNote(null);
    setJob(null);
    try {
      // The export reads saved revisions, so pending edits are saved first. If some cannot be saved, say so.
      await saves.flushAll();
      const unsaved = saves.unresolvedFor(project.id).length;
      const started = await call('export:start', { projectId: project.id, format });
      if (!started) { setNote('Export cancelled. No file was written.'); return; }
      if (unsaved > 0) setNote(`${unsaved} edit${unsaved === 1 ? ' is' : 's are'} not saved yet, so the file contains the last saved text.`);
      setJob(started);
      void poll(started);
    } catch (e) {
      setNote(`The export could not start: ${msg(e)}`);
    } finally {
      setStarting(false);
    }
  };

  const cancel = async (): Promise<void> => {
    if (!job) return;
    try { setJob(await call('export:cancel', { jobId: job.id })); } catch (e) { setNote(`Could not cancel: ${msg(e)}`); }
  };

  const running = job?.state === 'running';
  return (
    <div className="ms-export" data-testid="ms-export">
      <button type="button" data-action="export-docx" disabled={starting || running} onClick={() => void start('docx')}>Export as Word (DOCX)</button>
      <button type="button" data-action="export-epub" disabled={starting || running} onClick={() => void start('epub')}>Export as EPUB</button>
      {(starting || job || note) && (
        <div className="ms-export-status" role="status" aria-live="polite" aria-busy={starting || running} data-testid="export-status" data-state={job?.state ?? (starting ? 'starting' : 'idle')}>
          {starting && <p>Saving pending edits and opening the Save dialog…</p>}
          {note && <p className="small">{note}</p>}
          {job && running && (
            <p className="small">
              <progress max={job.total} value={job.done} aria-label="Export progress" /> {job.stage} ({job.done} of {job.total}) → {job.fileName}{' '}
              <button type="button" className="secondary" data-action="export-cancel" onClick={() => void cancel()}>Cancel export</button>
            </p>
          )}
          {job?.state === 'cancelled' && <p className="small">Export cancelled. No file was written to “{job.fileName}” and any earlier file was left as it was.</p>}
          {job?.state === 'failed' && <p role="alert" className="error small">The export failed: {job.error}</p>}
          {job?.state === 'succeeded' && job.report && (
            <div data-testid="export-report">
              <p className="small">Saved “{job.fileName}” ({size(job.report.bytes)}): {job.report.acts ? `${job.report.acts} act${job.report.acts === 1 ? '' : 's'}, ` : ''}{job.report.chapters} chapter{job.report.chapters === 1 ? '' : 's'}, {job.report.scenes} scene{job.report.scenes === 1 ? '' : 's'}, {job.report.words.toLocaleString()} words{job.report.images ? `, ${job.report.images} picture${job.report.images === 1 ? '' : 's'}` : ''}.</p>
              <ul className="small" aria-label="Export notes">
                {job.report.notices.map((n, i) => <li key={i} data-severity={n.severity}>{n.severity === 'warning' ? 'Not exported: ' : ''}{n.message}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
