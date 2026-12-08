// Content script: corre en todas las páginas, pero solo trabaja en los sitios donde Antibait
// está prendido (X, Reddit y YouTube de entrada; el resto, desde el popup, o todos con
// «en todos los sitios»). Elige el adaptador y le pasa el control al núcleo. El selector de
// posts (clic derecho → «elegir posts como este») anda en cualquier sitio, prendido o no.
import { DEFAULT_SETTINGS } from '../lib/settings.js';
import { siteEnabled, siteKey } from '../lib/sites.js';
import * as core from './core.js';
import x from './adapters/x.js';
import universal from './adapters/universal.js';
import { startPicker } from './picker.js';

// X tiene su adaptador (datos extra para el panel y su lista virtualizada); el resto de los
// sitios usa el detector general.
const ADAPTERS = { 'x.com': x, 'twitter.com': x };

function main() {
  const host = location.hostname;
  const adapter = ADAPTERS[siteKey(host)] ?? universal;
  const active = (s) => s.enabled && siteEnabled(host, s);
  // Los posts que elegiste a mano en este sitio
  const rulesOf = (s) => JSON.stringify(s.rules?.[siteKey(host)] ?? []);
  let settings = { ...DEFAULT_SETTINGS };
  let running = false;

  chrome.storage.local.get('settings').then(({ settings: s }) => {
    settings = { ...DEFAULT_SETTINGS, ...s };
    adapter.setRules?.(JSON.parse(rulesOf(settings)));
    if (active(settings)) {
      running = true;
      core.start(adapter, settings);
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    const prev = settings;
    settings = { ...DEFAULT_SETTINGS, ...changes.settings.newValue };
    const now = active(settings);
    if (rulesOf(prev) !== rulesOf(settings)) {
      // Cambió qué es un post en este sitio: se empieza de cero con la regla nueva.
      adapter.setRules?.(JSON.parse(rulesOf(settings)));
      if (running) core.stop();
      running = now;
      if (now) core.start(adapter, settings);
      return;
    }
    if (running && !now) {
      running = false;
      core.stop();
    } else if (!running && now) {
      running = true;
      core.start(adapter, settings);
    } else if (running) core.update(prev, settings);
  });
}

if (!window.__antibait) {
  window.__antibait = true;
  main();
  // Lo último que tocaste con el botón derecho: desde ahí arranca «elegir posts como este».
  let lastContext = null;
  document.addEventListener('contextmenu', (e) => { lastContext = e.target; }, true);
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    // El popup pregunta en qué sitio está esta pestaña (para «En este sitio»).
    if (msg?.type === 'where') reply({ host: location.hostname });
    // Clic derecho → «Antibait: elegir posts como este», o el botón del popup (sin punto de partida)
    if (msg?.type === 'pick') {
      startPicker(msg.fromContextMenu && lastContext?.isConnected ? lastContext : null);
      reply({ ok: true });
    }
  });
}
