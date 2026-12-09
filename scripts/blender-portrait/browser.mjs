import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  out: {type:'string'}, tools: {type:'string'}, modules: {type:'string'}, smoke:{type:'boolean'},
} });
if (!values.out || !values.tools || !values.modules) throw new Error('Use --out, --tools and --modules.');
const out = resolve(values.out);
const tools = resolve(values.tools);
const makeRequire = dir => createRequire(join(dir, 'package.json'));
const { build } = makeRequire(tools)('esbuild');
const frontend = makeRequire(join(resolve(values.modules), '..'));
const { chromium } = frontend('playwright');
const get = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'));
const study = await get('./study.json');
const genome = await get('./genome.json');
const camera = JSON.parse(await readFile(join(out, 'camera.json'), 'utf8'));
const bundled = await build({
  entryPoints:[fileURLToPath(new URL('./viewer.mjs', import.meta.url))],
  bundle:true, minify:true, write:false, format:'esm', target:'es2022',
  nodePaths:[join(tools,'node_modules')],
});
const module = Buffer.from(bundled.outputFiles[0].contents);
const cases = study.liveries.flatMap(kit => study.ages.flatMap(age => study.styles.map(style => ({
  id:style.id + '-' + age.age + '-' + kit.id, style:style.id, age:age.age, livery:kit.id,
}))));
const samples = values.smoke ? cases.filter(({id}) => id === 'cel-25-north' || id === 'cel-60-coach') : cases;
const output = join(out,'three');
await mkdir(output);
const files = new Map(await Promise.all(study.liveries.map(async kit =>
  ['/model/' + kit.id + '.glb', await readFile(join(out,kit.id + '.glb'))])));
const pageHtml = `<!doctype html><meta charset="utf-8"><title>One genome</title>
<style>body{margin:0}canvas{display:block;width:${study.size}px;height:${study.size}px}</style>
<canvas width="${study.size}" height="${study.size}" aria-label="Rytterportræt"></canvas>`;
const browser = await chromium.launch({channel:'msedge', args:['--enable-unsafe-webgpu','--use-angle=d3d11']});
const report = {lazyBytes:module.length, lazyGzipBytes:gzipSync(module,{level:9}).length, samples:{}};
try {
  const context = await browser.newContext({viewport:{width:study.size,height:study.size},deviceScaleFactor:1});
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://portrait-prototype.invalid') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType:'text/html', body:pageHtml });
    if (url.pathname === '/lazy.mjs') return route.fulfill({ contentType:'text/javascript', body:module });
    const asset = files.get(url.pathname);
    if (!asset) return route.abort();
    return route.fulfill({ contentType:'model/gltf-binary', body:asset });
  });
  const page = await context.newPage();
  page.on('pageerror', error => console.error(error));
  await page.goto('https://portrait-prototype.invalid/');
  const canvas = page.locator('canvas');
  const boot = forceWebGL => page.evaluate(async ({ study, genome, camera, forceWebGL }) => {
    const { makeView } = await import('/lazy.mjs');
    window.view = await makeView(document.querySelector('canvas'), {study,genome,camera}, forceWebGL);
    const adapter = !forceWebGL && navigator.gpu ? await navigator.gpu.requestAdapter() : null;
    const adapterInfo = adapter?.info;
    return {
      ...window.view.driver,
      requestedAdapter:adapterInfo ? {
        vendor:adapterInfo.vendor, architecture:adapterInfo.architecture,
        device:adapterInfo.device, description:adapterInfo.description,
      } : null,
    };
  }, {study,genome,camera,forceWebGL});
  report.primary = await boot(false);
  if (report.primary.backend !== 'WebGPU' || report.primary.requestedAdapter?.vendor !== 'nvidia') {
    throw new Error('Expected the NVIDIA WebGPU path for this comparison: ' + JSON.stringify(report.primary));
  }
  for (const fixture of samples) {
    report.samples[fixture.id] = await page.evaluate(entry => window.view.draw(entry), fixture);
    await canvas.screenshot({path:join(output,fixture.id + '.png'),omitBackground:true,timeout:20000});
  }
  await page.evaluate(() => window.view.shutdown());
  await page.reload();
  report.fallback = await boot(true);
  if (report.fallback.backend !== 'WebGL2') throw new Error('Forced WebGL2 backend was not active');
  const check = samples[0];
  report.fallback.sample = await page.evaluate(entry => window.view.draw(entry), check);
  await canvas.screenshot({path:join(out,'three-webgl2.png'),omitBackground:true});
  await page.evaluate(() => window.view.shutdown());
  await writeFile(join(out,'three-metrics.json'), JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({primary:report.primary,fallback:report.fallback,lazyGzipBytes:report.lazyGzipBytes,frames:samples.length}));
} finally {
  await browser.close();
}
