import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeMetrics, computeSpend, dominantMechanism } from '../src/lib/metrics.js';

const NOW = new Date('2026-12-07T18:00:00').getTime();
const H = 3600 * 1000;
const jevRage = (k = 'anger', topic = 'politica', target = 'grupo_politico') => ({ anger: 0.5, contempt: 0.5, badFaith: 0.5, bait: 0.5, [k]: 0.95, topic, target });
const jevCalm = (topic = 'tecnologia') => ({ anger: 0.05, contempt: 0.02, badFaith: 0.03, bait: 0.05, topic, target: 'nadie' });
let n = 0;
const tw = (o) => ({ id: String(1000 + n++), text: 't', ts: NOW - 2 * H, p: o.hidden ? 0.9 : 0.1, where: 'inicio', ...o });

test('mecanismo dominante', () => {
  assert.equal(dominantMechanism({ anger: 0.2, contempt: 0.9, badFaith: 0.5, bait: 0.1, topic: 'x' }), 'contempt');
  assert.equal(dominantMechanism(null), null);
});

test('métricas del panel', () => {
  const tweets = [
    tw({ author: '@enojon', hidden: true, jev: jevRage('anger'), engagement: { replies: 80, likes: 40 }, repostedBy: '@amigo' }),
    tw({ author: '@enojon', hidden: true, jev: jevRage('anger'), engagement: { replies: 60, likes: 30 }, revealed: 1 }),
    tw({ author: '@enojon', hidden: false, jev: jevCalm('politica'), engagement: { replies: 2, likes: 50 } }),
    tw({ author: '@burlon', hidden: true, jev: jevRage('contempt', 'deportes', 'fans'), engagement: { replies: 30, likes: 20 }, where: 'respuestas' }),
    tw({ author: '@sano', hidden: false, jev: jevCalm(), engagement: { replies: 1, likes: 100 } }),
    tw({ author: '@sano', hidden: false, jev: jevCalm(), engagement: { replies: 3, likes: 60 } }),
    tw({ author: '@sutil', hidden: false, jev: jevCalm('sociedad'), countedHidden: false }), // marcado 🚫 a mano: se le escapó
    tw({ author: '@falso', hidden: true, countedHidden: true, jev: jevRage('bait', 'cultura', 'persona') }), // marcado 👍: error corregido
    tw({ author: '@viejo', hidden: true, jev: jevRage(), ts: NOW - 40 * 24 * H }), // fuera del período
  ];
  const examples = [
    { id: tweets[0].id, label: 1, ts: NOW - H },
    { id: tweets[6].id, label: 1, ts: NOW - H },
    { id: tweets[7].id, label: 0, ts: NOW - H },
  ];
  const m = computeMetrics(tweets, examples, { since: NOW - 7 * 24 * H, now: NOW });

  assert.equal(m.totals.seen, 8);
  assert.equal(m.totals.rage, 4); // 3 ocultados (sin el 👍) + 1 marcado a mano
  assert.equal(m.totals.confirmed, 1);
  assert.equal(m.totals.corrected, 1);
  assert.equal(m.totals.missed, 1);
  assert.equal(m.totals.revealed, 1);
  assert.equal(m.totals.markedRage, 2);

  assert.equal(m.accounts[0].author, '@enojon');
  assert.equal(m.accounts[0].rage, 2);
  assert.equal(m.accounts[0].seen, 3);
  assert.equal(m.accounts[0].mechanism, 'anger');
  assert.ok(!m.accounts.some((a) => a.author === '@falso' || a.author === '@sano'));

  assert.deepEqual(m.bringers, [{ handle: '@amigo', brought: 1, rage: 1 }]);
  assert.equal(m.mechanisms[0].key, 'anger');
  assert.ok(Math.abs(m.mechanisms.reduce((a, x) => a + x.share, 0) - 1) < 1e-9);

  const pol = m.topics.find((t) => t.key === 'politica');
  assert.equal(pol.seen, 3);
  assert.equal(pol.rage, 2);
  assert.equal(m.targets[0].key, 'grupo_politico');
  assert.equal(m.where.find((w) => w.key === 'respuestas').rage, 1);

  // ragebait: 200, 200, 150 respuestas cada 100 likes; normal: 4, 1, 5 (+ @sutil sin datos)
  assert.equal(m.engagement.rage.repliesPer100Likes, 200);
  assert.equal(m.engagement.normal.repliesPer100Likes, 4);
  assert.equal(m.engagement.multiplier, 50);

  assert.equal(m.byDay.length, 8); // 7 días atrás + hoy
  assert.equal(m.byDay.at(-1).seen, 8);
  assert.equal(m.byHour[new Date(NOW - 2 * H).getHours()].rage, 4);
  assert.equal(m.recent.length, 4);
  assert.match(m.recent[0].url, /^https:\/\/x\.com\/\w+\/status\/\d+$/);
});

test('sin datos', () => {
  const m = computeMetrics([], [], { since: 0, now: NOW });
  assert.equal(m.totals.seen, 0);
  assert.equal(m.totals.rageRate, 0);
  assert.deepEqual(m.byDay, []);
  assert.equal(m.engagement.multiplier, null);
});

test('varios sitios: desglose por sitio, secciones solo de X y links de cada sitio', () => {
  const rows = [
    tw({ author: '@enojon', hidden: true, jev: jevRage('anger') }), // fila vieja: sin site → X
    tw({ author: '@tranqui', jev: jevCalm() }),
    tw({ id: 'web:a', site: 'reddit.com', kind: 'comment', author: 'u/troll', authorUrl: 'https://www.reddit.com/user/troll/', url: 'https://www.reddit.com/r/x/comments/1/', hidden: true, jev: jevRage('contempt'), where: undefined }),
    tw({ id: 'web:b', site: 'reddit.com', kind: 'post', author: 'u/otro', jev: jevCalm(), where: undefined }),
    tw({ id: 'web:c', site: 'infobae.com', kind: 'headline', author: 'infobae.com', authorUrl: 'https://infobae.com/', url: 'https://www.infobae.com/nota/1', hidden: true, jev: { ...jevCalm(), clickbait: 0.95 }, where: undefined }),
  ];
  const m = computeMetrics(rows, [], { now: NOW });
  assert.deepEqual(m.sites.map((s) => [s.key, s.seen, s.rage]), [['x.com', 2, 1], ['reddit.com', 2, 1], ['infobae.com', 1, 1]]);
  // «dónde aparece» es de X: no mete las filas de otros sitios en «otro»
  assert.equal(m.where.reduce((a, w) => a + w.seen, 0), 2);
  assert.ok(m.mechanisms.some((x) => x.key === 'clickbait'));
  const acc = Object.fromEntries(m.accounts.map((a) => [a.author, a]));
  assert.equal(acc['@enojon'].url, 'https://x.com/enojon');
  assert.equal(acc['u/troll'].url, 'https://www.reddit.com/user/troll/');
  assert.equal(acc['u/troll'].site, 'reddit.com');
  const rec = Object.fromEntries(m.recent.map((r) => [r.author, r]));
  assert.match(rec['@enojon'].url, /^https:\/\/x\.com\/enojon\/status\/\d+$/);
  assert.equal(rec['infobae.com'].url, 'https://www.infobae.com/nota/1');
  assert.equal(rec['infobae.com'].kind, 'headline');
});

test('gasto en Jev: por día, por sitio, estimado lo viejo y a cuánto da por mes', () => {
  const D = 24 * H;
  const rows = [
    { id: 'a', ts: NOW - 2 * H, jev: jevCalm(), jevTokens: 600, jevAt: NOW - 2 * H, site: 'x.com' },
    { id: 'b', ts: NOW - 3 * H, jev: jevCalm(), jevTokens: 400, jevAt: NOW - 3 * H, site: 'diario.example' },
    { id: 'c', ts: NOW - D - H, jev: jevCalm() }, // de antes: sin jevTokens, se estima
    { id: 'd', ts: NOW - H, jev: null }, // sin Jev: no cuenta
    { id: 'e', ts: NOW - 10 * D, jev: jevCalm(), jevTokens: 999 }, // fuera del período
  ];
  const sp = computeSpend(rows, { since: NOW - 2 * D, now: NOW, legacyPerPost: 800, pricePerM: 0.042 });
  assert.equal(sp.total.posts, 3);
  assert.equal(sp.total.tokens, 1800);
  assert.equal(sp.total.estimated, 1);
  assert.ok(Math.abs(sp.total.usd - (1800 / 1e6) * 0.042) < 1e-12);
  assert.equal(sp.unit, 'day');
  assert.equal(sp.series.length, 3); // los tres días del período, aunque uno esté vacío
  const today = sp.series.at(-1);
  assert.deepEqual([today.tokens, today.posts, today.estimated], [1000, 2, 0]);
  assert.equal(sp.series.at(-2).estimated, 1);
  assert.deepEqual(sp.bySite.map((s) => s.site), ['x.com', 'diario.example']); // ordenados por gasto (x.com: 600 + 800 estimado)
  assert.ok(sp.monthlyUsd > sp.total.usd);
  assert.equal(sp.perPost, 600);
  // sin consultas
  assert.equal(computeSpend([{ id: 'z', ts: NOW, jev: null }], { now: NOW }).total.posts, 0);
});

test('gasto en Jev por hora y por minuto', () => {
  const M = 60 * 1000;
  const rows = [
    { id: 'a', ts: NOW - 5 * M, jev: jevCalm(), jevTokens: 300, jevAt: NOW - 5 * M },
    { id: 'b', ts: NOW - 5 * M + 20e3, jev: jevCalm(), jevTokens: 200, jevAt: NOW - 5 * M + 20e3 }, // mismo minuto
    { id: 'c', ts: NOW - 3 * H, jev: jevCalm(), jevTokens: 500, jevAt: NOW - 3 * H },
  ];
  // Hoy por hora: desde la medianoche hasta la hora actual (NOW es a las 18:00 → 19 horas)
  const today = new Date(NOW);
  today.setHours(0, 0, 0, 0);
  const byHour = computeSpend(rows, { since: today.getTime(), now: NOW, unit: 'hour' });
  assert.equal(byHour.series.length, 19);
  assert.equal(new Date(byHour.series[0].ts).getHours(), 0);
  assert.equal(byHour.series.find((b) => new Date(b.ts).getHours() === 15).tokens, 500);
  assert.equal(byHour.series.find((b) => new Date(b.ts).getHours() === 17).tokens, 500); // 17:55 y 17:55:20
  // Última hora por minuto: 60 columnas, las dos de 17:55 juntas, la de hace 3 h afuera
  const byMin = computeSpend(rows, { since: NOW - H, now: NOW, unit: 'minute' });
  assert.equal(byMin.series.length, 60);
  assert.equal(byMin.total.posts, 2);
  const m55 = byMin.series.find((b) => new Date(b.ts).getMinutes() === 55);
  assert.deepEqual([m55.posts, m55.tokens], [2, 500]);
  // 7 días por hora: como mucho 168 columnas
  assert.ok(computeSpend(rows, { since: NOW - 6 * 24 * H, now: NOW, unit: 'hour' }).series.length <= 168);
});
