// Service worker: recibe los tweets del content script, junta las señales
// (embedding local + Jev), decide y aprende de tus marcas.

import * as db from './lib/db.js';
import { classifyBatch, jevSignature, listModels, PRICE_PER_M_INPUT } from './lib/jev.js';
import { baitType, jevPrior, scoreTweet, trainBrain } from './lib/scorer.js';
import { getSettings } from './lib/settings.js';

const IMPLICIT_POOL = 300; // tweets vistos sin marcar que se usan como "no ragebait" (peso bajo)
const IMPLICIT_MAX_PRIOR = 0.35; // si Jev ya los veía sospechosos, no se usan como negativos
const RETRAIN_EVERY = 40; // reentrenar cada tantos tweets nuevos (refresca los implícitos)
const JEV_CONCURRENCY = 6;
const BATCH_MAX = 8; // posts por consulta a Jev
// Cuánto se espera a que lleguen más antes de mandar. Lo que la página encuentra junto (un scroll)
// llega en pocos milisegundos, así que alcanza con poco. Con 150 ms los tweets quedaban
// difuminados el doble y la lista de X se movía a los saltos. (Medido: una consulta de 8 tarda
// 244 ms y una de 1, 225 ms; la demora la ponía la espera, no el lote.)
const BATCH_WAIT_MS = 30;
const BATCH_MAX_CHARS = 6000; // para que una consulta no quede enorme con posts largos
const EMBED_WAIT_MS = 2500;
const LEGACY_TOKENS_PER_POST = 840; // medido con la API real, de a uno con todas las preguntas

const TIMEOUT = Symbol('timeout');
function withTimeout(p, ms) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(TIMEOUT), ms); })]).finally(() => clearTimeout(t));
}

// ---------------------------------------------------------------- estadísticas

let stats = null;
let statsTimer = null;

async function loadStats() {
  if (stats) return stats;
  const { stats: saved } = await chrome.storage.local.get('stats');
  stats = { tokens: 0, jevCalls: 0, jevErrors: 0, hidden: 0, classified: 0, lastError: null, lastErrorAt: null, ...saved };
  // Para el gráfico de gasto: los posts analizados antes de que cada uno guardara sus tokens se
  // estiman con el promedio de entonces (hasta ahí cada consulta era un post).
  if (stats.legacyPerPost == null) {
    const avg = stats.jevCalls ? stats.tokens / stats.jevCalls : 0;
    stats.legacyPerPost = avg >= 200 && avg <= 2000 ? Math.round(avg) : LEGACY_TOKENS_PER_POST;
    chrome.storage.local.set({ stats });
  }
  return stats;
}

async function bump(patch) {
  await loadStats();
  for (const [k, v] of Object.entries(patch)) {
    stats[k] = typeof v === 'number' && typeof stats[k] === 'number' && !k.startsWith('last') ? stats[k] + v : v;
  }
  clearTimeout(statsTimer);
  statsTimer = setTimeout(() => chrome.storage.local.set({ stats }), 1500);
}

function recordError(err, where) {
  const msg = `${where}: ${err?.message ?? err}`;
  console.warn('[antibait]', msg);
  bump({ lastError: msg, lastErrorAt: Date.now(), ...(where === 'Jev' ? { jevErrors: 1 } : {}) });
}

// ---------------------------------------------------------------- embeddings (documento offscreen)

let offscreenCreating = null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  offscreenCreating ??= chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Correr localmente el modelo de embeddings (transformers.js)',
    })
    .catch((e) => {
      if (!String(e?.message).includes('single offscreen')) throw e;
    })
    .finally(() => { offscreenCreating = null; });
  await offscreenCreating;
}

async function toOffscreen(msg) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
  if (!res?.ok) throw new Error(res?.error ?? 'sin respuesta del modelo de embeddings');
  return res;
}

async function embed(text) {
  const { vector } = await toOffscreen({ type: 'embed', text });
  return Float32Array.from(vector);
}

// ---------------------------------------------------------------- Jev con límite de concurrencia

let jevActive = 0;
const jevQueue = [];

async function jevLimited(fn) {
  if (jevActive >= JEV_CONCURRENCY) await new Promise((r) => jevQueue.push(r));
  jevActive++;
  try {
    return await fn();
  } finally {
    jevActive--;
    jevQueue.shift()?.();
  }
}

// ---------------------------------------------------------------- Jev en lotes
// Los posts que llegan juntos (una página que carga, un scroll) van en una sola consulta:
// cada consulta paga unos 260 tokens fijos y así se reparten. Se manda cuando hay BATCH_MAX,
// o BATCH_WAIT_MS después del primero. Solo se juntan los que se preguntan con la misma
// configuración (clave, modelo, definición propia).

let batch = null;

function jevBatched(text, kind, settings) {
  const key = [settings.apiBase, settings.apiKey, jevSignature(settings)].join('|');
  return new Promise((resolve, reject) => {
    if (batch && (batch.key !== key || batch.chars + text.length > BATCH_MAX_CHARS)) flushBatch();
    batch ??= { key, settings, items: [], chars: 0, timer: setTimeout(flushBatch, BATCH_WAIT_MS) };
    batch.items.push({ text, kind, resolve, reject });
    batch.chars += text.length;
    if (batch.items.length >= BATCH_MAX) flushBatch();
  });
}

function flushBatch() {
  const b = batch;
  batch = null;
  if (!b) return;
  clearTimeout(b.timer);
  jevLimited(() => classifyBatch(b.items, b.settings)).then(
    ({ results, inputTokens }) => {
      bump({ tokens: inputTokens, jevCalls: 1 });
      const share = inputTokens / b.items.length; // lo que le toca a cada post de la consulta
      results.forEach((r, i) => (r instanceof Error ? b.items[i].reject(r) : b.items[i].resolve({ jev: r, tokens: share })));
    },
    (e) => b.items.forEach((it) => it.reject(e)),
  );
}

// ---------------------------------------------------------------- features por tweet (con caché)

const inflight = new Map();
let sinceTrain = 0;
let sincePrune = 0;

function features(tweet, settings) {
  if (inflight.has(tweet.id)) return inflight.get(tweet.id);
  const p = computeFeatures(tweet, settings).finally(() => inflight.delete(tweet.id));
  inflight.set(tweet.id, p);
  return p;
}

async function computeFeatures(tweet, settings) {
  const kind = tweet.kind ?? 'tweet';
  const sig = jevSignature({ ...settings, kind });
  const wantJev = settings.useJev && !!settings.apiKey;
  let row = await db.get('tweets', tweet.id);
  if (row && row.text !== tweet.text) row = null;

  const needEmb = !row?.emb;
  const needJev = wantJev && (!row?.jev || row.jevSig !== sig);
  if (row && !needEmb && !needJev) return row;

  // Si el modelo local todavía se está descargando, no frenamos el feed: decide Jev
  // y el embedding se guarda cuando llegue.
  const embP = needEmb ? embed(tweet.text) : Promise.resolve(row.emb);
  const [embRes, jevRes] = await Promise.allSettled([
    withTimeout(embP, EMBED_WAIT_MS),
    needJev ? jevBatched(tweet.text, kind, settings) : Promise.resolve(null),
  ]);

  const next = {
    ...(row ?? {}),
    id: tweet.id,
    text: tweet.text,
    author: tweet.author ?? '',
    kind,
    site: tweet.site ?? 'x.com',
    url: tweet.url ?? row?.url ?? null,
    authorUrl: tweet.authorUrl ?? row?.authorUrl ?? null,
    ts: row?.ts ?? Date.now(),
    emb: embRes.status === 'fulfilled' ? embRes.value : null,
    jev: row?.jev ?? null,
    jevSig: row?.jevSig ?? null,
  };
  if (embRes.status === 'rejected') {
    if (embRes.reason === TIMEOUT) {
      embP.then(
        async (emb) => { const cur = await db.get('tweets', tweet.id); if (cur && !cur.emb) await db.put('tweets', { ...cur, emb }); },
        (e) => recordError(e, 'Embeddings'),
      );
    } else recordError(embRes.reason, 'Embeddings');
  }
  if (needJev) {
    if (jevRes.status === 'fulfilled') {
      next.jev = jevRes.value.jev;
      next.jevSig = sig;
      next.jevTokens = (row?.jevTokens ?? 0) + jevRes.value.tokens; // para el gráfico de gasto
      next.jevAt = Date.now();
    } else {
      recordError(jevRes.reason, 'Jev');
    }
  }
  next.prior = jevPrior(next.jev);

  if (next.emb || next.jev) {
    await db.put('tweets', next);
    if (!row) onNewTweet();
  }
  return next;
}

function onNewTweet() {
  if (++sinceTrain >= RETRAIN_EVERY) scheduleRetrain();
  if (++sincePrune >= 200) {
    sincePrune = 0;
    db.pruneTweets().catch((e) => recordError(e, 'DB'));
  }
}

// ---------------------------------------------------------------- tu filtro personal

let brain = null;
let brainPromise = null;
let retrainTimer = null;

async function retrain() {
  const [examples, recent] = await Promise.all([db.getAll('examples'), db.recentTweets(IMPLICIT_POOL * 2)]);
  const labeled = new Set(examples.map((e) => e.id));
  const implicit = recent
    .filter((t) => t.emb && !labeled.has(t.id) && (t.prior == null || t.prior < IMPLICIT_MAX_PRIOR))
    .slice(0, IMPLICIT_POOL);
  sinceTrain = 0;
  brain = trainBrain(examples, implicit);
  return brain;
}

function scheduleRetrain() {
  clearTimeout(retrainTimer);
  retrainTimer = setTimeout(() => { brainPromise = retrain(); }, 500);
}

async function getBrain() {
  if (brain) return brain;
  brainPromise ??= retrain();
  return brainPromise;
}

function brainSummary(b) {
  return { nPos: b.nPos, nNeg: b.nNeg, nImplicit: b.nImplicit, trained: !!b.model };
}

// ---------------------------------------------------------------- acciones

async function classify({ tweet }) {
  const settings = await getSettings();
  if (!settings.enabled) return { hide: false, disabled: true };

  const ex = await db.get('examples', tweet.id);
  if (ex) {
    return ex.label === 1
      ? { hide: true, p: 1, labeled: 'rage', reason: 'lo marcaste como ragebait' }
      : { hide: false, p: 0, labeled: 'ok' };
  }

  const row = await features(tweet, settings);
  // Con «ocultar clickbait» apagado, el clickbait no cuenta para decidir (igual se guarda).
  const jev = row.jev && !settings.blockClickbait ? { ...row.jev, clickbait: undefined } : row.jev;
  const r = scoreTweet({ ...row, jev }, await getBrain(), settings.threshold);
  // Contar cada tweet una sola vez aunque X lo vuelva a renderizar
  if (!row.counted || (r.hide && !row.countedHidden)) {
    bump({ classified: row.counted ? 0 : 1, hidden: r.hide && !row.countedHidden ? 1 : 0 });
  }
  // Datos para el panel: la última decisión y lo que se vio del tweet (interacciones, contexto).
  if (row.emb || row.jev) {
    await db.put('tweets', {
      ...row,
      counted: true,
      countedHidden: row.countedHidden || r.hide,
      p: r.p,
      hidden: r.hide,
      lastSeen: Date.now(),
      engagement: tweet.engagement ?? row.engagement ?? null,
      repostedBy: row.repostedBy || tweet.repostedBy || '',
      where: row.where ?? tweet.where ?? null,
    });
  }
  return {
    hide: r.hide,
    p: r.p,
    what: baitType(jev),
    reason: r.reason,
    prior: r.prior,
    pLr: r.pLr,
    jevMissing: settings.useJev && !!settings.apiKey && !row.jev,
  };
}

// Para guardar una marca sí esperamos al embedding (sin él la marca no sirve para aprender).
async function featuresWithEmbedding(tweet, settings) {
  const row = await features(tweet, settings);
  if (row.emb) return row;
  const emb = await embed(tweet.text);
  const cur = (await db.get('tweets', tweet.id)) ?? { ...row, ts: Date.now() };
  const next = { ...cur, emb };
  await db.put('tweets', next);
  return next;
}

async function label({ tweet, label: which }) {
  const settings = await getSettings();
  const row = await featuresWithEmbedding(tweet, settings);
  await db.put('examples', {
    id: tweet.id,
    text: tweet.text,
    author: tweet.author ?? '',
    site: tweet.site ?? 'x.com',
    url: tweet.url ?? null,
    emb: row.emb,
    jev: row.jev,
    label: which === 'rage' ? 1 : 0,
    ts: Date.now(),
  });
  brainPromise = retrain();
  return { ok: true, ...brainSummary(await brainPromise) };
}

// El usuario tocó "Ver" en un tweet ocultado (para el panel: curiosidad / posibles errores).
async function reveal({ id }) {
  const row = await db.get('tweets', id);
  if (row) await db.put('tweets', { ...row, revealed: (row.revealed ?? 0) + 1 });
  return { ok: true };
}

async function unlabel({ id }) {
  await db.del('examples', id);
  brainPromise = retrain();
  return { ok: true, ...brainSummary(await brainPromise) };
}

async function getStats() {
  const [s, b, nTweets, embedder] = await Promise.all([
    loadStats(),
    getBrain(),
    db.count('tweets'),
    embedStatus(),
  ]);
  return {
    ...s,
    ...brainSummary(b),
    nTweets,
    costUsd: (s.tokens / 1e6) * PRICE_PER_M_INPUT,
    pricePerM: PRICE_PER_M_INPUT,
    embedder,
  };
}

async function embedStatus() {
  if (!(await chrome.offscreen.hasDocument())) return { state: 'idle' };
  try {
    return (await toOffscreen({ type: 'status' })).status;
  } catch (e) {
    return { state: 'error', error: String(e?.message ?? e) };
  }
}

async function listExamples() {
  const all = await db.getAll('examples');
  return all
    .sort((a, b) => b.ts - a.ts)
    .map(({ id, text, author, site, label: l, ts, jev }) => ({ id, text, author, site: site ?? 'x.com', label: l, ts, prior: jevPrior(jev) }));
}

async function exportData() {
  const examples = await db.getAll('examples');
  return {
    format: 'antibait/v1',
    exportedAt: new Date().toISOString(),
    examples: examples.map(({ emb, ...rest }) => rest), // los embeddings se recalculan al importar
  };
}

async function importData({ data }) {
  if (data?.format !== 'antibait/v1' || !Array.isArray(data.examples)) throw new Error('Archivo no válido');
  const settings = await getSettings();
  let n = 0;
  for (const ex of data.examples) {
    if (!ex?.id || !ex.text) continue;
    const row = await featuresWithEmbedding({ id: ex.id, text: ex.text, author: ex.author }, settings);
    await db.put('examples', { ...ex, emb: row.emb, jev: row.jev ?? ex.jev ?? null, ts: ex.ts ?? Date.now() });
    n++;
  }
  brainPromise = retrain();
  await brainPromise;
  return { ok: true, imported: n };
}

async function reset({ what }) {
  if (what === 'all' || what === 'examples') await db.clear('examples');
  if (what === 'all' || what === 'tweets') await db.clear('tweets');
  if (what === 'all') {
    stats = null;
    await chrome.storage.local.remove('stats');
  }
  brain = null;
  brainPromise = null;
  return { ok: true };
}

async function testKey() {
  const settings = await getSettings();
  if (!settings.apiKey) return { ok: false, error: 'Falta la clave' };
  try {
    return { ok: true, models: await listModels(settings) };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) };
  }
}

async function warmup() {
  await toOffscreen({ type: 'warmup' });
  return embedStatus();
}

const HANDLERS = {
  classify,
  label,
  unlabel,
  reveal,
  stats: getStats,
  examples: listExamples,
  export: exportData,
  import: importData,
  reset,
  testKey,
  warmup,
  embedStatus,
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false; // mensajes para el documento offscreen
  const handler = HANDLERS[msg.type];
  if (!handler) return false;
  handler(msg).then(sendResponse, (e) => sendResponse({ error: String(e?.message ?? e) }));
  return true;
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
  // Clic derecho → elegir a mano qué es un post en esta página (como «bloquear elemento»)
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'ab-pick',
      title: 'Antibait: elegir posts como este',
      contexts: ['all'],
      documentUrlPatterns: ['http://*/*', 'https://*/*'],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'ab-pick' || tab?.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: 'pick', fromContextMenu: true }, { frameId: info.frameId ?? 0 }).catch(() => {});
});
