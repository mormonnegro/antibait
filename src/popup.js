import { getSettings, saveSettings } from './lib/settings.js';

const $ = (id) => document.getElementById(id);

const s = await getSettings();
$('enabled').checked = s.enabled;
$('enabled').addEventListener('input', () => saveSettings({ enabled: $('enabled').checked }));
$('hideCompletely').checked = s.hideCompletely;
$('hideCompletely').addEventListener('input', () => saveSettings({ hideCompletely: $('hideCompletely').checked }));
$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('dashboard').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') }));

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
      : 'Marcá tweets con 🚫 / 👍 para entrenar tu filtro.';
}
