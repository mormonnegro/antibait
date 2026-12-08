// Detector general: funciona en cualquier sitio sin saber cómo está hecho.
//
// Idea: un feed, una lista de comentarios, los resultados de un buscador o la portada de un
// diario tienen la misma forma: muchos bloques hermanos con la misma estructura, cada uno
// con texto adentro. Ese bloque que se repite es el «item» (post, comentario, titular).
//
//   1. Se recorren los textos visibles de la página (saltando menús, formularios, etc.).
//   2. Desde cada texto se sube hasta el primer ancestro que tiene 3 o más hermanos con la
//      misma «forma» (misma etiqueta y clases). Ese ancestro es un item.
//   3. Las formas que resultaron ser items se recuerdan: así un comentario con solo una o
//      dos respuestas también se reconoce como item (aunque no tenga 3 hermanos).
//   4. Del item se saca el texto (sin la interfaz: «Responder», «2 h», «1,2 mil»), el autor
//      si se puede, y un link. Es «titular» si es corto y lo domina un link o un título,
//      «comentario» si está dentro de otro item, y «post» si no.
//
// No se toman como items: párrafos sueltos (los de una nota que estás leyendo), filas de
// tablas, opciones de menús, ni bloques enormes (secciones enteras).
import { clean, hash } from '../util.js';
import { siteKey } from '../../lib/sites.js';

const SKIP = [
  'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'video', 'audio', 'iframe', 'head',
  'nav', 'footer', 'aside', 'form', 'select', 'textarea', 'input', 'button', 'pre', 'code', 'table',
  '[role="navigation"]', '[role="menu"]', '[role="menubar"]', '[role="tablist"]', '[role="dialog"]',
  '[role="banner"]', '[role="contentinfo"]', '[role="complementary"]', '[role="toolbar"]', '[role="listbox"]', '[aria-hidden="true"]',
  '[contenteditable=""]', '[contenteditable="true"]', '[hidden]', '.ab-overlay', '.ab-ctrl', '.ab-toast', '.ab-pick-host',
  // Controles de reproductores de video («0 seconds of 1 minute, Volume 0%»)
  '.jwplayer', '[class^="jw-"]', '.video-js', '[class*="vjs-"]', '.plyr', '[role="slider"]',
].join(', ');
// Etiquetas que son texto, no contenedores: nunca son un item por sí solas. (<a> sí puede:
// hay sitios donde la tarjeta entera es un link.)
const LEAF = new Set(['P', 'SPAN', 'B', 'I', 'EM', 'STRONG', 'SMALL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'LABEL', 'TIME', 'BR', 'TR', 'TD', 'TH', 'TBODY', 'THEAD', 'OPTION', 'DT', 'DD', 'IMG', 'PICTURE', 'FIGCAPTION', 'SUMMARY']);
const HEADING = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
const MIN_SIBLINGS = 3;
const MAX_DEPTH = 14;
const MIN_TEXT = 30; // caracteres de texto útil para que valga la pena analizarlo
const MAX_TEXT = 4000; // más que esto es una sección entera, no un item
const MAX_ITEMS = 300; // por escaneo

// «Forma» de un elemento: etiqueta + clases estables (sin ids generados ni estados).
let shapeCache = new WeakMap();
function shape(el) {
  let s = shapeCache.get(el);
  if (s) return s;
  const cls = [...el.classList].filter((c) => c.length < 40 && !c.startsWith('ab-') && !/\d{3,}|^(is-|has-)?(active|selected|hover|focus|open|visible|hidden|expanded|collapsed)$/i.test(c)).sort().slice(0, 4);
  s = `${el.tagName}${cls.length ? `.${cls.join('.')}` : ''}${el.getAttribute('role') ? `[${el.getAttribute('role')}]` : ''}`;
  shapeCache.set(el, s);
  return s;
}

let shapes = new Map(); // forma -> veces que fue item (aprendido en la página)
let repeatCache = new WeakMap(); // elemento -> ¿es un bloque repetido? (por escaneo)
let siblingCounts = new WeakMap(); // padre -> Map(forma -> cantidad de hijos con esa forma)
let extractCache = new WeakMap(); // item -> { sig, t }
let current = new Set(); // los items de este escaneo
let rules = []; // reglas elegidas a mano para este sitio: [{ selector, kind }]
let ruleOf = new WeakMap(); // item -> la regla que lo encontró
let nestedShapes = new Set(); // formas de items que aparecen adentro de otros (comentarios)

// Cuántos hermanos con la misma forma «parecen items»: con texto y con algún link. Así las
// partes internas de una tarjeta (encabezado, etiquetas, vista previa) no cuentan como lista.
const hasLink = (el) => el.matches('a[href]') || !!el.querySelector('a[href]');
const looksLikeItem = (el) => el.textContent.trim().length >= MIN_TEXT && hasLink(el);
function countOf(el) {
  const parent = el.parentElement;
  let counts = siblingCounts.get(parent);
  if (!counts) {
    counts = new Map();
    for (const sib of parent.children) if (!LEAF.has(sib.tagName) && looksLikeItem(sib)) counts.set(shape(sib), (counts.get(shape(sib)) ?? 0) + 1);
    siblingCounts.set(parent, counts);
  }
  return counts.get(shape(el)) ?? 0;
}

// «Primos»: en una grilla cada nota suele estar sola adentro de su celda (celda > div > article),
// y las celdas tienen clases distintas por columna. Las notas no son hermanas, pero sí lo son
// sus envoltorios: se cuentan los envoltorios hermanos que tienen adentro, a la misma
// profundidad, algo con la misma forma.
let cousinCounts = new WeakMap(); // padre de los envoltorios -> Map(«forma|profundidad» -> cantidad)
function cousinCount(el) {
  let w = el;
  let depth = 0;
  while (depth < 4 && w.parentElement && w.parentElement !== document.body && w.parentElement.childElementCount === 1) {
    w = w.parentElement;
    depth++;
  }
  const parent = w.parentElement;
  if (!depth || !parent) return 0;
  const key = `${shape(el)}|${depth}`;
  let counts = cousinCounts.get(parent);
  if (!counts) cousinCounts.set(parent, (counts = new Map()));
  if (!counts.has(key)) {
    let n = 0;
    for (const sib of parent.children) {
      let level = [sib];
      let hit = false;
      for (let i = 0; i <= depth + 1 && level.length && !hit; i++) {
        if (i >= depth) hit = level.some((x) => shape(x) === shape(el) && looksLikeItem(x));
        level = level.flatMap((x) => [...x.children]);
      }
      if (hit) n++;
    }
    counts.set(key, n);
  }
  return counts.get(key);
}

function isRepeated(el) {
  if (repeatCache.has(el)) return repeatCache.get(el);
  let ok = false;
  if (!LEAF.has(el.tagName) && el.parentElement && el !== document.body) {
    ok = shapes.has(shape(el)) || countOf(el) >= MIN_SIBLINGS || cousinCount(el) >= MIN_SIBLINGS;
  }
  repeatCache.set(el, ok);
  return ok;
}

// Las notas de un item: titulares (que parezcan títulos: «CIUDADES» o el nombre del autor no
// cuentan) con su link. El link puede envolver al título, estar adentro, o ser un <a> vacío que
// tapa la tarjeta entera (Clarín): se busca en el contenedor más cercano que tenga uno.
const HEADS = 'h1, h2, h3, h4, [role="heading"]';
function storyLink(head, stop) {
  const up = head.closest('a[href]');
  if (up) return up;
  for (let e = head; e && e !== stop.parentElement; e = e.parentElement) {
    const a = e.querySelector('a[href]');
    if (a && !isProfileLink(a)) return a;
  }
  return null;
}
function storiesIn(item) {
  const byHref = new Map();
  for (const head of item.querySelectorAll(HEADS)) {
    const title = clean(head.textContent);
    if (title.length < 20 || title.split(' ').length < 3 || enclosing(head, item)) continue;
    const a = storyLink(head, item);
    if (!a) continue;
    const href = a.href.split('#')[0];
    if (!byHref.has(href)) byHref.set(href, head);
  }
  return [...byHref.values()];
}

// Un item con dos o más notas (dos tarjetas en una misma columna, por ejemplo) se parte: cada
// nota es lo más grande que la contiene a ella sola.
let splitUnits = new WeakSet();
function splitStories(item) {
  const heads = storiesIn(item);
  if (heads.length < 2) return [item];
  return heads.map((h) => {
    let u = h;
    while (u.parentElement && u.parentElement !== item && heads.every((x) => x === h || !u.parentElement.contains(x))) u = u.parentElement;
    splitUnits.add(u);
    return u;
  });
}

function itemFor(textParent) {
  let el = textParent;
  for (let d = 0; el && d < MAX_DEPTH; d++, el = el.parentElement) {
    if (el === document.body || el === document.documentElement) return null;
    if (el.dataset.abItem != null) return el; // ya es un item
    // Un bloque repetido con poco texto (fecha, contador, etiqueta) no es un item, y uno sin
    // ningún link tampoco (las viñetas de una nota): se sigue subiendo.
    if (isRepeated(el) && el.textContent.trim().length >= MIN_TEXT && (el.querySelector('a[href]') || el.closest('a[href]'))) return el;
  }
  return null;
}

// El item más cercano que contiene a un nodo (sin contar al nodo).
function enclosing(node, stop) {
  for (let p = node.parentElement; p && p !== stop; p = p.parentElement) if (current.has(p) || p.dataset.abItem != null) return p;
  return null;
}

// Horas, fechas relativas y contadores cambian solos: no sirven para identificar ni juzgar.
// Una línea es volátil si sacándole eso no queda nada («1,2 M de visualizaciones · hace 3 días»).
const TIME = /\b(hace\s+(un|una|unos|unas|\d+)\s+\p{L}+|(an?|\d+)\s+\p{L}+\s+ago|ayer|yesterday|today|hoy|\d+\s*(s|seg|min|m|h|hs|hrs?|d|días?|horas?|minutos?|segundos?|semanas?|meses|años?|w|y)\b)/giu;
const COUNT = /[\d.,]+\s*((k|m|b|mil|mill\.?|millones?)(?!\p{L}))?\s*(de\s+)?(visualizaciones|vistas|views|likes?|me gusta|comentarios|comments|respuestas|replies|reposts?|votos?|points?|puntos?|suscriptores|subscribers|miembros|members)?/giu;
// Palabras de la interfaz: una línea que solo tiene esto («Hace 4 d · Responder · 2») no es contenido.
const UI = /\b(responder|respuestas?|reply|replies|compartir|share|me gusta|like|ver más|ver menos|see more|show more|traducir|translate|reportar|denunciar|report|seguir|follow|guardar|save|editado|edited|autor|author|op)\b/giu;
const isVolatile = (line) => line.replace(TIME, ' ').replace(UI, ' ').replace(COUNT, ' ').replace(/[^\p{L}]+/gu, '').length <= 2;

const PROFILE = /^\/(@[\w.-]+|u\/[\w-]+|user\/[\w-]+|users\/[\w-]+|profile\/[\w.-]+|channel\/[\w-]+|c\/[\w-]+|in\/[\w-]+)\/?$/i;
const NOT_CONTENT = '[data-ab-skip], script, style, button, [role="button"], svg, time, [aria-hidden="true"], '
  + '.jwplayer, [class^="jw-"], .video-js, [class*="vjs-"], .plyr, [role="slider"], '
  + '.sr-only, .visually-hidden, [class*="screen-reader" i], [class*="flair" i], [class*="badge" i], [class*="username" i], [rel="author"], [itemprop="author"]';
function isProfileLink(a) {
  if (!a) return false;
  try {
    const u = new URL(a.getAttribute('href'), location.href);
    return u.host === location.host && PROFILE.test(u.pathname);
  } catch {
    return false;
  }
}

// Texto útil: las líneas con algo que decir (3+ palabras o 20+ caracteres). Se saltean los
// botones, contadores, horas y nombres sueltos.
function usefulText(item) {
  const own = [...item.querySelectorAll('.ab-overlay, .ab-ctrl')];
  own.forEach((n) => n.setAttribute('data-ab-skip', ''));
  const lines = [];
  const walk = document.createTreeWalker(item, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(NOT_CONTENT) || isProfileLink(n.parentElement.closest('a[href]')) || enclosing(n, item)
      ? NodeFilter.FILTER_REJECT // la interfaz, nombres de usuario, y el texto de los items de adentro (respuestas)
      : NodeFilter.FILTER_ACCEPT),
  });
  // Agrupar los textos por bloque (un párrafo partido en varios nodos de texto es una línea).
  let current = null;
  let lastParent = null;
  let buf = '';
  const flush = () => {
    const line = clean(buf).replace(/\n+/g, ' ');
    // Una línea sin espacios es un nombre de usuario, un link o una etiqueta: no es contenido.
    if (line && (line.split(' ').length >= 3 || (line.length >= 25 && line.includes(' '))) && !isVolatile(line)) lines.push(line);
    buf = '';
  };
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const block = n.parentElement.closest('p, li, h1, h2, h3, h4, h5, h6, blockquote, div, article, section') ?? n.parentElement;
    if (block !== current) {
      flush();
      current = block;
    } else if (n.parentElement !== lastParent) buf += ' '; // <span>1 M vistas</span><span>hace 3 días</span>
    lastParent = n.parentElement;
    buf += n.data;
  }
  flush();
  own.forEach((n) => n.removeAttribute('data-ab-skip'));
  // Sin repetir (el mismo texto en el título y en el texto alternativo, por ejemplo)
  return [...new Set(lines)];
}

function authorOf(item, linkHost) {
  const marked = item.querySelector('[rel="author"], [itemprop="author"], [class*="author" i] a, [class*="username" i]');
  const name = clean(marked?.innerText ?? marked?.getAttribute('content'));
  if (name && name.length <= 40) {
    const href = marked.closest('a')?.getAttribute('href') ?? marked.querySelector('a')?.getAttribute('href');
    return { author: name, authorUrl: href ? new URL(href, location.href).href : null };
  }
  for (const a of item.querySelectorAll('a[href]')) {
    const u = new URL(a.getAttribute('href'), location.href);
    const m = u.host === location.host && u.pathname.match(PROFILE);
    if (m) return { author: decodeURIComponent(m[1]).replace(/^users?\//i, 'u/'), authorUrl: u.href };
  }
  return { author: linkHost, authorUrl: `https://${linkHost}/` };
}

// El link del item: el del título si hay, si no el que tenga una hora, si no el más «profundo».
function linkOf(item) {
  const links = [...(item.matches('a[href]') ? [item] : []), ...item.querySelectorAll('a[href]')].filter((a) => /^https?:/.test(a.href));
  return item.querySelector(`${HEADING.split(', ').map((h) => `${h} a[href]`).join(', ')}`)
    ?? links.find((a) => a.querySelector('time'))
    ?? links.sort((a, b) => new URL(b.href).pathname.length - new URL(a.href).pathname.length)[0]
    ?? null;
}

// Una pasada: desde cada texto visible, el item que lo contiene.
function collect() {
  repeatCache = new WeakMap();
  siblingCounts = new WeakMap();
  cousinCounts = new WeakMap();
  splitUnits = new WeakSet();
  const found = new Set();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.nodeType === 1) return n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      return n.data.trim().length >= 15 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  for (let n = walk.nextNode(); n && found.size < MAX_ITEMS; n = walk.nextNode()) {
    const item = itemFor(n.parentElement);
    if (item) found.add(item);
  }
  // Lo que no se ve (menús cerrados o corridos fuera de la pantalla, pestañas sin abrir) no se
  // clasifica. Los que ya son items siguen aunque los hayamos escondido nosotros.
  const width = document.documentElement.clientWidth;
  for (const it of found) {
    if (it.dataset.abItem != null) continue;
    const r = it.getBoundingClientRect();
    if (it.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false || r.right <= 0 || r.left >= width) found.delete(it);
  }
  // Un item que contiene otros (un post con sus comentarios, un comentario con respuestas)
  // vale si tiene texto propio. Si casi todo su texto está en los de adentro, es una lista.
  const kept = [...found].filter((it) => {
    const inner = [...found].filter((o) => o !== it && it.contains(o));
    if (!inner.length) return true;
    const innerLen = inner.filter((o) => !inner.some((p) => p !== o && p.contains(o))).reduce((s, o) => s + o.textContent.length, 0);
    return it.textContent.length - innerLen >= 60;
  });
  current = new Set(kept);
  const list = [...new Set(kept.flatMap(splitStories))];
  current = new Set(list);
  // Las formas que aparecen anidadas son comentarios (también los de primer nivel).
  nestedShapes = new Set(list.filter((it) => enclosing(it, null)).map(shape));
  return list;
}

// Con reglas elegidas a mano («elegir posts como este»), los items son lo que dicen las reglas.
function ruleItems() {
  ruleOf = new WeakMap();
  splitUnits = new WeakSet();
  const found = [];
  for (const r of rules) {
    let nodes;
    try {
      nodes = document.querySelectorAll(r.selector);
    } catch {
      continue;
    }
    for (const n of nodes) {
      if (found.length >= MAX_ITEMS) break;
      if (ruleOf.has(n) || n.closest('.ab-overlay, .ab-ctrl, .ab-pick-host')) continue;
      if (n.dataset.abItem == null && n.checkVisibility?.() === false) continue;
      // Si lo que marca la regla a veces trae dos notas juntas (una columna con dos), van por separado
      for (const u of splitStories(n)) {
        if (ruleOf.has(u) || found.length >= MAX_ITEMS) continue;
        ruleOf.set(u, r);
        found.push(u);
      }
    }
  }
  current = new Set(found);
  nestedShapes = new Set();
  return found;
}

// Se recuerdan solo formas distintivas (con clases, rol o etiqueta propia): un <div> pelado
// aprendido como item haría item a cualquier <div> de la página. Devuelve si hubo alguna nueva.
function learn(list) {
  let added = false;
  for (const it of list) {
    const sh = shape(it);
    if (!/[.[]/.test(sh) && !it.tagName.includes('-')) continue;
    if (!shapes.has(sh)) added = true;
    shapes.set(sh, (shapes.get(sh) ?? 0) + 1);
  }
  return added;
}

export default {
  name: 'universal',
  quick: null, // se escanea con debounce: los sitios cambian el DOM todo el tiempo
  collapse: 'auto', // display:none, o 1 px si la lista está virtualizada (celdas en position:absolute)
  maxPerPage: 400, // tope de consultas por página (scroll infinito)

  // Las reglas de este sitio (las pone index.js). Cambiarlas obliga a empezar de cero.
  setRules(list) {
    rules = Array.isArray(list) ? list.filter((r) => r?.selector) : [];
  },

  items() {
    shapeCache = new WeakMap();
    if (rules.length) return ruleItems();
    let list = collect();
    // Si se aprendió una forma nueva, una segunda pasada encuentra los de esa forma que no
    // tenían 3 hermanos (una respuesta sola adentro de un comentario): si no, su texto
    // quedaría mezclado con el del comentario de afuera.
    if (learn(list)) {
      list = collect();
      learn(list);
    }
    return list;
  },

  mode: () => 'children',

  extract(item) {
    // Si el item está oculto, su texto visible es solo el aviso: se usa lo que ya se leyó.
    const extra = [...item.querySelectorAll('.ab-overlay, .ab-ctrl')].reduce((s, n) => s + n.textContent.length, 0);
    const sig = item.textContent.length - extra;
    const cached = extractCache.get(item);
    if (cached && cached.sig === sig) return cached.t;

    const lines = usefulText(item);
    const text = lines.join('\n').slice(0, 1500);
    const rule = ruleOf.get(item);
    // Lo que elegiste a mano puede ser corto (comentarios de una línea)
    if (text.length < (rule ? 10 : splitUnits.has(item) ? 15 : MIN_TEXT) || lines.join('\n').length > MAX_TEXT) {
      extractCache.set(item, { sig, t: null });
      return null;
    }
    const link = linkOf(item);
    const linkHost = siteKey(link ? new URL(link.href).host : location.hostname);
    const parent = enclosing(item, null);
    const head = item.querySelector(HEADING);
    const linkText = clean(link?.innerText);
    // Una nota (titular con link) es titular aunque esté adentro de otro item; si no, lo que está
    // anidado es un comentario.
    const story = text.length <= 600 && storiesIn(item).length === 1;
    const kind = rule?.kind && rule.kind !== 'auto' ? rule.kind
      : story ? 'headline'
        : parent || nestedShapes.has(shape(item)) ? 'comment'
          : text.length <= 320 && (head || linkText.length >= text.length * 0.5) ? 'headline'
            : 'post';
    const { author, authorUrl } = authorOf(item, linkHost);
    const t = {
      // El id sale de las líneas más largas (el contenido), no de las cortas que cambian.
      id: `web:${hash(`${siteKey(location.hostname)}|${[...lines].sort((a, b) => b.length - a.length).slice(0, 2).join('|').slice(0, 400)}`)}`,
      kind,
      site: siteKey(location.hostname),
      author,
      authorUrl,
      url: link?.href ?? null,
      text,
    };
    extractCache.set(item, { sig, t });
    return t;
  },

  cleanup() {
    shapes = new Map();
    repeatCache = new WeakMap();
    siblingCounts = new WeakMap();
    shapeCache = new WeakMap();
    extractCache = new WeakMap();
    current = new Set();
    nestedShapes = new Set();
    ruleOf = new WeakMap();
    cousinCounts = new WeakMap();
    splitUnits = new WeakSet();
  },
};
