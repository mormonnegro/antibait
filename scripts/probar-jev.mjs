// Prueba tu clave contra la API real de Jev con 32 tweets en español (16 ragebait, 16 tranquilos).
// Uso: poné TYPESAFE_API_KEY=... en .env.local (o como variable de entorno) y corré `npm run probar:jev`.
import { existsSync, readFileSync } from 'node:fs';
import { classifyWithJev, listModels, PRICE_PER_M_INPUT } from '../src/lib/jev.js';
import { jevPrior } from '../src/lib/scorer.js';
import { DATA } from '../test/fixtures/tweets-es.mjs';

if (existsSync('.env.local')) {
  for (const line of readFileSync('.env.local', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?([^"#\n]*)"?/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}
const apiKey = process.env.TYPESAFE_API_KEY;
if (!apiKey) {
  console.error('Falta la clave: creá .env.local con TYPESAFE_API_KEY=tu_clave');
  process.exit(1);
}
const settings = { apiKey, model: process.env.JEV_MODEL ?? 'jev-latest', apiBase: process.env.TYPESAFE_BASE_URL ?? 'https://api.typesafe.ai' };

console.log('Modelos disponibles:', (await listModels(settings)).join(', '));

const items = Object.entries(DATA).flatMap(([topic, sets]) =>
  Object.entries(sets).flatMap(([kind, texts]) => texts.map((text) => ({ topic, rage: kind === 'rage', text }))));

let tokens = 0;
const t0 = Date.now();
const results = [];
for (let i = 0; i < items.length; i += 4) {
  const batch = items.slice(i, i + 4);
  results.push(...(await Promise.all(batch.map(async (it) => {
    const t1 = Date.now();
    const r = await classifyWithJev(it.text, settings);
    tokens += r.inputTokens;
    return { ...it, ...r, ms: Date.now() - t1, prior: jevPrior(r.jev) };
  }))));
}

const pct = (x) => `${Math.round(x * 100)}%`.padStart(4);
console.log('\n tema       tipo   enojo despr. mala_fe cebo  →  prior  ms   tweet');
for (const r of results) {
  const j = r.jev;
  console.log(` ${r.topic.padEnd(10)} ${r.rage ? 'RAGE ' : 'calmo'} ${pct(j.anger)}  ${pct(j.contempt)}  ${pct(j.badFaith)}   ${pct(j.bait)} → ${pct(r.prior)} ${String(r.ms).padStart(4)}  ${r.text.slice(0, 50)}…`);
}

console.log('\nAcierto según el umbral (oculta si prior ≥ umbral):');
for (const th of [0.5, 0.6, 0.7, 0.8]) {
  const tp = results.filter((r) => r.rage && r.prior >= th).length;
  const fp = results.filter((r) => !r.rage && r.prior >= th).length;
  const ok = results.filter((r) => (r.prior >= th) === r.rage).length;
  console.log(`  ${pct(th)}: ${ok}/${results.length} bien · oculta ${tp}/16 ragebait · oculta por error ${fp}/16 tranquilos`);
}
const lat = results.map((r) => r.ms).sort((a, b) => a - b);
console.log(`\nModelo: ${results[0].model} · latencia mediana ${lat[lat.length >> 1]} ms (máx ${lat.at(-1)} ms) · ${tokens} tokens · US$${((tokens / 1e6) * PRICE_PER_M_INPUT).toFixed(6)} · total ${((Date.now() - t0) / 1000).toFixed(1)}s`);
