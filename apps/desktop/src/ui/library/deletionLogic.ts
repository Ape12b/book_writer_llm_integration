import type { LibraryEntry } from '@nocturne/domain';

/** A writing action must resolve exactly its authored book; imported books are never fallback deletion targets. */
export function projectBook<T extends Pick<LibraryEntry,'id'|'kind'|'projectId'>>(entries:readonly T[],projectId:string):T {
  const matching=entries.filter(entry=>entry.kind==='authored'&&entry.projectId===projectId);
  if(matching.length!==1)throw new Error('This project’s book could not be identified safely. Refresh the project list and try again.');
  return matching[0]!;
}
