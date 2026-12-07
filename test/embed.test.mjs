// Prueba con el modelo real (multilingual-e5-small) y tweets en español inventados.
// Entrena con 3 temas y evalúa en un 4º tema que nunca vio: ¿aprende el tono o solo el tema?
import { pipeline } from '@huggingface/transformers';
import { dot, scoreTweet, trainBrain } from '../src/lib/scorer.js';
import { DATA } from './fixtures/tweets-es.mjs';

console.log('Cargando Xenova/multilingual-e5-small (la primera vez descarga ~118 MB)…');
const t0 = Date.now();
const extractor = await pipeline('feature-extraction', 'Xenova/multilingual-e5-small', { dtype: 'q8' });
console.log(`Modelo listo en ${((Date.now() - t0) / 1000).toFixed(1)}s`);

const rows = [];
let id = 0;
for (const [topic, sets] of Object.entries(DATA)) {
  for (const [kind, texts] of Object.entries(sets)) {
    for (const text of texts) {
      const t1 = performance.now();
      const out = await extractor(`query: ${text}`, { pooling: 'mean', normalize: true });
      rows.push({ id: `t${id++}`, topic, rage: kind === 'rage', text, emb: Float32Array.from(out.data), ms: performance.now() - t1 });
    }
  }
}
console.log(`Dimensiones: ${rows[0].emb.length} · ${(rows.reduce((a, r) => a + r.ms, 0) / rows.length).toFixed(1)} ms por tweet`);

// ¿Los embeddings agrupan por tema o por tono?
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pairs = { mismoTema: [], mismoTono: [] };
for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
  const s = dot(rows[i].emb, rows[j].emb);
  if (rows[i].topic === rows[j].topic && rows[i].rage !== rows[j].rage) pairs.mismoTema.push(s);
  if (rows[i].topic !== rows[j].topic && rows[i].rage === rows[j].rage) pairs.mismoTono.push(s);
}
console.log(`Similitud media · mismo tema, distinto tono: ${mean(pairs.mismoTema).toFixed(3)} · distinto tema, mismo tono: ${mean(pairs.mismoTono).toFixed(3)}`);

// Leave-one-topic-out: entrena con 3 temas, evalúa en el que no vio.
let correct = 0;
let total = 0;
for (const held of Object.keys(DATA)) {
  const train = rows.filter((r) => r.topic !== held).map((r) => ({ id: r.id, emb: r.emb, jev: null, label: r.rage ? 1 : 0 }));
  const brain = trainBrain(train, []);
  const test = rows.filter((r) => r.topic === held);
  const res = test.map((r) => ({ ...r, p: scoreTweet({ id: r.id, emb: r.emb, jev: null }, brain, 0.5).pLr }));
  const acc = res.filter((r) => (r.p >= 0.5) === r.rage).length;
  correct += acc;
  total += res.length;
  const fmt = (xs) => xs.map((r) => r.p.toFixed(2)).join(' ');
  console.log(`  ${held.padEnd(9)} (no visto) · rage: ${fmt(res.filter((r) => r.rage))} · calmos: ${fmt(res.filter((r) => !r.rage))} · ${acc}/${res.length}`);
}
console.log(`Acierto en temas no vistos, solo embeddings: ${correct}/${total} (${Math.round((100 * correct) / total)}%)`);
