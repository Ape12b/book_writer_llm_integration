# PDF test fixtures (Task 8)

Every file here is **original**. Nothing comes from a third party: the page text is invented prose ("The Lantern Almanac"), and the
scanned-style pictures are drawn by a small deterministic rasteriser (paper tone, a title bar, rows of word-shaped blocks, a round
emblem; no glyphs and no source images). The generator is `packages/documents/src/pdf/fixtures.ts`; this folder's
`build-pdfs.mjs` writes the files and `manifest.json` (byte size and SHA-256 of each). The output is deterministic.

License: the same as the repository (MIT, see the root `LICENSE`). The project owner still has to confirm the copyright holder
before publication (see `docs/KIROWEEN_SUBMISSION.md`). No third-party PDF is included in this task: no redistributable third-party
PDF with a license that could be verified was added, so none is claimed.

Regenerate (from the repository root, Node 24): `node tests/fixtures/pdf/build-pdfs.mjs`

| File | What it is | Known facts the tests check |
|---|---|---|
| `lantern-almanac-text.pdf` | 6 text pages (Helvetica title, Times body), outline two levels deep | 6 pages, 612 x 792 pt, every page has text, 8 outline entries (levels 0,0,1,1,0,1,1,0 on pages 1,2,2,3,4,4,5,6), "constellation" only on page 3 |
| `lantern-almanac-scanned.pdf` | 3 pages that are only a Flate-compressed RGB picture each, no text operators | 3 pages, no page has a text layer, no outline |
| `lantern-almanac-mixed.pdf` | 5 pages: text on 1, 2, 4; picture only on 3 and 5 | text map `TTNTN`, 2 outline entries |
| `truncated.pdf` | The first 45% of the text PDF | the Library import rejects it (no end marker); the reader must fail with a typed error or open only what is readable, never crash |
| `not-a-pdf.pdf` | `%PDF-1.7` header followed by random bytes | typed `PARSE` error |
| `encrypted-marker.pdf` | A tiny file with an `/Encrypt` dictionary the Library import rejects; the reader gets it only in tests | typed error, no crash |

Other malformed inputs (oversized, missing from storage, wrong revision) are produced in memory by the tests.
