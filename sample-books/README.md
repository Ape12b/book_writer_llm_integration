# Classic sample books

Three complete public-domain classics are available in each of the Library's supported formats. The extra image-only PDF is a separate two-page test excerpt, not a fourth complete book.

| Work | Downloaded PDF | Locally converted EPUB | Locally converted DOCX |
| --- | --- | --- | --- |
| Mary Shelley, *Frankenstein* | [PDF](frankenstein.pdf) | [EPUB](frankenstein.epub) | [DOCX](frankenstein.docx) |
| Bram Stoker, *Dracula* | [PDF](dracula.pdf) | [EPUB](dracula.epub) | [DOCX](dracula.docx) |
| Lewis Carroll, *Alice’s Adventures in Wonderland* | [PDF](alice-in-wonderland.pdf) | [EPUB](alice-in-wonderland.epub) | [DOCX](alice-in-wonderland.docx) |

Use **The Hold → Import books** and choose the desired files here. These files were not silently added to a personal Library or writing project. Import validation used an isolated temporary catalogue and removed only that temporary catalogue afterward.

The complete unmodified text sources and their licences are in `sources/`. `manifest.json` records every source URL, SHA-256 checksum, byte count and whether a file was downloaded or converted. EPUB and DOCX conversions preserve the narrative text, original front matter, Project Gutenberg licence and attribution; plain-text line wrapping is reflowed, and publisher illustrations/print layout are not reproduced. Direct EPUB services returned errors or oversized responses during this task, so these six clearly labelled conversions were produced locally rather than represented as downloaded editions.

## Sources and edition notices

- *Frankenstein* text: [GITenberg / Project Gutenberg 84](https://github.com/GITenberg/Frankenstein_84). The [downloaded PDF](https://pressbooks.library.torontomu.ca/frankenstein/open/download?type=pdf) is the Toronto Metropolitan University Pressbooks edition. Its novel is public domain; supplementary front/back matter is CC BY 4.0 unless otherwise noted. The PDF and its embedded notices are retained unmodified.
- *Dracula* text: [GITenberg / Project Gutenberg 345](https://github.com/GITenberg/Dracula_345). The [downloaded PDF](https://pressbooks.library.torontomu.ca/dracula/open/download?type=pdf) retains the Pressbooks edition's notices, including its statement that the work is free of known copyright restrictions.
- *Alice’s Adventures in Wonderland* text and [downloaded PDF](https://github.com/GITenberg/Alice-s-Adventures-in-Wonderland_11/blob/master/11-pdf.pdf): [GITenberg / Project Gutenberg 11](https://github.com/GITenberg/Alice-s-Adventures-in-Wonderland_11). Project Gutenberg attribution and licence remain included.

The original novels are public-domain literature, not software licences. Edition-specific supplementary material keeps its own notices.

## Image-only PDF for OCR

[Alice image-only OCR fixture](alice-image-only-ocr-fixture.pdf) contains rasterized copies of source PDF pages **2 and 3**. It has **two pages and no selectable text layer**. It is explicitly a generated testing excerpt, not a historical scan or a replacement for the full PDF. Each raster image is about 1.24 megapixels; generation ran sequentially on the CPU. The saved fixture pages were rendered and visually inspected. Provenance, checksums and page numbers are in the manifest.

## Verification and reproduction

`verification/import-report.json` records successful import of all nine complete book files and the OCR fixture through the app's real `ImportService`. Every EPUB was read back through `EpubService`; every DOCX was converted through the app's native DOCX reader. Full narrative bodies contain approximately 75,077, 161,416 and 26,460 words respectively, before the retained licence and conversion information. EPUB/DOCX checks include headings, substantial full-text content and licence retention.

The bundled DOCX pagination renderer was attempted, but the configured runtime has no LibreOffice `soffice.exe`. Native import/readback and OOXML content checks passed; exact Microsoft Word pagination and an every-page Word-layout inspection are **not claimed**. This does not affect the app's documented reflow reading conversion.

Reproduction:

1. Run `design/plunder_and_prose/reading_refinement/download_classics.py` with the bundled Python to obtain/cache source files. Existing labelled conversions are preserved on a repeat download pass.
2. Run `sample-books/tools/complete_editions.py` with the bundled Python (`python-docx`, `pypdf`, `pypdfium2` and `reportlab` are bundled; no app dependency was added).
3. Run `node sample-books/tools/verify_imports.mjs` to perform sequential import/readback into a temporary store and refresh the verification report.

Original download files are unmodified. No external upload, GPU renderer, new app agent or background OCR job is used by these preparation tools.
