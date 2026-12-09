import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  'node-modules': { type: 'string' },
  out: { type: 'string' },
} });
if (!values.out || !values['node-modules']) throw new Error('Specify --out and --node-modules.');
const out = resolve(values.out);
const nodeModules = resolve(values['node-modules']);
const require = createRequire(join(nodeModules, '..', 'package.json'));
const sharp = require('sharp');

const loadJson = async filename => JSON.parse(await readFile(join(out, filename), 'utf8'));
const riders = await loadJson('riders.json');
const gpu = await loadJson('gpu-report.json');
const nations = Map.groupBy(riders, rider => rider.country);
const countryNames = new Intl.DisplayNames('da', { type: 'region' });
if (gpu.cpuEnabled !== false || !gpu.device.length || gpu.images !== riders.length) {
  throw new Error('GPU report does not cover every model');
}
if (riders.length !== 100 || nations.size !== 10 || [...nations.values()].some(group => group.length !== 10)) {
  throw new Error('The review pack requires 10 portraits from each of 10 nations');
}
if (new Set(riders.map(rider => rider.id)).size !== riders.length) throw new Error('Duplicate rider IDs');

await mkdir(join(out, 'portraits'));
await mkdir(join(out, 'avatars'));
const assets = new Map();
const fingerprints = new Set();
const circle = Buffer.from('<svg width="64" height="64"><circle cx="32" cy="32" r="32" fill="#fff"/></svg>'.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '));
for (const rider of riders) {
  const { id } = rider;
  if (!/^study-[a-z]{2}-\d{2}$/.test(id)) throw new Error('Invalid rider ID: ' + id);
  const png = await readFile(join(out, 'render-png', id + '.png'));
  const model = await readFile(join(out, 'models', id + '.glb'));
  if (model.toString('ascii', 0, 4) !== 'glTF') throw new Error('Invalid GLB: ' + id);
  const portrait = await sharp(png).avif({ quality: 68, effort: 5 }).toBuffer();
  const cropSize = Math.round(gpu.size * 0.68);
  const crop = { left: Math.floor((gpu.size - cropSize) / 2), top: Math.round(gpu.size * 0.04), width: cropSize, height: cropSize };
  const cropped = await sharp(png).extract(crop).resize(64, 64).flatten({ background: '#e5e9e9' }).png().toBuffer();
  const avatar = await sharp(cropped).ensureAlpha().composite([{ input: circle, blend: 'dest-in' }])
    .avif({ quality: 77, effort: 5 }).toBuffer();
  for (const [image, size] of [[portrait, gpu.size], [avatar, 64]]) {
    const meta = await sharp(image).metadata();
    if (meta.compression !== 'av1' || meta.width !== size || meta.height !== size || !meta.hasAlpha) {
      throw new Error('Invalid transparent AVIF for ' + id);
    }
    await sharp(image).raw().toBuffer();
  }
  const fingerprint = createHash('sha256').update(portrait).digest('hex');
  if (fingerprints.has(fingerprint)) throw new Error('Duplicate portrait: ' + id);
  fingerprints.add(fingerprint);
  await writeFile(join(out, 'portraits', id + '.avif'), portrait);
  await writeFile(join(out, 'avatars', id + '.avif'), avatar);
  assets.set(id, { portrait, avatar });
}

const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function label(x, y, value, size, weight = 400) {
  return `<text x="${x}" y="${y}" font-family="Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="#192b3a">${escape(value)}</text>`;
}

async function makeSheet(width, columns) {
  const margin = 12;
  const gap = 6;
  const cell = Math.floor((width - 2 * margin - (columns - 1) * gap) / columns);
  const lines = [];
  const layers = [];
  let y = 52;
  lines.push(label(margin, 29, 'Rytterportrætter · 100 prøver', 20, 700));
  for (const [nation, group] of nations) {
    const flag = await sharp(join(nodeModules, 'flag-icons', 'flags', '4x3', nation + '.svg'))
      .resize(28, 21).png().toBuffer();
    layers.push({ input: flag, left: margin, top: y });
    lines.push(label(margin + 36, y + 16, countryNames.of(nation.toUpperCase()), 16, 700));
    y += 28;
    for (const [index, rider] of group.entries()) {
      const x = margin + (index % columns) * (cell + gap);
      const top = y + Math.floor(index / columns) * (cell + 42);
      lines.push(`<rect x="${x}" y="${top}" width="${cell}" height="${cell}" fill="#e1e6e8" rx="5"/>`);
      const asset = assets.get(rider.id);
      layers.push({
        input: await sharp(asset.portrait).resize(cell, cell).png().toBuffer(), top, left: x,
      });
      layers.push({
        input: await sharp(asset.avatar).resize(26, 26).png().toBuffer(),
        top: top + cell + 4, left: x,
      });
      lines.push(label(x + 33, top + cell + 15, rider.role, 11, 700));
      lines.push(label(x + 33, top + cell + 28, (index + 1) + ' · ' + rider.age + ' år', 11));
    }
    y += Math.ceil(group.length / columns) * (cell + 42) + 10;
  }
  const background = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${y}">
    <rect width="100%" height="100%" fill="#f3f1ec"/>${lines.join('')}</svg>`);
  const filename = join(out, 'kontaktark-' + width + '.png');
  await sharp(background).composite(layers).png().toFile(filename);
  const metadata = await sharp(filename).metadata();
  if (metadata.width !== width || metadata.height !== y) throw new Error('Wrong contact sheet size');
  return { width, height: y };
}
const sheets = [await makeSheet(390, 3), await makeSheet(1440, 10)];
await writeFile(join(out, 'qa.json'), JSON.stringify({
  riders: riders.length,
  nations: Object.fromEntries([...nations].map(([country, group]) => [country, group.length])),
  uniquePortraits: fingerprints.size,
  validatedAvifs: 2 * riders.length,
  sheets,
}, null, 2) + '\n');
console.log('Verified 100 unique GLB portraits, 200 AVIFs and both contact sheets');
