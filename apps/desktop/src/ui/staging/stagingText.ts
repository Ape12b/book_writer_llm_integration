// Words for the import preview. Everything the user must understand is text, never colour alone.
import { LORE_TYPE_LABELS, type StagingConfidence, type StagingDuplicate, type StagingItem, type StagingTarget } from '@nocturne/domain';

export function targetLabel(item: Pick<StagingItem, 'target' | 'kind' | 'loreType'>, hasSections = false): string {
  switch (item.target) {
    case 'chapter': return 'Chapter';
    case 'scene': return 'Scene';
    case 'lore': return item.loreType ? `Lore: ${LORE_TYPE_LABELS[item.loreType]}` : 'Lore: type not chosen';
    case 'note': return 'Brainstorming note';
    case 'group': return item.kind === 'folder' ? 'Folder (organises only)' : hasSections ? 'Word file split into sections' : 'Group';
    case 'excluded': return 'Not imported';
  }
}

export const SELECTABLE_TARGETS: Record<Exclude<StagingTarget, 'excluded'>, string> = {
  chapter: 'Manuscript chapter', scene: 'Manuscript scene', lore: 'Lore entry', note: 'Brainstorming note', group: 'Folder only (creates nothing)'
};

export const CONFIDENCE_LABEL: Record<StagingConfidence, string> = { high: 'High', medium: 'Medium', low: 'Low' };

export const CONFIDENCE_HINT: Record<StagingConfidence, string> = {
  high: 'An explicit signal (front matter or a folder name) decided this.',
  medium: 'The file name suggested this.',
  low: 'Nothing pointed to a kind, so it is kept as a brainstorming note. Please check it.'
};

export function describeDuplicate(d: StagingDuplicate): string {
  const kind = (k: 'document' | 'lore' | 'note'): string => (k === 'document' ? 'chapter or scene' : k === 'lore' ? 'lore entry' : 'brainstorming note');
  switch (d.kind) {
    case 'library-original': return `Same file as “${d.title}” in your Library${d.removed ? ' (in Removed)' : ''}.`;
    case 'project-content': return `This file was already imported into this project as the ${kind(d.recordKind)} “${d.title}”.`;
    case 'project-title': return `The project already has a ${kind(d.recordKind)} named “${d.title}” (matched by ${d.via === 'alias' ? 'alias' : 'title'}).`;
    case 'in-plan': return `Same contents as “${d.title}” earlier in this import.`;
  }
}

export const bytes = (n: number): string => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} bytes`);
