import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { makeStudy } from './study.mjs';

const { values } = parseArgs({ options: {
  'vendor-dir': { type: 'string' },
  'node-modules': { type: 'string' },
  out: { type: 'string' },
  count: { type: 'string', default: '100' },
  channel: { type: 'string', default: 'msedge' },
} });
const count = Number(values.count);
if (!values.out || !values['vendor-dir'] || !values['node-modules'] || !Number.isInteger(count) || count < 1 || count > 100) {
  throw new Error('Specify --out, --vendor-dir, --node-modules and optionally --count 1..100.');
}

const vendor = resolve(values['vendor-dir']);
const require = createRequire(join(resolve(values['node-modules']), '..', 'package.json'));
const { chromium } = require('playwright');
const modules = new Map([
  ['/rider-low-poly.mjs', await readFile(new URL('./rider-low-poly.mjs', import.meta.url))],
  ...await Promise.all(['three.module.js', 'three.core.js', 'GLTFExporter.js'].map(async filename =>
    ['/' + filename, await readFile(join(vendor, filename))])),
]);
const entry = '<!doctype html><meta charset="utf-8"><script type="importmap">' +
  JSON.stringify({ imports: { three: '/three.module.js' } }) + '</script>';
const browser = await chromium.launch({ channel: values.channel });
try {
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://portrait-study.invalid') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: entry });
    const body = modules.get(url.pathname);
    if (!body) return route.abort();
    return route.fulfill({ contentType: 'text/javascript', body });
  });
  await page.goto('https://portrait-study.invalid/');
  await page.evaluate(async () => {
    const { REVISION } = await import('three');
    if (REVISION !== '187') throw new Error('Expected the v3 Three.js r187 modules.');
    const { createRiderPortrait } = await import('/rider-low-poly.mjs');
    const { GLTFExporter } = await import('/GLTFExporter.js');
    window.exportRider = async genome => {
      const model = createRiderPortrait(genome);
      const glb = await new GLTFExporter().parseAsync(model, { binary: true });
      const reader = new FileReader();
      const encoded = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(new Blob([glb]));
      });
      return encoded;
    };
  });

  await mkdir(values.out);
  await mkdir(join(values.out, 'models'));
  const riders = makeStudy().slice(0, count);
  for (const rider of riders) {
    const glb = await page.evaluate(genome => window.exportRider(genome), rider);
    const bytes = Buffer.from(glb, 'base64');
    if (bytes.toString('ascii', 0, 4) !== 'glTF') throw new Error('Invalid GLB: ' + rider.id);
    await writeFile(join(values.out, 'models', rider.id + '.glb'), bytes);
  }
  await writeFile(join(values.out, 'riders.json'), JSON.stringify(riders, null, 2) + '\n');
  console.log('Exported ' + riders.length + ' v3 GLB models');
} finally {
  await browser.close();
}
