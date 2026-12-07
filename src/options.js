import { DEFAULT_SETTINGS, getSettings, saveSettings } from './lib/settings.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg).then((r) => {
  if (r?.error) throw new Error(r.error);
  return r;
});

const FIELDS = ['enabled', 'hideCompletely', 'blurPending', 'threshold', 'useJev', 'apiKey', 'definition', 'model', 'apiBase'];

function readField(id) {
  const n = $(id);
  if (n.type === 'checkbox') return n.checked;
  if (n.type === 'range') return Number(n.value);
  return n.value.trim();
}

async function load() {
  const s = await getSettings();
  for (const id of FIELDS) {
    const n = $(id);
    if (n.type === 'checkbox') n.checked = s[id];
    else n.value = s[id];
  }
  $('thresholdOut').textContent = `${Math.round(s.threshold * 100)}%`;
}

let saveTimer;
for (const id of FIELDS) {
  const n = $(id);
  const ev = n.type === 'checkbox' || n.type === 'range' ? 'input' : 'change';
  n.addEventListener(ev, () => {
    if (id === 'threshold') $('thresholdOut').textContent = `${Math.round(readField(id) * 100)}%`;
    clearTimeout(saveTimer);
    // model y apiBase vacíos vuelven al valor por defecto
    const value = n.type === 'text' && !readField(id) ? DEFAULT_SETTINGS[id] : readField(id);
    saveTimer = setTimeout(() => saveSettings({ [id]: value }), 250);
  });
}

$('testKey').addEventListener('click', async () => {
  await saveSettings({ apiKey: readField('apiKey') });
  $('keyStatus').textContent = 'Probando…';
  const r = await send({ type: 'testKey' });
  $('keyStatus').textContent = r.ok
    ? `✅ Funciona. Modelos: ${r.models.join(', ') || '(sin lista)'}`
    : `❌ ${r.error}`;
});

$('warmup').addEventListener('click', async () => {
  $('warmup').disabled = true;
  try {
    await send({ type: 'warmup' });
  } catch (e) {
    $('embedState').textContent = `❌ ${e.message}`;
  }
  $('warmup').disabled = false;
  refresh();
});

$('export').addEventListener('click', async () => {
  const data = await send({ type: 'export' });
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `antibait-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  URL.revokeObjectURL(url);
});

$('import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const r = await send({ type: 'import', data: JSON.parse(await file.text()) });
    alert(`Importadas ${r.imported} marcas.`);
  } catch (err) {
    alert(`No se pudo importar: ${err.message}`);
  }
  e.target.value = '';
  refreshAll();
});

$('reset').addEventListener('click', async () => {
  if (!confirm('¿Borrar todas tus marcas, el caché de tweets y las estadísticas?')) return;
  await send({ type: 'reset', what: 'all' });
  refreshAll();
});

const EMBED_STATE = {
  idle: 'Modelo local: no cargado todavía',
  loading: 'Modelo local: descargando',
  ready: '✅ Modelo local listo',
  error: '❌ Modelo local con error',
};

function stat(label, value) {
  const d = document.createElement('div');
  d.className = 'stat';
  d.innerHTML = '<b></b><span></span>';
  d.querySelector('b').textContent = value;
  d.querySelector('span').textContent = label;
  return d;
}

async function refresh() {
  try {
    const s = await send({ type: 'stats' });
    $('stats').replaceChildren(
      stat('marcados 🚫', s.nPos),
      stat('marcados 👍', s.nNeg),
      stat('tweets analizados', s.nTweets),
      stat('ocultados', s.hidden),
      stat('consultas a Jev', s.jevCalls),
      stat('gasto estimado', `US$${s.costUsd.toFixed(4)}`),
    );
    const need = s.trained ? '' : ` · Marcá al menos 3 🚫 y algunos 👍 para activar tu filtro personal.`;
    $('stats').append(Object.assign(document.createElement('p'), {
      className: 'muted full',
      textContent: `${s.trained ? '✅ Filtro personal activo' : 'Filtro personal en espera'} · ${s.nImplicit} tweets vistos sin marcar usados como referencia${need}`,
    }));
    const e = s.embedder ?? {};
    $('embedState').textContent = `${EMBED_STATE[e.state] ?? e.state}${e.state === 'loading' ? ` ${Math.round((e.progress ?? 0) * 100)}%` : ''}${e.error ? `: ${e.error}` : ''}`;
    $('warmup').hidden = e.state === 'ready';
    $('lastError').textContent = s.lastError ? `Último error (${new Date(s.lastErrorAt).toLocaleString()}): ${s.lastError}` : '';
  } catch (err) {
    $('lastError').textContent = `No se pudo leer el estado: ${err.message}`;
  }
}

async function refreshExamples() {
  const list = await send({ type: 'examples' }).catch(() => []);
  $('examples').replaceChildren(
    ...(list.length
      ? list.slice(0, 200).map((ex) => {
          const li = document.createElement('li');
          li.innerHTML = '<span class="tag"></span><span class="txt"></span><button class="x" title="Quitar marca">✕</button>';
          li.querySelector('.tag').textContent = ex.label === 1 ? '🚫' : '👍';
          li.querySelector('.txt').textContent = `${ex.author ? `${ex.author}: ` : ''}${ex.text}`;
          li.querySelector('.x').addEventListener('click', async () => {
            await send({ type: 'unlabel', id: ex.id });
            refreshAll();
          });
          return li;
        })
      : [Object.assign(document.createElement('li'), { className: 'muted', textContent: 'Todavía no marcaste tweets. Usá 🚫 y 👍 debajo de cada tweet en x.com.' })]),
  );
}

function refreshAll() {
  refresh();
  refreshExamples();
}

load();
refreshAll();
setInterval(refresh, 3000);
window.addEventListener('focus', refreshExamples);
