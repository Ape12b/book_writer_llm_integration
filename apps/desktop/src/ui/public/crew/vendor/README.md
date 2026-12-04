# Crew geometry codecs

Vendored from official sources on 2026-12-04. These are loaded only when a GLB's
JSON declares the relevant compression extension. The current bundled Crew GLBs
are uncompressed, so they do not load these decoders at runtime.

| Files | Official source | License |
| --- | --- | --- |
| `DRACOLoader.js` | [Three.js r187 loader](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/loaders/DRACOLoader.js) | MIT, `THREE-LICENSE.txt` |
| `meshopt_decoder.module.js` | [Three.js r187 Meshopt decoder](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/libs/meshopt_decoder.module.js) (meshoptimizer 1.1) | MIT, `MESHOPT-LICENSE.txt` |
| `draco/draco_wasm_wrapper.js`, `draco/draco_decoder.wasm` | [Three.js r187 glTF Draco build](https://github.com/mrdoob/three.js/tree/r187/examples/jsm/libs/draco/gltf) | Apache 2.0, `draco/LICENSE.txt` |
| `draco/draco-worker.js` | Worker body from the same r187 `DRACOLoader.js` | MIT, `THREE-LICENSE.txt` |

Local changes: the loader's `three` import points to the existing vendored r187
runtime. The separate static worker imports the matching local Draco wrapper
instead of concatenating a blob URL; initialization errors are forwarded to
pending decode tasks. `../draco-loader.js` overrides the loader's worker setup,
limits decoding to one worker, and terminates it after each serial model parse.
The stock loader's blob-producing setup is never called by this adapter.

Meshopt stays on its main-thread WASM path; `useWorkers` is never called. The
app needs only same-origin scripts/workers and its existing `wasm-unsafe-eval`
directive. No runtime CDN, remote decoder URL, blob worker permission, WebGL
context, or new package dependency is introduced.

CPU integration tests use the official [meshoptimizer v1.1 decoder test vector](https://github.com/zeux/meshoptimizer/blob/v1.1/js/meshopt_decoder.test.js)
(MIT) and the 120-byte [Khronos Box Draco sample buffer](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Box)
(© 2017 Cesium, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), embedded
unchanged as Base64 in the test to keep it offline and deterministic. Attribution
is specified by the [official Box metadata](https://github.com/KhronosGroup/glTF-Sample-Assets/blob/main/Models/Box/README.md).
