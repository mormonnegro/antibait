// Antibait · demo de la landing: reproduce lo que hace la extensión en el feed de X.
(() => {
  const POSTS = [
    { name: 'Noticias AR', user: 'noticias_ar', time: '12 min', color: '#1d9bf0', stats: ['34', '12', '210', '18 mil'],
      text: 'El Congreso aprobó en general el presupuesto 2027. La votación en particular sigue mañana a las 10.' },
    { name: 'Indignado', user: 'indignado_ok', time: '38 min', color: '#e0245e', stats: ['1,2 mil', '410', '880', '96 mil'],
      text: 'Si todavía defendés a este partido sos cómplice. No hay otra explicación. RT si estás harto.',
      rage: 91, reason: 'Jev: busca enojo 94%, cebo de interacción 88%, desprecio/insulto 71%' },
    { name: 'Recetas fáciles', user: 'recetas_faciles', time: '1 h', color: '#17bf63', stats: ['8', '41', '502', '22 mil'],
      text: 'Pan casero con masa madre: 500 g de harina, 350 ml de agua y 10 g de sal. Doce horas de levado y al horno.' },
    { name: 'Hincha Furioso', user: 'hincha_furioso', time: '2 h', color: '#f45d22', stats: ['734', '96', '310', '41 mil'],
      text: 'Este árbitro está comprado, no hay otra. Vergüenza total, que lo echen y que no dirija nunca más.',
      rage: 87, reason: 'Jev: busca enojo 92%, mala fe 81%, desprecio/insulto 77%' },
    { name: 'Clima BA', user: 'clima_ba', time: '2 h', color: '#794bc4', stats: ['3', '9', '148', '7 mil'],
      text: 'Mañana: nublado, con chaparrones aislados por la tarde. Máxima de 21°, mínima de 14°. Llevá paraguas ☂️' },
    { name: 'Opinólogo', user: 'opinologo', time: '3 h', color: '#ffad1f', stats: ['512', '38', '96', '30 mil'],
      text: 'Los que todavía usan ese lenguaje de programación son dinosaurios que no quieren aprender. Jubílense.',
      rage: 78, reason: 'Jev: desprecio/insulto 90%, busca enojo 74%' },
    { name: 'Devs AR', user: 'devs_ar', time: '4 h', color: '#0f9d8a', stats: ['21', '64', '389', '15 mil'],
      text: 'Salió la nueva versión del framework: el renderizado en el servidor ahora es el doble de rápido. Las notas, en el hilo 🧵' },
  ];

  const ICONS = {
    reply: 'M4.5 6.5A2.5 2.5 0 0 1 7 4h10a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 17 16H10l-4.5 4v-4A2.5 2.5 0 0 1 4.5 13.5z',
    repost: 'M4 9V8a3 3 0 0 1 3-3h11m0 0-3-3m3 3-3 3M20 15v1a3 3 0 0 1-3 3H6m0 0 3 3m-3-3 3-3',
    like: 'M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z',
    views: 'M5 20v-8M10 20V5M15 20v-6M20 20V9',
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const feed = $('#feed');
  const list = $('#tweets');
  if (!feed || !list) return;

  const state = { enabled: true, full: false, analyzed: false };
  const posts = POSTS.map((p) => ({ ...p, label: null, revealed: false, pending: true }));

  // ---------------------------------------------------------------- DOM
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', ICONS[name]);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
    return svg;
  }

  function build(p) {
    const tw = el('div', 'tw');
    const inner = el('div', 'tw-in');

    const ov = el('div', 'dm-overlay');
    const ovText = el('div', 'dm-ov-text');
    p.ovTitle = el('strong');
    p.ovReason = el('span', 'dm-reason');
    ovText.append(p.ovTitle, p.ovReason);
    const ovActs = el('div', 'dm-ov-actions');
    p.btnToggle = el('button', 'dm-link', 'Ver');
    p.btnSecond = el('button', 'dm-link');
    p.btnToggle.type = p.btnSecond.type = 'button';
    ovActs.append(p.btnToggle, p.btnSecond);
    ov.append(ovText, ovActs);

    const post = el('div', 'post');
    const av = el('div', 'av', p.name[0]);
    av.style.background = p.color;
    av.setAttribute('aria-hidden', 'true');
    const main = el('div', 'post-main');
    const hd = el('div', 'post-hd');
    hd.append(el('b', '', p.name), el('span', '', `@${p.user} · ${p.time}`));
    const tx = el('div', 'post-tx', p.text);
    const acts = el('div', 'acts');
    ['reply', 'repost', 'like', 'views'].forEach((k, i) => {
      const a = el('span', 'act');
      a.append(icon(k), document.createTextNode(p.stats[i]));
      acts.append(a);
    });
    p.ctrl = el('span', 'dm-ctrl');
    p.btnRage = el('button', 'dm-btn', '🚫');
    p.btnOk = el('button', 'dm-btn', '👍');
    p.btnRage.type = p.btnOk.type = 'button';
    p.btnRage.title = 'Bait: no quiero ver más de esto';
    p.btnOk.title = 'Está bien, no es bait';
    p.btnRage.setAttribute('aria-label', `Marcar como bait el post de @${p.user}`);
    p.btnOk.setAttribute('aria-label', `Marcar como no bait el post de @${p.user}`);
    p.ctrl.append(p.btnRage, p.btnOk);
    acts.append(p.ctrl);
    main.append(hd, tx, acts);
    post.append(av, main);

    inner.append(ov, post);
    tw.append(inner);
    p.node = tw;

    p.btnToggle.addEventListener('click', () => { p.revealed = !p.revealed; render(); });
    p.btnSecond.addEventListener('click', () => (p.label === 'rage' ? undo(p) : mark(p, 'ok')));
    p.btnRage.addEventListener('click', () => mark(p, 'rage'));
    p.btnOk.addEventListener('click', () => mark(p, 'ok'));
    return tw;
  }

  // ---------------------------------------------------------------- lógica
  const isHidden = (p) => state.enabled && !p.pending && (p.label === 'rage' || (!!p.rage && p.label !== 'ok'));

  function render() {
    let hidden = 0;
    let marked = 0;
    for (const p of posts) {
      const h = isHidden(p);
      if (h) hidden++;
      if (p.label === 'rage') marked++;
      const gone = h && state.full;
      p.node.classList.toggle('gone', gone);
      p.node.classList.toggle('hidden', h && !state.full && !p.revealed);
      p.node.classList.toggle('revealed', h && !state.full && p.revealed);
      p.node.classList.toggle('pending', state.enabled && p.pending);
      p.node.inert = gone;
      p.ovTitle.textContent = p.label === 'rage'
        ? '🚫 Lo marcaste como bait'
        : `🚫 Ocultado: probable ragebait de @${p.user} · ${p.rage}%`;
      p.ovReason.textContent = p.label === 'rage' ? '' : p.reason ?? '';
      p.ovReason.hidden = p.label === 'rage';
      p.btnToggle.textContent = p.revealed ? 'Ocultar' : 'Ver';
      p.btnSecond.textContent = p.label === 'rage' ? 'Deshacer' : 'No era bait';
      p.ctrl.hidden = !state.enabled;
      p.btnRage.classList.toggle('on', p.label === 'rage');
      p.btnOk.classList.toggle('on', p.label === 'ok');
    }
    $('#demo-hidden').textContent = hidden;
    $('#demo-pos').textContent = marked;
    const empty = $('.feed-empty');
    if (empty) empty.hidden = !posts.every((p) => p.node.classList.contains('gone'));
  }

  function counts() {
    const pos = posts.filter((p) => p.label === 'rage').length;
    const neg = posts.filter((p) => p.label === 'ok').length;
    return `${pos} 🚫 / ${neg} 👍`;
  }

  function mark(p, which) {
    p.label = which;
    p.revealed = false;
    p.pending = false;
    render();
    if (which === 'rage' && state.full) {
      toast(`Ocultado y anotado como bait · ${counts()}`, { label: 'Deshacer', run: () => undo(p) });
    } else {
      toast(`${which === 'rage' ? 'Anotado como bait' : 'Anotado como OK'} · ${counts()} · Tu filtro aprende de esto.`);
    }
  }

  function undo(p) {
    p.label = null;
    p.revealed = false;
    render();
    toast('Marca eliminada');
  }

  // ---------------------------------------------------------------- aviso flotante
  const toastEl = $('#toast');
  let toastTimer;
  function toast(text, action) {
    toastEl.replaceChildren(document.createTextNode(text));
    if (action) {
      const b = el('button', '', action.label);
      b.type = 'button';
      b.addEventListener('click', () => { toastEl.classList.remove('show'); action.run(); });
      toastEl.append(b);
    }
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), action ? 6000 : 3200);
  }

  // ---------------------------------------------------------------- análisis inicial (difuminado → decisión)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function analyze() {
    if (state.analyzed) return;
    state.analyzed = true;
    posts.forEach((p, i) => {
      setTimeout(() => { p.pending = false; render(); }, reduced ? 0 : 500 + i * 260);
    });
    if (!reduced) setTimeout(() => $('.popup')?.classList.add('flash'), 700 + posts.length * 260);
  }

  function reset() {
    for (const p of posts) Object.assign(p, { label: null, revealed: false, pending: true });
    state.analyzed = false;
    state.full = false;
    state.enabled = true;
    $('#demo-full').checked = false;
    $('#demo-enabled').checked = true;
    $('.popup')?.classList.remove('flash');
    render();
    analyze();
  }

  posts.forEach((p) => list.append(build(p)));
  render();

  $('#demo-full').addEventListener('change', (e) => {
    state.full = e.target.checked;
    feed.dataset.mode = state.full ? 'completo' : 'aviso';
    render();
  });
  $('#demo-enabled').addEventListener('change', (e) => {
    state.enabled = e.target.checked;
    render();
  });
  $('#demo-reset').addEventListener('click', reset);

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { analyze(); io.disconnect(); }
    }, { threshold: 0.25 });
    io.observe(feed);
  } else analyze();

  // ---------------------------------------------------------------- copiar brave://extensions
  for (const b of document.querySelectorAll('[data-copy]')) {
    b.addEventListener('click', async () => {
      const text = b.dataset.copy;
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = Object.assign(document.createElement('textarea'), { value: text });
        document.body.append(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      b.classList.add('done');
      setTimeout(() => b.classList.remove('done'), 1800);
    });
  }
})();
