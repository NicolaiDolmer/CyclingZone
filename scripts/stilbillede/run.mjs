// #5113: render one or more stored genomes with Three.js (headless Chromium, hardware GPU) in the A2
// "Blød 3D" look, put each in the sportscard frame from taste round 1 (#11), run the automatic gate and
// write a grid sheet (genome rows × 16/30/60) next to the A2 reference at 384 (sheet), 96 and 40 px.
//
// node run.mjs <stage[,stage...]> <three+esbuild toolkit dir> <node_modules with playwright+sharp> <MPFB skins dir> <A2 reference png> [<review dir>] [<label>]
// Each stage dir holds portrait.glb + meta.json (author.py) and genome.json.
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [stageList, tools, modules, skins, a2Png, target, label = 'MPFB'] = process.argv.slice(2);
const stages = stageList.split(',');
const require = createRequire(import.meta.url);
const { build } = require(path.join(tools, 'node_modules/esbuild'));
const { chromium } = require(path.join(modules, 'playwright'));
const sharp = require(path.join(modules, 'sharp'));
const here = path.dirname(fileURLToPath(import.meta.url));
const S = 1024, AGES = [16, 30, 60];
const T = { ageChanged: .06, eyeContrast: 12 };
const dir = target || stages[0];
await fs.mkdir(dir, { recursive: true });

const bundle = await build({
  entryPoints: [path.join(here, 'view.mjs')], nodePaths: [path.join(tools, 'node_modules')],
  bundle: true, format: 'esm', write: false, target: 'chrome130',
});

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
const inFrame = portrait => sharp(frameSvg('bg')).composite([{ input: portrait }, { input: frameSvg('border') }]).png().toBuffer();
const rgbAt = async (png, size) => sharp(png).resize(size, size).removeAlpha().raw().toBuffer();

const report = { thresholds: T, genomes: {} };
const failures = [];
const out = {};
const browser = await chromium.launch({ channel: 'msedge', args: ['--use-angle=d3d11', '--enable-gpu'] });
try {
  for (const stage of stages) {
    const genome = JSON.parse(await fs.readFile(path.join(stage, 'genome.json'), 'utf8'));
    const sk = genome.skins || { mid: 'middleage_caucasian_male/middleage_lightskinned_male_diffuse.png', old: 'old_caucasian_male/old_lightskinned_male_diffuse.png' };
    const files = new Map([
      ['/', ['text/html', '<!doctype html><html lang="da"><meta charset="utf-8"><title>Stilbillede</title><body style="margin:0"><script type="module" src="/view.js"></script>']],
      ['/view.js', ['text/javascript', Buffer.from(bundle.outputFiles[0].contents)]],
      ['/portrait.glb', ['model/gltf-binary', await fs.readFile(path.join(stage, 'portrait.glb'))]],
      ['/meta.json', ['application/json', await fs.readFile(path.join(stage, 'meta.json'))]],
      ['/genome.json', ['application/json', JSON.stringify(genome)]],
      ['/skin-mid.png', ['image/png', await fs.readFile(path.join(skins, sk.mid))]],
      ['/skin-old.png', ['image/png', await fs.readFile(path.join(skins, sk.old))]],
    ]);
    const meta = JSON.parse(files.get('/meta.json')[1]);
    const page = await browser.newPage({ viewport: { width: S, height: S } });
    page.on('pageerror', e => failures.push({ genome: genome.id, browser: String(e) }));
    page.on('console', m => { if (m.type() === 'error') console.error(m.text()); });
    await page.route('http://stilbillede.local/**', async route => {
      const f = files.get(new URL(route.request().url()).pathname);
      return f ? route.fulfill({ contentType: f[0], body: f[1] }) : route.abort();
    });
    await page.goto('http://stilbillede.local/');
    await page.waitForFunction(() => window.portrait, null, { timeout: 60000 });
    const g = report.genomes[genome.id] = { gpu: await page.evaluate(() => window.portrait.gpu), age: [], readable40: [], mesh: {} };
    const o = out[genome.id] = {};
    for (const age of AGES) {
      const png = Buffer.from(await page.evaluate(a => window.portrait.render(a), { age }), 'base64');
      const eyes = await page.evaluate(a => window.portrait.projected.get(a), age);
      const framed = await inFrame(png);
      await fs.writeFile(path.join(dir, `${genome.id}-${age}.png`), framed);
      o[age] = { framed, eyes };
    }
    await page.close();
    // 1) Ages distinguishable: pixel change in the face box (512 px) between age pairs.
    for (const [a, b] of [[16, 30], [30, 60], [16, 60]]) {
      const e = o[a].eyes, cx = (e[0][0] + e[1][0]) / 2 * 512, cy = (e[0][1] + e[1][1]) / 2 * 512;
      const ra = await rgbAt(o[a].framed, 512), rb = await rgbAt(o[b].framed, 512);
      let n = 0, ch = 0;
      for (let y = Math.round(cy - 90); y < cy + 110; y++) for (let x = Math.round(cx - 90); x < cx + 90; x++) {
        const k = (y * 512 + x) * 3; n++;
        ch += Math.max(Math.abs(ra[k] - rb[k]), Math.abs(ra[k + 1] - rb[k + 1]), Math.abs(ra[k + 2] - rb[k + 2])) >= 24;
      }
      g.age.push({ pair: [a, b], faceChanged: Math.round(ch / n * 1000) / 1000 });
      if (ch / n < T.ageChanged) failures.push({ genome: genome.id, age: [a, b], faceChanged: ch / n });
    }
    // 2) Readability at 40 px: both eyes darker than the cheek below them.
    for (const age of AGES) {
      const rgb = await rgbAt(o[age].framed, 40);
      const L = (x, y) => { const i = (y * 40 + x) * 3; return rgb[i] * .2126 + rgb[i + 1] * .7152 + rgb[i + 2] * .0722; };
      const c = o[age].eyes.map(([u, v]) => {
        const x = Math.round(u * 40 - .5), y = Math.round(v * 40 - .5);
        let dark = 255; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) dark = Math.min(dark, L(x + dx, y + dy));
        return Math.round((L(x, y + 3) + L(x - 1, y + 3) + L(x + 1, y + 3)) / 3 - dark);
      });
      g.readable40.push({ age, eyeContrast: c });
      if (c.some(v => v < T.eyeContrast)) failures.push({ genome: genome.id, readable: age, contrast: c });
    }
    // 3) Mesh: 0 intersecting triangle pairs between jersey and visible skin (BVH in author.py).
    for (const age of AGES) {
      g.mesh[age] = meta.ages[age].jerseySkinTriangles;
      if (meta.ages[age].jerseySkinTriangles !== 0) failures.push({ genome: genome.id, mesh: age });
    }
  }
} finally {
  await browser.close();
}

// 4) Identity at 96 px (proxy for "the face is recognised across ages"): grey 24×24 face crop around the
// eyes; for every image, is the nearest other image one of the same rider? Reported, not gated.
const ids = Object.keys(out);
if (ids.length > 1) {
  const vecs = [];
  for (const id of ids) for (const age of AGES) {
    const e = out[id][age].eyes, cx = (e[0][0] + e[1][0]) / 2 * 96, cy = (e[0][1] + e[1][1]) / 2 * 96;
    const crop = await sharp(await sharp(out[id][age].framed).resize(96, 96).png().toBuffer()).extract({ left: Math.max(0, Math.min(68, Math.round(cx - 14))), top: Math.max(0, Math.min(64, Math.round(cy - 10))), width: 28, height: 32 })
      .greyscale().resize(24, 24).raw().toBuffer();
    const v = [...crop], m = v.reduce((a, b) => a + b) / v.length, sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1;
    vecs.push({ id, age, v: v.map(x => (x - m) / sd) });
  }
  let hits = 0;
  for (const a of vecs) {
    let best = null, bd = Infinity;
    for (const b of vecs) if (b !== a && b.age !== a.age) { const d = a.v.reduce((s, x, i) => s + (x - b.v[i]) ** 2, 0); if (d < bd) { bd = d; best = b; } }
    hits += best.id === a.id;
  }
  report.identity96 = { nearestOtherAgeIsSameRider: `${hits}/${vecs.length}` };
}

// Reference: A2 (round 1 image 02, unframed on warm grey) keyed onto the same frame.
const a2raw = await sharp(a2Png).resize(S, S).ensureAlpha().raw().toBuffer();
for (let i = 0; i < S * S; i++) {
  const d = Math.abs(a2raw[i * 4] - 112) + Math.abs(a2raw[i * 4 + 1] - 97) + Math.abs(a2raw[i * 4 + 2] - 91);
  a2raw[i * 4 + 3] = d < 48 ? 0 : d < 70 ? Math.round((d - 48) / 22 * 255) : 255;
}
const refFramed = await inFrame(await sharp(a2raw, { raw: { width: S, height: S, channels: 4 } }).png().toBuffer());

report.failures = failures;
report.passed = failures.length === 0;
await fs.writeFile(path.join(dir, 'gate.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
if (failures.length) process.exitCode = 2;

// Grid sheet: one row per genome: A2 | 16 | 30 | 60 at 384, with 96 and 40 (+ 40 at 3×) under each.
const P = 384, G = 18, colW = P + G, rowH = P + 150, top = 120, W2 = G + colW * 4, H2 = top + rowH * ids.length;
const tiles = [], text = [];
for (const [r, id] of ids.entries()) {
  const y0 = top + r * rowH;
  const cols = [['A2 · reference', refFramed], ...AGES.map(a => [`${id} · ${a} år`, out[id][a].framed])];
  for (const [i, [lab, png]] of cols.entries()) {
    const x = G + i * colW;
    tiles.push({ input: await sharp(png).resize(P, P).png().toBuffer(), left: x, top: y0 + 24 });
    tiles.push({ input: await sharp(png).resize(96, 96).png().toBuffer(), left: x, top: y0 + P + 36 });
    const s40 = await sharp(png).resize(40, 40).png().toBuffer();
    tiles.push({ input: s40, left: x + 110, top: y0 + P + 36 });
    tiles.push({ input: await sharp(s40).resize(120, 120, { kernel: 'nearest' }).png().toBuffer(), left: x + 166, top: y0 + P + 30 });
    text.push(`<text x="${x}" y="${y0 + 16}" font-size="15" font-weight="700">${lab}</text>`,
      `<text x="${x}" y="${y0 + P + 146}" font-size="11">96 px · 40 px · 40 px forstørret 3×</text>`);
  }
}
const idLine = report.identity96 ? ` · identitet ved 96 px (nærmeste andet alderstrin er samme rytter): ${report.identity96.nearestOtherAgeIsSameRider}` : '';
const svg = `<svg width="${W2}" height="${H2}" xmlns="http://www.w3.org/2000/svg"><g font-family="Inter, Arial, sans-serif" fill="#1d1b26">
  <text x="${G}" y="40" font-size="28" font-weight="700">#5113 · ${label} · ${ids.length} genomer × 16 / 30 / 60 mod A2 Blød 3D</text>
  <text x="${G}" y="66" font-size="14">Three.js · sportskortramme fra runde 1 (#11) · 384 (ark), 96 og 40 px${idLine}</text>
  <text x="${G}" y="90" font-size="14" font-weight="700" fill="${report.passed ? '#1f7a3a' : '#b3261e'}">Teknisk gate (alder, 40 px, mesh): ${report.passed ? 'grøn' : 'rød (' + failures.length + ' fund)'}</text>
  ${text.join('')}</g></svg>`;
await sharp({ create: { width: W2, height: H2, channels: 3, background: '#f6f4ef' } })
  .composite([...tiles, { input: Buffer.from(svg), left: 0, top: 0 }]).png().toFile(path.join(dir, `ark-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`));
