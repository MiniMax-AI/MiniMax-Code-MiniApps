# OCR components

The four files in `miniapp/client/vendor/` are third-party resources. CleanShare serves them from the installed plugin only when the user requests OCR. The viewer and redaction rules do not use a hosted service. The OCR data files contain recognition models, not user data.

- [tesseract.js-core 6.1.2](https://www.npmjs.com/package/tesseract.js-core/v/6.1.2), Apache-2.0: `tesseract-core-lstm.js` and `tesseract-core-lstm.wasm` are the unmodified non-SIMD LSTM build. [Core sources](https://github.com/naptha/tesseract.js-core/tree/v6.1.2). Based on [Tesseract OCR](https://github.com/tesseract-ocr/tesseract), including the Tesseract.js fork and [Leptonica](https://github.com/DanBloomberg/leptonica).
- The English and Simplified Chinese data are the decompressed `4.0.0_best_int` files from `@tesseract.js-data/eng` and `@tesseract.js-data/chi_sim`, both npm version 1.0.0. No JS from those packages is used. The [trained data repository](https://github.com/naptha/tessdata/tree/gh-pages) carries Apache-2.0. The npm wrappers credit Balearica and jeromewu and declare MIT.
- See [Apache License 2.0](LICENSE-APACHE-2.0.txt) and [additional notices](OCR-NOTICES.txt) for Leptonica, IJG JPEG, GIFLIB, libpng, libtiff, libwebp, zlib, OpenLibm and Emscripten. This software is based in part on the work of the Independent JPEG Group.

## SHA-256 of the distributed artifacts

```
48a3ee8e00924cb8c7f0cc0d099b1318fea120af56b3ee8fb3a70dd2311806c2  tesseract-core-lstm.js
220e2e87551edccb85519796a170469f8ab2a8055216789e3b8b1ada18b7bc2b  tesseract-core-lstm.wasm
5dc5d8d640a212c9d6184921ba103b186f50e0fed9ee716c53e6b312b400d747  eng.traineddata
9784f7c917c546424b690fcde708ce1f604a4393d08bb51ddab146d7d7c794e6  chi_sim.traineddata
```
