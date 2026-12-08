// X (x.com / twitter.com).
// X cambia su DOM seguido. A diciembre de 2026 ya no usa data-testid ni <time>: cada post es
// un <article> con su propia barra de acciones (role="group"), dentro de un
// <div role="link" data-href="/usuario/status/ID">, y las citas son <article> anidados.
// Se soportan las dos variantes (la vieja con data-testid y la nueva).
import { hash, parseCount } from '../util.js';

const TEXT = '[data-testid="tweetText"], div[lang][dir]';
const mine = (article, node) => node.closest('article') === article;
const statusOf = (href) => href?.match(/^\/([^/?#]+)\/status\/(\d+)/);

// La barra de responder/repostear/me gusta. Ojo: el reproductor de video también tiene
// un role="group" ("Seek slider"), así que no alcanza con el rol.
const ENGAGEMENT = '[data-engagement-action], [data-testid="reply"], [data-testid="like"], [data-testid="unlike"]';
const isActionBar = (g) => !!g.querySelector(ENGAGEMENT) || g.querySelectorAll('button').length >= 4;

function actionBar(article) {
  const bars = [...article.querySelectorAll('[role="group"]')].filter((g) => mine(article, g) && isActionBar(g));
  return bars[bars.length - 1] ?? null;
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
  const views = [...article.querySelectorAll('a[href$="/analytics"]')].find((a) => mine(article, a));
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

export default {
  name: 'x',
  quick: 'article',
  collapse: 'pixel', // la lista virtualizada de X re-mide las celdas: con display:none queda el hueco
  cover: false, // la lista de X es una columna: el aviso va como barra, como siempre

  // Un post es un <article> que tiene su propia barra de acciones (las citas no tienen).
  items: () => [...document.querySelectorAll('article')].filter((a) => !!actionBar(a)),
  mode: () => 'children',

  extract(article) {
    const all = [...article.querySelectorAll(TEXT)];
    const nodes = all.filter((n) => !all.some((m) => m !== n && m.contains(n)));
    const read = (list) => list.map((n) => n.innerText.trim()).filter(Boolean);
    const own = read(nodes.filter((n) => mine(article, n)));
    const quoted = read(nodes.filter((n) => !mine(article, n)));
    if (!own.length && !quoted.length) return null; // sin texto (solo imagen/video): no lo tocamos

    // ID: primero el contenedor del post (DOM nuevo), si no el link al tweet (DOM viejo, con <time>).
    let m = statusOf(article.parentElement?.closest('[data-href]')?.getAttribute('data-href'));
    if (!m) {
      const links = [...article.querySelectorAll('a[href*="/status/"]')].filter((a) => mine(article, a));
      const link = links.find((a) => a.querySelector('time')) ?? links.find((a) => statusOf(a.getAttribute('href')));
      m = statusOf(link?.getAttribute('href'));
    }
    const text = [own[0] ?? '', ...[...own.slice(1), ...quoted].map((q) => `[Cita] ${q}`)].filter(Boolean).join('\n\n');
    return {
      id: m ? m[2] : `h${hash(text)}`,
      kind: 'tweet',
      site: 'x.com',
      author: m ? `@${m[1]}` : '',
      authorUrl: m ? `https://x.com/${m[1]}` : null,
      url: m ? `https://x.com/${m[1]}/status/${m[2]}` : null,
      text,
      engagement: engagement(article),
      repostedBy: repostedBy(article),
      where: where(),
    };
  },

  placeControls(article, ctrl) {
    const bar = actionBar(article);
    if (bar) bar.append(ctrl);
    else {
      ctrl.classList.add('ab-floating');
      article.append(ctrl);
    }
  },

  // La celda de la lista virtualizada (se achica a 1 px en «ocultar por completo»).
  cellOf: (article) =>
    article.closest('li[data-index]') ?? article.closest('[data-testid="cellInnerDiv"]') ?? article.parentElement?.closest('[data-href]') ?? article,

  // En la página de un tweet, el tweet principal nunca se oculta (entraste a verlo).
  isFocal: (article, t) => location.pathname.match(/\/status\/(\d+)/)?.[1] === t.id,
};
