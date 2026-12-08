// Panel de métricas. Lee IndexedDB directamente (misma extensión) y dibuja todo con HTML/SVG.
import * as db from './lib/db.js';
import { computeMetrics, computeSpend, MECHANISMS, TARGET_LABELS, TOPIC_LABELS } from './lib/metrics.js';

const DAY = 864e5;
const nf = new Intl.NumberFormat('es-AR');
const compact = new Intl.NumberFormat('es-AR', { notation: 'compact', maximumFractionDigits: 1 });
const pct = (x, digits = 0) => new Intl.NumberFormat('es-AR', { style: 'percent', maximumFractionDigits: digits }).format(x);
const usd = (x, tiny = 'menos de US$ 0,0001') => (x > 0 && x < 0.00005 ? tiny : `US$ ${new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: x < 1 ? 4 : 2 }).format(x)}`);
const startOfDay = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };

// spend: de a cuánto se agrupa el gráfico de gasto en cada período
const PERIODS = {
  '1h': { label: 'en la última hora', since: () => Date.now() - 3600e3, spend: 'minute' },
  hoy: { label: 'hoy', since: () => startOfDay(Date.now()), spend: 'hour' },
  '7d': { label: 'en los últimos 7 días', since: () => startOfDay(Date.now() - 6 * DAY), spend: 'hour' },
  '30d': { label: 'en los últimos 30 días', since: () => startOfDay(Date.now() - 29 * DAY), spend: 'day' },
  todo: { label: 'desde que usás Antibait', since: () => 0, spend: 'day' },
};
let period = PERIODS[localStorage.getItem('ab-period')] ? localStorage.getItem('ab-period') : '7d';

const app = document.getElementById('app');
const tip = document.getElementById('tip');
let charts = []; // gráficos que dependen del ancho: se redibujan al cambiar el tamaño

// ---------------------------------------------------------------- DOM (siempre textContent: los posts son datos no confiables)

function el(tag, attrs = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v);
  }
  for (const c of children) if (c != null && c !== false) n.append(c);
  return n;
}
const SVG = 'http://www.w3.org/2000/svg';
function sv(tag, attrs = {}, text) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
}

// ---------------------------------------------------------------- tooltip

function placeTip(x, y) {
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  tip.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - w - 8))}px`;
  tip.style.top = `${y + h + 22 > innerHeight ? y - h - 12 : y + 16}px`;
}
function bindTip(node, value, label) {
  const show = () => {
    tip.replaceChildren(el('b', { text: value }), document.createTextNode(label));
    tip.hidden = false;
  };
  node.addEventListener('pointerenter', (e) => { show(); placeTip(e.clientX, e.clientY); });
  node.addEventListener('pointermove', (e) => placeTip(e.clientX, e.clientY));
  node.addEventListener('pointerleave', () => { tip.hidden = true; });
  node.addEventListener('focus', () => { show(); const r = node.getBoundingClientRect(); placeTip(r.left + r.width / 2, r.top); });
  node.addEventListener('blur', () => { tip.hidden = true; });
}

// ---------------------------------------------------------------- piezas

function card(title, sub, body, { wide = false } = {}) {
  return el('section', { class: `card${wide ? ' wide' : ''}` }, [el('h2', { text: title }), sub ? el('p', { class: 'sub', text: sub }) : null, body]);
}
const empty = (text) => el('p', { class: 'empty', text });

function tile(label, value, sub) {
  return el('div', { class: 'tile' }, [el('div', { class: 'tile-label', text: label }), el('div', { class: 'tile-value', text: value }), sub ? el('div', { class: 'tile-sub', text: sub }) : null]);
}

// Barras horizontales. meter=true: la barra es una fracción de su propio total (pista de fondo).
function hbars(rows, { meter = false } = {}) {
  const wrap = el('div', { class: 'hbars' });
  for (const r of rows) {
    const bar = el('span', { class: `hb-bar${r.neutral ? ' neutral' : ''}${r.tone ? ` ${r.tone}` : ''}`, style: `width:${(Math.max(0, Math.min(1, r.frac)) * 100).toFixed(2)}%` });
    const track = el('span', { class: `hb-track${meter ? ' meter' : ''}`, tabindex: '0', role: 'img', 'aria-label': `${r.label}: ${r.tipValue}. ${r.tipLabel ?? ''}` }, [bar]);
    bindTip(track, r.tipValue, r.tipLabel ?? r.label);
    wrap.append(el('div', { class: 'hb-row' }, [
      el('span', { class: 'hb-label', text: r.label, title: r.label }),
      track,
      el('span', { class: 'hb-value' }, [el('b', { text: r.valueText }), r.extra ? ` ${r.extra}` : null]),
    ]));
  }
  return wrap;
}

// Para montos chicos (US$ 0,004): 1, 2, 4 o 5 por la potencia de 10 que corresponda, así la
// marca del medio también es redonda (0,001 y no 0,00125)
function niceUp(v) {
  if (!(v > 0)) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 4, 5, 10]) if (m * exp >= v * (1 - 1e-9)) return m * exp;
  return 10 * exp;
}
const money = new Intl.NumberFormat('es-AR', { maximumSignificantDigits: 2 });

function niceMax(v) {
  if (v <= 4) return Math.max(1, Math.ceil(v));
  const exp = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 4, 5, 10]) if (m * exp >= v) return m * exp;
  return 10 * exp;
}

// Columnas (una serie: el bait, o el gasto con tone 'spend'). Cada columna tiene su zona de
// hover/foco más grande que la marca. Con nice/tick se usa para montos chicos (no cantidades).
function columns(items, { value, xLabel, labelEvery, labelAt, tipValue, tipLabel, ariaLabel, nice, tick = compact.format, padL = 34, tone }) {
  const div = el('div', { class: `cols${tone ? ` ${tone}` : ''}` });
  const draw = (W) => {
    if (!W) return;
    const H = 180;
    const pad = { l: padL, r: 6, t: 10, b: 24 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;
    const vals = items.map(value);
    const max = nice ? nice(Math.max(...vals)) : niceMax(Math.max(...vals, 1));
    const ticks = nice || max % 2 === 0 ? [0, max / 2, max] : [0, max];
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': ariaLabel });
    const y = (v) => pad.t + plotH - (v / max) * plotH;
    for (const t of ticks) {
      if (t > 0) svg.append(sv('line', { class: 'grid-line', x1: pad.l, x2: W - pad.r, y1: y(t), y2: y(t) }));
      svg.append(sv('text', { class: 'tick', x: pad.l - 8, y: y(t) + 4, 'text-anchor': 'end' }, tick(t)));
    }
    const band = plotW / items.length;
    // Columnas finas cuando son muchas (168 horas): siempre queda un espacio de 2 px entre ellas
    const colW = Math.min(24, Math.max(2, Math.min(band * 0.62, band - 2)));
    const every = labelEvery ?? Math.max(1, Math.ceil(items.length / Math.max(1, Math.floor(plotW / 46))));
    items.forEach((it, i) => {
      const v = vals[i];
      const x0 = pad.l + band * i;
      const hit = sv('rect', { class: 'hit', x: x0, y: pad.t, width: band, height: plotH, tabindex: '0', 'aria-label': `${tipLabel(it)}: ${tipValue(it)}` });
      bindTip(hit, tipValue(it), tipLabel(it));
      svg.append(hit);
      if (v > 0) {
        const h = (v / max) * plotH;
        const x = x0 + (band - colW) / 2;
        const top = pad.t + plotH - h;
        const base = pad.t + plotH;
        const r = Math.min(4, colW / 2, h);
        svg.append(sv('path', { class: 'col', d: `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + colW - r}Q${x + colW},${top} ${x + colW},${top + r}V${base}Z` }));
      } else svg.append(sv('g'));
      if (labelAt ? labelAt(it, i) : i % every === 0) svg.append(sv('text', { class: 'tick', x: x0 + band / 2, y: H - 6, 'text-anchor': 'middle' }, xLabel(it)));
    });
    svg.append(sv('line', { class: 'baseline', x1: pad.l, x2: W - pad.r, y1: pad.t + plotH, y2: pad.t + plotH }));
    div.replaceChildren(svg);
  };
  charts.push(() => draw(div.clientWidth));
  return div;
}

// Tabla alternativa para los gráficos de columnas (todo valor accesible sin hover).
function tableView(head, rows) {
  return el('details', { class: 'table-view' }, [
    el('summary', { text: 'Ver como tabla' }),
    el('table', {}, [
      el('thead', {}, [el('tr', {}, head.map((h, i) => el('th', { class: i ? 'n' : null, text: h })))]),
      el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c, i) => el('td', { class: i ? 'n' : null, text: c }))))),
    ]),
  ]);
}

// ---------------------------------------------------------------- secciones

const weekday = new Intl.DateTimeFormat('es-AR', { weekday: 'short', day: 'numeric' });
const longDay = new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
const ago = (ts) => {
  const s = (Date.now() - ts) / 1000;
  if (s < 3600) return `hace ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return `hace ${Math.round(s / 86400)} d`;
};

function sectionDays(m) {
  if (!m.byDay.length) return card('Bait por día', null, empty('Sin datos en este período.'));
  const tipValue = (d) => `${nf.format(d.rage)} bait`;
  const tipLabel = (d) => `${longDay.format(d.ts)} · de ${nf.format(d.seen)} vistos (${pct(d.seen ? d.rage / d.seen : 0, 1)})`;
  return card('Bait por día', 'Cuántos posts bait te aparecieron cada día', el('div', {}, [
    columns(m.byDay, { value: (d) => d.rage, xLabel: (d) => weekday.format(d.ts), tipValue, tipLabel, ariaLabel: 'Bait por día' }),
    tableView(['Día', 'Bait', 'Vistos', '%'], m.byDay.map((d) => [longDay.format(d.ts), nf.format(d.rage), nf.format(d.seen), pct(d.seen ? d.rage / d.seen : 0, 1)])),
  ]));
}

// Gasto en Jev (columnas azules, para no confundirlo con el bait) y por sitio. El detalle sigue
// al período elegido arriba: la última hora por minuto, hoy y 7 días por hora, el resto por día.
const clock = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const SPEND_UNITS = {
  minute: {
    name: 'Minuto',
    per: 'por minuto',
    at: (b) => new Date(b.ts).getMinutes() % 10 === 0, // 10:00, 10:10…
    x: (b) => clock.format(b.ts),
    when: (b) => `${clock.format(b.ts)} h`,
  },
  hour: {
    name: 'Hora',
    per: 'por hora',
    // hoy: una marca cada 3 horas; 7 días: una por día, a la medianoche
    at: (b, n) => { const h = new Date(b.ts).getHours(); return n > 48 ? h === 0 : h % 3 === 0; },
    x: (b, n) => (n > 48 ? weekday.format(b.ts) : `${new Date(b.ts).getHours()} h`),
    when: (b) => { const h = new Date(b.ts).getHours(); return `${longDay.format(b.ts)}, de ${h} a ${h + 1} h`; },
  },
  day: {
    name: 'Día',
    per: 'por día',
    x: (b) => weekday.format(b.ts),
    when: (b) => longDay.format(b.ts),
  },
};

function sectionSpend(sp, p) {
  if (!sp.total.posts) return card('Gasto en Jev', null, empty(`No hubo consultas a Jev ${p.label}.`), { wide: true });
  const u = SPEND_UNITS[sp.unit];
  const n = sp.series.length;
  const tipValue = (b) => (b.posts ? usd(b.usd) : 'Sin consultas');
  const tipLabel = (b) => `${u.when(b)} · ${nf.format(b.posts)} posts · ${compact.format(Math.round(b.tokens))} tokens${b.estimated ? ' · estimado' : ''}`;
  const rate = sp.unit === 'minute' ? '' : ` A este ritmo, unos ${usd(sp.monthlyUsd)} por mes.`;
  const sub = `${usd(sp.total.usd)} ${p.label} en ${nf.format(sp.total.posts)} posts.${rate}`;
  const notes = [`En dólares, ${u.per}. Promedio: ${nf.format(Math.round(sp.perPost))} tokens por post.`];
  if (sp.total.estimated) notes.push(`${nf.format(sp.total.estimated)} posts analizados antes de que se guardara el gasto de cada uno están estimados con el promedio de entonces.`);
  // En la tabla, con minutos u horas, solo los intervalos en que hubo gasto
  const rows = sp.unit === 'day' ? sp.series : sp.series.filter((b) => b.posts);
  const top = sp.bySite[0]?.tokens || 1;
  return card('Gasto en Jev', sub, el('div', { class: 'spend-grid' }, [
    el('div', {}, [
      columns(sp.series, {
        value: (b) => b.usd,
        xLabel: (b) => u.x(b, n),
        labelAt: u.at ? (b) => u.at(b, n) : undefined,
        tipValue,
        tipLabel,
        ariaLabel: `Gasto en Jev ${u.per}, en dólares`,
        nice: niceUp,
        tick: (v) => money.format(v),
        padL: 48,
        tone: 'spend',
      }),
      el('p', { class: 'note', text: notes.join(' ') }),
      tableView([u.name, 'Gasto', 'Posts', 'Tokens'], rows.map((b) => [u.when(b) + (b.estimated ? ' (estimado)' : ''), usd(b.usd), nf.format(b.posts), nf.format(Math.round(b.tokens))])),
    ]),
    el('div', { class: 'spend-side' }, [
      el('h3', { class: 'mini', text: 'Por sitio' }),
      hbars(sp.bySite.slice(0, 6).map((x) => ({
        label: x.site,
        frac: x.tokens / top,
        valueText: usd(x.usd, '< US$ 0,0001'),
        extra: pct(x.share),
        tipValue: usd(x.usd),
        tipLabel: `${x.site} · ${nf.format(x.posts)} posts · ${pct(x.share)} del gasto`,
        tone: 'spend',
      }))),
    ]),
  ]), { wide: true });
}

function sectionHours(m) {
  if (!m.totals.rage) return card('A qué hora aparece', null, empty('Sin bait en este período.'));
  const peak = [...m.byHour].sort((a, b) => b.rage - a.rage)[0];
  return card('A qué hora aparece', `El pico es a las ${peak.hour} h (${nf.format(peak.rage)} bait)`, el('div', {}, [
    columns(m.byHour, {
      value: (h) => h.rage,
      xLabel: (h) => `${h.hour} h`,
      labelEvery: 3,
      tipValue: (h) => `${nf.format(h.rage)} bait`,
      tipLabel: (h) => `de ${h.hour} a ${h.hour + 1} h · de ${nf.format(h.seen)} vistos`,
      ariaLabel: 'Bait por hora del día',
    }),
    tableView(['Hora', 'Bait', 'Vistos'], m.byHour.filter((h) => h.seen).map((h) => [`${h.hour} h`, nf.format(h.rage), nf.format(h.seen)])),
  ]));
}

function sectionAccounts(m) {
  const list = m.accounts.slice(0, 15);
  if (!list.length) return card('Cuentas con más bait', null, empty('Ninguna cuenta con bait en este período.'), { wide: true });
  const max = list[0].rage;
  const rows = list.map((a, i) => {
    const track = el('span', { class: 'hb-track' }, [el('span', { class: 'hb-bar', style: `width:${((a.rage / max) * 100).toFixed(1)}%` })]);
    return el('tr', {}, [
      el('td', { class: 'n muted', text: String(i + 1) }),
      el('td', {}, [
        a.url ? el('a', { href: a.url, target: '_blank', rel: 'noopener', text: a.author }) : el('span', { text: a.author }),
        a.site !== 'x.com' && a.author !== a.site ? el('span', { class: 'muted', text: ` · ${a.site}` }) : null,
      ]),
      el('td', {}, [el('div', { class: 'inline-bar' }, [track, el('b', { class: 'num', text: nf.format(a.rage) })])]),
      el('td', { class: 'n', text: nf.format(a.seen) }),
      el('td', { class: 'n', text: pct(a.rate) }),
      el('td', {}, [a.mechanism ? el('span', { class: 'chip', text: MECHANISMS[a.mechanism] }) : null]),
      el('td', {}, [a.topic ? el('span', { class: 'chip', text: TOPIC_LABELS[a.topic] ?? a.topic }) : null]),
    ]);
  });
  return card('Cuentas con más bait', 'Quiénes te mostraron más bait, y qué parte de lo que publican lo es', el('div', { style: 'overflow-x:auto' }, [
    el('table', {}, [
      el('thead', {}, [el('tr', {}, ['', 'Cuenta', 'Bait', 'Vistos', '% bait', 'Tipo principal', 'Tema principal'].map((h, i) => el('th', { class: [0, 3, 4].includes(i) ? 'n' : null, text: h })))]),
      el('tbody', {}, rows),
    ]),
  ]), { wide: true });
}

function rankedShare(list, labelOf) {
  const max = Math.max(...list.map((x) => x.count));
  return hbars(list.map((x) => ({
    label: labelOf(x),
    frac: x.count / max,
    valueText: pct(x.share),
    extra: `(${nf.format(x.count)})`,
    tipValue: `${pct(x.share, 1)} del bait`,
    tipLabel: `${labelOf(x)} · ${nf.format(x.count)} posts`,
  })));
}

function sectionMechanisms(m) {
  if (!m.mechanisms.length) return card('Qué tipo de bait', null, empty('Hace falta Jev para saber el tipo.'));
  return card('Qué tipo de bait', 'La táctica que más pesa en cada post, según Jev', rankedShare(m.mechanisms, (x) => x.label));
}

function sectionTargets(m) {
  if (!m.targets.length) return card('A quién apunta', null, empty('Sin datos todavía (se mide en los posts nuevos).'));
  return card('A quién apunta', 'Contra quién va el bait que te llega', rankedShare(m.targets, (x) => x.label));
}

function sectionTopics(m) {
  const list = m.topics.filter((t) => t.seen >= 3 && t.rage > 0);
  if (!list.length) return card('Temas', null, empty('Sin datos todavía (se mide en los posts nuevos).'));
  return card('Temas', 'Qué parte de cada tema que ves es bait', hbars(list.map((t) => ({
    label: t.label,
    frac: t.rate,
    valueText: pct(t.rate),
    extra: `${nf.format(t.rage)} de ${nf.format(t.seen)}`,
    tipValue: `${pct(t.rate, 1)} es bait`,
    tipLabel: `${t.label} · ${nf.format(t.rage)} de ${nf.format(t.seen)} posts`,
  })), { meter: true }));
}

function sectionSites(m) {
  const list = m.sites.filter((x) => x.seen >= 3).slice(0, 10);
  if (list.length < 2) return null; // con un solo sitio no dice nada
  return card('En qué sitios', 'Qué parte de lo que ves en cada sitio es bait', hbars(list.map((x) => ({
    label: x.label,
    frac: x.rate,
    valueText: pct(x.rate),
    extra: `${nf.format(x.rage)} de ${nf.format(x.seen)}`,
    tipValue: `${pct(x.rate, 1)} es bait`,
    tipLabel: `${x.label} · ${nf.format(x.rage)} de ${nf.format(x.seen)} posts`,
  })), { meter: true }));
}

function sectionWhere(m) {
  const list = m.where.filter((w) => w.seen >= 3);
  if (!list.length) return null; // solo se mide en X
  return card('Dónde aparece en X', 'Qué parte de lo que ves en cada sección de X es bait', hbars(list.map((w) => ({
    label: w.label,
    frac: w.rate,
    valueText: pct(w.rate),
    extra: `${nf.format(w.rage)} de ${nf.format(w.seen)}`,
    tipValue: `${pct(w.rate, 1)} es bait`,
    tipLabel: `${w.label} · ${nf.format(w.rage)} de ${nf.format(w.seen)} posts`,
  })), { meter: true }));
}

function sectionBringers(m) {
  const list = m.bringers.slice(0, 8);
  if (!list.length) return card('Quién te lo trae al feed', null, empty('Ningún bait te llegó por un repost en este período.'));
  const max = list[0].rage;
  return card('Quién te lo trae al feed', 'Cuentas que seguís y repostean bait de otros', hbars(list.map((b) => ({
    label: b.handle,
    frac: b.rage / max,
    valueText: nf.format(b.rage),
    extra: `de ${nf.format(b.brought)} reposts`,
    tipValue: `${nf.format(b.rage)} bait reposteados`,
    tipLabel: `${b.handle} · ${nf.format(b.brought)} reposts que viste`,
  }))));
}

function sectionRatio(m) {
  const e = m.engagement;
  if (e.multiplier == null) {
    return card('El ratio', null, empty('Hacen falta al menos 3 posts bait y 3 normales con respuestas y likes visibles.'));
  }
  const fmt = (x) => new Intl.NumberFormat('es-AR', { maximumFractionDigits: x < 10 ? 1 : 0 }).format(x);
  const max = Math.max(e.rage.repliesPer100Likes, e.normal.repliesPer100Likes);
  const more = e.multiplier >= 1;
  const similar = e.multiplier > 0.9 && e.multiplier < 1.1;
  return card('El ratio', 'Respuestas por cada 100 likes (mediana). Mucha respuesta y poco like suele ser pelea, no apoyo.', el('div', {}, [
    el('div', { class: 'ratio-hero' }, [
      el('span', { class: 'big', text: similar ? '≈' : `${fmt(more ? e.multiplier : 1 / e.multiplier)}×` }),
      el('span', { class: 'muted', text: similar ? 'el bait y lo demás reciben respuestas parecidas por like' : more ? 'más respuestas por like en el bait' : 'menos respuestas por like en el bait' }),
    ]),
    hbars([
      { label: 'Bait', frac: e.rage.repliesPer100Likes / max, valueText: fmt(e.rage.repliesPer100Likes), extra: 'resp. c/100 likes', tipValue: `${fmt(e.rage.repliesPer100Likes)} respuestas cada 100 likes`, tipLabel: `Bait · mediana de ${nf.format(e.rage.n)} posts` },
      { label: 'Lo demás', neutral: true, frac: e.normal.repliesPer100Likes / max, valueText: fmt(e.normal.repliesPer100Likes), extra: 'resp. c/100 likes', tipValue: `${fmt(e.normal.repliesPer100Likes)} respuestas cada 100 likes`, tipLabel: `Posts normales · mediana de ${nf.format(e.normal.n)} posts` },
    ]),
  ]));
}

function sectionFilter(m) {
  const t = m.totals;
  const reviewed = t.confirmed + t.corrected;
  const sub = reviewed
    ? `De los que ocultó y después marcaste, acertó ${pct(t.confirmed / reviewed)} (${nf.format(t.confirmed)} de ${nf.format(reviewed)}).`
    : 'Marcá 🚫 / 👍 para medir cuánto acierta.';
  return card('Tu filtro', sub, el('div', { class: 'tiles', style: 'margin:0' }, [
    tile('Coincidió con vos', nf.format(t.confirmed), 'lo ocultó y lo marcaste 🚫'),
    tile('Errores corregidos', nf.format(t.corrected), '"No era bait"'),
    tile('Se le escaparon', nf.format(t.missed), 'marcaste 🚫 algo que mostró'),
    tile('Los viste igual', nf.format(t.revealed), 'tocaste "Ver" en un oculto'),
  ]), { wide: true });
}

function sectionRecent(m) {
  if (!m.recent.length) return card('Lo último', null, empty('Nada por acá en este período.'), { wide: true });
  const item = (r) => el('li', {}, [
    el('div', { class: 'meta' }, [
      r.author ? (r.authorUrl ? el('a', { href: r.authorUrl, target: '_blank', rel: 'noopener' }, [el('b', { text: r.author })]) : el('b', { text: r.author })) : null,
      el('span', { class: 'muted', text: r.site !== 'x.com' && r.author !== r.site ? `${r.site} · ${ago(r.ts)}` : ago(r.ts) }),
      r.marked ? el('span', { class: 'chip', text: '🚫 lo marcaste' }) : r.p != null ? el('span', { class: 'chip', text: `${pct(r.p)} probable` }) : null,
      r.url ? el('a', { href: r.url, target: '_blank', rel: 'noopener', text: `Abrir en ${r.site === 'x.com' ? 'X' : r.site} ↗` }) : null,
    ]),
    el('div', { class: 'text', text: r.text }),
    el('div', {}, [
      r.mechanism ? el('span', { class: 'chip', text: MECHANISMS[r.mechanism] }) : null,
      r.topic ? el('span', { class: 'chip', text: TOPIC_LABELS[r.topic] ?? r.topic }) : null,
      r.target && r.target !== 'nadie' ? el('span', { class: 'chip', text: `contra: ${TARGET_LABELS[r.target] ?? r.target}` }) : null,
    ]),
  ]);
  const first = m.recent.slice(0, 8);
  const rest = m.recent.slice(8);
  return card('Lo último', 'Lo más reciente que el filtro ocultó o que marcaste', el('div', {}, [
    el('ul', { class: 'recent' }, first.map(item)),
    rest.length ? el('details', { class: 'table-view' }, [el('summary', { text: `Ver ${rest.length} más` }), el('ul', { class: 'recent' }, rest.map(item))]) : null,
  ]), { wide: true });
}

// ---------------------------------------------------------------- render

function render(m, stats, sp) {
  charts = [];
  const t = m.totals;
  const p = PERIODS[period];
  if (!t.seen) {
    app.replaceChildren(card('Todavía no hay datos', null, empty(`No se analizó nada ${p.label}. Navegá X, Reddit, YouTube o los sitios donde lo prendiste y volvé acá.`), { wide: true }));
    return;
  }
  app.replaceChildren(
    el('div', { class: 'hero' }, [
      el('span', { class: 'hero-value', text: pct(t.rageRate, 1) }),
      el('span', { class: 'hero-text' }, [`de lo que viste ${p.label} fue bait: `, el('b', { text: nf.format(t.rage) }), ` de ${nf.format(t.seen)} posts.`]),
    ]),
    el('div', { class: 'tiles' }, [
      tile('Posts analizados', nf.format(t.seen)),
      tile('Bait', nf.format(t.rage), `${pct(t.rageRate, 1)} de lo que viste`),
      tile('Ocultados solos', nf.format(t.autoHidden), 'sin que hicieras nada'),
      tile('Tus marcas', `${nf.format(t.markedRage)} 🚫 · ${nf.format(t.markedOk)} 👍`, 'en el período'),
      stats ? tile('Gasto en Jev', usd(stats.costUsd ?? 0), `en total · ${nf.format(stats.jevCalls ?? 0)} consultas`) : null,
    ]),
    el('div', { class: 'grid' }, [
      sectionDays(m),
      sectionHours(m),
      sectionSpend(sp, p),
      sectionAccounts(m),
      sectionMechanisms(m),
      sectionTargets(m),
      sectionTopics(m),
      sectionRatio(m),
      sectionBringers(m),
      sectionSites(m),
      sectionWhere(m),
      sectionFilter(m),
      sectionRecent(m),
    ]),
  );
  for (const draw of charts) draw();
}

async function load() {
  app.classList.add('loading'); // se mantiene el dibujo anterior mientras carga
  try {
    const [tweets, examples, stats] = await Promise.all([
      db.getAll('tweets'),
      db.getAll('examples'),
      chrome.runtime.sendMessage({ type: 'stats' }).catch(() => null),
    ]);
    const since = PERIODS[period].since();
    const now = Date.now();
    const st = stats?.error ? null : stats;
    const sp = computeSpend(tweets, { since, now, unit: PERIODS[period].spend, legacyPerPost: st?.legacyPerPost ?? 840, pricePerM: st?.pricePerM ?? 0.042 });
    render(computeMetrics(tweets, examples, { since, now }), st, sp);
    document.getElementById('updated').textContent = `Actualizado ${new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}`;
  } catch (e) {
    app.replaceChildren(card('No se pudo cargar', null, empty(String(e?.message ?? e)), { wide: true }));
  } finally {
    app.classList.remove('loading');
  }
}

for (const b of document.querySelectorAll('[data-period]')) {
  b.setAttribute('aria-checked', String(b.dataset.period === period));
  b.addEventListener('click', () => {
    period = b.dataset.period;
    localStorage.setItem('ab-period', period);
    for (const o of document.querySelectorAll('[data-period]')) o.setAttribute('aria-checked', String(o === b));
    load();
  });
}

let resizeTimer;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => charts.forEach((draw) => draw()), 120);
});

load();
setInterval(() => { if (document.visibilityState === 'visible') load(); }, 20000);
