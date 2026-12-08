// Utilidades compartidas por el núcleo y los adaptadores de cada sitio.

export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

export function el(tag, attrs = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else if (k === 'text') n.textContent = v;
    else if (v != null) n.setAttribute(k, v);
  }
  for (const c of children) if (c) n.append(c);
  return n;
}

// Los clics en nuestros botones no tienen que abrir el post (ni seguir el link en el que estén).
export function guard(fn) {
  return (e) => {
    e.preventDefault();
    e.stopPropagation();
    fn(e);
  };
}

// "268K", "1.5K", "2,4 mil", "1,2 M" -> número aproximado; "1.029" o "1029" -> exacto.
export function parseCount(s) {
  const m = s?.replace(/\s+/g, ' ').match(/(\d[\d.,]*)\s*(k|m|mil|b)?\b/i);
  if (!m) return null;
  const suffix = m[2]?.toLowerCase();
  if (!suffix) return parseInt(m[1].replace(/[.,]/g, ''), 10);
  const n = parseFloat(m[1].replace(',', '.'));
  return Math.round(n * ({ k: 1e3, mil: 1e3, m: 1e6, b: 1e9 })[suffix]);
}

export const clean = (s) => (s ?? '').replace(/[ \t ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

// El item (post, comentario, titular) al que pertenece un nodo. Los items pueden estar
// anidados (comentarios con respuestas), así que "propio" = el item más cercano.
export const ownerOf = (node) => node.closest('[data-ab-item]');
export const own = (item, selector) => [...item.querySelectorAll(selector)].filter((n) => ownerOf(n) === item);
