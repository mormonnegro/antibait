import { getSettings, saveSettings } from './lib/settings.js';
import { BUILTIN, siteEnabled, siteStatus } from './lib/sites.js';

const $ = (id) => document.getElementById(id);

let s = await getSettings();
$('enabled').checked = s.enabled;
$('enabled').addEventListener('input', () => saveSettings({ enabled: $('enabled').checked }));
$('hideCompletely').checked = s.hideCompletely;
$('hideCompletely').addEventListener('input', () => saveSettings({ hideCompletely: $('hideCompletely').checked }));
$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('dashboard').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') }));

// ---------------------------------------------------------------- en este sitio
// Como en un bloqueador de anuncios: se prende o apaga por sitio desde acá.

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
let host = null;
try {
  const u = new URL(tab?.url ?? '');
  if (u.protocol === 'http:' || u.protocol === 'https:') host = u.hostname;
} catch {}
// Sin la URL (no se tocó el ícono, sino que se abrió de otra forma): se le pregunta a la página.
if (!host && tab?.id != null && !tab.url) {
  host = await chrome.tabs.sendMessage(tab.id, { type: 'where' }).then((r) => r?.host ?? null, () => null);
}

function siteNote(st) {
  if (!s.enabled) return 'El filtro está apagado en todos lados.';
  if (st.manual) return st.enabled ? 'Lo prendiste vos.' : 'Lo apagaste vos.';
  if (st.builtin) return `Viene prendido en ${BUILTIN[st.key]}.`;
  if (st.private) return 'Sitio privado (mail, documentos, banco, chat…): apagado salvo que lo prendas. Si lo prendés, el texto de la página se manda a Jev.';
  if (st.enabled) return 'Prendido porque elegiste «en todos los sitios».';
  return 'Prendelo para ocultar titulares, posts y comentarios bait en este sitio.';
}

function renderSite() {
  const st = siteStatus(host, s);
  $('site').hidden = false;
  $('siteName').textContent = st.key;
  $('siteOn').checked = st.enabled;
  $('siteNote').textContent = siteNote(st);
  const n = s.rules?.[st.key]?.length ?? 0;
  $('siteRules').hidden = !n;
  $('siteRules').textContent = n ? `Usa ${n === 1 ? 'los posts que elegiste' : `${n} tipos de post que elegiste`} a mano. Se borran en Ajustes → Sitios.` : '';
}

if (host) {
  renderSite();
  $('siteOn').addEventListener('input', async () => {
    const { key } = siteStatus(host, s);
    const on = $('siteOn').checked;
    const sites = { ...s.sites };
    // Si coincide con lo que haría solo, no se guarda: la lista de excepciones queda limpia.
    if (on === siteEnabled(host, { ...s, sites: {} })) delete sites[key];
    else sites[key] = on;
    await saveSettings({ sites });
    s = await getSettings();
    renderSite();
  });
  // Elegir a mano: el popup se cierra y en la página pasás el mouse y hacés clic en un post.
  $('pick').addEventListener('click', async () => {
    const ok = await chrome.tabs.sendMessage(tab.id, { type: 'pick' }).catch(() => null);
    if (ok) window.close();
    else $('siteNote').textContent = 'No se pudo abrir en esta pestaña: recargala y probá de nuevo.';
  });
}

// ---------------------------------------------------------------- números

const st = await chrome.runtime.sendMessage({ type: 'stats' }).catch(() => null);
if (st && !st.error) {
  $('stats').innerHTML = '';
  for (const [label, value] of [
    ['ocultados', st.hidden],
    ['marcados 🚫', st.nPos],
    ['marcados 👍', st.nNeg],
    ['gasto Jev', `US$${st.costUsd.toFixed(4)}`],
  ]) {
    const d = document.createElement('div');
    d.className = 'stat';
    d.innerHTML = '<b></b><span></span>';
    d.querySelector('b').textContent = value;
    d.querySelector('span').textContent = label;
    $('stats').append(d);
  }
  $('hint').textContent = !s.apiKey && s.useJev
    ? 'Falta la clave de Jev: sin ella solo aprende de tus marcas.'
    : st.trained
      ? 'Filtro personal activo.'
      : 'Marcá posts con 🚫 / 👍 para entrenar tu filtro.';
}
