/** Searchable authored content only. Immutable reading provenance and images are never added implicitly. */
export function brainstormSearchText(note: { body: string; adaptation?: string; tags?: readonly string[] }, placements: readonly string[] = [], referenceLabels:readonly string[] = []): string {
  return [note.body,
    note.adaptation?.trim() ? `Intended adaptation:\n${note.adaptation}` : '',
    note.tags?.length ? `Tags: ${note.tags.join(', ')}` : '',
    placements.length ? `Assigned to: ${placements.join('; ')}` : '',
    referenceLabels.length ? `References: ${referenceLabels.join('; ')}` : ''
  ].filter(Boolean).join('\n\n');
}
