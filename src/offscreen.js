// Documento offscreen: corre el modelo de embeddings en local con transformers.js (WASM).
// Va acá y no en el service worker porque ONNX Runtime necesita import() dinámico,
// que los service workers no permiten.

import { env, pipeline } from '@huggingface/transformers';

// Modelo multilingüe (español incluido), 384 dimensiones, ~118 MB cuantizado.
// Se descarga una sola vez de Hugging Face y queda en caché del navegador.
const MODEL = 'Xenova/multilingual-e5-small';

env.allowLocalModels = false;
env.useWasmCache = false; // importar el runtime desde la extensión (la CSP no deja usar blob:)
env.backends.onnx.wasm.wasmPaths = {
  mjs: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify.mjs'),
  wasm: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify.wasm'),
};
env.backends.onnx.wasm.numThreads = 1; // sin SharedArrayBuffer en páginas de extensión

const status = { state: 'idle', progress: 0, model: MODEL, error: null };
const fileProgress = new Map();
let extractorPromise = null;

function getExtractor() {
  extractorPromise ??= (async () => {
    status.state = 'loading';
    const ex = await pipeline('feature-extraction', MODEL, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: (p) => {
        if (p.status === 'progress' && p.file && p.total) {
          fileProgress.set(p.file, { loaded: p.loaded, total: p.total });
          let loaded = 0;
          let total = 0;
          for (const f of fileProgress.values()) { loaded += f.loaded; total += f.total; }
          status.progress = total ? loaded / total : 0;
        }
      },
    });
    status.state = 'ready';
    status.progress = 1;
    return ex;
  })().catch((e) => {
    status.state = 'error';
    status.error = String(e?.message ?? e);
    extractorPromise = null;
    throw e;
  });
  return extractorPromise;
}

async function embed(text) {
  const extractor = await getExtractor();
  // e5 espera el prefijo "query: " para comparaciones simétricas.
  const out = await extractor(`query: ${text}`, { pooling: 'mean', normalize: true });
  return Array.from(out.data);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  const reply = (p) => p.then((r) => sendResponse({ ok: true, ...r }), (e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
  switch (msg.type) {
    case 'embed':
      reply(embed(msg.text).then((vector) => ({ vector })));
      return true;
    case 'warmup':
      reply(getExtractor().then(() => ({ status })));
      return true;
    case 'status':
      sendResponse({ ok: true, status });
      return false;
    default:
      return false;
  }
});
