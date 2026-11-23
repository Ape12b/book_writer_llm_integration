# EPUB test fixture

`the-lantern-orchard.epub` is an **original** test book written for Nocturne. Nothing in it comes from a third party: the
prose, markup, stylesheet and both pictures (drawn with plain arithmetic, no source images) were created by
`build-lantern-orchard.mjs` in this folder.

License: the same as the repository (MIT, see the root `LICENSE`). The project owner still has to confirm the copyright holder
before publication (see `docs/KIROWEEN_SUBMISSION.md`).

What it exercises:

- EPUB 3 package with both a navigation document (nested, with a grouping heading that is not a link) and an NCX file.
- Five reading-order items: an SVG-wrapped cover image, three chapters with enough text to reflow across several pages, and a short epilogue.
- Headings, emphasis, a list, a quote, a table with a caption, preformatted verse, a figure with a PNG, a footnote link inside a chapter,
  a link to another chapter's fragment, and an external link (to the reserved domain `example.org`).
- A stylesheet with rules a real book would use (font family, colour, background) that the reader must ignore, plus an `@font-face` and an
  `@import` of a remote stylesheet that must never be fetched.

Regenerate (from the repository root): `node tests/fixtures/epub/build-lantern-orchard.mjs`. Tests compare the committed file's
entries with what the parser expects, not its raw bytes, so a different zlib version does not break them.

Hostile EPUBs (scripts, event handlers, remote images, path traversal, bombs) are built in memory by the tests, not stored here.

## Third-party corpus (`corpus/`)

Eight real books from four producers, committed byte for byte as downloaded on **2026-11-23** (never edited), so the reader is
tested on markup this project did not write. `corpus/manifest.json` is the machine-readable list (source URL, license, SHA-256,
size, expected structure); the tests fail if any file or any line of the manifest changes. The files are test input only. They are
not shipped in the app and are not covered by the repository's MIT license: each keeps its own license below.

| File | Producer and source | License (where verified) | Size | SHA-256 | What it exercises |
| --- | --- | --- | --- | --- | --- |
| `se-the-lady-of-the-barge.epub` | Standard Ebooks, [download](https://standardebooks.org/ebooks/w-w-jacobs/the-lady-of-the-barge/downloads/w-w-jacobs_the-lady-of-the-barge.epub) (W. W. Jacobs, 1902) | Text and artwork believed US public domain; Standard Ebooks' contributions CC0 1.0. Read from the book's own Uncopyright page and `dc:rights`, and from <https://standardebooks.org/about>. US public domain only: the book says users elsewhere must check local law. | 630,178 B | `d489f54957af7a5c53db5858f6e807678a5f5fc499419205d412b8212cd5c58e` | EPUB 3 nav plus NCX, 16 sections (13 stories), 3 images, external links, GB English |
| `idpf-childrens-literature.epub` | W3C EPUB 3 Community Group, [epub3-samples 20230704](https://github.com/IDPF/epub3-samples/releases/download/20230704/childrens-literature.epub) | CC BY-SA 3.0 ([repo README, Licensing](https://github.com/IDPF/epub3-samples#licensing), samples table: no exception for this book) | 161,291 B | `191d14d07bcaefde647e494256f73d789f265c8edc46c404320641b23c86b76a` | nav with `span` headings, contents page in the spine, 115 internal links, scripted package, 1 image |
| `idpf-wasteland.epub` | same, [download](https://github.com/IDPF/epub3-samples/releases/download/20230704/wasteland.epub) | CC BY-SA 3.0 (stated in the book's `dc:rights`) | 101,904 B | `1653b9fbe225b89a008f980744d6b89940504a4533b9036821f9d99daf8f6c9c` | one long section of verse with 100 note links |
| `idpf-internallinks.epub` | same, [download](https://github.com/IDPF/epub3-samples/releases/download/20230704/internallinks.epub) | CC BY-SA 3.0 (the book has no rights field; samples table has no exception) | 663,694 B | `deaf03a1843f52cc5e4cedb226ca8659610efe1be5e810fccf615bcb549238aa` | Japanese text, non-ASCII ids, links between sections and to fragments, 8 images, external links |
| `idpf-page-blanche.epub` | same, [download](https://github.com/IDPF/epub3-samples/releases/download/20230704/page-blanche.epub) | CC BY-SA 3.0 (stated in the book's `dc:rights`) | 3,136,922 B | `d2efb562f17d43cef50578d4d67dd7fd991f8f254b6f5a7c28bde7461ea783eb` | **fixed layout** (`pre-paginated`): ten page-picture sections with no text; the reader must show the notice and reflow the pictures |
| `idpf-hefty-water.epub` | same, [download](https://github.com/IDPF/epub3-samples/releases/download/20230704/hefty-water.epub) | CC BY-SA 3.0 (no exception) | 3,683 B | `1133a872bbe50df15b9a4928c33f693fd264f83276041b478aa6b076b1183fb3` | `epub:switch`, ruby, nav without NCX, external links |
| `idpf-trees.epub` | same, [download](https://github.com/IDPF/epub3-samples/releases/download/20230704/trees.epub) | CC BY-SA 3.0 (no exception) | 75,717 B | `4fbaa5713555ea104b2aed8fc6182700225416b0ab5369f0cb7293d486bb718f` | nav without NCX, scripted package (scripts must not run), links between sections |
| `bmaupin-minimal-v2.epub` | bmaupin/epub-samples v0.3, [download](https://github.com/bmaupin/epub-samples/releases/download/v0.3/minimal-v2.epub) | MIT, Copyright (c) 2021 bmaupin ([LICENSE](https://github.com/bmaupin/epub-samples/blob/master/LICENSE)) | 1,908 B | `4d934f9d01bccb919136e5381206603861330e121b87d68a642fac38cc6171ed` | **EPUB 2.0 with an NCX-only table of contents**, one section |

Attribution and share-alike: the CC BY-SA 3.0 books are unmodified copies, kept in this folder with their own license and credited to
the W3C EPUB 3 Community Group's epub3-samples project and their original authors (each book's metadata names them). Nothing here
is adapted, so no derivative work is created, but anyone redistributing these files must keep the same license and credit.
The CC BY-SA material is a licensing question for the project owner to confirm before publication (see `THIRD_PARTY_NOTICES.md`);
the files can be deleted without affecting the app, and the tests' variety check would then need other fixtures.

Not obtained: **a Project Gutenberg EPUB 2 book.** `gutenberg.org` answered "Temporarily Down for Maintenance" (HTTP 503) on every
attempt on 2026-11-23, so its license and trademark terms could not be read from the official site and no Gutenberg file was
added. EPUB 2 NCX-only handling is covered by `bmaupin-minimal-v2.epub` (one section) and by generated books in the unit tests.
Not added either: the IDPF Haruko, Moby-Dick and Kusamakura samples (2 to 18 MB, too large), samples with a stricter license
(Creative Commons Shared Culture is CC BY-NC-SA, Linear Algebra is GFDL, Indexing for Editors has its own terms).
Real EPUBs with DRM, with remote fonts or from other producers (Calibre, InDesign, Sigil, Kobo, Apple Books) are still untested.
