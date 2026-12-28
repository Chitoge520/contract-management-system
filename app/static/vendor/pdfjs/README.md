PDF.js 6.5.438 (Mozilla, Apache-2.0), files copied unchanged from the npm package `pdfjs-dist` (legacy build); only the
source map comments are removed. The contract page uses it to show PDF originals, so the preview does not depend on the
PDF viewer of the browser. `wasm/` holds only the JavaScript versions of the image decoders: the page's
Content-Security-Policy does not allow WebAssembly.
To update: `npm pack pdfjs-dist`, copy the same files, check a scanned PDF, a Chinese PDF and the page jump.
