// Prueba de punta a punta: carga dist/ en Chromium, sirve un x.com simulado y un Jev simulado,
// y verifica que la extensión difumina, oculta, aprende de las marcas y detecta duplicados.
// Usa el modelo de embeddings REAL (se descarga de Hugging Face la primera vez).
import { readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST = path.resolve('dist');
const PROFILE = '/tmp/antibait-e2e-profile';
const SHOTS = '/tmp/antibait-e2e';
const fixture = readFileSync('test/fixtures/feed.html', 'utf8');

// ---------- Jev simulado: palabras clave -> probabilidades ----------
const RAGE = /(idiotas|chorros|parásitos|basura|vergüenza|payasos|mafia|cómplice|ovejas|RT si)/i;
let jevCalls = 0;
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
    const hot = RAGE.test(state.tweet);
    const v = { anger: hot ? 0.93 : 0.06, contempt: hot ? 0.86 : 0.04, badFaith: hot ? 0.78 : 0.08, bait: hot ? 0.81 : 0.05, custom: 0.1 };
    const sports = /árbitro|club|DT|penal/i.test(state.tweet);
    const choices = { topic: sports ? 'deportes' : 'politica', target: hot ? (sports ? 'fans' : 'grupo_politico') : 'nadie' };
    const answers = Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, q.type === 'choice'
      ? { type: 'choice', choice: choices[k], confidence: 1, probabilities: { [choices[k]]: 1 } }
      : { type: 'noul', noul: v[k] }]));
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
await page.waitForSelector('.ab-toast-show');
const toastText = await page.locator('.ab-toast').innerText();
check(/Anotado como ragebait/.test(toastText), `aviso: "${toastText}"`);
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
const accountsText = await panel.locator('.card.wide table').first().innerText();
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
check(/Ocultado y anotado como ragebait/.test(await list.locator('.ab-toast').innerText()), 'el aviso flotante confirma y ofrece "Deshacer"');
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

// Desactivar desde ajustes: todo vuelve a la normalidad
await sw.evaluate(async () => {
  const { settings } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...settings, enabled: false } });
});
await page.waitForTimeout(400);
const left = await page.evaluate(() => document.querySelectorAll('[data-ab-state], .ab-ctrl, .ab-overlay, .ab-removed').length);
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
