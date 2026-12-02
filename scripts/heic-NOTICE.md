# HEIC decoder notice

`libheif-bundle-<hash>.mjs` in this folder is third-party software, served unmodified (byte for byte the
file published on npm) from the app origin so that HEIC/HEIF photos are decoded entirely in the browser.
It is loaded only when a HEIC photo is converted, by `heic.worker-<hash>.js`, as a separate file: it can be
replaced by another build of the same library.

| File | Source | License |
| --- | --- | --- |
| `libheif-bundle-<hash>.mjs` | [libheif-js](https://github.com/catdad-experiments/libheif-js) 1.23.5, `libheif-wasm/libheif-bundle.mjs` (npm `libheif-js@1.23.5`): [libheif](https://github.com/strukturag/libheif) with the [libde265](https://github.com/strukturag/libde265) HEVC decoder, compiled to WebAssembly (inlined) | LGPL-3.0 (`libheif-js.LICENSE.txt`; libheif's own licence texts, LGPL-3.0 with the GPL-3.0 it refers to and MIT, in `libheif.LICENSE.txt`) |

Source code: https://github.com/catdad-experiments/libheif-js/tree/v1.23.5,
https://github.com/strukturag/libheif and https://github.com/strukturag/libde265.

GNU LGPL 3.0: https://www.gnu.org/licenses/lgpl-3.0.html
