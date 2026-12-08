// Cerebro del filtro: combina las respuestas de Jev con tu memoria personal
// (embeddings de lo que marcaste) y una regresión logística que aprende de tus marcas.
// Todo es puro (sin APIs de Chrome) para poder testearlo con node.

export const JEV_KEYS = ['anger', 'contempt', 'badFaith', 'bait', 'clickbait', 'custom'];
export const FEATURE_NAMES = [...JEV_KEYS, 'knnPos', 'knnNeg', 'dir'];

// Similitud a partir de la cual un tweet se considera "casi el mismo" que uno marcado
// (copypastas, el mismo texto reposteado por otra cuenta).
export const NEAR_DUP = 0.95;
const KNN_K = 3;
const IMPLICIT_WEIGHT = 0.25;
const L2 = 0.05;

export function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function normalize(v) {
  const n = Math.sqrt(dot(v, v)) || 1;
  const out = new Float64Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

// Lo que dice Jev sin saber nada de vos: ragebait = busca enojo + algo manipulador.
export function jevPrior(jev) {
  if (!jev) return null;
  const manip = Math.max(jev.contempt ?? 0, jev.badFaith ?? 0, jev.bait ?? 0);
  let base = 0.5 * (jev.anger ?? 0) + 0.5 * manip;
  // Clickbait (titulares y posts fuera de X): solo, sin bronca, también es bait.
  if (jev.clickbait != null) base = Math.max(base, 0.9 * jev.clickbait);
  return jev.custom == null ? base : Math.max(base, jev.custom);
}

// Memoria: positivos = lo que marcaste como ragebait; negativos = lo que marcaste OK
// + tweets que pasaron por tu feed sin marcar (peso bajo, "implícitos").
export function buildMemory(items) {
  const dim = items.find((x) => x.emb)?.emb.length ?? 0;
  const mem = { pos: [], neg: [], sumPos: new Float64Array(dim), sumNeg: new Float64Array(dim), dim };
  for (const it of items) {
    if (!it.emb) continue;
    const e = { id: it.id, emb: it.emb };
    const [list, sum] = it.label === 1 ? [mem.pos, mem.sumPos] : [mem.neg, mem.sumNeg];
    list.push(e);
    for (let i = 0; i < dim; i++) sum[i] += it.emb[i];
  }
  return mem;
}

function topKMean(emb, list, excludeId, k) {
  const top = [];
  let max = -Infinity;
  for (const e of list) {
    if (e.id === excludeId) continue;
    const s = dot(emb, e.emb);
    if (s > max) max = s;
    if (top.length < k) {
      top.push(s);
      top.sort((a, b) => b - a);
    } else if (s > top[k - 1]) {
      top[k - 1] = s;
      top.sort((a, b) => b - a);
    }
  }
  if (!top.length) return { mean: null, max: null };
  return { mean: top.reduce((a, b) => a + b, 0) / top.length, max };
}

// Features de similitud. `self` (si viene, con su id) se excluye de la memoria: leave-one-out
// para entrenar sin trampa, y para no compararse consigo mismo al re-puntuar un tweet ya visto.
export function simFeatures(emb, mem, self = null) {
  const exId = self?.id ?? null;
  const pos = topKMean(emb, mem.pos, exId, KNN_K);
  const neg = topKMean(emb, mem.neg, exId, KNN_K);

  // Dirección "ragebait vs. resto" (centroide positivo menos centroide negativo).
  // Captura el estilo de forma más global que los vecinos, y no depende tanto del tema.
  let dir = null;
  let nPos = mem.pos.length;
  let nNeg = mem.neg.length;
  const selfIsPos = exId != null && mem.pos.some((e) => e.id === exId);
  const selfIsNeg = exId != null && mem.neg.some((e) => e.id === exId);
  if (selfIsPos) nPos -= 1;
  if (selfIsNeg) nNeg -= 1;
  if (nPos > 0 && nNeg > 0) {
    const d = new Float64Array(mem.dim);
    for (let i = 0; i < mem.dim; i++) {
      const sp = mem.sumPos[i] - (selfIsPos ? emb[i] : 0);
      const sn = mem.sumNeg[i] - (selfIsNeg ? emb[i] : 0);
      d[i] = sp / nPos - sn / nNeg;
    }
    dir = dot(emb, normalize(d));
  }
  return { knnPos: pos.mean, knnNeg: neg.mean, maxPos: pos.max, dir };
}

export function featureRow(jev, sims) {
  return [
    ...JEV_KEYS.map((k) => (jev && jev[k] != null ? jev[k] : null)),
    sims?.knnPos ?? null,
    sims?.knnNeg ?? null,
    sims?.dir ?? null,
  ];
}

// Regresión logística con L2, clases balanceadas e imputación por la media (valores faltantes = 0
// después de estandarizar). Con 8 features alcanzan pocas decenas de marcas.
export function trainLogistic(rows, labels, weights, { iters = 600, lr = 0.5, l2 = L2 } = {}) {
  const d = rows[0].length;
  const mean = new Array(d).fill(0);
  const std = new Array(d).fill(0);
  const cnt = new Array(d).fill(0);
  for (const r of rows) r.forEach((v, j) => { if (v != null) { mean[j] += v; cnt[j]++; } });
  for (let j = 0; j < d; j++) mean[j] = cnt[j] ? mean[j] / cnt[j] : 0;
  for (const r of rows) r.forEach((v, j) => { if (v != null) std[j] += (v - mean[j]) ** 2; });
  for (let j = 0; j < d; j++) std[j] = cnt[j] > 1 ? Math.sqrt(std[j] / cnt[j]) : 0;

  const X = rows.map((r) => r.map((v, j) => (v == null || std[j] < 1e-6 ? 0 : (v - mean[j]) / std[j])));

  // Balanceo: cada clase suma el mismo peso total.
  let wPos = 0;
  let wNeg = 0;
  labels.forEach((y, i) => { if (y === 1) wPos += weights[i]; else wNeg += weights[i]; });
  const total = wPos + wNeg;
  const sw = labels.map((y, i) => weights[i] * (y === 1 ? total / (2 * wPos) : total / (2 * wNeg)));

  const w = new Array(d).fill(0);
  let b = 0;
  for (let it = 0; it < iters; it++) {
    const gw = new Array(d).fill(0);
    let gb = 0;
    for (let i = 0; i < X.length; i++) {
      const err = (sigmoid(b + dot(w, X[i])) - labels[i]) * sw[i];
      for (let j = 0; j < d; j++) gw[j] += err * X[i][j];
      gb += err;
    }
    for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] / total + l2 * w[j]);
    b -= lr * (gb / total);
  }
  return { w, b, mean, std };
}

export function predict(model, row) {
  let z = model.b;
  for (let j = 0; j < row.length; j++) {
    const v = row[j];
    if (v == null || model.std[j] < 1e-6) continue;
    z += model.w[j] * ((v - model.mean[j]) / model.std[j]);
  }
  return sigmoid(z);
}

// explicit: [{id, emb, jev, label: 1|0}]  implicit: [{id, emb, jev}] (tweets vistos sin marcar)
export function trainBrain(explicit, implicit = []) {
  const labeled = new Set(explicit.map((e) => e.id));
  const imp = implicit.filter((t) => t.emb && !labeled.has(t.id)).map((t) => ({ ...t, label: 0, implicit: true }));
  const items = [...explicit.filter((e) => e.emb), ...imp];
  const mem = buildMemory(items);
  const nPos = explicit.filter((e) => e.label === 1).length;
  const nNegExplicit = explicit.filter((e) => e.label !== 1).length;
  const brain = { mem, model: null, nPos, nNeg: nNegExplicit, nImplicit: imp.length, nExplicit: explicit.length };

  const posRows = items.filter((x) => x.label === 1).length;
  const negRows = items.length - posRows;
  if (posRows < 3 || negRows < 5 || nPos + nNegExplicit < 5) return brain;

  const rows = items.map((x) => featureRow(x.jev, simFeatures(x.emb, mem, x)));
  const labels = items.map((x) => x.label);
  const weights = items.map((x) => (x.implicit ? IMPLICIT_WEIGHT : 1));
  brain.model = trainLogistic(rows, labels, weights);
  return brain;
}

// Decide sobre un tweet. Devuelve la probabilidad final y de dónde salió.
export function scoreTweet({ id = null, jev, emb }, brain, threshold = 0.7) {
  const prior = jevPrior(jev);
  const sims = emb && brain?.mem && (brain.mem.pos.length || brain.mem.neg.length) ? simFeatures(emb, brain.mem, { id }) : null;
  const pLr = brain?.model && sims ? predict(brain.model, featureRow(jev, sims)) : null;
  const n = brain?.nExplicit ?? 0;

  // Cuantas más marcas tuyas, más pesa tu filtro personal frente a la opinión genérica de Jev.
  const w = pLr == null ? 0 : Math.min(0.85, n / 40);
  let p;
  if (prior != null && pLr != null) p = (1 - w) * prior + w * pLr;
  else if (prior != null) p = prior;
  else if (pLr != null && n >= 10) p = pLr;
  else p = 0;

  const nearDup = sims?.maxPos != null && sims.maxPos >= NEAR_DUP;
  if (nearDup) p = Math.max(p, 0.99);

  return { p, hide: p >= threshold, prior, pLr, w, nearDup, reason: explain({ jev, prior, pLr, w, nearDup }) };
}

const JEV_LABELS = {
  anger: 'busca enojo',
  contempt: 'desprecio/insulto',
  badFaith: 'mala fe',
  bait: 'cebo de interacción',
  clickbait: 'clickbait',
  custom: 'tu definición',
};

// ¿Es más clickbait o más ragebait? Para el texto del aviso ("probable clickbait de…").
export function baitType(jev) {
  if (!jev || jev.clickbait == null) return 'ragebait';
  const rage = 0.5 * (jev.anger ?? 0) + 0.5 * Math.max(jev.contempt ?? 0, jev.badFaith ?? 0, jev.bait ?? 0);
  return 0.9 * jev.clickbait > rage ? 'clickbait' : 'ragebait';
}

export function explain({ jev, pLr, w, nearDup }) {
  const parts = [];
  if (nearDup) parts.push('casi idéntico a uno que marcaste');
  if (jev) {
    const sig = JEV_KEYS.filter((k) => (jev[k] ?? 0) >= 0.6)
      .sort((a, b) => jev[b] - jev[a])
      .map((k) => `${JEV_LABELS[k]} ${Math.round(jev[k] * 100)}%`);
    if (sig.length) parts.push(`Jev: ${sig.join(', ')}`);
  }
  if (pLr != null && w >= 0.2) parts.push(`tu filtro: ${Math.round(pLr * 100)}%`);
  return parts.join(' · ');
}
