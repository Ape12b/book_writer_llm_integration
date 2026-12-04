import type { LibraryEntry } from '@nocturne/domain';

/** Title-led shelf binding until an imported book has a stored cover image. */
export function LibraryCover({ entry }: { entry: LibraryEntry }) {
  const tone = [...entry.id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 4;
  return <span className="cover hold-book-cover" data-cover="placeholder" data-tone={tone} data-reading-status={entry.readingStatus} aria-hidden="true">
    <span className="hold-cover-spine" />
    {entry.readingStatus === 'reading' && <span className="hold-cover-bookmark" />}
    <span className="hold-cover-rule" />
    <span className="hold-cover-title">{entry.title}</span>
    {entry.author && <span className="hold-cover-author">{entry.author}</span>}
    <img className="hold-cover-ship" src="./whale/assets/ship-sketch.svg" alt="" />
    <span className="hold-cover-format">{entry.kind === 'authored' ? 'YOUR WRITING' : entry.format.toUpperCase()}</span>
  </span>;
}
