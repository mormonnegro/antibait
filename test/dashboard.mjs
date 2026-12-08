// Carga la extensión, llena IndexedDB con ~600 tweets simulados de 10 días y saca capturas del panel.
// Uso: npm run build && node test/dashboard.mjs   (capturas en /tmp/antibait-panel-*.png)
// Con LANDING_IMG=site/public/img además guarda recortes en alta resolución para la landing.
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { DATA } from './fixtures/tweets-es.mjs';

const DIST = path.resolve('dist');
const PROFILE = '/tmp/antibait-panel-profile';
const LANDING_IMG = process.env.LANDING_IMG;
if (LANDING_IMG) mkdirSync(LANDING_IMG, { recursive: true });
rmSync(PROFILE, { recursive: true, force: true });

// ---------- datos simulados (deterministas)
let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const NOW = Date.now();
const DAY = 864e5;
const ACCOUNTS = [
  ['indignado_ok', 0.75, 'politica'], ['la_posta_real', 0.6, 'politica'], ['hincha_furioso', 0.55, 'deportes'],
  ['opinologo', 0.4, 'sociedad'], ['economia_ya', 0.25, 'economia'], ['techbro_ar', 0.3, 'tecnologia'],
  ['chef_polemico', 0.35, 'cultura'], ['noticias_ar', 0.03, 'politica'], ['devs_ar', 0.02, 'tecnologia'],
  ['futbol_data', 0.05, 'deportes'], ['recetas_faciles', 0.01, 'cultura'], ['mundo_hoy', 0.08, 'internacional'],
  ['amiga_ana', 0.02, 'personal'], ['meme_central', 0.1, 'personal'], ['clima_ba', 0, 'otro'], ['fintech_news', 0.06, 'economia'],
];
const REPOSTERS = ['santi', 'juli_m', 'caro_dev'];
const TARGETS = { politica: 'grupo_politico', deportes: 'fans', sociedad: 'identidad', economia: 'instituciones', tecnologia: 'fans', cultura: 'persona', internacional: 'grupo_politico', personal: 'persona', otro: 'otro' };
const textsFor = (topic, rage) => {
  const map = { politica: 'politica', deportes: 'futbol', tecnologia: 'tech', cultura: 'cocina' };
  const set = DATA[map[topic] ?? pick(Object.keys(DATA))];
  return pick(rage ? set.rage : set.calm);
};
const tweets = [];
const examples = [];
for (let i = 0; i < 620; i++) {
  const [user, propensity, mainTopic] = pick(ACCOUNTS);
  const topic = rnd() < 0.75 ? mainTopic : pick(Object.keys(TARGETS));
  // más ragebait de noche
  const day = Math.floor(rnd() * 10);
  const hour = rnd() < 0.35 ? 21 + Math.floor(rnd() * 3) : 7 + Math.floor(rnd() * 14);
  const ts = Math.min(NOW - 60e3, NOW - day * DAY - (new Date(NOW).getHours() - hour) * 3600e3 - Math.floor(rnd() * 3600e3));
  const rage = rnd() < propensity * (hour >= 21 ? 1.4 : 1);
  const dom = pick(['anger', 'anger', 'contempt', 'contempt', 'badFaith', 'bait']);
  const jev = rage
    ? { anger: 0.7 + rnd() * 0.25, contempt: 0.5 + rnd() * 0.4, badFaith: 0.4 + rnd() * 0.5, bait: 0.4 + rnd() * 0.5, topic, target: TARGETS[topic] }
    : { anger: rnd() * 0.2, contempt: rnd() * 0.1, badFaith: rnd() * 0.1, bait: rnd() * 0.2, topic, target: 'nadie' };
  if (rage) jev[dom] = 0.97;
  const likes = Math.floor(rnd() * (rage ? 300 : 800));
  const replies = Math.floor(likes * (rage ? 0.6 + rnd() * 1.2 : 0.02 + rnd() * 0.15));
  const id = String(2130000000000000000n + BigInt(i));
  const p = rage ? 0.66 + rnd() * 0.32 : rnd() * 0.5;
  const hidden = p >= 0.65;
  const where = rnd() < 0.7 ? 'inicio' : rnd() < 0.6 ? 'respuestas' : pick(['busqueda', 'perfil']);
  tweets.push({
    id, author: `@${user}`, text: textsFor(topic, rage), ts, lastSeen: ts + 1000, jev, jevSig: 'v2|jev-latest|', prior: p, p, hidden,
    counted: true, countedHidden: hidden, engagement: { replies, reposts: Math.floor(likes * 0.1), likes, views: likes * 40 },
    repostedBy: rnd() < 0.12 ? `@${pick(REPOSTERS)}` : '', where, revealed: hidden && rnd() < 0.08 ? 1 : 0,
  });
  if (rnd() < 0.06) examples.push({ id, text: tweets.at(-1).text, author: `@${user}`, label: rage ? 1 : 0, ts: ts + 5000, jev, emb: null });
  if (hidden && !rage && rnd() < 0.5) examples.push({ id, text: tweets.at(-1).text, author: `@${user}`, label: 0, ts: ts + 5000, jev, emb: null });
}
// Fuera de X (después del bucle, para no cambiar los datos de X de las capturas de la landing)
const WEB = [
  ['reddit.com', 'comment', () => `u/${pick(['mate_amargo', 'el_tano', 'gorrion88', 'nadie_sabe'])}`, 0.3],
  ['noticias.example', 'headline', () => 'noticias.example', 0.35],
  ['diario.example', 'headline', () => 'diario.example', 0.4],
  ['youtube.com', 'headline', () => `@${pick(['canal_noticias', 'reacciones_ya', 'cocina_facil'])}`, 0.25],
];
for (let i = 0; i < 120; i++) {
  const [site, kind, authorOf, propensity] = pick(WEB);
  const topic = pick(Object.keys(TARGETS));
  const ts = NOW - Math.floor(rnd() * 9 * DAY) - 60e3;
  const rage = rnd() < propensity;
  const lure = kind === 'headline' && rage && rnd() < 0.5; // la mitad del bait de titulares es clickbait
  const jev = rage && !lure
    ? { anger: 0.7 + rnd() * 0.25, contempt: 0.5 + rnd() * 0.4, badFaith: 0.4 + rnd() * 0.5, bait: 0.4 + rnd() * 0.5, topic, target: TARGETS[topic] }
    : { anger: rnd() * 0.2, contempt: rnd() * 0.1, badFaith: rnd() * 0.1, bait: rnd() * 0.2, topic, target: 'nadie' };
  if (kind === 'headline') jev.clickbait = lure ? 0.85 + rnd() * 0.12 : rnd() * 0.2;
  const p = rage ? 0.7 + rnd() * 0.28 : rnd() * 0.5;
  const id = `web:${site}:${i}`;
  tweets.push({
    id, site, kind, author: authorOf(), text: textsFor(topic, rage && !lure), ts, lastSeen: ts + 1000, jev, jevSig: `v2|jev-latest||${kind}`,
    prior: p, p, hidden: p >= 0.65, counted: true, countedHidden: p >= 0.65, url: `https://${site}/nota/${i}`, revealed: 0,
  });
}

// Gasto: los de los últimos 3 días guardan su parte de la consulta en lote (~560-680 tokens);
// los anteriores no (como los analizados antes de esa versión) y el panel los estima.
// Sin usar rnd(), para no cambiar los datos de las capturas.
tweets.forEach((t, i) => {
  if (t.ts > NOW - 3 * DAY) {
    t.jevTokens = 560 + (i % 7) * 20;
    t.jevAt = t.ts + 500;
  }
});

// ---------- navegador
const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 900 }, deviceScaleFactor: LANDING_IMG ? 2 : 1,
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const extId = new URL(sw.url()).host;
await sw.evaluate(() => chrome.storage.local.set({ stats: { tokens: 1_240_000, jevCalls: 2210, hidden: 0, classified: 0 } }));
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`chrome-extension://${extId}/dashboard.html`);

// Sembrar IndexedDB (mismo origen que la extensión) y estadísticas
await page.evaluate(async ({ tweets, examples }) => {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('antibait', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('examples', { keyPath: 'id' });
      r.result.createObjectStore('tweets', { keyPath: 'id' }).createIndex('ts', 'ts');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  await new Promise((res, rej) => {
    const tx = db.transaction(['tweets', 'examples'], 'readwrite');
    for (const t of tweets) tx.objectStore('tweets').put(t);
    for (const e of examples) tx.objectStore('examples').put(e);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
  db.close();
}, { tweets, examples });

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? '✔' : '✘'} ${msg}`); if (!ok) failures++; };

for (const scheme of ['light', 'dark']) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.reload();
  await page.waitForSelector('.hero-value');
  await page.waitForTimeout(300);
  await page.screenshot({ path: `/tmp/antibait-panel-${scheme}.png`, fullPage: true });
  await page.locator('.card', { has: page.locator('h2', { hasText: 'Gasto en Jev' }) }).screenshot({ path: `/tmp/antibait-panel-gasto-${scheme}.png` });
  if (LANDING_IMG) {
    // Recortes: resumen (encabezado + números + primeros gráficos), cuentas y tipos
    const clips = await page.evaluate(() => {
      const card = (title) => [...document.querySelectorAll('.card')].find((c) => c.querySelector('h2')?.textContent.trim() === title).getBoundingClientRect();
      const app = document.getElementById('app').getBoundingClientRect();
      const pad = 20; // a los costados
      const padY = 6; // arriba y abajo: menos que el espacio entre tarjetas, para no agarrar la vecina
      const box = (top, bottom) => ({ x: app.left - pad, y: Math.max(0, top - padY) + scrollY, width: app.width + pad * 2, height: bottom - Math.max(0, top - padY) + padY });
      return {
        resumen: box(0, card('Bait por día').bottom),
        cuentas: box(card('Cuentas con más bait').top, card('Cuentas con más bait').bottom),
        tipos: box(card('Qué tipo de bait').top, Math.max(card('Qué tipo de bait').bottom, card('A quién apunta').bottom)),
        sitios: box(card('En qué sitios').top, card('En qué sitios').bottom),
      };
    });
    for (const [name, clip] of Object.entries(clips)) {
      await page.screenshot({ path: `${LANDING_IMG}/panel-${name}-${scheme}.png`, clip, fullPage: true });
    }
  }
}

const hero = await page.locator('.hero-value').innerText();
check(/%/.test(hero), `número principal: ${hero}`);
const sections = await page.locator('.card h2').allInnerTexts();
check(sections.length >= 13 && sections.includes('En qué sitios') && sections.includes('Dónde aparece en X') && sections.includes('Gasto en Jev'), `secciones: ${sections.join(' · ')}`);
const spendCard = page.locator('.card', { has: page.locator('h2', { hasText: 'Gasto en Jev' }) });
const spendSub = await spendCard.locator('.sub').innerText();
const spendCols = await spendCard.locator('.cols.spend .col').count();
const spendSites = await spendCard.locator('.hb-bar.spend').count();
const spendNote = await spendCard.locator('.note').innerText();
check(/US\$ [\d,]+ en los últimos 7 días en [\d.]+ posts\. A este ritmo, unos US\$ [\d,]+ por mes\./.test(spendSub) && spendCols >= 5 && spendSites >= 3 && /estimados con el promedio/.test(spendNote),
  `gasto en Jev: "${spendSub}" · ${spendCols} columnas · ${spendSites} sitios · "${spendNote}"`);
const spendColor = await spendCard.locator('.cols.spend .col').first().evaluate((e) => getComputedStyle(e).fill);
check(spendColor !== (await page.locator('.cols:not(.spend) .col').first().evaluate((e) => getComputedStyle(e).fill)), `las columnas del gasto no tienen el color del bait (${spendColor})`);
const emptyCount = await page.locator('.card .empty').count();
check(emptyCount === 0, `ninguna sección vacía con estos datos (${emptyCount})`);
const firstAccount = await page.locator('.card', { has: page.locator('h2', { hasText: 'Cuentas con más bait' }) }).locator('table tbody tr').first().innerText();
check(/@indignado_ok|@la_posta_real|@hincha_furioso/.test(firstAccount), `cuenta #1: ${firstAccount.replace(/\s+/g, ' ')}`);
check(/US\$ 0,05/.test(await page.locator('.tile').nth(4).innerText()), 'gasto en Jev: US$ 0,05 (1,24 M tokens)');
const ratio = await page.locator('.ratio-hero .big').innerText();
check(/×$/.test(ratio), `ratio: ${ratio}`);

// tooltip en una columna
const hit = page.locator('.cols .hit').nth(5);
await hit.hover();
await page.waitForTimeout(150);
const tipText = await page.locator('#tip').innerText();
check(/bait/.test(tipText), `tooltip: "${tipText.replace(/\n/g, ' | ')}"`);
await page.screenshot({ path: '/tmp/antibait-panel-hover.png', clip: { x: 0, y: 0, width: 1280, height: 900 } });

// cambiar período
await page.locator('[data-period="hoy"]').click();
await page.waitForTimeout(400);
const heroHoy = await page.locator('.hero-text').innerText().catch(() => '');
check(/hoy/.test(heroHoy) || (await page.locator('.card h2').first().innerText()) === 'Todavía no hay datos', `filtro "Hoy": ${heroHoy.slice(0, 80)}`);

// El detalle del gasto sigue al período: hoy por hora, la última hora por minuto
const spendBars = () => spendCard.locator('.cols.spend .hit').count();
const spendLabels = () => spendCard.locator('.cols.spend text.tick[text-anchor="middle"]').allTextContents();
const hoursToday = new Date().getHours() + 1;
const hoyBars = await spendBars();
const hoyLabels = await spendLabels();
check(hoyBars === hoursToday && hoyLabels.every((l) => /^\d+ h$/.test(l)) && /por hora/.test(await spendCard.locator('.note').innerText()),
  `gasto de hoy, por hora: ${hoyBars} columnas (${hoursToday} horas), marcas ${hoyLabels.join(' ')}`);
await spendCard.screenshot({ path: '/tmp/antibait-panel-gasto-hoy.png' });
// los montos de «Por sitio» entran en la tarjeta
const sideOverflow = await spendCard.locator('.spend-side').evaluate((side) => { const r = side.getBoundingClientRect(); return [...side.querySelectorAll('.hb-value')].some((v) => v.getBoundingClientRect().right > r.right + 1); });
check(!sideOverflow, 'montos por sitio dentro de la tarjeta (hoy, con «< US$ 0,0001»)');
await page.locator('[data-period="1h"]').click();
await page.waitForTimeout(400);
const minBars = await spendBars();
const minLabels = await spendLabels();
const minSub = await spendCard.locator('.sub').innerText();
check(minBars === 60 && minLabels.every((l) => /^\d{2}:\d0$/.test(l)) && /en la última hora/.test(minSub) && !/por mes/.test(minSub),
  `gasto de la última hora, por minuto: ${minBars} columnas, marcas ${minLabels.join(' ')} · "${minSub}"`);
await spendCard.hover();
// el minuto con más gasto (la columna más alta)
const tallest = await spendCard.locator('.cols.spend .hit').evaluateAll((hs) => { const h = (x) => (x.nextElementSibling?.classList.contains('col') ? x.nextElementSibling.getBBox().height : 0); return hs.reduce((best, x, i) => (h(x) > h(hs[best]) ? i : best), 0); });
await spendCard.locator('.cols.spend .hit').nth(tallest).hover();
await page.waitForTimeout(150);
const minTip = await page.locator('#tip').innerText();
check(/^US\$|^menos de/.test(minTip) && /\d{2}:\d{2} h · [1-9]\d* posts/.test(minTip), `tooltip de un minuto: "${minTip.replace(/\n/g, ' | ')}"`);
await spendCard.locator('.cols.spend .hit').nth(tallest === 0 ? 1 : 0).hover();
await page.waitForTimeout(150);
const emptyTip = await page.locator('#tip').innerText();
check(/^Sin consultas|^US\$|^menos de/.test(emptyTip), `tooltip de otro minuto: "${emptyTip.replace(/\n/g, ' | ')}"`);
await spendCard.screenshot({ path: '/tmp/antibait-panel-gasto-1h.png' });

// ancho angosto
await page.setViewportSize({ width: 420, height: 900 });
await page.locator('[data-period="7d"]').click();
await page.waitForTimeout(400);
await page.screenshot({ path: '/tmp/antibait-panel-mobile.png', fullPage: true });
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
check(overflow <= 0, `sin scroll horizontal en 420px (${overflow}px de más)`);

check(errors.length === 0, `sin errores en consola${errors.length ? `: ${errors.join(' | ')}` : ''}`);
await ctx.close();
console.log(failures ? `✘ ${failures} fallas` : '✔ panel OK · capturas en /tmp/antibait-panel-*.png');
process.exit(failures ? 1 : 0);
