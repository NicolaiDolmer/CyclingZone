// #5113 phase A: render the genome with Three.js (headless Chromium, hardware GPU) in the A2 "Blød 3D"
// look, put it in the sportscard frame from taste round 1 (#11), run the automatic gate and write a
// side-by-side sheet against the A2 reference at 512, 96 and 40 px.
//
// node run.mjs <stage> <three+esbuild toolkit dir> <node_modules with playwright+sharp> <MPFB skins dir> <A2 reference png> [<review dir>]
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [stage, tools, modules, skins, a2Png, target] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const { build } = require(path.join(tools, 'node_modules/esbuild'));
const { chromium } = require(path.join(modules, 'playwright'));
const sharp = require(path.join(modules, 'sharp'));
const here = path.dirname(fileURLToPath(import.meta.url));
const S = 1024, AGES = [16, 30, 60], SIZES = [512, 96, 40];
const T = { ageChanged: .06, eyeContrast: 12 };

const bundle = await build({
  entryPoints: [path.join(here, 'view.mjs')], nodePaths: [path.join(tools, 'node_modules')],
  bundle: true, format: 'esm', write: false, target: 'chrome130',
});
const files = new Map([
  ['/', ['text/html', '<!doctype html><html lang="da"><meta charset="utf-8"><title>Stilbillede</title><body style="margin:0"><script type="module" src="/view.js"></script>']],
  ['/view.js', ['text/javascript', Buffer.from(bundle.outputFiles[0].contents)]],
  ['/portrait.glb', ['model/gltf-binary', await fs.readFile(path.join(stage, 'portrait.glb'))]],
  ['/meta.json', ['application/json', await fs.readFile(path.join(stage, 'meta.json'))]],
  ['/genome.json', ['application/json', await fs.readFile(path.join(here, 'genome.json'))]],
  ['/skin-mid.png', ['image/png', await fs.readFile(path.join(skins, 'middleage_caucasian_male/middleage_lightskinned_male_diffuse.png'))]],
  ['/skin-old.png', ['image/png', await fs.readFile(path.join(skins, 'old_caucasian_male/old_lightskinned_male_diffuse.png'))]],
]);
const meta = JSON.parse(files.get('/meta.json')[1]);

// Sportscard frame (taste round 1, #11): slate card, cream grid lines, cream diagonal band, thin cream
// inner border. Same frame for the reference and the render so only the portrait differs.
const SLATE = '#334c60', CREAM = '#e2dbd0';
function frameSvg(layer) {
  if (layer === 'border') return Buffer.from(`<svg width="${S}" height="${S}" xmlns="http://www.w3.org/2000/svg">
    <path fill-rule="evenodd" fill="${SLATE}" d="M0 0H${S}V${S}H0Z M38 14H986A24 24 0 0 1 1010 38V986A24 24 0 0 1 986 1010H38A24 24 0 0 1 14 986V38A24 24 0 0 1 38 14Z"/>
    <rect x="14" y="14" width="996" height="996" rx="24" fill="none" stroke="${CREAM}" stroke-width="3"/></svg>`);
  const lines = [];
  for (let y = 105; y < S; y += 100) lines.push(`<path d="M0 ${y}H${S}"/>`);
  for (let c = -1100; c < 2100; c += 108) lines.push(`<path d="M${c} ${S} L${c + S} 0"/>`);
  return Buffer.from(`<svg width="${S}" height="${S}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${S}" height="${S}" fill="${SLATE}"/>
    <g stroke="${CREAM}" stroke-opacity=".55" stroke-width="2">${lines.join('')}</g>
    <path fill="${CREAM}" d="M450 0 L870 0 L${S} 0 L${S} 410 L410 ${S} L0 ${S} L0 580 Z"/></svg>`);
}
async function inFrame(portrait) {
  return sharp(frameSvg('bg')).composite([{ input: portrait }, { input: frameSvg('border') }]).png().toBuffer();
}

const report = { thresholds: T, age: [], readable40: [], mesh: {}, sizes: {} };
const failures = [];
const out = {};
const browser = await chromium.launch({ channel: 'msedge', args: ['--use-angle=d3d11', '--enable-gpu'] });
try {
  const page = await browser.newPage({ viewport: { width: S, height: S } });
  page.on('pageerror', e => failures.push({ browser: String(e) }));
  page.on('console', m => { if (m.type() === 'error') console.error(m.text()); });
  await page.route('http://stilbillede.local/**', async route => {
    const f = files.get(new URL(route.request().url()).pathname);
    return f ? route.fulfill({ contentType: f[0], body: f[1] }) : route.abort();
  });
  await page.goto('http://stilbillede.local/');
  await page.waitForFunction(() => window.portrait, null, { timeout: 60000 });
  report.gpu = await page.evaluate(() => window.portrait.gpu);
  for (const age of AGES) {
    const t0 = Date.now();
    const png = Buffer.from(await page.evaluate(a => window.portrait.render(a), { age }), 'base64');
    report.sizes['renderMs-' + age] = Date.now() - t0;
    const eyes = await page.evaluate(a => window.portrait.projected.get(a), age);
    const framed = await inFrame(png);
    await fs.writeFile(path.join(stage, `a2-${age}-raw.png`), png);
    await fs.writeFile(path.join(stage, `a2-${age}.png`), framed);
    out[age] = { framed, eyes };
  }
} finally {
  await browser.close();
}

// Reference: A2 (round 1 image 02, unframed on warm grey) put in the same frame. The grey backdrop is
// keyed out so the card shows through, as in round 2's sheet A.
const a2raw = await sharp(a2Png).resize(S, S).ensureAlpha().raw().toBuffer();
for (let i = 0; i < S * S; i++) {
  const r = a2raw[i * 4], g = a2raw[i * 4 + 1], b = a2raw[i * 4 + 2];
  const d = Math.abs(r - 112) + Math.abs(g - 97) + Math.abs(b - 91);
  a2raw[i * 4 + 3] = d < 48 ? 0 : d < 70 ? Math.round((d - 48) / 22 * 255) : 255;
}
const refFramed = await inFrame(await sharp(a2raw, { raw: { width: S, height: S, channels: 4 } }).png().toBuffer());
await fs.writeFile(path.join(stage, 'a2-reference.png'), refFramed);

const rgbAt = async (png, size) => sharp(png).resize(size, size).removeAlpha().raw().toBuffer();
// 1) Ages distinguishable: pixel change in the face box (512 px) between age pairs.
for (const [a, b] of [[16, 30], [30, 60], [16, 60]]) {
  const e = out[a].eyes, cx = (e[0][0] + e[1][0]) / 2 * 512, cy = (e[0][1] + e[1][1]) / 2 * 512;
  const ra = await rgbAt(out[a].framed, 512), rb = await rgbAt(out[b].framed, 512);
  let n = 0, ch = 0;
  for (let y = Math.round(cy - 90); y < cy + 110; y++) for (let x = Math.round(cx - 90); x < cx + 90; x++) {
    const k = (y * 512 + x) * 3; n++;
    ch += Math.max(Math.abs(ra[k] - rb[k]), Math.abs(ra[k + 1] - rb[k + 1]), Math.abs(ra[k + 2] - rb[k + 2])) >= 24;
  }
  report.age.push({ pair: [a, b], faceChanged: Math.round(ch / n * 1000) / 1000 });
  if (ch / n < T.ageChanged) failures.push({ age: [a, b], faceChanged: ch / n });
}
// 2) Readability at 40 px: both eyes darker than the cheek below them.
for (const age of AGES) {
  const rgb = await rgbAt(out[age].framed, 40);
  const L = (x, y) => { const i = (y * 40 + x) * 3; return rgb[i] * .2126 + rgb[i + 1] * .7152 + rgb[i + 2] * .0722; };
  const c = out[age].eyes.map(([u, v]) => {
    const x = Math.round(u * 40 - .5), y = Math.round(v * 40 - .5);
    let dark = 255; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) dark = Math.min(dark, L(x + dx, y + dy));
    return Math.round((L(x, y + 3) + L(x - 1, y + 3) + L(x + 1, y + 3)) / 3 - dark);
  });
  report.readable40.push({ age, eyeContrast: c });
  if (c.some(v => v < T.eyeContrast)) failures.push({ readable: age, contrast: c });
}
// 3) Mesh: 0 intersecting triangle pairs between jersey and visible skin (BVH in author.py).
for (const age of AGES) {
  report.mesh[age] = { jerseySkinTriangles: meta.ages[age].jerseySkinTriangles, helmet: 'ingen hjelm i portraet (ejerbeslutning 8/12, #5113)' };
  if (meta.ages[age].jerseySkinTriangles !== 0) failures.push({ mesh: age });
}
// File sizes at list sizes (WebP, as served).
for (const size of [24, 40, 96, 256, 512]) report.sizes['webp-' + size] = (await sharp(out[30].framed).resize(size, size).webp({ quality: 80 }).toBuffer()).length;
report.failures = failures;
report.passed = failures.length === 0;
await fs.writeFile(path.join(stage, 'gate.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
if (failures.length) process.exitCode = 2;

// Sheet: A2 reference | Three.js 16 | 30 | 60, each at 512 with 96 and 40 (real size + 4x nearest) below.
const dir = target || stage;
await fs.mkdir(dir, { recursive: true });
const G = 20, colW = 512 + G, top = 136, W2 = G + colW * 4, H2 = top + 512 + 200;
const cols = [['A2 · reference (smagsrunde 2)', refFramed], ...AGES.map(a => [`Three.js + MPFB · ${a} år`, out[a].framed])];
const tiles = [], text = [];
for (const [i, [label, png]] of cols.entries()) {
  const x = G + i * colW;
  tiles.push({ input: await sharp(png).resize(512, 512).png().toBuffer(), left: x, top });
  tiles.push({ input: await sharp(png).resize(96, 96).png().toBuffer(), left: x, top: top + 512 + 40 });
  const s40 = await sharp(png).resize(40, 40).png().toBuffer();
  tiles.push({ input: s40, left: x + 116, top: top + 512 + 40 });
  tiles.push({ input: await sharp(s40).resize(160, 160, { kernel: 'nearest' }).png().toBuffer(), left: x + 176, top: top + 512 + 26 });
  text.push(`<text x="${x}" y="${top - 12}" font-size="17" font-weight="700">${label}</text>`,
    `<text x="${x}" y="${top + 512 + 30}" font-size="12">96 px</text><text x="${x + 116}" y="${top + 512 + 30}" font-size="12">40 px</text>`,
    `<text x="${x + 176}" y="${top + 512 + 20}" font-size="12">40 px forstørret 4×</text>`);
}
const svg = `<svg width="${W2}" height="${H2}" xmlns="http://www.w3.org/2000/svg"><g font-family="Inter, Arial, sans-serif" fill="#1d1b26">
  <text x="${G}" y="42" font-size="28" font-weight="700">Stilbillede #5113 · Three.js-render mod A2 Blød 3D</text>
  <text x="${G}" y="68" font-size="14">Samme genom · MPFB-aldersmakro 16 / 30 / 60 · CC0-hud, -hår og -trøje · 3/4 fra venstre · sportskortramme fra runde 1 (#11) · 512, 96 og 40 px</text>
  <text x="${G}" y="90" font-size="14" font-weight="700" fill="${report.passed ? '#1f7a3a' : '#b3261e'}">Teknisk gate (alder, 40 px, mesh): ${report.passed ? 'grøn' : 'rød'} · lighed med A2 vurderes i teksten på #5113</text>
  ${text.join('')}</g></svg>`;
await sharp({ create: { width: W2, height: H2, channels: 3, background: '#f6f4ef' } })
  .composite([...tiles, { input: Buffer.from(svg), left: 0, top: 0 }]).png().toFile(path.join(dir, 'a2-side-om-side.png'));
await fs.copyFile(path.join(stage, 'gate.json'), path.join(dir, 'gate.json')).catch(() => {});
