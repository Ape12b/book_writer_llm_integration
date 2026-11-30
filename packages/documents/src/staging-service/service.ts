// Holds staging plans in the main process and applies them (NF-07, refinement task 7). The renderer only ever names a plan by id and
// sends corrections to the editable fields; the path, hashes and everything read from disk stay here.
//
// Apply, in order, and where a failure leaves nothing behind:
//   1 copy each needed source file into a temp file under the data folder while hashing it, and compare size and SHA-256 with the plan
//     (a changed or missing file aborts: nothing written);
//   2 convert the verified copies into record content (a failure aborts: nothing written);
//   3 rename the temp copies into originals/<hash>/<source id>/<name> (their paths were already journaled, see below);
//   4 write every record, source row and provenance row in ONE storage transaction.
// Journal-first: the run row lists every temp copy BEFORE it is created, and every final original BEFORE the renames. A failure
// removes the files again (the transaction has rolled back); the row is forgotten only when every file is gone, otherwise it stays as a
// pending-cleanup record that startup (StagingRepository.recover) and the next import start retry. Files a committed row owns are
// never deleted. Cancel is honoured until step 3 and ignored after it.
import { randomUUID } from 'node:crypto';
import { readFile, lstat, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import {
  AppError, MAX_BODY, MAX_TITLE, mergeStagingEdits, nearestChapterAncestor, orderedStagingItems, reattachTarget, stagingItemsToApply,
  toSafeError, validateStagingPlan,
  type StagingApplyRequest, type StagingApplyResult, type StagingBuildState, type StagingBuildView, type StagingItem, type StagingLimits, type StagingPlan
} from '@nocturne/domain';
import { sanitizeFilename, type StagedRecord, type StagedSource, type Store } from '@nocturne/storage';
import { buildStagingPlan, isInsideRoot, isSafeRelativePath } from '../staging/build';
import { stagingExistingFromStore } from '../staging/existing';
import type { StagingExistingData } from '../staging/duplicates';
import { titleFromName } from '../staging/rules';
import { chapterText, mergedDoc, readSourceContent, retitle, textToBlocks, titledDoc, type SourceContent } from './convert';

export interface StagingHooks {
  /** Awaited before each source file is copied (test seam: pause or cancel at an exact point). */
  beforeFile?: (relativePath: string) => Promise<void> | void;
  /** Called after each step of apply succeeds. Throwing simulates a failure at that point. */
  atStage?: (step: 'verified' | 'converted' | 'journaled' | 'renamed') => void;
  /** Called inside the transaction after each record is written. Throwing simulates a failure at that record. */
  onRecord?: (written: number) => void;
}

export interface StagingServiceOptions {
  limits?: Partial<StagingLimits>;
}

interface Held {
  id: string;
  state: StagingBuildState;
  entries: number;
  /** Real path of the folder the plan's relative paths are below (the chosen folder, or the folder of a chosen file). */
  base: string;
  plan: StagingPlan | null;
  error: ReturnType<typeof toSafeError> | null;
  result: StagingApplyResult | null;
  controller: AbortController;
  /** True from the point where apply can no longer be cancelled. */
  committing: boolean;
}

const MEDIA: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  markdown: 'text/markdown',
  text: 'text/plain'
};

export class StagingService {
  readonly hooks: StagingHooks = {};
  private readonly held = new Map<string, Held>();

  constructor(private readonly store: Store, private readonly opts: StagingServiceOptions = {}) {}

  /** Startup: plans from an earlier session are gone (they were only in memory); a half-finished apply loses its unowned originals. */
  recover(): { discarded: number; interrupted: number; filesRemoved: number; filesPending: number } {
    return this.store.staging.recover();
  }

  /** Number of plans held in memory (any state). For tests. */
  get heldCount(): number { return this.held.size; }

  /**
   * Starts building a plan for the folder or file at `path` (an absolute path the main process got from the native picker).
   * Returns at once; poll for progress. Starting a new plan discards an unapplied earlier one.
   */
  async start(path: string, projectId: string | null): Promise<StagingBuildView> {
    for (const h of this.held.values()) if (h.state === 'applying') throw new AppError('CONFLICT', 'An import is being applied. Wait for it to finish.');
    try { this.store.staging.retryPendingCleanup(); } catch { /* a leftover file is retried again later */ }
    if (projectId !== null) this.store.projects.get(projectId);
    let real: string;
    let isDir: boolean;
    try {
      real = await realpath(path);
      isDir = (await stat(real)).isDirectory();
    } catch {
      throw new AppError('NOT_FOUND', 'The chosen folder or file could not be opened. Check that it still exists and that you can read it.');
    }
    for (const h of [...this.held.values()]) this.cancel(h.id);
    const id = randomUUID();
    this.store.staging.createRun(id, isDir ? 'folder' : 'file', basename(real), projectId);
    const h: Held = { id, state: 'building', entries: 0, base: isDir ? real : dirname(real), plan: null, error: null, result: null, controller: new AbortController(), committing: false };
    this.held.set(id, h);
    void this.build(h, path, projectId);
    return this.view(h);
  }

  private async build(h: Held, path: string, projectId: string | null): Promise<void> {
    try {
      const existing: StagingExistingData = projectId !== null
        ? stagingExistingFromStore(this.store, projectId)
        : { libraryByHash: (hash) => this.store.library.findDuplicates(hash), projectRecords: [] };
      const plan = await buildStagingPlan({
        path, projectId, existing, planId: h.id, signal: h.controller.signal, ...(this.opts.limits ? { limits: this.opts.limits } : {}),
        onProgress: (n) => { h.entries = n; }
      });
      if (h.state !== 'building') return; // cancelled meanwhile
      h.plan = plan;
      h.state = 'ready';
      this.store.staging.setState(h.id, 'ready');
    } catch (err) {
      if (h.state !== 'building') return;
      const safe = toSafeError(err);
      h.state = safe.code === 'CANCELLED' ? 'cancelled' : 'failed';
      h.error = h.state === 'cancelled' ? null : safe;
      this.store.staging.forget(h.id);
    }
  }

  private get(id: string): Held {
    const h = this.held.get(id);
    if (!h) throw new AppError('NOT_FOUND', 'This import preview is no longer available. Build it again.');
    return h;
  }

  private view(h: Held): StagingBuildView {
    return { id: h.id, state: h.state, entries: h.entries, plan: h.state === 'ready' ? h.plan : null, error: h.error, result: h.result };
  }

  poll(id: string): StagingBuildView { return this.view(this.get(id)); }

  /**
   * Cancels a build, discards a preview, or dismisses a finished run. Nothing was written in any of those cases. During apply it
   * stops the work if the point of no return has not been passed; the apply call then fails with CANCELLED.
   */
  cancel(id: string): StagingBuildView {
    const h = this.held.get(id);
    if (!h) return { id, state: 'cancelled', entries: 0, plan: null, error: null, result: null };
    if (h.state === 'applying') {
      if (!h.committing) h.controller.abort();
      return this.view(h);
    }
    if (h.state === 'building' || h.state === 'ready') {
      h.controller.abort();
      h.state = 'cancelled';
      h.plan = null;
      this.store.staging.forget(h.id);
    }
    this.held.delete(id);
    return { ...this.view(h), plan: null };
  }

  /** App closing: every unapplied plan is discarded. An apply in progress is left to finish or be recovered at the next start. */
  discardAll(): number {
    let n = 0;
    for (const h of [...this.held.values()]) if (h.state !== 'applying') { this.cancel(h.id); n++; }
    return n;
  }

  // ---- apply -----------------------------------------------------------------------------------------------------------------

  async apply(req: StagingApplyRequest): Promise<StagingApplyResult> {
    const h = this.get(req.id);
    if (h.state !== 'ready' || !h.plan) throw new AppError('CONFLICT', 'This import preview is not ready to apply. Build it again.');
    const original = h.plan;

    // Everything that can be refused is refused before anything is read or written.
    const items = mergeStagingEdits(original.items, req.edits);
    const work: StagingPlan = { ...original, items };
    const errors = validateStagingPlan(work).filter((i) => i.severity === 'error');
    if (errors.length > 0) throw new AppError('VALIDATION', `The import cannot be applied yet: ${errors[0]!.message}`, { issues: errors.length });
    let newTitle: string | null = null;
    if (original.projectId === null) {
      newTitle = (req.newProject?.title ?? '').trim();
      if (newTitle.length < 1 || newTitle.length > MAX_TITLE) throw new AppError('VALIDATION', `Give the new project a title of 1 to ${MAX_TITLE} characters.`);
    } else {
      this.store.projects.get(original.projectId);
    }
    const ordered = orderedStagingItems(items);
    const toApply = new Set(stagingItemsToApply(work).map((i) => i.id));
    const apply = ordered.filter((i) => toApply.has(i.id));
    if (apply.length === 0) throw new AppError('VALIDATION', 'Nothing is selected to import. Include at least one item.');
    const skipped = items.filter((i) => i.target !== 'excluded' && i.target !== 'group' && !toApply.has(i.id)).length;

    h.state = 'applying';
    h.controller = new AbortController();
    const signal = h.controller.signal;
    const { files } = this.store;
    const temps: string[] = [];
    // Everything the cleanup record names: temp copies, then final originals. Only grows; paths that do not exist are skipped on cleanup.
    const tracked: string[] = [];
    try {
      // 1 + 2: copy, verify, convert. Nothing is written outside temp files yet.
      // A chapter made from a folder has no file of its own; every other record comes from a file that is verified and kept.
      const relPaths = [...new Set(apply.filter((i) => i.kind !== 'folder').map((i) => i.relativePath))];
      const sources: StagedSource[] = [];
      const contents = new Map<string, SourceContent>();
      for (const rel of relPaths) {
        if (signal.aborted) throw cancelled();
        await this.hooks.beforeFile?.(rel);
        if (signal.aborted) throw cancelled();
        // Sections of a Word file carry no size of their own: the file's own item holds what the preview measured.
        const first = items.find((i) => i.relativePath === rel && i.kind === 'file') ?? apply.find((i) => i.relativePath === rel)!;
        const tempRel = `originals/.staging-${h.id}-${temps.length}.tmp`;
        temps.push(tempRel);
        tracked.push(tempRel);
        this.store.staging.journalPaths(h.id, tracked); // journal first: the file does not exist yet
        const copied = await this.copyVerified(h, first, tempRel, signal);
        const sourceId = randomUUID();
        const name = sanitizeFilename(basename(rel));
        sources.push({
          sourceId, contentHash: copied.contentHash, originalName: basename(rel), managedPath: `originals/${copied.contentHash}/${sourceId}/${name}`,
          mediaType: MEDIA[first.format] ?? 'application/octet-stream', byteSize: copied.size, modifiedAt: copied.modifiedAt, relativePath: rel
        });
        const abs = files.resolve(tempRel);
        const format = first.format;
        if (format !== 'docx' && format !== 'markdown' && format !== 'text') throw new AppError('VALIDATION', `"${rel}" cannot be imported.`);
        try {
          contents.set(rel, await readSourceContent(abs, format, format === 'docx' ? null : await readFile(abs), titleFromName(basename(rel, extname(rel))), signal));
        } catch (err) {
          if (err instanceof AppError && err.code === 'CANCELLED') throw err;
          throw new AppError('PARSE', `"${rel}" could not be converted: ${err instanceof AppError ? err.message : 'its contents could not be read'}. Nothing was imported.`, { kind: 'convert_failed', path: rel });
        }
      }
      this.hooks.atStage?.('verified');
      const records = this.records(apply, items, relPaths, contents);
      this.hooks.atStage?.('converted');
      if (signal.aborted) throw cancelled();

      // 3: point of no return. The run row names the managed paths first, so a stop in between is cleaned up at the next start.
      h.committing = true;
      for (const s of sources) tracked.push(s.managedPath);
      this.store.staging.journalPaths(h.id, tracked);
      this.hooks.atStage?.('journaled');
      temps.forEach((t, i) => files.commit(t, sources[i]!.managedPath));
      temps.length = 0;
      this.hooks.atStage?.('renamed');

      // 4: one transaction.
      const reattached = apply.filter((i) => i.target === 'scene' && chapterSkipped(items, i)).length;
      const result = this.store.staging.apply({
        runId: h.id, projectId: original.projectId, ...(newTitle !== null ? { newProject: { title: newTitle } } : {}),
        sources, records, skipped, reattached, ...(this.hooks.onRecord ? { onRecord: this.hooks.onRecord } : {})
      });
      h.state = 'applied';
      h.result = result;
      h.plan = null;
      return result;
    } catch (err) {
      // Remove each tracked file on its own. The record is forgotten only when all are gone; otherwise it stays as a pending-cleanup
      // record and the next start (or the next import) retries what remains.
      const cleanup = this.store.staging.cleanupRun(h.id, tracked);
      if (cleanup.remaining.length > 0) console.warn(`[nocturne] import rolled back; ${cleanup.remaining.length} file(s) could not be removed yet and will be retried`);
      const cancelledByUser = err instanceof AppError && err.code === 'CANCELLED';
      const safe = toSafeError(err instanceof AppError ? err : new AppError('STORAGE', 'The import could not be saved, so nothing was imported. Your files were not changed.'));
      h.committing = false;
      if (cancelledByUser) {
        h.state = 'cancelled';
        this.held.delete(h.id);
        throw new AppError('CANCELLED', 'The import was cancelled. Nothing was imported.');
      }
      h.state = 'failed';
      h.error = safe;
      h.plan = null;
      this.held.delete(h.id);
      throw err instanceof AppError ? err : new AppError('STORAGE', safe.message);
    }
  }

  /** Copies one source into a temp file inside the data folder and checks it still is what the preview saw. */
  private async copyVerified(h: Held, item: StagingItem, tempRel: string, signal: AbortSignal): Promise<{ contentHash: string; size: number; modifiedAt: string | null }> {
    const rel = item.relativePath;
    if (!isSafeRelativePath(rel)) throw new AppError('VALIDATION', 'A file name in the preview is not safe.');
    const abs = join(h.base, ...rel.split('/'));
    const gone = (why: string): AppError => new AppError('CONFLICT', `"${rel}" ${why} Nothing was imported. Build the preview again.`, { kind: 'source_changed', path: rel });
    try {
      const st = await lstat(abs);
      if (st.isSymbolicLink() || !st.isFile()) throw gone('is no longer an ordinary file.');
      if (!isInsideRoot(h.base, await realpath(abs))) throw gone('now points outside the chosen folder.');
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw gone('is no longer there or cannot be read.');
    }
    const cap = item.format === 'docx' ? (h.plan?.limits.maxDocxBytes ?? 0) : (h.plan?.limits.maxTextBytes ?? 0);
    let copied;
    try {
      copied = await this.store.files.copyIn(abs, tempRel, { maxBytes: cap, signal });
    } catch (err) {
      if (err instanceof AppError && err.code === 'CANCELLED') throw err;
      throw gone('is no longer there, is too large now, or could not be read.');
    }
    if (item.sourceHash === null || copied.contentHash !== item.sourceHash || copied.size !== item.byteSize) {
      throw gone('has changed since the preview was built (its contents are different now).');
    }
    return copied;
  }

  /** The records to create, in outline order, from the verified sources. */
  private records(apply: StagingItem[], items: StagingItem[], relPaths: string[], contents: Map<string, SourceContent>): StagedRecord[] {
    const out: StagedRecord[] = [];
    const created = new Set(apply.filter((i) => i.target === 'chapter').map((i) => i.id));
    for (const item of apply) {
      const source = item.kind === 'folder' ? null : relPaths.indexOf(item.relativePath);
      const base = { ref: item.id, title: item.title.trim(), source, sourcePath: item.relativePath, sectionIndex: item.sectionIndex, ruleId: item.reason.rule };
      if (item.kind === 'folder') {
        // Only a folder proposed as a chapter reaches here (a scene's chapter): an empty chapter that holds the folder's files as scenes.
        out.push({ ...base, kind: 'chapter', editorJson: titledDoc(base.title, []) });
        continue;
      }
      const content = contents.get(item.relativePath)!;
      const tooLong = (len: number): AppError => new AppError('VALIDATION', `"${item.title}" is longer than ${MAX_BODY.toLocaleString('en-US')} characters, which a ${item.target === 'lore' ? 'lore entry' : 'note'} can hold. Nothing was imported.`, { length: len });

      if (item.target === 'chapter' || item.target === 'scene') {
        const editorJson = content.format === 'docx'
          ? (item.sectionIndex !== null ? retitle(content.chapters[item.sectionIndex]!.doc, base.title) : mergedDoc(base.title, content.chapters))
          : titledDoc(base.title, textToBlocks(content.body, content.markdown));
        if (item.target === 'chapter') { out.push({ ...base, kind: 'chapter', editorJson }); continue; }
        const chapter = nearestChapterAncestor(items, item)!;
        if (created.has(chapter.id)) out.push({ ...base, kind: 'scene', editorJson, parentRef: chapter.id, existingParentId: null });
        else out.push({ ...base, kind: 'scene', editorJson, parentRef: null, existingParentId: reattachTarget(chapter)!.recordId });
        continue;
      }
      let body: string;
      if (content.format !== 'docx') body = content.body.trim();
      else if (item.sectionIndex !== null) body = chapterText(content.chapters[item.sectionIndex]!);
      else body = content.chapters.map(chapterText).filter((t) => t.length > 0).join('\n\n');
      if (body.length > MAX_BODY) throw tooLong(body.length);
      if (item.target === 'lore') out.push({ ...base, kind: 'lore', loreType: item.loreType!, body });
      else out.push({ ...base, kind: 'note', body });
    }
    return out;
  }
}

const cancelled = (): AppError => new AppError('CANCELLED', 'The import was cancelled. Nothing was imported.');

/** A scene whose nearest chapter was skipped and whose scenes were sent to the existing chapter. */
function chapterSkipped(items: readonly StagingItem[], scene: StagingItem): boolean {
  const c = nearestChapterAncestor(items, scene);
  return !!c && c.duplicateResolution === 'skip';
}
