// Arma la extensión en dist/ (cargala en chrome://extensions → "Cargar descomprimida").
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const out = 'dist';

rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/ort`, { recursive: true });

for (const f of ['manifest.json', 'content.css', 'ui.css', 'options.html', 'popup.html', 'offscreen.html', 'dashboard.html', 'dashboard.css', 'icons']) {
  cpSync(`src/${f}`, `${out}/${f}`, { recursive: true });
}
// Runtime de ONNX (WASM) servido desde la extensión: las extensiones MV3 no pueden cargar código remoto.
for (const f of ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) {
  cpSync(`node_modules/onnxruntime-web/dist/${f}`, `${out}/ort/${f}`);
}

const common = { bundle: true, target: 'chrome116', platform: 'browser', logLevel: 'info', legalComments: 'none' };
const builds = [
  { ...common, entryPoints: ['src/background.js'], outfile: `${out}/background.js`, format: 'esm' },
  { ...common, entryPoints: ['src/offscreen.js'], outfile: `${out}/offscreen.js`, format: 'esm', minify: true },
  { ...common, entryPoints: ['src/content/index.js'], outfile: `${out}/content.js`, format: 'iife' },
  { ...common, entryPoints: ['src/options.js'], outfile: `${out}/options.js`, format: 'esm' },
  { ...common, entryPoints: ['src/popup.js'], outfile: `${out}/popup.js`, format: 'esm' },
  { ...common, entryPoints: ['src/dashboard.js'], outfile: `${out}/dashboard.js`, format: 'esm' },
];

if (watch) {
  for (const b of builds) await (await esbuild.context(b)).watch();
  console.log('Mirando cambios… (los archivos estáticos solo se copian al arrancar)');
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
}
