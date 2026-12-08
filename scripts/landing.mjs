// Arma la landing (site/public): el .zip de la extensión, la imagen para compartir y,
// con --deploy, la sube a Cloudflare (antibait.mormon.garden).
// Uso: node scripts/landing.mjs [--deploy]
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync, cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUB = path.join(ROOT, 'site/public');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opts });

// 1. Extensión compilada → antibait-<versión>.zip (adentro, una carpeta «antibait»)
run('node', ['build.mjs']);
const { version } = JSON.parse(readFileSync(path.join(ROOT, 'dist/manifest.json'), 'utf8'));
for (const f of readdirSync(PUB)) if (/^antibait-.*\.zip$/.test(f)) rmSync(path.join(PUB, f));
const tmp = mkdtempSync(path.join(tmpdir(), 'antibait-zip-'));
cpSync(path.join(ROOT, 'dist'), path.join(tmp, 'antibait'), { recursive: true });
const zipName = `antibait-${version}.zip`;
run('zip', ['-q', '-r', '-X', '-9', path.join(PUB, zipName), 'antibait', '-x', '*.DS_Store'], { cwd: tmp });
rmSync(tmp, { recursive: true, force: true });
const mb = (statSync(path.join(PUB, zipName)).size / 1e6).toFixed(1).replace('.', ',');
console.log(`${zipName}: ${mb} MB`);

// 2. Versión y tamaño en la página
const indexPath = path.join(PUB, 'index.html');
const html = readFileSync(indexPath, 'utf8')
  .replace(/antibait-[\d.]+\.zip/g, zipName)
  .replace(/v[\d.]+ · \.zip[^<]*/g, `v${version} · .zip · ${mb} MB`)
  .replace(/Antibait [\d.]+ · un proyecto/g, `Antibait ${version} · un proyecto`);
writeFileSync(indexPath, html);

// 3. Imagen para compartir (1200×630)
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
const icon = readFileSync(path.join(PUB, 'icon-128.png')).toString('base64');
await page.setContent(`<!doctype html><html><body style="margin:0;width:1200px;height:630px;background:#0d0d0d;color:#f2f1ed;
  font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;flex-direction:column;justify-content:center;padding:0 88px;box-sizing:border-box;
  background-image:radial-gradient(800px 420px at 85% 10%,rgba(238,116,68,.22),transparent 70%)">
  <div style="display:flex;align-items:center;gap:16px;font-size:34px;font-weight:750"><img src="data:image/png;base64,${icon}" width="56" height="56" style="border-radius:12px">Antibait</div>
  <div style="font-size:84px;font-weight:800;letter-spacing:-.035em;line-height:1.02;margin-top:34px">Sacá el <span style="color:#ee7444;position:relative">bait<span style="position:absolute;left:-3%;right:-3%;top:52%;height:8px;background:#f2f1ed;border-radius:9px;transform:rotate(-4deg)"></span></span><br>de lo que leés.</div>
  <div style="font-size:30px;color:#a3a19a;margin-top:30px">Como un bloqueador de anuncios, pero para el bait · Brave y Chrome</div>
  <div style="margin-top:44px;display:flex;align-items:center;justify-content:space-between;gap:16px;width:760px;padding:16px 22px;border-radius:14px;background:rgba(127,127,127,.12);color:#8b98a5;font-size:22px">
    <span><b style="color:#c9ced3">🚫 Ocultado: probable ragebait de @indignado_ok · 91%</b></span>
    <span style="border:1px solid rgba(127,127,127,.45);border-radius:99px;padding:4px 14px;font-size:18px">Ver</span></div>
</body></html>`);
await page.screenshot({ path: path.join(PUB, 'og.png') });
await browser.close();
console.log('og.png listo');

// 4. Subir
if (process.argv.includes('--deploy')) {
  run('npx', ['-y', 'wrangler@4', 'deploy'], { cwd: path.join(ROOT, 'site') });
}
