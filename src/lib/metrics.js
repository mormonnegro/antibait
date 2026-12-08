// Métricas del panel. Función pura sobre las filas de IndexedDB (testeable con node).
//
// Qué cuenta como bait (ragebait o clickbait) para el panel:
//   - lo que marcaste 🚫 (siempre), nunca lo que marcaste 👍;
//   - si no lo marcaste, lo que el filtro decidió ocultar la última vez que lo vio.

export const MECHANISMS = {
  anger: 'Busca enojo',
  contempt: 'Desprecio o insulto',
  badFaith: 'Mala fe',
  bait: 'Cebo de interacción',
  clickbait: 'Clickbait',
  custom: 'Tu definición',
};
export const TOPIC_LABELS = {
  politica: 'Política',
  economia: 'Economía',
  deportes: 'Deportes',
  tecnologia: 'Tecnología',
  sociedad: 'Sociedad',
  cultura: 'Cultura y famosos',
  internacional: 'Internacional',
  personal: 'Vida personal y humor',
  otro: 'Otros temas',
};
export const TARGET_LABELS = {
  nadie: 'Nadie en particular',
  grupo_politico: 'Un partido o sus votantes',
  persona: 'Una persona concreta',
  fans: 'Fans de un equipo, marca o artista',
  identidad: 'Un grupo por género, religión, origen o edad',
  instituciones: 'Medios, instituciones o "la élite"',
  otro: 'Otro grupo',
};
export const WHERE_LABELS = {
  inicio: 'Inicio',
  respuestas: 'Respuestas de un post',
  busqueda: 'Búsqueda y Explorar',
  perfil: 'Perfiles',
  listas: 'Listas',
  notificaciones: 'Notificaciones',
  otro: 'Otras secciones',
};

const DAY_MS = 24 * 3600 * 1000;
const MIN_ENGAGEMENT = 10; // respuestas + likes mínimos para que el ratio signifique algo

const dayKey = (ts) => new Date(ts).toLocaleDateString('en-CA'); // YYYY-MM-DD local
const rate = (a, b) => (b ? a / b : 0);

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// El mecanismo que más pesa en un tweet (según Jev).
export function dominantMechanism(jev) {
  if (!jev) return null;
  let best = null;
  for (const k of Object.keys(MECHANISMS)) {
    if (typeof jev[k] === 'number' && (best == null || jev[k] > jev[best])) best = k;
  }
  return best;
}

function countBy(list, keyFn) {
  const m = new Map();
  for (const x of list) {
    const k = keyFn(x);
    if (k == null || k === '') continue;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

const top = (map) => [...map.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

// Las filas viejas (antes de los demás sitios) son todas de X.
export const siteOf = (r) => (r.site === 'twitter.com' ? 'x.com' : r.site ?? 'x.com');

// Link a la cuenta: el que guardó el content script, o el perfil de X para las filas viejas.
export function authorUrlOf(r) {
  if (r.authorUrl) return r.authorUrl;
  if (siteOf(r) === 'x.com' && r.author?.startsWith('@')) return `https://x.com/${r.author.slice(1)}`;
  return null;
}

function postUrlOf(r) {
  if (r.url) return r.url;
  if (siteOf(r) === 'x.com' && r.author?.startsWith('@') && /^\d+$/.test(r.id)) return `https://x.com/${r.author.slice(1)}/status/${r.id}`;
  return null;
}

export function computeMetrics(tweets, examples, { since = 0, now = Date.now() } = {}) {
  const labels = new Map(examples.map((e) => [e.id, e.label]));
  const rows = tweets
    .filter((t) => (t.ts ?? 0) >= since && (t.ts ?? 0) <= now)
    .map((t) => {
      const label = labels.get(t.id);
      const autoHidden = !!(t.hidden ?? t.countedHidden);
      return { ...t, site: siteOf(t), label, autoHidden, rage: label === 1 || (label !== 0 && autoHidden), mech: dominantMechanism(t.jev) };
    });
  const rage = rows.filter((r) => r.rage);
  const labeledInPeriod = examples.filter((e) => (e.ts ?? 0) >= since);

  // ---- totales y precisión del filtro
  const totals = {
    seen: rows.length,
    rage: rage.length,
    rageRate: rate(rage.length, rows.length),
    autoHidden: rows.filter((r) => r.autoHidden).length,
    markedRage: labeledInPeriod.filter((e) => e.label === 1).length,
    markedOk: labeledInPeriod.filter((e) => e.label === 0).length,
    confirmed: rows.filter((r) => r.autoHidden && r.label === 1).length, // lo ocultó y coincidiste
    corrected: rows.filter((r) => (r.autoHidden || r.countedHidden) && r.label === 0).length, // "No era bait"
    missed: rows.filter((r) => r.label === 1 && !r.countedHidden && !r.autoHidden).length, // se le escapó
    revealed: rows.filter((r) => r.autoHidden && r.revealed > 0).length, // lo ocultó y quisiste verlo igual
  };

  // ---- por día (desde el primer día con datos o el inicio del período)
  const byDay = [];
  if (rows.length) {
    // Con un período elegido se muestran todos sus días (los vacíos también); con "Todo", desde el primer dato.
    const start = new Date(since || rows.reduce((m, r) => Math.min(m, r.ts), Infinity));
    start.setHours(0, 0, 0, 0);
    const days = new Map();
    for (let t = start.getTime(); t <= now; t += DAY_MS) days.set(dayKey(t), { day: dayKey(t), ts: t, seen: 0, rage: 0 });
    for (const r of rows) {
      const d = days.get(dayKey(r.ts));
      if (!d) continue;
      d.seen++;
      if (r.rage) d.rage++;
    }
    byDay.push(...[...days.values()].slice(-31));
  }

  // ---- por hora del día
  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, seen: 0, rage: 0 }));
  for (const r of rows) {
    const h = byHour[new Date(r.ts).getHours()];
    h.seen++;
    if (r.rage) h.rage++;
  }

  // ---- cuentas (en X, @usuario; en Reddit, u/usuario; en un diario o buscador, el dominio)
  const byAuthor = new Map();
  for (const r of rows) {
    if (!r.author) continue;
    const key = `${r.site}|${r.author}`;
    const a = byAuthor.get(key) ?? { author: r.author, site: r.site, url: null, seen: 0, rage: 0, mechs: new Map(), topics: new Map(), pSum: 0 };
    a.seen++;
    a.url ??= authorUrlOf(r);
    if (r.rage) {
      a.rage++;
      if (r.mech) a.mechs.set(r.mech, (a.mechs.get(r.mech) ?? 0) + 1);
      if (r.jev?.topic) a.topics.set(r.jev.topic, (a.topics.get(r.jev.topic) ?? 0) + 1);
    }
    a.pSum += r.p ?? 0;
    byAuthor.set(key, a);
  }
  const accounts = [...byAuthor.values()]
    .filter((a) => a.rage > 0)
    .map((a) => ({ author: a.author, site: a.site, url: a.url, seen: a.seen, rage: a.rage, rate: rate(a.rage, a.seen), mechanism: top(a.mechs), topic: top(a.topics) }))
    .sort((a, b) => b.rage - a.rage || b.rate - a.rate || a.author.localeCompare(b.author));

  // ---- quién te lo trae al feed (reposts)
  const byBringer = new Map();
  for (const r of rows) {
    if (!r.repostedBy) continue;
    const b = byBringer.get(r.repostedBy) ?? { handle: r.repostedBy, brought: 0, rage: 0 };
    b.brought++;
    if (r.rage) b.rage++;
    byBringer.set(r.repostedBy, b);
  }
  const bringers = [...byBringer.values()].filter((b) => b.rage > 0).sort((a, b) => b.rage - a.rage || b.brought - a.brought);

  // ---- tipo de ragebait: mecanismo dominante entre lo que fue ragebait
  const mechCounts = countBy(rage, (r) => r.mech);
  const mechTotal = [...mechCounts.values()].reduce((a, b) => a + b, 0);
  const mechanisms = Object.keys(MECHANISMS)
    .filter((k) => mechCounts.has(k))
    .map((k) => ({ key: k, label: MECHANISMS[k], count: mechCounts.get(k), share: rate(mechCounts.get(k), mechTotal) }))
    .sort((a, b) => b.count - a.count);

  // ---- temas: qué proporción de cada tema es ragebait
  const topicMap = new Map();
  for (const r of rows) {
    const k = r.jev?.topic;
    if (!k) continue;
    const t = topicMap.get(k) ?? { key: k, label: TOPIC_LABELS[k] ?? k, seen: 0, rage: 0 };
    t.seen++;
    if (r.rage) t.rage++;
    topicMap.set(k, t);
  }
  const topics = [...topicMap.values()]
    .map((t) => ({ ...t, rate: rate(t.rage, t.seen) }))
    .sort((a, b) => b.rage - a.rage || b.rate - a.rate);

  // ---- a quién apunta el ragebait
  const targetCounts = countBy(rage, (r) => r.jev?.target);
  const targetTotal = [...targetCounts.values()].reduce((a, b) => a + b, 0);
  const targets = [...targetCounts.entries()]
    .map(([k, count]) => ({ key: k, label: TARGET_LABELS[k] ?? k, count, share: rate(count, targetTotal) }))
    .sort((a, b) => b.count - a.count);

  // ---- en qué sitios
  const siteMap = new Map();
  for (const r of rows) {
    const s = siteMap.get(r.site) ?? { key: r.site, label: r.site, seen: 0, rage: 0 };
    s.seen++;
    if (r.rage) s.rage++;
    siteMap.set(r.site, s);
  }
  const sites = [...siteMap.values()].map((s) => ({ ...s, rate: rate(s.rage, s.seen) })).sort((a, b) => b.seen - a.seen);

  // ---- dónde aparece dentro de X (inicio, respuestas, búsqueda…)
  const whereMap = new Map();
  for (const r of rows) {
    if (r.site !== 'x.com') continue;
    const k = r.where ?? 'otro';
    const w = whereMap.get(k) ?? { key: k, label: WHERE_LABELS[k] ?? k, seen: 0, rage: 0 };
    w.seen++;
    if (r.rage) w.rage++;
    whereMap.set(k, w);
  }
  const where = [...whereMap.values()].map((w) => ({ ...w, rate: rate(w.rage, w.seen) })).sort((a, b) => b.seen - a.seen);

  // ---- interacciones: respuestas por cada 100 likes (el "ratio")
  const ratioOf = (r) => {
    const e = r.engagement;
    if (!e || e.likes == null || e.replies == null || e.likes + e.replies < MIN_ENGAGEMENT) return null;
    return (100 * e.replies) / Math.max(e.likes, 1);
  };
  const rageRatios = rage.map(ratioOf).filter((x) => x != null);
  const normalRatios = rows.filter((r) => !r.rage).map(ratioOf).filter((x) => x != null);
  const engagement = {
    rage: { n: rageRatios.length, repliesPer100Likes: median(rageRatios) },
    normal: { n: normalRatios.length, repliesPer100Likes: median(normalRatios) },
  };
  engagement.multiplier =
    engagement.rage.n >= 3 && engagement.normal.n >= 3 && engagement.normal.repliesPer100Likes > 0
      ? engagement.rage.repliesPer100Likes / engagement.normal.repliesPer100Likes
      : null;

  // ---- últimos ragebait
  const recent = [...rage]
    .sort((a, b) => (b.lastSeen ?? b.ts) - (a.lastSeen ?? a.ts))
    .slice(0, 20)
    .map((r) => ({
      id: r.id,
      site: r.site,
      kind: r.kind ?? 'tweet',
      author: r.author,
      authorUrl: authorUrlOf(r),
      text: r.text,
      p: r.p ?? null,
      ts: r.lastSeen ?? r.ts,
      marked: r.label === 1,
      mechanism: r.mech,
      topic: r.jev?.topic ?? null,
      target: r.jev?.target ?? null,
      url: postUrlOf(r),
    }));

  return { totals, byDay, byHour, accounts, bringers, mechanisms, topics, targets, sites, where, engagement, recent };
}

// Gasto en Jev del período: por minuto, hora o día (unit) y por sitio, y a cuánto da por mes.
// Cada post guarda su parte de los tokens de la consulta en la que fue (jevTokens) y cuándo
// (jevAt). Los analizados antes de que se guardara eso se estiman con legacyPerPost.
const UNIT_MS = { minute: 60e3, hour: 3600e3, day: DAY_MS };
const MAX_BUCKETS = { minute: 60, hour: 7 * 24, day: 31 };
function floorTo(ts, unit) {
  const d = new Date(ts);
  if (unit === 'day') d.setHours(0, 0, 0, 0);
  else if (unit === 'hour') d.setMinutes(0, 0, 0);
  else d.setSeconds(0, 0);
  return d.getTime();
}
// El siguiente intervalo (los días, por el calendario: no siempre duran 24 h)
const nextOf = (t, unit) => (unit === 'day' ? floorTo(t + 1.5 * DAY_MS, 'day') : t + UNIT_MS[unit]);

export function computeSpend(tweets, { since = 0, now = Date.now(), legacyPerPost = 840, pricePerM = 0.042, unit = 'day' } = {}) {
  const usd = (tokens) => (tokens / 1e6) * pricePerM;
  const rows = [];
  for (const t of tweets) {
    if (!t.jev) continue;
    const at = t.jevAt ?? t.ts ?? 0;
    if (at < since || at > now) continue;
    const estimated = t.jevTokens == null;
    rows.push({ at, site: siteOf(t), tokens: estimated ? legacyPerPost : t.jevTokens, estimated });
  }
  const total = { tokens: 0, posts: rows.length, estimated: 0 };
  for (const r of rows) {
    total.tokens += r.tokens;
    if (r.estimated) total.estimated++;
  }
  total.usd = usd(total.tokens);
  if (!rows.length) return { total, unit, series: [], bySite: [], monthlyUsd: 0, perPost: 0 };

  // Todos los intervalos del período (los vacíos también); con «todo», desde el primero con gasto.
  // Hasta 60 minutos, 7 días de horas o 31 días.
  const first = rows.reduce((m, r) => Math.min(m, r.at), Infinity);
  const buckets = new Map();
  for (let t = floorTo(since || first, unit); t <= now; t = nextOf(t, unit)) buckets.set(t, { ts: t, tokens: 0, posts: 0, estimated: 0 });
  for (const r of rows) {
    const b = buckets.get(floorTo(r.at, unit));
    if (!b) continue;
    b.tokens += r.tokens;
    b.posts++;
    if (r.estimated) b.estimated++;
  }
  const series = [...buckets.values()].slice(-MAX_BUCKETS[unit]).map((b) => ({ ...b, usd: usd(b.tokens) }));

  const sites = new Map();
  for (const r of rows) {
    const s = sites.get(r.site) ?? { site: r.site, tokens: 0, posts: 0 };
    s.tokens += r.tokens;
    s.posts++;
    sites.set(r.site, s);
  }
  const bySite = [...sites.values()].sort((a, b) => b.tokens - a.tokens).map((s) => ({ ...s, usd: usd(s.tokens), share: s.tokens / total.tokens }));

  // A este ritmo: lo gastado por día desde el primer gasto del período, como mínimo un día
  // (si instalaste hace 2 días, «7 días» no divide por 7)
  const from = new Date(Math.max(since, first));
  from.setHours(0, 0, 0, 0);
  const elapsedDays = Math.max(1, (now - from.getTime()) / DAY_MS);
  return { total, unit, series, bySite, monthlyUsd: (total.usd / elapsedDays) * 30, perPost: total.tokens / total.posts };
}
