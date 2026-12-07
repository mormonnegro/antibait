// Genera los íconos PNG de la extensión a partir de un SVG (usa el Chromium de Playwright).
import { chromium } from 'playwright';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="28" fill="#0f1419"/>
  <path d="M64 26c4 16 22 24 22 46a22 22 0 0 1-44 0c0-10 5-17 11-22 0 9 4 14 8 14-3-12 0-26 3-38z" fill="#ff7a00"/>
  <path d="M64 62c2 7 10 11 10 20a10 10 0 0 1-20 0c0-6 4-10 7-12 0 4 2 6 3 6-1-5 0-10 0-14z" fill="#ffd400"/>
  <circle cx="64" cy="64" r="44" fill="none" stroke="#f4212e" stroke-width="11"/>
  <line x1="33" y1="95" x2="95" y2="33" stroke="#f4212e" stroke-width="11" stroke-linecap="round"/>
</svg>`;

const browser = await chromium.launch();
const page = await browser.newPage();
for (const size of [16, 32, 48, 128]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}</style><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" width="${size}" height="${size}">`);
  await page.screenshot({ path: `src/icons/${size}.png`, omitBackground: true });
}
await browser.close();
console.log('íconos listos en src/icons/');
