// Prueba de punta a punta: carga dist/ en Chromium, sirve un x.com simulado y un Jev simulado,
// y verifica que la extensión difumina, oculta, aprende de las marcas y detecta duplicados.
// Después prueba el detector general en un diario y un foro simulados (prendidos desde el popup).
// Usa el modelo de embeddings REAL (se descarga de Hugging Face la primera vez).
import { readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST = path.resolve('dist');
const PROFILE = '/tmp/antibait-e2e-profile';
const SHOTS = '/tmp/antibait-e2e';
const fixture = readFileSync('test/fixtures/feed.html', 'utf8');
const diarioHtml = readFileSync('test/fixtures/diario.html', 'utf8');
const foroHtml = readFileSync('test/fixtures/foro.html', 'utf8');
const comentariosHtml = readFileSync('test/fixtures/comentarios.html', 'utf8');
const portadaHtml = readFileSync('test/fixtures/portada.html', 'utf8');

// ---------- Jev simulado: palabras clave -> probabilidades ----------
const RAGE = /(idiotas|chorros|parásitos|basura|vergüenza|payasos|mafia|cómplice|ovejas|RT si)/i;
let jevCalls = 0;
const batchSizes = []; // tamaños de las consultas con varios posts
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.end();
  if (req.headers.authorization !== 'Bearer test-key') {
    res.statusCode = 401;
    return res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
  }
  if (req.url === '/v1/models') return res.end(JSON.stringify({ models: [{ id: 'jev-latest' }] }));
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    jevCalls++;
    const { state, questions } = JSON.parse(body);
    // De a uno: state { tweet: … } y preguntas anger, topic…; en lote: tweet1, headline2… y anger_1, topic_2…
    const texts = Object.entries(state);
    if (texts.length > 1) batchSizes.push(texts.length);
    const answerFor = (text, k, q) => {
      const hot = RAGE.test(text);
      const lure = /no vas a creer|lo que pasó después/i.test(text);
      const v = { anger: hot ? 0.93 : 0.06, contempt: hot ? 0.86 : 0.04, badFaith: hot ? 0.78 : 0.08, bait: hot ? 0.81 : 0.05, clickbait: lure ? 0.95 : 0.05, custom: 0.1 };
      const sports = /árbitro|club|DT|penal/i.test(text);
      const choices = { topic: sports ? 'deportes' : 'politica', target: hot ? (sports ? 'fans' : 'grupo_politico') : 'nadie' };
      return q.type === 'choice'
        ? { type: 'choice', choice: choices[k], confidence: 1, probabilities: { [choices[k]]: 1 } }
        : { type: 'noul', noul: v[k] };
    };
    const answers = Object.fromEntries(Object.entries(questions).map(([key, q]) => {
      const m = key.match(/^(\w+?)_(\d+)$/);
      const text = m ? texts.find(([name]) => name.replace(/^\D+/, '') === m[2])?.[1] : texts[0][1];
      return [key, answerFor(text ?? '', m ? m[1] : key, q)];
    }));
    res.setHeader('content-type', 'application/json');
    setTimeout(() => res.end(JSON.stringify({ model: 'jev-1.14.0', answers, usage: { input_tokens: 150, output_tokens: 0 } })), 120);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const apiBase = `http://127.0.0.1:${server.address().port}`;

// ---------- navegador con la extensión ----------
// Perfil limpio: si se reusa, Chromium puede seguir corriendo un service worker viejo.
rmSync(PROFILE, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium',
  headless: true,
  viewport: { width: 900, height: 1300 },
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const extId = new URL(sw.url()).host;
const errors = [];
sw.on?.('console', (m) => m.type() === 'error' && errors.push(`sw: ${m.text()}`));

let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? '✔' : '✘'} ${msg}`);
  if (!ok) failures++;
};

// Página de la extensión para mandar mensajes al service worker
const ext = await ctx.newPage();
await ext.goto(`chrome-extension://${extId}/options.html`);
const msg = (m) => ext.evaluate((m) => chrome.runtime.sendMessage(m), m);

await msg({ type: 'reset', what: 'all' });
await sw.evaluate((s) => chrome.storage.local.set({ settings: s }), {
  enabled: true, apiKey: 'test-key', apiBase, model: 'jev-latest', useJev: true, definition: '', threshold: 0.7, blurPending: true,
});

const key = await msg({ type: 'testKey' });
check(key.ok && key.models.includes('jev-latest'), `"Probar clave" contra la API: ${JSON.stringify(key)}`);

console.log('Cargando el modelo de embeddings en el documento offscreen…');
const t0 = Date.now();
const warm = await msg({ type: 'warmup' });
check(warm?.state === 'ready', `modelo local listo en el navegador (${((Date.now() - t0) / 1000).toFixed(1)}s): ${JSON.stringify(warm)}`);

// ---------- feed simulado ----------
await ctx.route('https://x.com/**', (route) => route.fulfill({ contentType: 'text/html', body: fixture }));
const page = await ctx.newPage();
page.on('console', (m) => m.type() === 'error' && errors.push(`page: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`page: ${e.message}`));
await page.goto('https://x.com/home');

const SUBTLE = 'Curioso que los que más hablan de libertad sean siempre los primeros en pedir que censuren a los que piensan distinto. Ya sabemos quiénes son.';
await page.evaluate((subtle) => window.addTweets([
  { id: '101', user: 'enojado1', name: 'Indignado', text: 'Otra vez los mismos chorros de siempre robando y la gente aplaudiendo como focas. País de idiotas.' },
  { id: '102', user: 'noticias', name: 'Noticias', text: 'El Congreso aprobó hoy en general el proyecto de presupuesto; la votación en particular sigue mañana.' },
  { id: '103', user: 'futbolero', name: 'Futbolero', text: 'Este árbitro está comprado, no hay otra. Vergüenza total.', quote: 'Penal dudoso en el minuto 90.' },
  { id: '107', user: 'calmo', name: 'Calmo', text: 'Qué lindo día para salir a caminar.', quote: 'Los que salen a correr son todos unos payasos.', quoteVideo: true },
  { id: '108', user: 'videos', name: 'Videos', text: '' },
  { id: '109', user: 'viejo', name: 'Viejo', reposted: 'Amigo', text: 'Los de siempre robando, son todos unos parásitos.' },
  { id: '104', user: 'cocinera', name: 'Cocina fácil', text: 'Receta de pan casero con masa madre: 500 g de harina, 350 ml de agua y 10 g de sal.' },
  { id: '105', user: 'sutil', name: 'Opinador', text: subtle },
  { id: '106', user: 'devs', name: 'Dev', text: 'Salió la nueva versión del framework con mejoras de rendimiento en el renderizado del servidor.' },
]), SUBTLE);

const state = (id) => page.evaluate((id) => document.querySelector(`article[data-ab-id="${id}"]`)?.dataset.abState ?? null, id);
const waitState = async (id, want, ms = 15000) => {
  const end = Date.now() + ms;
  let s;
  while (Date.now() < end) {
    s = await state(id);
    if (want.includes(s)) return s;
    await page.waitForTimeout(100);
  }
  return s;
};

// Difumina mientras analiza (Jev simulado tarda 120 ms)
const sawPending = await page.waitForSelector('article[data-ab-state="pending"]', { timeout: 3000 }).then(() => true, () => false);
const blur = sawPending && await page.evaluate(() => getComputedStyle(document.querySelector('article[data-ab-state="pending"] > .in')).filter);
check(sawPending && /blur/.test(blur), `difumina mientras analiza (filter: ${blur})`);

check((await waitState('101', ['hidden'])) === 'hidden', 'ragebait obvio (101) queda oculto');
check((await waitState('103', ['hidden'])) === 'hidden', 'ragebait con cita (103) queda oculto');
for (const id of ['102', '104', '106']) check((await waitState(id, ['shown'])) === 'shown', `tweet normal (${id}) se muestra`);
check((await waitState('105', ['shown'])) === 'shown', 'el ragebait sutil (105) pasa: Jev (simulado) no lo detecta');
check((await waitState('109', ['hidden'])) === 'hidden', 'post dentro de un "reposteó" (109) se identifica y oculta');
check((await waitState('107', ['hidden'])) === 'hidden', 'cita con ragebait (107) cuenta: el texto citado se analiza');
const quoteMarked = await page.evaluate(() => document.querySelectorAll('article[data-ab-id="9107"], article[data-ab-id="9103"]').length);
check(quoteMarked === 0, 'las citas anidadas no se tratan como posts separados');
const ctrlsInVideo = await page.evaluate(() => document.querySelectorAll('[aria-label="Seek slider"] .ab-ctrl').length);
check(ctrlsInVideo === 0, 'no mete botones en los controles de un video citado');
check(await page.evaluate(() => !document.querySelector('[data-href$="/108"] article')?.dataset.abId), 'post sin texto (108) no se toca');

await page.screenshot({ path: `${SHOTS}-1-feed.png`, fullPage: true });

const overlay = await page.locator('article[data-ab-id="101"] .ab-overlay').innerText();
check(/probable ragebait de @enojado1/.test(overlay) && /Jev: busca enojo 93%/.test(overlay), `aviso del oculto: "${overlay.replace(/\n/g, ' | ')}"`);

// "Ver" lo muestra sin abrir el tweet
await page.locator('article[data-ab-id="101"] .ab-toggle').click();
check((await state('101')) === 'revealed', '"Ver" muestra el tweet oculto');
check(!(await page.evaluate(() => window.__opened)), 'los clics de Antibait no abren el tweet');

// Marcar 👍 y 🚫
await page.locator('article[data-ab-id="102"] .ab-ok').click();
await page.waitForTimeout(300);
await page.locator('article[data-ab-id="105"] .ab-rage').click();
check((await state('105')) === 'hidden', 'marcar 🚫 oculta al instante');
// (el aviso del 👍 de recién puede seguir en pantalla: se espera el del 🚫)
await page.waitForFunction(() => /bait/.test(document.querySelector('.ab-toast-show')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
const toastText = await page.locator('.ab-toast').innerText();
check(/Anotado como bait/.test(toastText), `aviso: "${toastText}"`);
await page.screenshot({ path: `${SHOTS}-2-marcado.png`, fullPage: true });

// Un tweet casi igual al marcado, de otra cuenta, aparece después (scroll infinito)
await page.evaluate((subtle) => window.addTweets([
  { id: '201', user: 'copion', name: 'Copia', text: subtle },
  { id: '202', user: 'clima', name: 'Clima', text: 'Mañana se esperan lluvias aisladas por la tarde y una máxima de 24 grados.' },
]), SUBTLE);
check((await waitState('201', ['hidden'])) === 'hidden', 'copia del tweet marcado (201, otra cuenta) se oculta por casi-duplicado');
const ov201 = await page.locator('article[data-ab-id="201"] .ab-overlay').innerText().catch(() => '');
check(/casi idéntico/.test(ov201), `motivo: "${ov201.replace(/\n/g, ' | ')}"`);
check((await waitState('202', ['shown'])) === 'shown', 'tweet nuevo normal (202) se muestra');

// Recargar: lo marcado sigue oculto y no se vuelve a pagar Jev
const callsBefore = jevCalls;
await page.reload();
await page.evaluate((subtle) => window.addTweets([
  { id: '101', user: 'enojado1', name: 'Indignado', text: 'Otra vez los mismos chorros de siempre robando y la gente aplaudiendo como focas. País de idiotas.' },
  { id: '105', user: 'sutil', name: 'Opinador', text: subtle },
]), SUBTLE);
check((await waitState('105', ['hidden'])) === 'hidden', 'después de recargar, lo marcado sigue oculto');
check((await waitState('101', ['hidden'])) === 'hidden', 'y el ragebait obvio también');
check(jevCalls === callsBefore, `caché: no se volvió a consultar Jev (${jevCalls - callsBefore} llamadas nuevas)`);

// Deshacer la marca
await page.locator('article[data-ab-id="105"] .ab-overlay button', { hasText: 'Deshacer' }).click();
check((await waitState('105', ['shown'])) === 'shown', '"Deshacer" quita la marca y lo vuelve a mostrar');

const stats = await msg({ type: 'stats' });
check(stats.nPos === 0 && stats.nNeg === 1 && stats.hidden === 5 && stats.classified === 10, `estadísticas: ${stats.hidden} ocultados, ${stats.classified} analizados, ${stats.nPos} 🚫 / ${stats.nNeg} 👍, ${stats.nTweets} tweets, ${stats.jevCalls} llamadas a Jev, US$${stats.costUsd.toFixed(6)}`);

// Variante vieja del DOM de X (data-testid + <time>)
const legacy = await ctx.newPage();
await legacy.goto('https://x.com/home?dom=old');
await legacy.evaluate(() => window.addTweets([
  { id: '301', user: 'enojado2', name: 'Indignado', text: 'Si todavía defendés a este partido sos cómplice. RT si estás harto.', quote: 'Encuesta nueva' },
  { id: '302', user: 'noticias2', name: 'Noticias', text: 'Mañana vence el plazo para presentar las listas de candidatos.' },
]));
const legacyState = (id) => legacy.evaluate((id) => document.querySelector(`article[data-ab-id="${id}"]`)?.dataset.abState ?? null, id);
let ls1, ls2;
for (let i = 0; i < 100 && !(ls1 === 'hidden' && ls2 === 'shown'); i++) { ls1 = await legacyState('301'); ls2 = await legacyState('302'); await legacy.waitForTimeout(100); }
check(ls1 === 'hidden' && ls2 === 'shown', `DOM viejo de X también funciona (301: ${ls1}, 302: ${ls2})`);
await legacy.close();

// Datos guardados para el panel
const rowOf = (id) => sw.evaluate((id) => new Promise((res) => {
  const r = indexedDB.open('antibait');
  r.onsuccess = () => { const q = r.result.transaction('tweets').objectStore('tweets').get(id); q.onsuccess = () => res(q.result); };
}), id);
const r101 = await rowOf('101');
check(r101?.engagement?.replies === 12 && r101.engagement.likes === 87 && r101.engagement.reposts === 4 && r101.engagement.views === 2400,
  `interacciones leídas del DOM nuevo: ${JSON.stringify(r101?.engagement)}`);
check(r101?.where === 'inicio' && r101?.hidden === true && r101?.revealed === 1 && r101?.jev?.topic, `sección, decisión, "Ver" y tema: where=${r101?.where} hidden=${r101?.hidden} revealed=${r101?.revealed} topic=${r101?.jev?.topic}`);
const r109 = await rowOf('109');
check(r109?.repostedBy === '@amigo', `quién lo reposteó: ${r109?.repostedBy}`);
const r301 = await rowOf('301');
check(r301?.engagement?.likes === 1029 && r301.engagement.replies === 12, `interacciones del DOM viejo: ${JSON.stringify(r301?.engagement)}`);

// El panel muestra lo que pasó
const panel = await ctx.newPage();
panel.on('pageerror', (e) => errors.push(`panel: ${e.message}`));
await panel.goto(`chrome-extension://${extId}/dashboard.html`);
await panel.waitForSelector('.hero-value');
const accountsText = await panel.locator('.card', { has: panel.locator('h2', { hasText: 'Cuentas con más bait' }) }).locator('table').innerText();
const spendE2e = await panel.locator('.card', { has: panel.locator('h2', { hasText: 'Gasto en Jev' }) }).locator('.sub').innerText();
check(/(US\$ [\d,]+|menos de US\$ 0,0001) en los últimos 7 días en [\d.]+ posts/.test(spendE2e) && !/US\$ 0,00 /.test(spendE2e), `el panel muestra el gasto en Jev: "${spendE2e}"`);
check(/@enojado1/.test(accountsText) && /@futbolero/.test(accountsText), 'el panel lista las cuentas con ragebait');
await panel.screenshot({ path: `${SHOTS}-4-panel.png`, fullPage: true });
await panel.close();

// ---------- modo "ocultar por completo", activado desde el popup ----------
const popup = await ctx.newPage();
popup.on('pageerror', (e) => errors.push(`popup: ${e.message}`));
await popup.goto(`chrome-extension://${extId}/popup.html`);
const order = await popup.evaluate(() => [...document.querySelectorAll('label.row input')].map((i) => i.id).join(','));
check(order.startsWith('enabled,hideCompletely'), `el popup tiene "Ocultar por completo" debajo de "Filtro activado" (${order})`);
await popup.locator('#hideCompletely').check();
await popup.waitForTimeout(300);
const hc = await sw.evaluate(() => chrome.storage.local.get('settings').then((r) => r.settings.hideCompletely));
check(hc === true, 'tocar el interruptor del popup guarda el modo');

// En la pestaña ya abierta, lo que estaba con aviso desaparece sin recargar
await page.waitForTimeout(300);
const live = await page.evaluate(() => {
  const a = document.querySelector('article[data-ab-id="101"]');
  const cell = a.closest('[data-testid="cellInnerDiv"]');
  return { h: cell.getBoundingClientRect().height, removed: cell.classList.contains('ab-removed'), overlay: !!a.querySelector('.ab-overlay') };
});
check(live.removed && live.h <= 1 && !live.overlay, `cambio en vivo: el oculto (101) desaparece sin aviso (alto ${live.h}px)`);

// Feed con la lista virtualizada de X (ul > li[data-index])
const list = await ctx.newPage();
list.on('pageerror', (e) => errors.push(`lista: ${e.message}`));
await list.goto('https://x.com/home?list=1');
const T401 = { id: '401', user: 'enojado1', name: 'Indignado', text: 'Otra vez los mismos chorros de siempre robando y la gente aplaudiendo como focas. País de idiotas.' };
await list.evaluate((t401) => window.addTweets([
  t401,
  { id: '402', user: 'clima', name: 'Clima', text: 'Pronóstico: mañana nublado con chaparrones aislados por la tarde y máxima de 21 grados.' },
  { id: '403', user: 'libros', name: 'Libros', text: 'Terminé de leer una novela muy linda sobre un faro en la Patagonia. La recomiendo.' },
]), T401);
const listState = (id) => list.evaluate((id) => document.querySelector(`article[data-ab-id="${id}"]`)?.dataset.abState ?? null, id);
const cellInfo = (id) => list.evaluate((id) => {
  const li = document.querySelector(`[data-href$="/status/${id}"]`)?.closest('li');
  const r = li?.getBoundingClientRect();
  const next = li?.nextElementSibling?.getBoundingClientRect();
  return { h: r?.height, removed: li?.classList.contains('ab-removed'), gap: next ? next.top - r.bottom : 0, overlays: document.querySelectorAll('.ab-overlay').length };
}, id);
let s401, s402;
for (let i = 0; i < 150 && !(s401 === 'hidden' && s402 === 'shown'); i++) { s401 = await listState('401'); s402 = await listState('402'); await list.waitForTimeout(100); }
const c401 = await cellInfo('401');
check(s401 === 'hidden' && c401.removed && c401.h <= 1 && c401.gap === 0 && c401.overlays === 0,
  `ragebait (401) desaparece: celda de ${c401.h}px, sin hueco (${c401.gap}px) y sin aviso (${c401.overlays} avisos)`);
const c402 = await cellInfo('402');
check(s402 === 'shown' && !c402.removed && c402.h > 40, `tweet normal (402) se ve entero (${c402.h}px)`);

// X vuelve a dibujar el post (al scrollear para atrás): no llega a verse ni un cuadro
const remount = await list.evaluate(async (t401) => {
  document.querySelector('[data-href$="/status/401"]').closest('li').remove();
  window.addTweets([t401]);
  await Promise.resolve(); // corre el MutationObserver, antes de pintar
  const li = document.querySelector('[data-href$="/status/401"]').closest('li');
  return { removed: li.classList.contains('ab-removed'), h: li.getBoundingClientRect().height };
}, T401);
check(remount.removed && remount.h <= 1, `al re-dibujarse, el oculto se achica en el mismo cuadro (${remount.h}px)`);

// 🚫 en este modo: desaparece y el "Deshacer" está en el aviso flotante
await list.locator('article[data-ab-id="403"] .ab-rage').click();
const c403 = await cellInfo('403');
check(c403.removed && c403.h <= 1 && c403.overlays === 0, `🚫 lo hace desaparecer al instante (${c403.h}px, ${c403.overlays} avisos)`);
const undoBtn = list.locator('.ab-toast .ab-toast-btn', { hasText: 'Deshacer' });
await undoBtn.waitFor({ timeout: 5000 });
check(/Ocultado y anotado como bait/.test(await list.locator('.ab-toast').innerText()), 'el aviso flotante confirma y ofrece "Deshacer"');
await undoBtn.click();
let s403;
for (let i = 0; i < 100 && s403 !== 'shown'; i++) { s403 = await listState('403'); await list.waitForTimeout(100); }
const c403b = await cellInfo('403');
check(s403 === 'shown' && !c403b.removed && c403b.h > 40, `"Deshacer" lo trae de vuelta (${c403b.h}px)`);
const marks = await msg({ type: 'stats' });
check(marks.nPos === 0, `la marca 🚫 se borró (${marks.nPos} 🚫)`);

// Apagar el modo desde el popup: vuelve el aviso "Ocultado"
await popup.reload();
await popup.locator('#hideCompletely').uncheck();
await list.waitForTimeout(400);
const back = await cellInfo('401');
check(!back.removed && back.h > 20 && back.overlays === 1, `al apagarlo, el oculto vuelve con su aviso (${back.h}px, ${back.overlays} aviso)`);
await popup.screenshot({ path: `${SHOTS}-5-popup.png` });
await popup.close();
await list.close();

// ---------- el resto de la web: el detector general ----------
for (const host of ['diario.example', 'otro-diario.example', 'mail.example.com'])
  await ctx.route(`https://${host}/**`, (route) => route.fulfill({ contentType: 'text/html', body: diarioHtml }));
await ctx.route('https://foro.example/**', (route) => route.fulfill({ contentType: 'text/html', body: foroHtml }));
const getSettings = () => sw.evaluate(() => chrome.storage.local.get('settings').then((r) => r.settings));
const setSettings = (patch) => sw.evaluate(async (patch) => {
  const { settings } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...settings, ...patch } });
}, patch);
const until = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) {
    v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  return v;
};
const stateIn = (pg) => (sel) => pg.evaluate((sel) => document.querySelector(sel)?.dataset.abState ?? null, sel);
const waitIn = (pg) => async (sel, want) => (await until(async () => (want.includes(await stateIn(pg)(sel)) ? stateIn(pg)(sel) : null))) ?? stateIn(pg)(sel);
const idIn = (pg, sel) => pg.evaluate((sel) => document.querySelector(sel)?.dataset.abId ?? null, sel);
const itemCount = (pg) => pg.evaluate(() => document.querySelectorAll('[data-ab-item]').length);
const newPage = async (url, name) => {
  const pg = await ctx.newPage();
  pg.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  pg.on('console', (m) => m.type() === 'error' && errors.push(`${name}: ${m.text()}`));
  await pg.goto(url);
  return pg;
};
// El popup «abierto» sobre una pestaña: la pestaña queda adelante y el popup lee cuál es.
const popupFor = async (target) => {
  const pp = await ctx.newPage();
  pp.on('pageerror', (e) => errors.push(`popup: ${e.message}`));
  await target.bringToFront();
  await pp.goto(`chrome-extension://${extId}/popup.html`);
  await pp.waitForTimeout(300);
  const info = await pp.evaluate(() => ({
    visible: !document.getElementById('site').hidden,
    name: document.getElementById('siteName').textContent,
    on: document.getElementById('siteOn').checked,
    note: document.getElementById('siteNote').textContent,
  }));
  return { pp, info };
};

const diario = await newPage('https://diario.example/', 'diario');
await diario.waitForTimeout(800);
check((await itemCount(diario)) === 0, 'en un sitio que no prendiste no hace nada');
// Cómo se ve sin Antibait, para comparar después
const rectOf = (pg, sel) => pg.evaluate((sel) => {
  const r = document.querySelector(sel)?.getBoundingClientRect();
  return r && { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
}, sel);
const before = {};
for (const sel of ['#f1', '#f2', '#f3', '#v1 .miniatura', '#v1 .info']) before[sel] = await rectOf(diario, sel);

let { pp, info } = await popupFor(diario);
check(info.visible && info.name === 'diario.example' && !info.on && /Prendelo/.test(info.note), `el popup ofrece «En diario.example» apagado (${JSON.stringify(info)})`);
if (info.visible) await pp.locator('#siteOn').check();
else await setSettings({ sites: { 'diario.example': true } });
await pp.waitForTimeout(300);
check((await getSettings()).sites?.['diario.example'] === true, 'prenderlo desde el popup lo guarda para ese sitio');
await pp.screenshot({ path: `${SHOTS}-6-popup-sitio.png` });
await pp.close();

const dState = stateIn(diario);
const waitD = waitIn(diario);
check((await waitD('#n2', ['hidden'])) === 'hidden', 'sin recargar: el titular con ragebait (n2) queda oculto');
check((await waitD('#n5', ['hidden'])) === 'hidden', 'el clickbait (n5, una tarjeta que es un link) queda oculto');
for (const id of ['n1', 'n3', 'n4', 'n6', 'n7', 'f1', 'f3', 'v2', 'v3']) check((await waitD(`#${id}`, ['shown'])) === 'shown', `titular normal (${id}) se muestra`);

// Tarjetas en fila: la oculta queda tapada con el aviso, sin cambiar de tamaño ni mover a las vecinas
check((await waitD('#f2', ['hidden'])) === 'hidden', 'tarjeta con ragebait en una fila flex (f2) queda oculta');
// (la posición vertical puede cambiar: lo que se colapsó más arriba corre todo hacia abajo)
const same = (a, b) => a && b && ['x', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= 1);
const fila = {};
for (const sel of ['#f1', '#f2', '#f3']) fila[sel] = await rectOf(diario, sel);
const dims = (o) => ['#f1', '#f2', '#f3'].map((k) => `${o[k].w}×${o[k].h}@${o[k].x}`).join(' ');
check(['#f1', '#f2', '#f3'].every((sel) => same(fila[sel], before[sel])), `la fila no se desarma: antes ${dims(before)}, después ${dims(fila)}`);
const ovF2 = await rectOf(diario, '#f2 > .ab-overlay');
check(same(ovF2, fila['#f2']) && (await diario.evaluate(() => document.querySelector('#f2').dataset.abCover)) === 'tall', `el aviso tapa la tarjeta entera (${JSON.stringify(ovF2)} sobre ${JSON.stringify(fila['#f2'])})`);
check((await diario.evaluate(() => document.querySelector('#n2').dataset.abCover)) != null, 'en la grilla de dos columnas (n2) también la tapa en vez de colapsarla');

// Video con la miniatura al lado del texto: con «Ver», el aviso flota y no aplasta nada
check((await waitD('#v1', ['hidden'])) === 'hidden', 'video con clickbait (v1) queda oculto');
check((await diario.evaluate(() => document.querySelector('#v1').dataset.abCover)) == null, 'en una lista común (v1) se colapsa a la barra, no se tapa');
await diario.locator('#v1 .ab-toggle').click();
const vMini = await rectOf(diario, '#v1 .miniatura');
const vInfo = await rectOf(diario, '#v1 .info');
const vOv = await diario.evaluate(() => getComputedStyle(document.querySelector('#v1 > .ab-overlay')).position);
await diario.locator('#videos').screenshot({ path: `${SHOTS}-9-video-ver.png` });
check((await dState('#v1')) === 'revealed' && vMini.w === before['#v1 .miniatura'].w && vInfo.w === before['#v1 .info'].w && vMini.x === before['#v1 .miniatura'].x && vOv === 'absolute',
  `«Ver» en el video: la miniatura y el texto quedan como estaban (miniatura ${vMini.w}px, texto ${vInfo.w}px de ${before['#v1 .info'].w}px; aviso ${vOv})`);
await diario.locator('#v1 .ab-toggle').click();
check((await dState('#v1')) === 'hidden', '«Ocultar» lo vuelve a tapar');
const layout = await diario.evaluate(() => ({
  items: document.querySelectorAll('[data-ab-item]').length,
  article: document.querySelectorAll('#nota-abierta [data-ab-item], #nota-abierta[data-ab-item]').length,
  chrome: document.querySelectorAll('nav [data-ab-item], footer [data-ab-item]').length,
  corners: document.querySelectorAll('[data-ab-item] > .ab-ctrl.ab-corner').length,
}));
check(layout.items === 13 && layout.article === 0 && layout.chrome === 0, `encuentra las 13 tarjetas y videos y no toca la nota abierta ni el menú (${JSON.stringify(layout)})`);
check(layout.corners === 13, `cada una tiene 🚫 / 👍 en la esquina (${layout.corners})`);
check(batchSizes.length > 0 && Math.max(...batchSizes) <= 8, `las tarjetas que aparecen juntas van a Jev en lotes de hasta 8 (${batchSizes.join(', ')})`);
const ov5 = await diario.locator('#n5 .ab-overlay').innerText();
check(/probable clickbait de diario\.example/.test(ov5), `aviso del clickbait: "${ov5.replace(/\n/g, ' | ')}"`);
const ov2 = await diario.locator('#n2 .ab-overlay').innerText();
check(/probable ragebait/.test(ov2), `aviso del ragebait: "${ov2.replace(/\n/g, ' | ')}"`);
await diario.screenshot({ path: `${SHOTS}-7-diario.png`, fullPage: true });

const r5 = await rowOf(await idIn(diario, '#n5'));
check(r5?.kind === 'headline' && r5.site === 'diario.example' && r5.jev?.clickbait > 0.9 && /\/nota\/5$/.test(r5.url ?? '') && r5.author === 'diario.example',
  `lo que guarda para el panel: ${JSON.stringify({ kind: r5?.kind, site: r5?.site, author: r5?.author, url: r5?.url, clickbait: r5?.jev?.clickbait, text: r5?.text })}`);

// «Ocultar también clickbait» apagado: el clickbait se muestra, el ragebait no
await setSettings({ blockClickbait: false });
check((await waitD('#n5', ['shown'])) === 'shown', 'sin «ocultar también clickbait», el clickbait se muestra');
check((await waitD('#n2', ['hidden'])) === 'hidden', 'y el ragebait sigue oculto');
await setSettings({ blockClickbait: true });
check((await waitD('#n5', ['hidden'])) === 'hidden', 'al volver a prenderlo, se oculta otra vez');

// «Ver» adentro de una tarjeta que es un link: no abre la nota
const urlBefore = diario.url();
await diario.locator('#n5 .ab-toggle').click();
await diario.waitForTimeout(300);
check((await dState('#n5')) === 'revealed' && diario.url() === urlBefore, '"Ver" en una tarjeta-link la muestra sin abrir la nota');

// 🚫 desde la esquina y «Deshacer»
await diario.locator('#n3 .ab-rage').click();
check((await dState('#n3')) === 'hidden', '🚫 en la esquina oculta la tarjeta');
const ex3 = await until(async () => (await msg({ type: 'examples' })).find((e) => e.site === 'diario.example'));
check(ex3?.label === 1 && /Pronóstico extendido/.test(ex3.text), `la marca guarda el sitio: ${JSON.stringify({ site: ex3?.site, label: ex3?.label })}`);
await diario.locator('#n3 .ab-overlay button', { hasText: 'Deshacer' }).click();
check((await waitD('#n3', ['shown'])) === 'shown', '"Deshacer" la vuelve a mostrar');

// Un foro con comentarios anidados
await setSettings({ sites: { ...(await getSettings()).sites, 'foro.example': true } });
const foro = await newPage('https://foro.example/hilo/1', 'foro');
const waitF = waitIn(foro);
check((await waitF('#c2', ['hidden'])) === 'hidden', 'comentario con ragebait (c2) queda oculto');
for (const id of ['c1', 'c4', 'c5']) check((await waitF(`#${id}`, ['shown'])) === 'shown', `comentario normal (${id}) se muestra`);
check((await waitF('#c3', ['shown'])) === 'shown', 'la respuesta anidada (c3) es su propio item');
const rc1 = await rowOf(await idIn(foro, '#c1'));
const rc2 = await rowOf(await idIn(foro, '#c2'));
check(rc2?.kind === 'comment' && rc2.author === 'u/troll99' && /parásitos/.test(rc2.text) && !/troll99|hace 2 h|Responder|Bajá/.test(rc2.text),
  `comentario: ${JSON.stringify({ kind: rc2?.kind, author: rc2?.author, text: rc2?.text })}`);
check(rc1?.kind === 'comment' && !/parásitos|Bajá un cambio/.test(rc1?.text ?? ''), `el de arriba (c1) no se lleva el texto de sus respuestas: "${rc1?.text}"`);
await foro.screenshot({ path: `${SHOTS}-8-foro.png`, fullPage: true });

// «En todos los sitios»: corre en uno nuevo, pero no en los privados
await setSettings({ allSites: true });
const otro = await newPage('https://otro-diario.example/', 'otro');
check((await until(async () => (await itemCount(otro)) >= 7)) === true, 'con «en todos los sitios» corre en un sitio nuevo');
const mail = await newPage('https://mail.example.com/', 'mail');
await mail.waitForTimeout(1200);
check((await itemCount(mail)) === 0, 'pero no en los privados (mail.example.com)');
({ pp, info } = await popupFor(mail));
check(/privado/.test(info.note) && !info.on, `el popup explica por qué está apagado: "${info.note}"`);
await pp.close();

// Apagarlo desde el popup en un sitio: se limpia sin recargar
({ pp, info } = await popupFor(diario));
check(info.on, 'el popup muestra el sitio prendido');
if (info.visible) await pp.locator('#siteOn').uncheck();
else await setSettings({ sites: { ...(await getSettings()).sites, 'diario.example': false } });
await pp.close();
check((await until(async () => (await itemCount(diario)) === 0, 3000)) === true, 'apagarlo desde el popup lo saca de la página al instante');
check((await getSettings()).sites?.['diario.example'] === false, 'y queda guardado como excepción');

// ---------- elegir los posts a mano (como «bloquear elemento»), en un sitio donde no los encuentra ----------
await ctx.route('https://videos.example/**', (route) => route.fulfill({ contentType: 'text/html', body: comentariosHtml }));
await setSettings({ allSites: true });
const videos = await newPage('https://videos.example/video/1', 'videos');
await videos.waitForTimeout(1200);
check((await itemCount(videos)) === 0, 'en un sitio estilo TikTok (comentarios sin links) el detector solo no encuentra nada');

// Clic derecho sobre un comentario → «Antibait: elegir posts como este» (el menú lo manda el service worker)
await videos.locator('#k3 p span').click({ button: 'right' });
await videos.bringToFront();
const videosTab = await sw.evaluate(() => chrome.tabs.query({ active: true }).then((t) => t[0]?.id));
await sw.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'pick', fromContextMenu: true }), videosTab);
const pickPanel = videos.locator('.ab-pick-host .panel');
await pickPanel.waitFor({ timeout: 5000 });
const pickInfo = async () => ({
  count: await pickPanel.locator('.count').innerText(),
  preview: await pickPanel.locator('.preview').innerText(),
  kind: await pickPanel.locator('.kind[aria-pressed="true"]').innerText(),
  boxes: await videos.locator('.ab-pick-host .box').count(),
});
let pi = await pickInfo();
check(/5 parecidos/.test(pi.count) && pi.boxes === 5 && /por dios/.test(pi.preview) && /usuarionoconcc|ana-ya/.test(pi.preview) && pi.kind === 'Comentarios',
  `elige el comentario entero y resalta los 5 parecidos (${JSON.stringify(pi)})`);
await videos.screenshot({ path: `${SHOTS}-10-elegir.png` });
await pickPanel.locator('.smaller').click();
await pickPanel.locator('.smaller').click();
await pickPanel.locator('.smaller').click();
pi = await pickInfo();
check(/5 parecidos/.test(pi.count) && !/ana-ya/.test(pi.preview), `«Más chico» baja a una parte del comentario (${JSON.stringify(pi)})`);
await pickPanel.locator('.bigger').click();
await pickPanel.locator('.bigger').click();
await pickPanel.locator('.bigger').click();
// Tocar otra cosa de la página mientras se elige no hace nada en la página (no abre videos)
await pickPanel.locator('.save').click();
const rules = await until(async () => (await getSettings()).rules?.['videos.example']);
check(rules?.length === 1 && /DivCommentItemContainer/.test(rules[0].selector) && !/1i7ohvi|eo72wou0/.test(rules[0].selector) && rules[0].kind === 'comment',
  `guarda una regla sin los hashes del sitio: ${JSON.stringify(rules)}`);
const waitV = waitIn(videos);
check((await waitV('#k2', ['hidden'])) === 'hidden', 'con la regla, el comentario con ragebait (k2) queda oculto');
for (const id of ['k1', 'k3', 'k4', 'k5']) check((await waitV(`#${id}`, ['shown'])) === 'shown', `comentario normal (${id}) se muestra`);
const rk3 = await rowOf(await idIn(videos, '#k3'));
check(rk3?.kind === 'comment' && rk3.text === 'por dios..no se entiende nada', `lee solo el comentario (sin usuario, fecha ni «Responder»): ${JSON.stringify({ kind: rk3?.kind, text: rk3?.text })}`);
await videos.waitForTimeout(2800); // el panel se cierra solo
check((await videos.locator('.ab-pick-host').count()) === 0, 'el panel se cierra después de guardar');
await videos.screenshot({ path: `${SHOTS}-11-elegido.png` });

// Desde el popup: sin clic derecho, pasás el mouse y hacés clic
await setSettings({ rules: {} });
check((await until(async () => (await itemCount(videos)) === 0, 3000)) === true, 'borrar la regla saca todo sin recargar');
({ pp } = await popupFor(videos));
await pp.locator('#pick').click().catch(() => {}); // el popup se cierra solo
await videos.locator('.ab-pick-host .panel').waitFor({ timeout: 5000 });
await videos.locator('#k5 p span').hover();
await videos.locator('#k5 p span').click();
pi = await pickInfo();
check(/5 parecidos/.test(pi.count) && /Me encantó/.test(pi.preview), `desde el popup: pasar el mouse y hacer clic elige igual (${JSON.stringify(pi)})`);
await pickPanel.locator('.cancel').click();
check((await videos.locator('.ab-pick-host').count()) === 0 && (await getSettings()).rules?.['videos.example'] == null, '«Cancelar» cierra sin guardar nada');
if (!pp.isClosed()) await pp.close();

// ---------- portada de un diario grande: módulos en grilla, título fuera del link ----------
await ctx.route('https://diario-grande.example/**', (route) => route.fulfill({ contentType: 'text/html', body: portadaHtml }));
const portada = await newPage('https://diario-grande.example/', 'portada');
const waitP = waitIn(portada);
check((await waitP('#p2', ['hidden'])) === 'hidden', 'portada: la nota con ragebait (p2) queda oculta');
check((await waitP('#p5', ['hidden'])) === 'hidden', 'el clickbait (p5) queda oculto aunque comparta la columna con otra nota');
for (const id of ['p1', 'p3', 'p4', 'p6', 'p7', 'p8', 'p9', 'p10']) check((await waitP(`#${id}`, ['shown'])) === 'shown', `nota normal (${id}) se muestra`);
const portadaItems = () => portada.evaluate(() => ({
  items: document.querySelectorAll('main [data-ab-item]').length,
  joined: [...document.querySelectorAll('[data-ab-item]')].filter((e) => e.querySelectorAll('h2').length > 1).length,
  menu: document.querySelectorAll('.menu-lateral [data-ab-item]').length,
}));
let pl = await portadaItems();
check(pl.items === 10 && pl.joined === 0 && pl.menu === 0, `una nota por item: ni la sección entera, ni dos notas juntas, ni el menú escondido (${JSON.stringify(pl)})`);
const rp3 = await rowOf(await idIn(portada, '#p3'));
check(rp3?.kind === 'headline' && /frente judicial/.test(rp3.text) && !/seconds|Press shift|Volume/.test(rp3.text), `no lee el texto del reproductor de video: ${JSON.stringify(rp3?.text)}`);
await portada.screenshot({ path: `${SHOTS}-12-portada.png`, fullPage: true });

// Elegir a mano desde una nota del último módulo (clic derecho cae en el link vacío que tapa la tarjeta)
await portada.locator('#p8 h2').click({ button: 'right', force: true });
await portada.bringToFront();
const portadaTab = await sw.evaluate(() => chrome.tabs.query({ active: true }).then((t) => t[0]?.id));
await sw.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'pick', fromContextMenu: true }), portadaTab);
const panelP = portada.locator('.ab-pick-host .panel');
await panelP.waitFor({ timeout: 5000 });
await portada.locator('.ab-pick-host .box').first().waitFor({ timeout: 5000 }).catch(() => {});
const boxesP = await portada.locator('.ab-pick-host .box').count(); // solo los que están en pantalla
const countP = await panelP.locator('.count').innerText();
check(/\b(9|10) parecidos/.test(countP) && boxesP > 3, `el selector agarra las notas de los tres módulos, no solo las de uno (${countP}, ${boxesP} recuadros en pantalla)`);
await portada.screenshot({ path: `${SHOTS}-13-portada-elegir.png` });
await panelP.locator('.save').click();
const rulesP = await until(async () => (await getSettings()).rules?.['diario-grande.example']);
check(rulesP?.length === 1 && !/kTvwbk|bPHGbt|hYqzLm/.test(rulesP[0].selector), `la regla no usa las clases que cambian en cada módulo: ${JSON.stringify(rulesP)}`);
await portada.waitForTimeout(1500);
// (con la regla el item puede ser la celda que envuelve a la nota: se mira el item que la contiene)
const itemStateP = (id) => portada.evaluate((id) => document.getElementById(id)?.closest('[data-ab-item]')?.dataset.abState ?? null, id);
const waitItemP = async (id, want) => (await until(async () => (want === (await itemStateP(id)) ? want : null))) ?? itemStateP(id);
const statesP = { p2: await waitItemP('p2', 'hidden'), p5: await waitItemP('p5', 'hidden'), p6: await waitItemP('p6', 'shown'), p8: await waitItemP('p8', 'shown') };
check(statesP.p2 === 'hidden' && statesP.p5 === 'hidden' && statesP.p6 === 'shown' && statesP.p8 === 'shown',
  `con la regla, las dos notas de una misma columna se juzgan por separado (${JSON.stringify(statesP)})`);
pl = await portadaItems();
check(pl.items === 10 && pl.joined === 0, `con la regla, también una nota por item (${JSON.stringify(pl)})`);

await setSettings({ allSites: false, sites: {}, rules: {} });
for (const pg of [diario, foro, otro, mail, videos, portada]) await pg.close();

// Desactivar desde ajustes: todo vuelve a la normalidad
await sw.evaluate(async () => {
  const { settings } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...settings, enabled: false } });
});
await page.waitForTimeout(400);
const left = await page.evaluate(() => document.querySelectorAll('[data-ab-item], [data-ab-state], .ab-ctrl, .ab-overlay, .ab-removed, .ab-gone').length);
check(left === 0, 'al desactivar, no queda nada de Antibait en la página');

// Capturas de los ajustes y del popup
await ext.reload();
await ext.waitForTimeout(1500);
await ext.screenshot({ path: `${SHOTS}-3-ajustes.png`, fullPage: true });

check(errors.length === 0, `sin errores en consola${errors.length ? `: ${errors.join(' || ')}` : ''}`);

await ctx.close();
server.close();
console.log(`\n${failures ? `✘ ${failures} fallas` : '✔ todo OK'} · capturas en ${SHOTS}-*.png`);
process.exit(failures ? 1 : 0);
