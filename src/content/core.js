// Núcleo del filtro en la página: encuentra los items con el adaptador del sitio, los
// difumina mientras se clasifican, oculta los que son bait (con aviso o sin rastro) y agrega
// los botones 🚫 / 👍 para enseñarle al filtro. No sabe nada de X, Reddit ni YouTube: eso
// lo pone cada adaptador (src/content/adapters/*).
//
// Un adaptador tiene:
//   items()            → candidatos en la página (Element[])
//   extract(item)      → { id, kind, author, authorUrl, text, url, site, where, engagement, repostedBy } | null
//   mode(item)         → 'children' (se ocultan todos los hijos del item) | 'nodes' (solo hideNodes)
//   hideNodes(item)    → para 'nodes': las partes a ocultar/difuminar
//   placeOverlay(item, overlay), placeControls(item, ctrl)   (opcionales)
//   cellOf(item)       → lo que se colapsa en «ocultar por completo» (opcional, por defecto el item)
//   collapse           → 'display' (display:none) | 'pixel' (1 px: listas virtualizadas como la de X)
//                        | 'auto' (decide según la celda)
//   isFocal(item, t)   → el post que abriste: nunca se oculta (opcional)
//   quick              → selector: si el sitio agrega algo así, se escanea en el acto (antes de pintar)
//   maxPerPage         → tope de consultas por página (sitios genéricos con scroll infinito)
import { el, guard, own } from './util.js';

const CLASSIFY_TIMEOUT_MS = 5000;

let adapter = null;
let settings = {};
let alive = true;
let observer = null;
let scanTimer = null;
let processed = 0;
const items = new Map(); // id -> lo que se extrajo (para marcar)
const decisions = new Map(); // id -> última decisión (re-aplicar al instante si el sitio re-dibuja)

// ---------------------------------------------------------------- mensajes y avisos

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
  const rgb = (n) => {
    const m = n && getComputedStyle(n).backgroundColor.match(/[\d.]+/g);
    return m && (m[3] == null || +m[3] > 0.5) ? m.map(Number) : null;
  };
  const m = rgb(document.body) ?? rgb(document.documentElement);
  const dark = m ? 0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2] < 128 : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.classList.toggle('ab-dark', dark);
}

// ---------------------------------------------------------------- estado visual de cada item

const modeOf = (item) => item.dataset.abMode ?? adapter.mode?.(item) ?? 'children';

// En modo 'nodes' (comentarios) lo que se oculta o difumina son partes puntuales del item.
// Se marcan con atributos y se vuelven a marcar en cada escaneo, por si el sitio re-renderizó.
function paint(item) {
  if (modeOf(item) !== 'nodes') return;
  const st = item.dataset.abState;
  for (const n of adapter.hideNodes(item)) {
    n.toggleAttribute('data-ab-hide', st === 'hidden');
    n.toggleAttribute('data-ab-blur', st === 'pending');
  }
}

function setState(item, state) {
  if (state) item.dataset.abState = state;
  else delete item.dataset.abState;
  paint(item);
}

const overlayOf = (item) => own(item, '.ab-overlay')[0] ?? null;
const controlsOf = (item) => own(item, '.ab-ctrl')[0] ?? null;

function ensureControls(item) {
  if (controlsOf(item)) return;
  const ctrl = el('div', { class: 'ab-ctrl' }, [
    el('button', {
      class: 'ab-btn ab-rage',
      type: 'button',
      title: 'Bait: no quiero ver más de esto',
      'aria-label': 'Marcar como bait',
      text: '🚫',
      on: { click: guard(() => onLabel(item, 'rage')) },
    }),
    el('button', {
      class: 'ab-btn ab-ok',
      type: 'button',
      title: 'Está bien, no es bait',
      'aria-label': 'Marcar como no bait',
      text: '👍',
      on: { click: guard(() => onLabel(item, 'ok')) },
    }),
  ]);
  if (adapter.placeControls?.(item, ctrl) !== false && ctrl.isConnected) return;
  // Por defecto: en una esquina del item, visibles al pasar el mouse.
  ctrl.classList.add('ab-corner');
  if (getComputedStyle(item).position === 'static') item.classList.add('ab-rel');
  item.append(ctrl);
}

function markButtons(item, labeled) {
  const ctrl = controlsOf(item);
  if (!ctrl) return;
  ctrl.querySelector('.ab-rage')?.classList.toggle('ab-active', labeled === 'rage');
  ctrl.querySelector('.ab-ok')?.classList.toggle('ab-active', labeled === 'ok');
}

function showOverlay(item, res) {
  overlayOf(item)?.remove();
  const t = items.get(item.dataset.abId);
  const pct = res.p != null && res.labeled !== 'rage' ? ` · ${Math.round(res.p * 100)}%` : '';
  const title = res.labeled === 'rage'
    ? 'Lo marcaste como bait'
    : `Ocultado: probable ${res.what ?? 'ragebait'}${t?.author ? ` de ${t.author}` : ''}${pct}`;

  const toggle = el('button', {
    class: 'ab-link ab-toggle',
    type: 'button',
    text: 'Ver',
    on: {
      click: guard(() => {
        const hidden = item.dataset.abState === 'hidden';
        if (!hidden) setCover(item);
        setState(item, hidden ? 'revealed' : 'hidden');
        toggle.textContent = hidden ? 'Ocultar' : 'Ver';
        if (hidden) send({ type: 'reveal', id: item.dataset.abId }).catch(() => {});
      }),
    },
  });
  const second = res.labeled === 'rage'
    ? el('button', { class: 'ab-link', type: 'button', text: 'Deshacer', on: { click: guard(() => onUnlabel(item)) } })
    : el('button', { class: 'ab-link', type: 'button', text: 'No era bait', on: { click: guard(() => onLabel(item, 'ok')) } });

  const overlay = el('div', { class: 'ab-overlay' }, [
    el('div', { class: 'ab-ov-text' }, [
      el('strong', { text: `🚫 ${title}` }),
      res.reason && res.labeled !== 'rage' ? el('span', { class: 'ab-reason', text: res.reason }) : null,
    ]),
    el('div', { class: 'ab-ov-actions' }, [toggle, second]),
  ]);
  // El aviso puede quedar adentro de un link (tarjetas de diarios): que no navegue.
  overlay.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!e.target.closest('button')) e.preventDefault();
  });
  if (adapter.placeOverlay) adapter.placeOverlay(item, overlay);
  else item.prepend(overlay);
}

// Tarjetas en fila (flex o grilla, como la portada de un diario): su ancho depende de lo que
// tienen adentro. Si al ocultarlas se sacara el contenido, el aviso pasaría a mandar y la fila
// se desarmaría (una tarjeta ancha y vacía, las vecinas aplastadas). Ahí el contenido queda en
// su lugar, invisible, y el aviso lo tapa: la tarjeta conserva su tamaño exacto. En una lista
// común (feed, comentarios, resultados) se colapsa a la barra del aviso, como siempre.
function inRow(item) {
  let host = item; // si el item está solo adentro de un envoltorio, el que está en la fila es el envoltorio
  for (let i = 0; i < 3 && host.parentElement?.childElementCount === 1; i++) host = host.parentElement;
  const p = host.parentElement;
  if (!p) return false;
  const hs = getComputedStyle(host);
  if (hs.float !== 'none' || /inline|table-cell/.test(hs.display)) return true;
  const ps = getComputedStyle(p);
  if (/flex/.test(ps.display)) return !/column/.test(ps.flexDirection);
  if (/grid/.test(ps.display)) return ps.gridTemplateColumns.trim().split(/\s+/).length > 1;
  return false;
}

// El item acomoda sus partes una al lado de la otra (miniatura y texto, por ejemplo): el aviso,
// si quedara en el flujo, se metería al costado y aplastaría el resto.
function sideBySide(item) {
  const s = getComputedStyle(item);
  if (/grid|table|inline-block/.test(s.display)) return true;
  return /flex/.test(s.display) && !/column/.test(s.flexDirection);
}

// Se mide con el contenido todavía a la vista (justo antes de ocultarlo). Con «flotante», al
// tocar «Ver» el aviso queda como una pastilla arriba a la izquierda, fuera del flujo.
function setCover(item) {
  const ok = adapter.cover !== false && modeOf(item) === 'children';
  const h = item.getBoundingClientRect().height;
  if (ok && h > 0 && inRow(item)) item.dataset.abCover = h < 90 ? 'short' : 'tall';
  else delete item.dataset.abCover;
  const float = ok && (item.dataset.abCover != null || sideBySide(item));
  item.toggleAttribute('data-ab-float', float);
  if ((float || item.dataset.abCover) && getComputedStyle(item).position === 'static') item.classList.add('ab-rel');
}

// En listas virtualizadas (celdas en position:absolute que la página re-mide) display:none
// deja el hueco: ahí la celda se achica a 1 px invisible.
function setRemoved(item, removed) {
  const cell = adapter.cellOf?.(item) ?? item;
  let pixel = adapter.collapse === 'pixel';
  if (adapter.collapse === 'auto' && removed) pixel = getComputedStyle(cell).position === 'absolute';
  if (!removed) cell.classList.remove('ab-removed', 'ab-gone');
  else cell.classList.add(pixel ? 'ab-removed' : 'ab-gone');
}

function apply(item, res) {
  const id = item.dataset.abId;
  if (id) {
    decisions.delete(id);
    decisions.set(id, res);
    if (decisions.size > 3000) decisions.delete(decisions.keys().next().value);
  }
  markButtons(item, res.labeled);
  if (res.hide) {
    if (item.dataset.abState === 'revealed') return; // ya elegiste verlo
    if (settings.hideCompletely) {
      overlayOf(item)?.remove();
      setRemoved(item, true);
    } else {
      setRemoved(item, false);
      if (item.dataset.abState !== 'hidden') setCover(item);
      showOverlay(item, res);
    }
    setState(item, 'hidden');
  } else {
    overlayOf(item)?.remove();
    setRemoved(item, false);
    setState(item, 'shown');
  }
}

// ---------------------------------------------------------------- marcar

async function onLabel(item, which) {
  const t = items.get(item.dataset.abId);
  if (!t) return;
  apply(item, which === 'rage' ? { hide: true, labeled: 'rage' } : { hide: false, labeled: 'ok' });
  try {
    const r = await send({ type: 'label', tweet: t, label: which });
    const learned = r.trained ? 'Tu filtro personal ya está activo.' : 'Marcá unos más para activar tu filtro personal.';
    if (which === 'rage' && settings.hideCompletely) {
      // En modo «sin rastro» no queda aviso en la página: el deshacer va en el toast.
      toast(`Ocultado y anotado como bait · ${r.nPos} 🚫 / ${r.nNeg} 👍`, { label: 'Deshacer', run: () => onUnlabel(item) });
    } else {
      toast(`${which === 'rage' ? 'Anotado como bait' : 'Anotado como OK'} · ${r.nPos} 🚫 / ${r.nNeg} 👍 · ${learned}`);
    }
  } catch (e) {
    toast(`No se pudo guardar: ${e.message}`);
  }
}

async function onUnlabel(item) {
  const t = items.get(item.dataset.abId);
  if (!t) return;
  try {
    await send({ type: 'unlabel', id: t.id });
    toast('Marca eliminada');
  } catch (e) {
    toast(`No se pudo deshacer: ${e.message}`);
  }
  decisions.delete(t.id);
  overlayOf(item)?.remove();
  setRemoved(item, false);
  setState(item, 'shown');
  markButtons(item, null);
  delete item.dataset.abId; // se vuelve a clasificar en el próximo escaneo
  scheduleScan();
}

// ---------------------------------------------------------------- clasificar

async function processItem(item, t) {
  item.dataset.abItem = '';
  item.dataset.abId = t.id;
  item.dataset.abMode = adapter.mode?.(item) ?? 'children';
  items.set(t.id, t);
  if (items.size > 3000) items.delete(items.keys().next().value);
  ensureControls(item);

  if (adapter.isFocal?.(item, t)) return setState(item, 'shown');
  // Ya lo decidimos antes (el sitio lo volvió a dibujar): se aplica en el acto, sin parpadeo.
  const known = decisions.get(t.id);
  if (known) return apply(item, known);
  processed++;
  if (settings.blurPending) setState(item, 'pending');

  // Si tarda (p. ej. primera descarga del modelo), se muestra; si al final es bait, se oculta igual.
  const timer = setTimeout(() => {
    if (item.dataset.abId === t.id && item.dataset.abState === 'pending') setState(item, 'shown');
  }, CLASSIFY_TIMEOUT_MS);
  try {
    const res = await send({ type: 'classify', tweet: t });
    if (item.dataset.abId === t.id) apply(item, res);
  } catch (e) {
    if (item.dataset.abId === t.id) setState(item, 'shown');
    console.debug('[antibait]', e.message);
  } finally {
    clearTimeout(timer);
  }
}

function scan() {
  if (!adapter || !alive || !document.body) return;
  syncTheme();
  // Si el sitio reusó una celda colapsada para otra cosa que no hay que ocultar, se libera.
  for (const c of document.querySelectorAll('.ab-removed, .ab-gone')) {
    const it = c.matches('[data-ab-item]') ? c : c.querySelector('[data-ab-item]');
    if (it?.dataset.abState !== 'hidden') c.classList.remove('ab-removed', 'ab-gone');
  }
  const max = adapter.maxPerPage ?? Infinity;
  for (const item of adapter.items()) {
    const t = adapter.extract(item);
    if (!t) continue;
    if (item.dataset.abId === t.id) {
      ensureControls(item); // el sitio puede haber re-renderizado la barra de acciones
      paint(item);
      continue;
    }
    if (processed >= max && !decisions.has(t.id)) continue;
    processItem(item, t);
  }
}

function scheduleScan() {
  if (scanTimer) return;
  scanTimer = setTimeout(() => {
    scanTimer = null;
    scan();
  }, 120);
}

function onMutations(muts) {
  if (!adapter) return;
  // Si el sitio agregó posts, escaneamos ya (el observer corre antes de pintar): así lo que
  // ya sabemos que hay que ocultar no llega a verse. El resto espera al debounce.
  const q = adapter.quick;
  const adds = q && muts.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && (n.matches(q) || n.querySelector(q))));
  if (adds) {
    clearTimeout(scanTimer);
    scanTimer = null;
    scan();
  } else scheduleScan();
}

function clearAll() {
  for (const c of document.querySelectorAll('.ab-removed, .ab-gone')) c.classList.remove('ab-removed', 'ab-gone');
  for (const it of document.querySelectorAll('[data-ab-item]')) {
    overlayOf(it)?.remove();
    controlsOf(it)?.remove();
    setState(it, null);
    it.classList.remove('ab-rel');
    delete it.dataset.abCover;
    it.removeAttribute('data-ab-float');
    delete it.dataset.abId;
    delete it.dataset.abMode;
    delete it.dataset.abItem;
  }
  for (const n of document.querySelectorAll('[data-ab-hide], [data-ab-blur]')) {
    n.removeAttribute('data-ab-hide');
    n.removeAttribute('data-ab-blur');
  }
  for (const n of document.querySelectorAll('.ab-overlay, .ab-ctrl')) n.remove();
  adapter?.cleanup?.();
}

function rescanAll() {
  decisions.clear();
  for (const it of document.querySelectorAll('[data-ab-item][data-ab-id]')) {
    if (it.dataset.abState !== 'revealed') delete it.dataset.abId;
  }
  scheduleScan();
}

// ---------------------------------------------------------------- arranque

export function start(a, s) {
  adapter = a;
  settings = s;
  processed = 0;
  observer ??= new MutationObserver(onMutations);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  scan();
}

export function stop() {
  observer?.disconnect();
  clearTimeout(scanTimer);
  scanTimer = null;
  clearAll();
  adapter = null;
  decisions.clear();
}

export function update(prev, next) {
  settings = next;
  const keys = ['threshold', 'definition', 'apiKey', 'useJev', 'model', 'blockClickbait'];
  if (keys.some((k) => prev[k] !== next[k])) rescanAll();
  else if (prev.hideCompletely !== next.hideCompletely) {
    // Cambio de modo: se vuelve a aplicar la misma decisión, sin re-clasificar.
    for (const it of document.querySelectorAll('[data-ab-item][data-ab-id]')) {
      const res = decisions.get(it.dataset.abId);
      if (res) apply(it, res);
    }
  }
}

