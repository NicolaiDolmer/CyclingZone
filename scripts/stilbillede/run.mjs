// #5113 phase A: render the style frame with Three.js (headless Chromium, hardware GPU) and run the
// automatic quality gate. Review sheets are only written when every gate check passes.
//
// node run.mjs <stage> <three+esbuild toolkit dir> <node_modules with playwright+sharp> <MPFB skins dir> [<review dir>]
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [stage, tools, modules, skins, target] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const { build } = require(path.join(tools, 'node_modules/esbuild'));
const { chromium } = require(path.join(modules, 'playwright'));
const sharp = require(path.join(modules, 'sharp'));
const here = path.dirname(fileURLToPath(import.meta.url));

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
  ['/skin-old.png', ['image/png', await fs.readFile(path.join(skins, 'old_caucasian_male/old_lightskinned_male_diffuse.png'))]],
  ['/skin-mid.png', ['image/png', await fs.readFile(path.join(skins, 'middleage_caucasian_male/middleage_lightskinned_male_diffuse.png'))]],
]);
const meta = JSON.parse(files.get('/meta.json')[1]);
const AGES = [16, 30, 60];
const STYLES = ['sportskort', 'tegneserie'];
const T = { ageChanged: .08, ageMean: 6, eyeContrast: 14, identityFace: .002, identityShirt: .25 };

const browser = await chromium.launch({ channel: 'msedge', args: ['--use-angle=d3d11', '--enable-gpu'] });
const report = { thresholds: T, mesh: {}, styles: {} };
const failures = [];
let labels = {};
try {
  const page = await browser.newPage({ viewport: { width: 600, height: 600 } });
  page.on('pageerror', e => failures.push({ browser: String(e) }));
  page.on('console', m => { if (m.type() === 'error') console.error(m.text()); });
  await page.route('http://stilbillede.local/**', async route => {
    const f = files.get(new URL(route.request().url()).pathname);
    return f ? route.fulfill({ contentType: f[0], body: f[1] }) : route.abort();
  });
  await page.goto('http://stilbillede.local/');
  await page.waitForFunction(() => window.portrait, null, { timeout: 30000 });
  report.gpu = await page.evaluate(() => window.portrait.gpu);
  labels = await page.evaluate(() => window.portrait.styles);

  for (const style of STYLES) {
    const shot = async (args, name) => {
      const png = Buffer.from(await page.evaluate(a => window.portrait.render(a), { style, ...args }), 'base64');
      if (name) await fs.writeFile(path.join(stage, name + '.png'), png);
      return png;
    };
    const raw = png => sharp(png).removeAlpha().raw().toBuffer();
    const full = {}, small = {}, eyes = {}, eyes40 = {};
    for (const age of AGES) {
      full[age] = await shot({ age, size: 512 }, `${style}-${age}-512`);
      eyes[age] = await page.evaluate(a => window.portrait.projectedEyes.get(a), age);
      small[age] = await shot({ age, size: 40, frame: 'head' }, `${style}-${age}-40`);
      eyes40[age] = await page.evaluate(a => window.portrait.projectedEyes.get(a), age);
      await shot({ age, size: 512, jersey: 'alternate' }, `${style}-${age}-512-alt`);
    }
    const r = report.styles[style] = { age: [], readable40: [], identity: [] };
    // 1) Ages must be distinguishable: pixel change in the face box around the eyes (512 px).
    for (const [a, b] of [[16, 30], [30, 60], [16, 60]]) {
      const box = faceBox(eyes[a], 512);
      const d = compare(await raw(full[a]), await raw(full[b]), 512, box, 24);
      const entry = { pair: [a, b], faceChanged: round(d.changed), meanDelta: round(d.mean) };
      r.age.push(entry);
      if (d.changed < T.ageChanged || d.mean < T.ageMean) failures.push({ style, age: entry });
    }
    // 2) Readability at 40 px: both eyes darker than the cheek below them.
    for (const age of AGES) {
      const e = eyes40[age];
      const contrast = eyeContrast(await raw(small[age]), 40, e);
      const entry = { age, eyeContrast: contrast.map(round) };
      r.readable40.push(entry);
      if (contrast.some(c => c < T.eyeContrast)) failures.push({ style, readable: entry });
    }
    // 3) Identity across jersey colour: face pixels identical, jersey pixels changed.
    for (const age of AGES) {
      const a = await raw(await fs.readFile(path.join(stage, `${style}-${age}-512.png`)));
      const b = await raw(await fs.readFile(path.join(stage, `${style}-${age}-512-alt.png`)));
      const face = compare(a, b, 512, faceBox(eyes[age], 512), 6);
      const shirt = compare(a, b, 512, [40, 430, 472, 512], 20);
      const entry = { age, faceChanged: round(face.changed), shirtChanged: round(shirt.changed) };
      r.identity.push(entry);
      if (face.changed > T.identityFace || shirt.changed < T.identityShirt) failures.push({ style, identity: entry });
    }
  }
} finally {
  await browser.close();
}
// 4) Mesh gate: 0 intersecting triangle pairs between jersey and visible skin, every age (from author.py).
for (const age of AGES) {
  const m = meta.ages[age];
  report.mesh[age] = { jerseySkinTriangles: m.jerseySkinTriangles, hairSkinTriangles: m.hairSkinTriangles,
    helmet: 'ingen hjelm i fase A (afventer dirigent, #5113 7520998512)' };
  if (m.jerseySkinTriangles !== 0) failures.push({ age, mesh: report.mesh[age] });
}
report.ageMacro = meta.ageMacro;
report.failures = failures;
report.passed = failures.length === 0;
await fs.writeFile(path.join(stage, 'gate.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
if (failures.length) process.exitCode = 2;
if (target && failures.length === 0) await sheets(target);

function round(x) { return Math.round(x * 1000) / 1000; }
function faceBox(eyesUv, size) {
  const cx = (eyesUv[0][0] + eyesUv[1][0]) / 2 * size, cy = (eyesUv[0][1] + eyesUv[1][1]) / 2 * size;
  return [cx - .17 * size, cy - .16 * size, cx + .17 * size, cy + .2 * size].map(Math.round);
}
function compare(a, b, size, [l, t, r, bt], cutoff) {
  let n = 0, changed = 0, sum = 0;
  for (let y = Math.max(0, t); y < Math.min(size, bt); y++) for (let x = Math.max(0, l); x < Math.min(size, r); x++) {
    const i = (y * size + x) * 3;
    const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    sum += d; changed += d >= cutoff; n++;
  }
  return { changed: changed / n, mean: sum / n };
}
function eyeContrast(rgb, size, eyesUv) {
  const L = (x, y) => { const i = (y * size + x) * 3; return rgb[i] * .2126 + rgb[i + 1] * .7152 + rgb[i + 2] * .0722; };
  return eyesUv.map(([u, v]) => {
    const cx = Math.round(u * size - .5), cy = Math.round(v * size - .5);
    if (cx < 2 || cx > size - 3 || cy < 2 || cy > size - 5) return 0;
    let dark = 255;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) dark = Math.min(dark, L(cx + dx, cy + dy));
    const cheek = (L(cx - 1, cy + 3) + L(cx, cy + 3) + L(cx + 1, cy + 3)) / 3;
    return cheek - dark;
  });
}

async function sheets(dir) {
  await fs.mkdir(dir, { recursive: true });
  const W = 24 + 512 + 24 + 160 + 24, ROW = 560, H = 96 + ROW * AGES.length;
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  for (const style of STYLES) {
    const tiles = [], text = [];
    for (const [i, age] of AGES.entries()) {
      const top = 96 + i * ROW;
      tiles.push({ input: path.join(stage, `${style}-${age}-512.png`), left: 24, top: top + 28 });
      tiles.push({ input: path.join(stage, `${style}-${age}-40.png`), left: 560, top: top + 28 });
      const up = await sharp(path.join(stage, `${style}-${age}-40.png`)).resize(160, 160, { kernel: 'nearest' }).toBuffer();
      tiles.push({ input: up, left: 560, top: top + 96 });
      text.push(`<text x="24" y="${top + 18}" font-size="16" font-weight="600">${age} år</text>`,
        `<text x="560" y="${top + 18}" font-size="12">40 px liste (ægte størrelse)</text>`,
        `<text x="560" y="${top + 88}" font-size="12">40 px, forstørret 4×</text>`);
    }
    const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg"><g font-family="Inter, Arial, sans-serif" fill="#1d1b26">
      <text x="24" y="44" font-size="26" font-weight="700">${esc(labels[style])}</text>
      <text x="24" y="70" font-size="13">Samme genom · MPFB-aldersmakro 16 / 30 / 60 år · Three.js · 512 og 40 px</text>${text.join('')}</g></svg>`;
    await sharp({ create: { width: W, height: H, channels: 3, background: '#faf8f3' } })
      .composite([{ input: Buffer.from(svg), left: 0, top: 0 }, ...tiles]).png().toFile(path.join(dir, `${style}.png`));
  }
  // Identity sheet: same rider, two jerseys, both styles, 30 years.
  const tiles = [];
  for (const [i, style] of STYLES.entries()) for (const [j, v] of ['', '-alt'].entries()) {
    tiles.push({ input: await sharp(path.join(stage, `${style}-30-512${v}.png`)).resize(300).toBuffer(), left: 24 + j * 316, top: 80 + i * 330 });
  }
  const svg = `<svg width="664" height="740" xmlns="http://www.w3.org/2000/svg"><g font-family="Inter, Arial, sans-serif" fill="#1d1b26">
    <text x="24" y="44" font-size="22" font-weight="700">Identitet ved trøjeskift · 30 år</text>
    <text x="24" y="66" font-size="13">Ansigtet er pixel-identisk; kun trøjens farve skifter</text></g></svg>`;
  await sharp({ create: { width: 664, height: 740, channels: 3, background: '#faf8f3' } })
    .composite([{ input: Buffer.from(svg), left: 0, top: 0 }, ...tiles]).png().toFile(path.join(dir, 'identitet-troejeskift.png'));
  await fs.copyFile(path.join(stage, 'gate.json'), path.join(dir, 'gate.json'));
}
