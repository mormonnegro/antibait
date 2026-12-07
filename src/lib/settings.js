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
