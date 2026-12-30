// One image per worker. Nothing in the OCR filesystem outlives this worker.
importScripts('/assets/vendor/tesseract-core-lstm.js');

async function asset(name) {
  const res = await fetch('/assets/vendor/' + name, { mode: 'same-origin', redirect: 'error', cache: 'no-store' });
  if (!res.ok) throw new Error('OCR resource unavailable');
  return new Uint8Array(await res.arrayBuffer());
}

self.onmessage = async ({ data }) => {
  try {
    const [wasmBinary, eng, zh] = await Promise.all([
      asset('tesseract-core-lstm.wasm'), asset('eng.traineddata'), asset('chi_sim.traineddata'),
    ]);
    const core = await TesseractCore({ wasmBinary, print() {}, printErr() {} });
    core.FS.writeFile('/eng.traineddata', eng);
    core.FS.writeFile('/chi_sim.traineddata', zh);
    core.FS.writeFile('/input', new Uint8Array(data));
    const api = new core.TessBaseAPI();
    try {
      if (api.Init(null, 'eng+chi_sim', 1) !== 0) throw new Error('init');
      api.SetVariable('tessedit_pageseg_mode', '11'); // Sparse screen text, not a page of prose.
      api.SetVariable('user_defined_dpi', '180');
      if (api.SetImageFile(1, 0) === 1 || api.Recognize(null) !== 0) throw new Error('recognition');
      self.postMessage({ tsv: api.GetTSVText(0) });
    } finally {
      api.End();
      core.destroy(api);
    }
  } catch {
    self.postMessage({ error: true });
  }
};
