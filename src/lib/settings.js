import { DEFAULT_API_BASE } from './jev.js';

export const DEFAULT_SETTINGS = {
  enabled: true,
  apiKey: '',
  apiBase: DEFAULT_API_BASE,
  model: 'jev-latest',
  useJev: true,
  definition: '',
  threshold: 0.65,
  blurPending: true,
  hideCompletely: false, // true: lo que el filtro agarra desaparece sin dejar aviso
  blockClickbait: true, // titulares y posts que esconden o exageran para que hagas clic
  allSites: false, // true: en todos los sitios (menos los privados), como un bloqueador de anuncios
  sites: {}, // { 'clarin.com': true, 'reddit.com': false }: lo que prendiste o apagaste a mano
  rules: {}, // { 'tiktok.com': [{ selector, kind }] }: los posts que elegiste a mano (clic derecho)
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings ?? {}) };
}

export async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}
