# Local English OCR runtime

The PDF region capture workflow starts one CPU Web Worker only after **Extract text locally** is selected. Worker, embedded-WASM LSTM core and English data are bundled locally. No external service, CDN, LLM connection, GPU or background whole-document OCR is used. A job is cancellable even during initialization; completion, cancellation, timeout and leaving the preview terminate its worker.

`npm run prepare:ocr -w @nocturne/desktop` reproduces the copied runtime from the pinned npm build dependencies. Desktop `predev` and `prebuild` run this automatically. `manifest.json` records versions, byte sizes and SHA-256 hashes. Original upstream vendor files are not modified. `pp-ocr-worker.js` is the application's small bridge for pinned Tesseract.js 7.0.0; review the protocol before updating the pin.

The upstream `tesseract-core-lstm.wasm.js` includes its WASM bytes. `english-lstm.js` supplies the smaller English LSTM data as a local script. This avoids `fetch(file://...)` in packaged Electron and permits the same worker in the localhost browser review. The existing `worker-src 'self'` and `script-src 'self' 'wasm-unsafe-eval'` policy is sufficient; no broader script, blob-worker or network permission was added.

Input is a PNG from the displayed PDF canvas, capped independently at 4 million pixels and 4 MiB. The captured image, normalized displayed-page rectangle, intrinsic rotation and source revision are retained even if extraction is unavailable or unsuccessful. OCR is fallible: the user reviews corrected text separately from raw output. Corrected passages are limited to 8,000 characters without silent truncation; larger raw extraction can be retained with an image-only capture.

Tesseract.js and tesseract.js-core are Apache-2.0 (license copies beside this file). `@tesseract.js-data/eng` 1.0.0 declares MIT in its package metadata and references the upstream data repository at https://github.com/naptha/tessdata. Third-party provenance is also recorded in the repository's `THIRD_PARTY_NOTICES.md`.
