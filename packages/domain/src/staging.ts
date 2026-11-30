// Structured import staging contracts (NF-07, refinement tasks 6 and 7). The plan is built by packages/documents without writing
// anything; the Import tab shows it, lets the user correct it and applies it in one transaction. The plan never contains a path
// outside the chosen root and never an absolute path: the renderer names items by id, only the main process holds the root.
import type { ConversionNoticeCode } from './docx';
import type { DocumentKind } from './records';
import type { SafeError } from './errors';
import type { LoreType } from './lore';
import { MAX_BODY, MAX_TITLE } from './lore';

/** Shape of StagingPlan. Bump when a field changes meaning; a stored or in-memory plan of another version is rejected. */
export const STAGING_PLAN_VERSION = 2;
/** Version of the classification rules. Recorded so a plan says which rule set produced it. */
export const STAGING_RULESET_VERSION = 'staging-rules-1';

/**
 * What an item becomes. `group` is organisation only (a folder, or a DOCX that was split into sections): it creates no
 * record. `excluded` creates nothing. `scene` needs a `chapter` ancestor.
 */
export const STAGING_TARGETS = ['chapter', 'scene', 'lore', 'note', 'group', 'excluded'] as const;
export type StagingTarget = (typeof STAGING_TARGETS)[number];

export const STAGING_ITEM_KINDS = ['folder', 'file', 'section'] as const;
export type StagingItemKind = (typeof STAGING_ITEM_KINDS)[number];

export const STAGING_FORMATS = ['docx', 'markdown', 'text', 'unsupported', 'folder'] as const;
export type StagingFormat = (typeof STAGING_FORMATS)[number];

/** `low` means no explicit signal was found; the item is shown for review rather than trusted. */
export type StagingConfidence = 'high' | 'medium' | 'low';

/** Every rule that can produce a classification or an exclusion. The text of each is in docs/DATA_CONTRACTS.md. */
export const STAGING_RULES = [
  'classify.front_matter', 'classify.folder_keyword', 'classify.filename_pattern', 'classify.single_docx', 'classify.fallback_note',
  'structure.folder_chapter', 'structure.folder_group', 'structure.docx_sections',
  'exclude.unsupported_format', 'exclude.too_large', 'exclude.empty', 'exclude.unreadable', 'exclude.not_text', 'exclude.link',
  'exclude.ignored', 'exclude.too_deep', 'exclude.parse_failed', 'exclude.encrypted', 'exclude.changed'
] as const;
export type StagingRuleId = (typeof STAGING_RULES)[number];

export interface StagingReason {
  rule: StagingRuleId;
  /** One deterministic sentence for the user: what was seen and why that gave this proposal. */
  text: string;
}

/** Why an item can only be excluded. The user cannot include it, only fix the source and build a new plan. */
export interface StagingExclusion {
  code: 'unsupported_format' | 'too_large' | 'empty' | 'unreadable' | 'not_text' | 'link' | 'ignored' | 'too_deep' | 'parse_failed' | 'encrypted' | 'changed';
  message: string;
}

export type StagingWarningCode =
  | ConversionNoticeCode
  | 'invalid_encoding' | 'too_long_for_record' | 'title_shortened' | 'nesting_flattened' | 'front_matter_unreadable';

export interface StagingWarning {
  code: StagingWarningCode;
  severity: 'info' | 'warning';
  message: string;
  count: number;
}

export type StagingRecordKind = 'document' | 'lore' | 'note';

/** An existing thing this item may repeat. The builder only reports it; the user decides (`duplicateResolution`). */
export type StagingDuplicate =
  | { kind: 'library-original'; itemId: string; title: string; removed: boolean }
  | { kind: 'project-content'; recordKind: StagingRecordKind; recordId: string; title: string; /** Only for documents. */ documentKind?: DocumentKind }
  | { kind: 'project-title'; recordKind: StagingRecordKind; recordId: string; title: string; via: 'title' | 'alias'; documentKind?: DocumentKind }
  | { kind: 'in-plan'; itemId: string; title: string };

export type StagingDuplicateResolution = 'skip' | 'keep';

export interface StagingItem {
  /** Temporary and stable: derived from the source path (and section number), so the same input gives the same ids. */
  id: string;
  /** Structural parent: folder, or the file a section belongs to. Null at the top. */
  parentId: string | null;
  /** 0-based place among siblings (natural name order for files and folders, document order for sections). */
  position: number;
  kind: StagingItemKind;
  /** Path below the chosen root, `/` separated, no `..`. For a single chosen file: its name. */
  relativePath: string;
  /** Which split-out part of a DOCX this is; null for folders and whole files. */
  sectionIndex: number | null;
  title: string;
  format: StagingFormat;
  byteSize: number;
  /** SHA-256 of the source file bytes (hex). Null for folders and for files that were not read. Sections carry their file's hash. */
  sourceHash: string | null;
  wordCount: number;
  /** First characters of the text, whitespace collapsed. Empty for folders and groups. */
  preview: string;
  target: StagingTarget;
  /** Only when target is `lore`. Null: no type could be derived, the user (or apply) must choose. */
  loreType: LoreType | null;
  confidence: StagingConfidence;
  reason: StagingReason;
  exclusion: StagingExclusion | null;
  warnings: StagingWarning[];
  duplicateOf: StagingDuplicate[];
  /** Null while undecided. An included item with duplicates and no decision blocks apply (see validateStagingPlan). */
  duplicateResolution: StagingDuplicateResolution | null;
  /**
   * Only meaningful for a chapter whose `duplicateResolution` is `skip` and that has scenes (version 2). Null while undecided; an
   * undecided choice blocks apply. `skip`: the scenes are left out too. `reattach`: the scenes are added to the existing chapter that
   * the skipped one repeats (see `reattachTarget`).
   */
  sceneResolution: StagingSceneResolution | null;
}

export type StagingSceneResolution = 'skip' | 'reattach';

export interface StagingLimits {
  /** Folders plus files looked at. More than this refuses the whole plan (nothing is silently left out). */
  maxEntries: number;
  maxDepth: number;
  /** Larger DOCX files are listed as excluded. */
  maxDocxBytes: number;
  /** Larger Markdown/text files are listed as excluded. */
  maxTextBytes: number;
  /** Sum of the bytes of all files read. More than this refuses the plan. */
  maxTotalBytes: number;
  /** Sections one DOCX may be split into; beyond this the file stays one chapter and says so. */
  maxSectionsPerFile: number;
}

export const DEFAULT_STAGING_LIMITS: StagingLimits = {
  maxEntries: 1000,
  maxDepth: 8,
  maxDocxBytes: 64 * 1024 * 1024,
  maxTextBytes: 2 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxSectionsPerFile: 200
};

export interface StagingStats {
  folders: number;
  files: number;
  bytes: number;
  byTarget: Record<StagingTarget, number>;
  withWarnings: number;
  withDuplicates: number;
  lowConfidence: number;
}

export interface StagingPlan {
  version: typeof STAGING_PLAN_VERSION;
  ruleset: typeof STAGING_RULESET_VERSION;
  id: string;
  createdAt: string;
  /** Existing project the plan targets; null when the user will create a new project. */
  projectId: string | null;
  input: { mode: 'folder' | 'file'; /** Name of the chosen folder or file only. */ rootName: string };
  limits: StagingLimits;
  /** Parents come before their children; siblings are in `position` order. */
  items: StagingItem[];
  stats: StagingStats;
}

export function isStagingTarget(v: unknown): v is StagingTarget {
  return typeof v === 'string' && (STAGING_TARGETS as readonly string[]).includes(v);
}

// ---- Plan rules that hold after any correction ----------------------------------------------------------------------

/** Nearest ancestor (not the item itself) whose target is `chapter`, or null. The record a scene will be created under. */
export function nearestChapterAncestor(items: readonly StagingItem[], item: StagingItem): StagingItem | null {
  const byId = new Map(items.map((i) => [i.id, i]));
  let cur = item.parentId ? byId.get(item.parentId) : undefined;
  for (let guard = 0; cur && guard <= items.length; guard++) {
    if (cur.target === 'chapter') return cur;
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return null;
}

export type StagingIssueCode =
  | 'duplicate_id' | 'missing_parent' | 'parent_cycle' | 'scene_without_chapter' | 'chapter_inside_chapter' | 'forced_exclusion'
  | 'duplicate_undecided' | 'body_too_long' | 'bad_title' | 'bad_target' | 'bad_lore_type' | 'lore_type_missing'
  | 'scenes_of_skipped_chapter' | 'reattach_unavailable';

export interface StagingIssue {
  itemId: string | null;
  code: StagingIssueCode;
  /** `error` blocks apply. */
  severity: 'error' | 'warning';
  message: string;
}

/**
 * Checks a plan, including after the user reclassified, re-nested or excluded items. Pure; the preview runs it after every change
 * and apply runs it again and refuses a plan that has any `error`.
 */
export function validateStagingPlan(plan: Pick<StagingPlan, 'items'>): StagingIssue[] {
  const issues: StagingIssue[] = [];
  const err = (itemId: string | null, code: StagingIssueCode, message: string): void => { issues.push({ itemId, code, severity: 'error', message }); };
  const items = plan.items;
  const byId = new Map<string, StagingItem>();
  for (const i of items) {
    if (byId.has(i.id)) err(i.id, 'duplicate_id', 'Two items have the same id.');
    byId.set(i.id, i);
  }
  for (const i of items) {
    if (i.parentId !== null && !byId.has(i.parentId)) err(i.id, 'missing_parent', `"${i.title}" is placed under an item that does not exist.`);
    // A cycle never terminates upward; a long walk without reaching the top is one.
    let cur: StagingItem | undefined = i;
    let steps = 0;
    while (cur && cur.parentId !== null && steps <= items.length) { cur = byId.get(cur.parentId); steps++; }
    if (steps > items.length) err(i.id, 'parent_cycle', `"${i.title}" is nested inside itself.`);
  }
  for (const i of items) {
    if (!isStagingTarget(i.target)) { err(i.id, 'bad_target', `"${i.title}" has an unknown target.`); continue; }
    if (i.exclusion && i.target !== 'excluded') err(i.id, 'forced_exclusion', `"${i.title}" cannot be imported: ${i.exclusion.message}`);
    if (i.target === 'excluded' || i.target === 'group') continue;
    // A skipped duplicate is left out, so only what happens to the scenes inside it matters.
    if (i.duplicateResolution === 'skip') {
      if (i.target === 'chapter') {
        const scenes = scenesOfChapter(items, i);
        if (scenes.length > 0 && i.sceneResolution === null) {
          err(i.id, 'scenes_of_skipped_chapter', `Skipping the chapter "${i.title}" leaves its ${scenes.length} scene${scenes.length === 1 ? '' : 's'} without a chapter. Choose to skip them too or to add them to the existing chapter.`);
        } else if (scenes.length > 0 && i.sceneResolution === 'reattach' && reattachTarget(i) === null) {
          err(i.id, 'reattach_unavailable', `There is no existing chapter that "${i.title}" repeats, so its scenes cannot be added to one. Skip them too, or keep the chapter.`);
        }
      }
      continue;
    }
    if (i.title.trim().length === 0 || i.title.length > MAX_TITLE) err(i.id, 'bad_title', `The title of "${i.title.slice(0, 40)}" must be 1 to ${MAX_TITLE} characters.`);
    if (i.target === 'scene' && nearestChapterAncestor(items, i) === null) err(i.id, 'scene_without_chapter', `"${i.title}" is a scene but is not inside a chapter.`);
    if (i.target === 'chapter' && nearestChapterAncestor(items, i) !== null) err(i.id, 'chapter_inside_chapter', `"${i.title}" is a chapter inside another chapter. Make it a scene or move it out.`);
    if (i.target === 'lore' && i.loreType === null) err(i.id, 'lore_type_missing', `Choose a lore type for "${i.title}" (Custom is fine).`);
    if (i.target === 'lore' && i.loreType !== null && !['character', 'place', 'organization', 'object', 'event', 'concept', 'custom'].includes(i.loreType)) {
      err(i.id, 'bad_lore_type', `"${i.title}" has an unknown lore type.`);
    }
    if ((i.target === 'lore' || i.target === 'note') && i.warnings.some((w) => w.code === 'too_long_for_record')) {
      err(i.id, 'body_too_long', `"${i.title}" is longer than ${MAX_BODY.toLocaleString('en-US')} characters, which a ${i.target === 'lore' ? 'lore entry' : 'note'} can hold. Import it as a chapter or scene, or exclude it.`);
    }
    if (i.duplicateOf.length > 0 && i.duplicateResolution === null) err(i.id, 'duplicate_undecided', `"${i.title}" may already exist. Choose to skip it or keep both.`);
  }
  return issues;
}

/** Scenes that apply would create inside this chapter (their nearest chapter ancestor, not themselves skipped or excluded). */
export function scenesOfChapter(items: readonly StagingItem[], chapter: StagingItem): StagingItem[] {
  return items.filter((s) => s.target === 'scene' && s.duplicateResolution !== 'skip' && nearestChapterAncestor(items, s)?.id === chapter.id);
}

/** The existing project chapter that a skipped duplicate chapter repeats (first one found), or null when there is none. */
export function reattachTarget(chapter: Pick<StagingItem, 'duplicateOf'>): { recordId: string; title: string } | null {
  for (const d of chapter.duplicateOf) {
    if ((d.kind === 'project-content' || d.kind === 'project-title') && d.recordKind === 'document' && d.documentKind === 'chapter') return { recordId: d.recordId, title: d.title };
  }
  return null;
}

/**
 * The items that apply would create records for: included, not skipped as a duplicate, not organisation only, and not a scene
 * of a skipped chapter unless the user chose to add those scenes to the existing chapter.
 */
export function stagingItemsToApply(plan: Pick<StagingPlan, 'items'>): StagingItem[] {
  return plan.items.filter((i) => {
    if (i.target === 'excluded' || i.target === 'group' || i.duplicateResolution === 'skip') return false;
    if (i.target === 'scene') {
      const chapter = nearestChapterAncestor(plan.items, i);
      if (chapter && chapter.duplicateResolution === 'skip' && chapter.sceneResolution !== 'reattach') return false;
    }
    return true;
  });
}

// ---- Corrections and the commands around them (refinement task 7) -----------------------------------------------------

/**
 * What the user may change on an item. The renderer sends only these fields back; everything else (path, hash, format, size,
 * reason, warnings, duplicates) is taken from the plan the main process built and holds, so a renderer cannot point apply at
 * another file.
 */
export interface StagingEdit {
  id: string;
  target: StagingTarget;
  parentId: string | null;
  position: number;
  title: string;
  loreType: LoreType | null;
  duplicateResolution: StagingDuplicateResolution | null;
  sceneResolution: StagingSceneResolution | null;
}

export const STAGING_BUILD_STATES = ['building', 'ready', 'failed', 'cancelled', 'applying', 'applied'] as const;
export type StagingBuildState = (typeof STAGING_BUILD_STATES)[number];

export interface StagingApplyResult {
  planId: string;
  projectId: string;
  /** True when the project was created by this apply. */
  createdProject: boolean;
  created: { chapters: number; scenes: number; lore: number; notes: number };
  /** Items left out on purpose: skipped duplicates and the scenes that went with them. */
  skipped: number;
  /** Scenes added to an existing chapter instead of the skipped one. */
  reattached: number;
  /** Source files kept as managed originals. */
  originals: number;
  /** The first chapter created in the project, to open the manuscript there. */
  firstDocumentId: string | null;
}

/** What the renderer sees of one staging run: progress while building, then the plan, then the outcome. */
export interface StagingBuildView {
  id: string;
  state: StagingBuildState;
  /** Folders and files looked at so far while building. */
  entries: number;
  plan: StagingPlan | null;
  error: SafeError | null;
  result: StagingApplyResult | null;
}

export interface StagingChooseRequest {
  /** The existing project to add to, or null to create a new project when applying. */
  projectId: string | null;
  mode: 'folder' | 'file';
}

export interface StagingApplyRequest {
  id: string;
  edits: StagingEdit[];
  /** Required when the plan has no project: the title of the project to create. */
  newProject?: { title: string };
}
