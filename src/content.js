// Content script para x.com: detecta tweets, los difumina mientras se clasifican,
// oculta los que parecen ragebait y agrega los botones 🚫 / 👍 para enseñarle al filtro.

// X cambia su DOM seguido. A diciembre de 2026 ya no usa data-testid ni <time>:
// cada post es un <article> con su propia barra de acciones (role="group"), dentro de un
// <div role="link" data-href="/usuario/status/ID">, y las citas son <article> anidados.
// Se soportan las dos variantes (la vieja con data-testid y la nueva).
const TEXT = '[data-testid="tweetText"], div[lang][dir]';
const CLASSIFY_TIMEOUT_MS = 5000;

let settings = { enabled: true, blurPending: true };
let alive = true;
const tweets = new Map(); // id -> {id, author, text}

// ---------------------------------------------------------------- utilidades

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

function send(msg) {
  return new Promise((resolve, reject) => {
    if (!alive) return reject(new Error('extensión recargada'));
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        const err = chrome.runtime.lastError;
        if (err) return reject(new Error(err.message));
        if (res?.error) return reject(new Error(res.error));
        resolve(res);
      });
    } catch (e) {
      alive = false; // "Extension context invalidated": se recargó la extensión
      reject(e);
    }
  });
}

function el(tag, attrs = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v);
  }
  for (const c of children) n.append(c);
  return n;
}

// Los clics en nuestros botones no tienen que abrir el tweet.
function guard(fn) {
  return (e) => {
    e.preventDefault();
    e.stopPropagation();
    fn(e);
  };
}

function toast(text, action) {
  let t = document.querySelector('.ab-toast');
  if (!t) {
    t = el('div', { class: 'ab-toast', role: 'status' });
    document.body.append(t);
  }
  t.replaceChildren(document.createTextNode(text));
  if (action) {
    t.append(el('button', {
      class: 'ab-toast-btn',
      text: action.label,
      on: { click: guard(() => { t.classList.remove('ab-toast-show'); action.run(); }) },
    }));
  }
  t.classList.add('ab-toast-show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('ab-toast-show'), action ? 6000 : 3200);
}

function syncTheme() {
  const m = getComputedStyle(document.body).backgroundColor.match(/\d+/g);
  const dark = m ? (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) < 128 : false;
  document.documentElement.classList.toggle('ab-dark', dark);
}

// ---------------------------------------------------------------- lectura del tweet

const own = (article, node) => node.closest('article') === article;
const statusOf = (href) => href?.match(/^\/([^/?#]+)\/status\/(\d+)/);

// La barra de responder/repostear/me gusta. Ojo: el reproductor de video también tiene
// un role="group" ("Seek slider"), así que no alcanza con el rol.
const ENGAGEMENT = '[data-engagement-action], [data-testid="reply"], [data-testid="like"], [data-testid="unlike"]';
const isActionBar = (g) => !!g.querySelector(ENGAGEMENT) || g.querySelectorAll('button').length >= 4;

function actionBar(article) {
  const bars = [...article.querySelectorAll('[role="group"]')].filter((g) => own(article, g) && isActionBar(g));
  return bars[bars.length - 1] ?? null;
}

// Un post es un <article> que tiene su propia barra de acciones (las citas no tienen).
const isPost = (article) => !!actionBar(article);

function extract(article) {
  const all = [...article.querySelectorAll(TEXT)];
  const nodes = all.filter((n) => !all.some((m) => m !== n && m.contains(n)));
  const read = (list) => list.map((n) => n.innerText.trim()).filter(Boolean);
  const mine = read(nodes.filter((n) => own(article, n)));
  const quoted = read(nodes.filter((n) => !own(article, n)));
  if (!mine.length && !quoted.length) return null; // sin texto (solo imagen/video): no lo tocamos

  // ID: primero el contenedor del post (DOM nuevo), si no el link al tweet (DOM viejo, con <time>).
  let m = statusOf(article.parentElement?.closest('[data-href]')?.getAttribute('data-href'));
  if (!m) {
    const links = [...article.querySelectorAll('a[href*="/status/"]')].filter((a) => own(article, a));
    const link = links.find((a) => a.querySelector('time')) ?? links.find((a) => statusOf(a.getAttribute('href')));
    m = statusOf(link?.getAttribute('href'));
  }
  const text = [mine[0] ?? '', ...[...mine.slice(1), ...quoted].map((q) => `[Cita] ${q}`)].filter(Boolean).join('\n\n');
  return {
    id: m ? m[2] : `h${hash(text)}`,
    author: m ? `@${m[1]}` : '',
    text,
    engagement: engagement(article),
    repostedBy: repostedBy(article),
    where: where(),
  };
}

// ---------------------------------------------------------------- datos para el panel

// "268K", "1.5K", "2,4 mil", "1,2 M" -> número aproximado; "1.029" o "1029" -> exacto.
function parseCount(s) {
  const m = s?.replace(/\s+/g, ' ').match(/(\d[\d.,]*)\s*(k|m|mil|b)?\b/i);
  if (!m) return null;
  const suffix = m[2]?.toLowerCase();
  if (!suffix) return parseInt(m[1].replace(/[.,]/g, ''), 10);
  const n = parseFloat(m[1].replace(',', '.'));
  return Math.round(n * ({ k: 1e3, mil: 1e3, m: 1e6, b: 1e9 })[suffix]);
}

// Respuestas / reposts / likes / vistas. Los botones tienen la cifra exacta en el aria-label
// ("286 Replies. Reply"); data-engagement-action (DOM nuevo) o data-testid (viejo) dicen cuál es cuál.
function engagement(article) {
  const bar = actionBar(article);
  if (!bar) return null;
  const KEYS = { reply: 'replies', retweet: 'reposts', unretweet: 'reposts', like: 'likes', unlike: 'likes' };
  const out = {};
  for (const n of bar.querySelectorAll('[data-engagement-action], [data-testid]')) {
    const key = KEYS[n.getAttribute('data-engagement-action') ?? n.getAttribute('data-testid')];
    if (!key || out[key] != null) continue;
    const label = n.getAttribute('aria-label') ?? n.querySelector('[aria-label]')?.getAttribute('aria-label') ?? '';
    out[key] = /^\D*\d/.test(label) ? parseCount(label.match(/\d[\d.,]*/)[0]) : 0;
  }
  const views = [...article.querySelectorAll('a[href$="/analytics"]')].find((a) => own(article, a));
  if (views) out.views = parseCount(views.innerText) ?? parseCount(views.getAttribute('aria-label')) ?? 0;
  return Object.keys(out).length ? out : null;
}

// Quién te lo trajo al feed ("Fulano reposteó"): el link del encabezado de contexto.
function repostedBy(article) {
  const outer = article.parentElement?.closest('article');
  const ctx = outer ? [...outer.children].find((c) => !c.contains(article)) : article.querySelector('[data-testid="socialContext"]')?.closest('a, div');
  const link = ctx?.matches?.('a') ? ctx : ctx?.querySelector('a[href^="/"]');
  const m = link?.getAttribute('href')?.match(/^\/([A-Za-z0-9_]{1,15})$/);
  return m ? `@${m[1]}` : '';
}

function where() {
  const p = location.pathname;
  if (/\/status\/\d+/.test(p)) return 'respuestas';
  if (p === '/home' || p === '/') return 'inicio';
  if (/^\/(search|explore|hashtag)/.test(p)) return 'busqueda';
  if (p.startsWith('/i/lists')) return 'listas';
  if (p.startsWith('/notifications')) return 'notificaciones';
  if (/^\/[A-Za-z0-9_]{1,15}(\/(with_replies|media|highlights))?$/.test(p)) return 'perfil';
  return 'otro';
}

// En la página de un tweet, el tweet principal nunca se oculta (entraste a verlo).
function isFocal(id) {
  return location.pathname.match(/\/status\/(\d+)/)?.[1] === id;
}

// ---------------------------------------------------------------- UI por tweet

function setState(article, state) {
  if (state) article.dataset.abState = state;
  else delete article.dataset.abState;
}

function ensureControls(article) {
  if ([...article.querySelectorAll('.ab-ctrl')].some((c) => own(article, c))) return;
  const ctrl = el('div', { class: 'ab-ctrl' }, [
    el('button', {
      class: 'ab-btn ab-rage',
      title: 'Ragebait: no quiero ver más de esto',
      'aria-label': 'Marcar como ragebait',
      text: '🚫',
      on: { click: guard(() => onLabel(article, 'rage')) },
    }),
    el('button', {
      class: 'ab-btn ab-ok',
      title: 'Está bien, no es ragebait',
      'aria-label': 'Marcar como no ragebait',
      text: '👍',
      on: { click: guard(() => onLabel(article, 'ok')) },
    }),
  ]);
  const bar = actionBar(article);
  if (bar) bar.append(ctrl);
  else {
    ctrl.classList.add('ab-floating');
    article.append(ctrl);
  }
}

function markButtons(article, labeled) {
  const ctrl = [...article.querySelectorAll('.ab-ctrl')].find((c) => own(article, c));
  if (!ctrl) return;
  ctrl.querySelector('.ab-rage')?.classList.toggle('ab-active', labeled === 'rage');
  ctrl.querySelector('.ab-ok')?.classList.toggle('ab-active', labeled === 'ok');
}

function showOverlay(article, res) {
  article.querySelector(':scope > .ab-overlay')?.remove();
  const t = tweets.get(article.dataset.abId);
  const pct = res.p != null && res.labeled !== 'rage' ? ` · ${Math.round(res.p * 100)}%` : '';
  const title = res.labeled === 'rage'
    ? 'Marcaste este tweet como ragebait'
    : `Ocultado: probable ragebait${t?.author ? ` de ${t.author}` : ''}${pct}`;

  const toggle = el('button', {
    class: 'ab-link ab-toggle',
    text: 'Ver',
    on: {
      click: guard(() => {
        const hidden = article.dataset.abState === 'hidden';
        setState(article, hidden ? 'revealed' : 'hidden');
        toggle.textContent = hidden ? 'Ocultar' : 'Ver';
        if (hidden) send({ type: 'reveal', id: article.dataset.abId }).catch(() => {});
      }),
    },
  });
  const second = res.labeled === 'rage'
    ? el('button', { class: 'ab-link', text: 'Deshacer', on: { click: guard(() => onUnlabel(article)) } })
    : el('button', { class: 'ab-link', text: 'No era ragebait', on: { click: guard(() => onLabel(article, 'ok')) } });

  const overlay = el('div', { class: 'ab-overlay' }, [
    el('div', { class: 'ab-ov-text' }, [
      el('strong', { text: `🚫 ${title}` }),
      ...(res.reason && res.labeled !== 'rage' ? [el('span', { class: 'ab-reason', text: res.reason })] : []),
    ]),
    el('div', { class: 'ab-ov-actions' }, [toggle, second]),
  ]);
  overlay.addEventListener('click', (e) => e.stopPropagation());
  article.prepend(overlay);
}

// La celda del post en la lista de X. Para que desaparezca sin dejar hueco hay que achicar
// la celda entera: la lista virtualizada de X re-mide cada celda, pero ignora el alto 0
// (display:none deja el hueco), así que la dejamos en 1px invisible.
function cellOf(article) {
  return article.closest('li[data-index]') ?? article.closest('[data-testid="cellInnerDiv"]') ?? article.parentElement?.closest('[data-href]') ?? article;
}

function setRemoved(article, removed) {
  cellOf(article).classList.toggle('ab-removed', removed);
}

// id -> última decisión. Sirve para re-aplicarla al instante cuando X vuelve a dibujar el
// post (al scrollear para atrás) y para cambiar de modo sin re-clasificar.
const decisions = new Map();

function apply(article, res) {
  const id = article.dataset.abId;
  if (id) {
    decisions.delete(id);
    decisions.set(id, res);
    if (decisions.size > 3000) decisions.delete(decisions.keys().next().value);
  }
  markButtons(article, res.labeled);
  if (res.hide) {
    if (article.dataset.abState === 'revealed') return; // el usuario ya eligió verlo
    if (settings.hideCompletely) {
      article.querySelector(':scope > .ab-overlay')?.remove();
      setRemoved(article, true);
    } else {
      setRemoved(article, false);
      showOverlay(article, res);
    }
    setState(article, 'hidden');
  } else {
    article.querySelector(':scope > .ab-overlay')?.remove();
    setRemoved(article, false);
    setState(article, 'shown');
  }
}

// ---------------------------------------------------------------- acciones

async function onLabel(article, which) {
  const t = tweets.get(article.dataset.abId);
  if (!t) return;
  if (which === 'rage') apply(article, { hide: true, labeled: 'rage' });
  else apply(article, { hide: false, labeled: 'ok' });
  try {
    const r = await send({ type: 'label', tweet: t, label: which });
    const learned = r.trained ? 'Tu filtro personal ya está activo.' : 'Marcá unos más para activar tu filtro personal.';
    if (which === 'rage' && settings.hideCompletely) {
      // En modo "desaparecer" no queda aviso en el feed: el deshacer va en el toast.
      toast(`Ocultado y anotado como ragebait · ${r.nPos} 🚫 / ${r.nNeg} 👍`, { label: 'Deshacer', run: () => onUnlabel(article) });
    } else {
      toast(`${which === 'rage' ? 'Anotado como ragebait' : 'Anotado como OK'} · ${r.nPos} 🚫 / ${r.nNeg} 👍 · ${learned}`);
    }
  } catch (e) {
    toast(`No se pudo guardar: ${e.message}`);
  }
}

async function onUnlabel(article) {
  const t = tweets.get(article.dataset.abId);
  if (!t) return;
  try {
    await send({ type: 'unlabel', id: t.id });
    toast('Marca eliminada');
  } catch (e) {
    toast(`No se pudo deshacer: ${e.message}`);
  }
  decisions.delete(t.id);
  article.querySelector(':scope > .ab-overlay')?.remove();
  setRemoved(article, false);
  setState(article, 'shown');
  markButtons(article, null);
  delete article.dataset.abId; // se vuelve a clasificar en el próximo scan
  scheduleScan();
}

async function processTweet(article, t) {
  article.dataset.abId = t.id;
  tweets.set(t.id, t);
  if (tweets.size > 3000) tweets.delete(tweets.keys().next().value);
  ensureControls(article);

  if (isFocal(t.id)) return setState(article, 'shown');
  // Ya lo decidimos antes (X lo volvió a dibujar): se aplica en el acto, sin parpadeo.
  const known = decisions.get(t.id);
  if (known) return apply(article, known);
  if (settings.blurPending) setState(article, 'pending');

  // Si tarda (p. ej. primera descarga del modelo), mostramos el tweet; si al final
  // resulta ragebait, se oculta igual.
  const timer = setTimeout(() => {
    if (article.dataset.abId === t.id && article.dataset.abState === 'pending') setState(article, 'shown');
  }, CLASSIFY_TIMEOUT_MS);
  try {
    const res = await send({ type: 'classify', tweet: t });
    if (article.dataset.abId === t.id) apply(article, res);
  } catch (e) {
    if (article.dataset.abId === t.id) setState(article, 'shown');
    console.debug('[antibait]', e.message);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- escaneo del feed

function scan() {
  if (!alive || !settings.enabled || !document.body) return;
  syncTheme();
  // Si X reusó una celda achicada para otro post que no hay que ocultar, la liberamos.
  for (const c of document.querySelectorAll('.ab-removed')) {
    if (!c.matches('article[data-ab-state="hidden"]') && !c.querySelector('article[data-ab-state="hidden"]')) c.classList.remove('ab-removed');
  }
  for (const article of document.querySelectorAll('article')) {
    if (!isPost(article)) continue;
    const t = extract(article);
    if (!t) continue;
    if (article.dataset.abId === t.id) {
      ensureControls(article); // React puede haber re-renderizado la barra de acciones
      continue;
    }
    processTweet(article, t);
  }
}

let scanTimer = null;
function scheduleScan() {
  if (scanTimer) return;
  scanTimer = setTimeout(() => {
    scanTimer = null;
    scan();
  }, 120);
}

function clearAll() {
  for (const c of document.querySelectorAll('.ab-removed')) c.classList.remove('ab-removed');
  for (const a of document.querySelectorAll('article[data-ab-id]')) {
    a.querySelector(':scope > .ab-overlay')?.remove();
    for (const c of a.querySelectorAll('.ab-ctrl')) if (own(a, c)) c.remove();
    setState(a, null);
    delete a.dataset.abId;
  }
}

function rescanAll() {
  decisions.clear();
  for (const a of document.querySelectorAll('article[data-ab-id]')) {
    if (a.dataset.abState !== 'revealed') delete a.dataset.abId;
  }
  scheduleScan();
}

chrome.storage.local.get('settings').then(({ settings: s }) => {
  settings = { ...settings, ...s };
  scan();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const prev = settings;
  settings = { ...settings, ...changes.settings.newValue };
  if (!settings.enabled) return clearAll();
  const keys = ['enabled', 'threshold', 'definition', 'apiKey', 'useJev', 'model'];
  if (keys.some((k) => prev[k] !== settings[k])) rescanAll();
  else if (prev.hideCompletely !== settings.hideCompletely) {
    // Cambio de modo: se vuelve a aplicar la misma decisión, sin re-clasificar.
    for (const a of document.querySelectorAll('article[data-ab-id]')) {
      const res = decisions.get(a.dataset.abId);
      if (res) apply(a, res);
    }
  }
});

// Si X agregó posts, escaneamos ya (el observer corre antes de pintar): así un post que ya
// sabemos que hay que ocultar no llega a verse. El resto de los cambios esperan al debounce.
const addsArticle = (n) => n.nodeType === 1 && (n.tagName === 'ARTICLE' || n.querySelector?.('article'));
new MutationObserver((muts) => {
  if (muts.some((m) => [...m.addedNodes].some(addsArticle))) {
    clearTimeout(scanTimer);
    scanTimer = null;
    scan();
  } else scheduleScan();
}).observe(document.documentElement, { childList: true, subtree: true });
