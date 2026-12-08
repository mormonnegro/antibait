import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baitType, jevPrior, normalize, scoreTweet, trainBrain, NEAR_DUP } from '../src/lib/scorer.js';

// Embeddings sintéticos: 4 dimensiones de tema + 2 de tono + ruido.
// Es el caso difícil de los embeddings: dos tweets del mismo tema se parecen más
// entre sí que dos tweets con el mismo tono.
const TOPICS = { politica: 0, futbol: 1, tech: 2, cocina: 3 };
let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32) - 0.5;
function emb(topic, rage) {
  const v = new Array(16).fill(0).map(() => rand() * 0.35);
  v[TOPICS[topic]] += 1.0;
  v[4] += rage ? 0.55 : 0;
  v[5] += rage ? 0 : 0.55;
  return Float32Array.from(normalize(v));
}
let n = 0;
const ex = (topic, rage, label) => ({ id: `e${n++}`, emb: emb(topic, rage), jev: null, label });

test('jevPrior: enojo + algo manipulador', () => {
  assert.equal(jevPrior(null), null);
  assert.ok(jevPrior({ anger: 0.9, contempt: 0.8, badFaith: 0.7, bait: 0.6 }) > 0.8);
  assert.ok(jevPrior({ anger: 0.1, contempt: 0.05, badFaith: 0.1, bait: 0.05 }) < 0.15);
  // Una queja con enojo pero sin desprecio ni mala fe no llega al umbral por defecto
  assert.ok(jevPrior({ anger: 0.7, contempt: 0.1, badFaith: 0.1, bait: 0.2 }) < 0.7);
  // Tu definición puede subirlo
  assert.ok(jevPrior({ anger: 0.2, contempt: 0.1, badFaith: 0.1, bait: 0.1, custom: 0.9 }) >= 0.9);
});

test('clickbait: un titular que esconde el dato se oculta aunque no busque enojo', () => {
  const calm = { anger: 0.05, contempt: 0.02, badFaith: 0.05, bait: 0.1 };
  assert.ok(jevPrior({ ...calm, clickbait: 0.9 }) >= 0.8);
  assert.ok(jevPrior({ ...calm, clickbait: 0.1 }) < 0.15);
  assert.equal(baitType({ ...calm, clickbait: 0.9 }), 'clickbait');
  assert.equal(baitType({ anger: 0.9, contempt: 0.9, badFaith: 0.5, bait: 0.5, clickbait: 0.3 }), 'ragebait');
  assert.equal(baitType({ anger: 0.9, contempt: 0.9 }), 'ragebait'); // tweets: no se pregunta
  assert.equal(baitType(null), 'ragebait');
});

test('sin marcas ni Jev no oculta nada', () => {
  const brain = trainBrain([], []);
  const r = scoreTweet({ id: 'x', emb: emb('politica', true), jev: null }, brain);
  assert.equal(r.hide, false);
  assert.equal(r.p, 0);
});

test('con pocas marcas no entrena, pero detecta casi-duplicados', () => {
  const rage = ex('politica', true, 1);
  const brain = trainBrain([rage, ex('tech', false, 0)], []);
  assert.equal(brain.model, null);
  const copia = { id: 'copia', emb: rage.emb, jev: null };
  const r = scoreTweet(copia, brain);
  assert.ok(r.nearDup && r.hide, 'un tweet idéntico a uno marcado se oculta');
  assert.match(r.reason, /casi idéntico/);
  assert.ok(NEAR_DUP < 1);
});

test('aprende el TONO, no el tema (sin Jev)', () => {
  const explicit = [
    ex('politica', true, 1), ex('politica', true, 1), ex('politica', true, 1),
    ex('futbol', true, 1), ex('futbol', true, 1), ex('politica', true, 1),
    ex('politica', false, 0), ex('politica', false, 0), ex('tech', false, 0),
    ex('futbol', false, 0), ex('cocina', false, 0), ex('politica', false, 0),
  ];
  const implicit = [];
  for (const t of Object.keys(TOPICS)) for (let i = 0; i < 8; i++) implicit.push({ id: `i${n++}`, emb: emb(t, false), jev: null });
  const brain = trainBrain(explicit, implicit);
  assert.ok(brain.model, 'entrenó');

  const p = (topic, rage) => scoreTweet({ id: `q${n++}`, emb: emb(topic, rage), jev: null }, brain).p;
  const avg = (topic, rage) => Array.from({ length: 20 }, () => p(topic, rage)).reduce((a, b) => a + b) / 20;

  const politicaCalma = avg('politica', false);
  const politicaRage = avg('politica', true);
  const techRage = avg('tech', true); // tema que nunca marcaste como ragebait
  console.log({ politicaCalma, politicaRage, techRage });
  assert.ok(politicaCalma < 0.4, 'política tranquila NO se oculta aunque marcaste mucha política');
  assert.ok(politicaRage > 0.7, 'política con rage se oculta');
  assert.ok(techRage > 0.5, 'generaliza el tono a otros temas');
  assert.ok(techRage > politicaCalma + 0.3);
});

test('mezcla Jev con el filtro personal según cuántas marcas tengas', () => {
  const jevRage = { anger: 0.9, contempt: 0.8, badFaith: 0.8, bait: 0.7 };
  const jevCalm = { anger: 0.1, contempt: 0.05, badFaith: 0.1, bait: 0.1 };
  const explicit = [];
  for (let i = 0; i < 6; i++) explicit.push({ ...ex('politica', true, 1), jev: jevRage });
  for (let i = 0; i < 6; i++) explicit.push({ ...ex('politica', false, 0), jev: jevCalm });
  const brain = trainBrain(explicit, []);
  assert.ok(brain.model);
  const r = scoreTweet({ id: 'z', emb: emb('futbol', true), jev: jevRage }, brain, 0.7);
  assert.ok(r.w > 0 && r.w <= 0.85);
  assert.ok(r.hide);
  assert.match(r.reason, /Jev: busca enojo 90%/);
  const ok = scoreTweet({ id: 'w', emb: emb('futbol', false), jev: jevCalm }, brain, 0.7);
  assert.equal(ok.hide, false);
});

test('al re-puntuar un tweet que está en la memoria no se compara consigo mismo', () => {
  const imp = { id: 'visto', emb: emb('politica', true), jev: null };
  const explicit = [ex('politica', true, 1), ex('politica', true, 1), ex('futbol', true, 1),
    ex('tech', false, 0), ex('cocina', false, 0), ex('futbol', false, 0)];
  const implicit = [imp, ...Array.from({ length: 6 }, () => ({ id: `i${n++}`, emb: emb('cocina', false), jev: null }))];
  const brain = trainBrain(explicit, implicit);
  const asSelf = scoreTweet(imp, brain);
  const asNew = scoreTweet({ ...imp, id: 'otro' }, brain);
  assert.ok(asSelf.pLr > asNew.pLr - 1e-9, 'excluirse a sí mismo no debe bajar el puntaje');
});
