// Elegir a mano qué es un post, como el «bloquear elemento» de un bloqueador de anuncios.
// Sirve en los sitios donde el detector general no encuentra la lista (TikTok, por ejemplo).
//
// Se abre con clic derecho → «Antibait: elegir posts como este» (arranca desde lo que tocaste)
// o desde el popup (pasás el mouse y hacés clic). Se resaltan todos los parecidos; «Más grande»
// y «Más chico» suben o bajan por los contenedores. Al guardar, en ese sitio Antibait usa esa
// regla (un selector CSS) en lugar de buscar la lista solo.
import { getSettings, saveSettings } from '../lib/settings.js';
import { siteEnabled, siteKey } from '../lib/sites.js';

// Atributos que los sitios ponen a propósito y no cambian entre versiones.
const HOOKS = ['data-e2e', 'data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy', 'itemprop', 'data-type', 'data-component', 'role'];
const STATE = /^(is-|has-)?(active|selected|hover|focus|open|visible|hidden|expanded|collapsed|dark|light)$/i;
const MAX_MATCHES = 500;
const MIN_TEXT = 10;

const q = (v) => `"${String(v).replace(/["\\]/g, '\\$&')}"`;

// Clases que sirven para un selector estable. Las de CSS-in-JS («css-1i7ohvi-DivCommentItem»)
// tienen un hash que cambia en cada versión del sitio: se usa solo la parte con nombre.
function classPart(c) {
  if (c.startsWith('ab-') || c.length < 2 || c.length > 40 || STATE.test(c)) return null;
  const named = c.match(/^(?:css|sc|jsx|emotion|styles?)-[a-z0-9]+-([A-Za-z][\w-]{2,})$/i);
  if (named) return `[class*=${q(`-${named[1]}`)}]`;
  if (/\d/.test(c)) return null; // hashes («eo72wou0») e índices («item-3»)
  // Las que genera styled-components o similares («bPHGbt», «kTvwbk»): cambian en cada versión del sitio
  if (/^[a-zA-Z]{5,8}$/.test(c) && /[a-z][A-Z]|[A-Z]{2}/.test(c)) return null;
  return `.${CSS.escape(c)}`;
}

// Formas de nombrar un elemento por sí mismo: con todo lo distintivo que tiene, y con cada
// clase por separado (las tarjetas de un mismo sitio suelen compartir una y diferir en otras).
function partVariants(e) {
  const tag = e.tagName.toLowerCase();
  const hooks = HOOKS.map((a) => [a, e.getAttribute(a)]).filter(([, v]) => v && v.length < 60 && !/\d{3,}/.test(v));
  if (hooks.length) return [tag + hooks.slice(0, 2).map(([a, v]) => `[${a}=${q(v)}]`).join('')];
  const cls = [...e.classList].map(classPart).filter(Boolean).slice(0, 3);
  return [...new Set([cls.length ? tag + cls.join('') : null, ...cls.map((c) => tag + c)].filter(Boolean))];
}

// Selectores candidatos para un elemento, de más estricto a más amplio: los suyos (y <article> a
// secas). Si no tiene nada propio (un <div> pelado), el camino desde el ancestro distintivo más
// cercano («div.module-grid > div»). Solo en ese caso: si no, el camino agarra también a los
// hermanos que no son posts (el título «Comentarios 17» arriba de la lista).
function selectorsFor(e) {
  const tag = e.tagName.toLowerCase();
  const own = partVariants(e);
  if (tag === 'article') own.push('article');
  if (own.length) return [...new Set(own)];
  const path = [tag];
  for (let a = e.parentElement, i = 0; a && a !== document.body && i < 5; a = a.parentElement, i++) {
    const vs = partVariants(a);
    if (vs.length) return vs.map((v) => [v, ...path].join(' > '));
    path.unshift(a.tagName.toLowerCase());
  }
  return []; // nada distintivo cerca: no sirve como regla
}

function matches(sel) {
  if (!sel) return [];
  try {
    return [...document.querySelectorAll(sel)].filter((n) => !n.closest('.ab-pick-host')).slice(0, MAX_MATCHES);
  } catch {
    return [];
  }
}

const textOf = (e) => (e.innerText ?? '').replace(/\s+/g, ' ').trim();

// Cuántas notas (titulares con link) hay adentro: un contenedor con varias es una sección.
// El link puede envolver al título, estar adentro o ser un <a> vacío que tapa la tarjeta.
function storyCount(e) {
  const hrefs = new Set();
  for (const h of e.querySelectorAll('h1, h2, h3, h4, [role="heading"]')) {
    if (textOf(h).split(' ').length < 3) continue;
    let a = h.closest('a[href]');
    for (let up = h; !a && up && up !== e.parentElement; up = up.parentElement) a = up.querySelector('a[href]');
    if (a) hrefs.add(a.href.split('#')[0]);
  }
  return hrefs.size;
}

// ¿Parece un post? (ni vacío, ni una sección entera con varias notas)
const postLike = (e) => {
  const len = e.textContent.trim().length;
  return len >= MIN_TEXT && len <= 2000 && storyCount(e) <= 1;
};

// De los selectores de un elemento, el que encuentra más parecidos sin agarrar cualquier cosa:
// al menos 8 de cada 10 de los que encuentra tienen que parecer posts.
function bestSelector(e) {
  let best = { sel: null, n: 0, ok: false };
  for (const sel of selectorsFor(e)) {
    const els = matches(sel);
    if (!els.includes(e)) continue;
    const step = Math.max(1, Math.floor(els.length / 30));
    const sample = els.filter((_, i) => i % step === 0);
    const ok = els.length >= 2 && sample.filter(postLike).length >= sample.length * 0.8;
    if (!best.sel || (ok && !best.ok) || (ok === best.ok && els.length > best.n)) best = { sel, n: els.length, ok };
  }
  return best;
}

// Los contenedores desde lo que tocaste hasta <body>. Por defecto: entre los que son un solo
// post, el más grande que tenga al menos la mitad de parecidos que el que más tiene. Así no se
// queda con la celda de una sola columna ni con la sección entera.
function levelsFrom(target) {
  const levels = [];
  for (let e = target; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
    const { sel, n, ok } = bestSelector(e);
    levels.push({ el: e, sel, n, ok: ok && postLike(e) });
  }
  const max = Math.max(0, ...levels.filter((l) => l.ok).map((l) => l.n));
  let best = -1;
  levels.forEach((l, i) => { if (l.ok && l.n >= max * 0.5) best = i; });
  if (best < 0) best = Math.max(0, levels.findIndex((l) => l.sel && textOf(l.el).length >= MIN_TEXT));
  return { levels, index: best };
}

function guessKind(e) {
  if (e.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]')) return 'headline';
  if (!e.querySelector('a[href]') && !e.matches('a[href]')) return 'comment';
  return 'post';
}

// ---------------------------------------------------------------- interfaz (en un shadow root:
// los estilos del sitio no la tocan)

const CSS_TEXT = `
:host { all: initial; }
.layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483646; }
.box { position: fixed; box-sizing: border-box; border: 2px solid #1d9bf0; background: rgba(29,155,240,.10); border-radius: 6px; }
.box.main { border-width: 3px; background: rgba(29,155,240,.18); }
.panel { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; width: 300px; pointer-events: auto;
  box-sizing: border-box; padding: 14px; border-radius: 14px; background: #15202b; color: #e7e9ea;
  font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; box-shadow: 0 10px 40px rgba(0,0,0,.45); }
.title { font-weight: 700; font-size: 14px; margin: 0 0 6px; }
.count { margin: 0 0 6px; color: #8b98a5; }
.count b { color: #e7e9ea; }
.preview { margin: 0 0 10px; padding: 8px 10px; border-radius: 8px; background: rgba(255,255,255,.06); color: #cfd9de;
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.preview:empty { display: none; }
.row { display: flex; gap: 6px; margin: 0 0 10px; flex-wrap: wrap; }
.row:last-child { margin: 0; justify-content: space-between; }
button { font: inherit; font-weight: 600; cursor: pointer; padding: 5px 10px; border-radius: 999px;
  border: 1px solid rgba(255,255,255,.25); background: transparent; color: inherit; }
button:hover:not(:disabled) { border-color: #1d9bf0; color: #1d9bf0; }
button:disabled { opacity: .4; cursor: default; }
button.kind[aria-pressed="true"] { background: #e7e9ea; color: #0f1419; border-color: #e7e9ea; }
button.save { background: #1d9bf0; border-color: #1d9bf0; color: #fff; }
button.save:hover:not(:disabled) { color: #fff; filter: brightness(1.1); }
.label { color: #8b98a5; align-self: center; }
.done { color: #00ba7c; font-weight: 600; }
`;

const KINDS = [['post', 'Posts'], ['comment', 'Comentarios'], ['headline', 'Titulares']];

let picker = null;

export function startPicker(target) {
  stopPicker();
  const host = document.createElement('div');
  host.className = 'ab-pick-host';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${CSS_TEXT}</style>
    <div class="layer"></div>
    <div class="panel" role="dialog" aria-label="Antibait: elegir posts">
      <p class="title">🎯 Antibait · elegí los posts</p>
      <p class="count"></p>
      <p class="preview"></p>
      <div class="row adjust">
        <button class="bigger" type="button">▲ Más grande</button>
        <button class="smaller" type="button">▼ Más chico</button>
      </div>
      <div class="row kinds"><span class="label">Son:</span>${KINDS.map(([k, l]) => `<button class="kind" type="button" data-kind="${k}" aria-pressed="false">${l}</button>`).join('')}</div>
      <div class="row"><button class="cancel" type="button">Cancelar</button><button class="save" type="button">Guardar</button></div>
    </div>`;
  document.documentElement.append(host);
  const $ = (s) => root.querySelector(s);

  const st = { levels: [], index: -1, kind: 'post', locked: false, hover: null, raf: 0 };
  picker = { host, st, cleanup: [] };

  const current = () => st.levels[st.index] ?? null;

  function draw() {
    st.raf = 0;
    const layer = $('.layer');
    const cur = current();
    const els = cur ? matches(cur.sel).slice(0, 200) : [];
    const boxes = [];
    for (const e of els) {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) continue;
      const b = document.createElement('div');
      b.className = `box${e === cur.el ? ' main' : ''}`;
      Object.assign(b.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      boxes.push(b);
    }
    layer.replaceChildren(...boxes);
  }
  const redraw = () => { st.raf ||= requestAnimationFrame(draw); };

  function render() {
    const cur = current();
    const n = cur ? matches(cur.sel).length : 0;
    $('.count').innerHTML = '';
    if (!cur) $('.count').textContent = 'Pasá el mouse por un post o comentario y hacé clic.';
    else if (!cur.sel) $('.count').textContent = 'Esto no tiene nada que lo distinga: probá «Más grande».';
    else {
      const b = document.createElement('b');
      b.textContent = n === 1 ? '1 parecido' : `${n} parecidos`;
      $('.count').append(st.locked ? 'Encontré ' : 'Clic para elegir · ', b, st.locked ? ' (los resaltados).' : '');
    }
    $('.preview').textContent = cur ? textOf(cur.el).slice(0, 220) : '';
    $('.bigger').disabled = !st.locked || st.index >= st.levels.length - 1;
    $('.smaller').disabled = !st.locked || st.index <= 0;
    $('.save').disabled = !st.locked || !cur?.sel || textOf(cur.el).length < MIN_TEXT;
    for (const b of root.querySelectorAll('.kind')) b.setAttribute('aria-pressed', String(b.dataset.kind === st.kind));
    redraw();
  }

  function pick(target, lock) {
    if (!target || target.closest?.('.ab-pick-host')) return;
    const { levels, index } = levelsFrom(target);
    st.levels = levels;
    st.index = index;
    st.locked = lock;
    if (current()) st.kind = guessKind(current().el);
    render();
  }

  // Mientras se elige, los clics en la página no hacen nada (no abren videos ni links).
  const ours = (e) => e.composedPath().includes(host);
  const block = (e) => {
    if (ours(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onClick = (e) => {
    if (ours(e)) return;
    block(e);
    pick(e.target, true);
  };
  const onMove = (e) => {
    if (st.locked || ours(e) || e.target === st.hover) return;
    st.hover = e.target;
    pick(e.target, false);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      stopPicker();
    }
  };
  const listen = (t, ev, fn, opts) => {
    t.addEventListener(ev, fn, opts);
    picker.cleanup.push(() => t.removeEventListener(ev, fn, opts));
  };
  for (const ev of ['pointerdown', 'mousedown', 'mouseup', 'pointerup', 'auxclick', 'dblclick']) listen(window, ev, block, true);
  listen(window, 'click', onClick, true);
  listen(window, 'mousemove', onMove, true);
  listen(window, 'keydown', onKey, true);
  listen(window, 'scroll', redraw, true);
  listen(window, 'resize', redraw, true);

  $('.bigger').addEventListener('click', () => { st.index = Math.min(st.index + 1, st.levels.length - 1); render(); });
  $('.smaller').addEventListener('click', () => { st.index = Math.max(st.index - 1, 0); render(); });
  for (const b of root.querySelectorAll('.kind')) b.addEventListener('click', () => { st.kind = b.dataset.kind; render(); });
  $('.cancel').addEventListener('click', stopPicker);
  $('.save').addEventListener('click', async () => {
    const cur = current();
    if (!cur?.sel) return;
    const n = matches(cur.sel).length;
    const key = siteKey(location.hostname);
    const s = await getSettings();
    const rules = { ...(s.rules ?? {}) };
    rules[key] = [...(rules[key] ?? []).filter((r) => r.selector !== cur.sel), { selector: cur.sel, kind: st.kind, ts: Date.now() }].slice(-5);
    const sites = { ...s.sites };
    if (!siteEnabled(location.hostname, { ...s, sites: {} })) sites[key] = true; // elegir los posts de un sitio lo prende
    else delete sites[key];
    await saveSettings({ rules, sites });
    root.querySelector('.panel').innerHTML = `<p class="title">🎯 Antibait</p><p class="done"></p><p class="count"></p>`;
    $('.done').textContent = `Listo: ${n === 1 ? 'este post' : `estos ${n}`} y los que aparezcan como ellos.`;
    $('.count').textContent = s.enabled ? `Antibait ya los está mirando en ${key}. Lo podés borrar en Ajustes → Sitios.` : 'Ojo: el filtro está apagado. Prendelo desde el popup.';
    $('.layer').replaceChildren();
    setTimeout(stopPicker, 2600);
  });

  if (target) pick(target, true);
  else render();
}

export function stopPicker() {
  if (!picker) return;
  for (const off of picker.cleanup) off();
  cancelAnimationFrame(picker.st.raf);
  picker.host.remove();
  picker = null;
}
