import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [stage, tools, modules, target] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const { build } = require(path.join(tools, 'node_modules/esbuild'));
const { chromium } = require(path.join(modules, 'playwright'));
const sharp = require(path.join(modules, 'sharp'));
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./view.mjs', import.meta.url))],
  nodePaths: [path.join(tools, 'node_modules')],
  bundle: true, format: 'esm', write: false, target: 'chrome130',
});
const documents = new Map([
  ['/', ['text/html', '<!doctype html><html lang="da"><meta charset="utf-8"><title>Stilbillede</title><body style="margin:0"><script type="module" src="/view.js"></script>']],
  ['/view.js', ['text/javascript', Buffer.from(bundle.outputFiles[0].contents)]],
  ['/portrait.glb', ['model/gltf-binary', await fs.readFile(path.join(stage, 'portrait.glb'))]],
  ['/fit.json', ['application/json', await fs.readFile(path.join(stage, 'fit.json'))]],
]);
const fit = JSON.parse(documents.get('/fit.json')[1]);
const ages = [16, 30, 60];
const browser = await chromium.launch({channel:'msedge', args:['--use-angle=d3d11']});
const report = { mesh: fit, styles:{} };
const failures = [];
const images = new Map();
try {
  const page = await browser.newPage({viewport:{width:520,height:520}});
  page.on('pageerror', error => failures.push({browser: String(error)}));
  page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
  await page.route('http://stilbillede.local/**', async route => {
    const asset = documents.get(new URL(route.request().url()).pathname);
    if (!asset) return route.abort();
    await route.fulfill({ contentType:asset[0], body:asset[1] });
  });
  await page.goto('http://stilbillede.local/');
  await page.waitForFunction(() => window.portrait, {timeout: 20000});
  report.gpu = await page.evaluate(() => window.portrait.gpu);
  for (const style of ['sports-card','screen-print']) {
    const full = [], small = [];
    async function render(age, size, alternate = false) {
      const png = Buffer.from(await page.evaluate(args => window.portrait.render(args),
        {age, style, size, alternate}), 'base64');
      if (!alternate) {
        images.set([style, age, size].join('-'), png);
        await fs.writeFile(path.join(stage, [style, age, size].join('-') + '.png'), png);
      }
      return sharp(png).removeAlpha().raw().toBuffer();
    }
    for (const age of ages) {
      full.push(await render(age,512));
      small.push(await render(age,40));
    }
    const alternate = await render(30,512,true);
    const styleReport = report.styles[style] = { age:[], readable:[], identity:{} };
    for (const [a,b] of [[0,1],[1,2],[0,2]]) {
      const distance = compare(full[a],full[b],512,[151,101,361,342],18);
      const entry = {pair:[ages[a],ages[b]],faceChanged:distance.changed,meanDelta:distance.mean};
      styleReport.age.push(entry);
      if (distance.changed < .075 || distance.mean < 5) failures.push({style, age:entry});
    }
    for (const [index,pixels] of small.entries()) {
      const eyes = await page.evaluate(age => window.portrait.projectedEyes.get(age), ages[index]);
      const face = readability(pixels, eyes);
      const entry = {age:ages[index],...face};
      styleReport.readable.push(entry);
      if (face.subject < 200 || face.edges < 30 || face.lightSpan < 38 || face.eyeContrast.some(delta => delta < 12)) failures.push({style, thumb:entry});
    }
    const face = compare(full[1],alternate,512,[160,97,354,330],5);
    const shirt = compare(full[1],alternate,512,[120,388,392,495],10);
    styleReport.identity = { faceChanged:face.changed, shirtChanged:shirt.changed };
    if (face.changed > .005 || shirt.changed < .10) failures.push({style, identity:styleReport.identity});
  }
} finally {
  await browser.close();
}
for (const age of ages) {
  if (fit[age].headHelmetTriangles !== 0 || !fit[age].aboveBrows || !fit[age].helmetSeated || !fit[age].jersey) failures.push({age, fit:fit[age]});
}
report.failures = failures;
await fs.writeFile(path.join(stage,'gate.json'), JSON.stringify(report,null,2));
console.log(JSON.stringify(report));
if (failures.length) process.exitCode = 2;

function compare(a,b,size,[left,top,right,bottom],cutoff) {
  let n=0, changed=0, sum=0;
  for (let y=top; y<bottom;y++) for (let x=left;x<right;x++) {
    const i = (y*size+x)*3;
    const delta = Math.max(...[0,1,2].map(c=>Math.abs(a[i+c]-b[i+c])));
    sum += delta;
    changed += Number(delta >= cutoff);
    n++;
  }
  return {changed:changed/n,mean:sum/n};
}
function readability(rgb, eyes) {
  const light = i => rgb[i] * .2126 + rgb[i+1] * .7152 + rgb[i+2] * .0722;
  let subject = 0, edges = 0;
  const levels = [];
  for (let y=5; y<34; y++) for(let x=6;x<34;x++) {
    const i=(y*40+x)*3;
    const foreground = [0,1,2].some(c=>Math.abs(rgb[i+c]-rgb[c])>=18);
    if (!foreground) continue;
    subject++;
    levels.push(light(i));
    if (Math.abs(light(i)-light(i+3)) > 18) edges++;
  }
  levels.sort((a,b)=>a-b);
  const eyeContrast = eyes.map(([x,y]) => {
    const cx = Math.round(x*40), cy = Math.round(y*40);
    if (cx < 4 || cx > 35 || cy < 4 || cy > 33) return 0;
    const values = [];
    for (let dy=-1; dy<=1; dy++) for(let dx=-2; dx<=2; dx++) {
      values.push(light(((cy+dy)*40+cx+dx)*3));
    }
    const cheek = [0,1,2].map(dx=>light(((cy+3)*40+cx+dx-1)*3));
    return cheek.reduce((total, value)=>total+value,0)/cheek.length - Math.min(...values);
  });
  return {subject,edges,eyeContrast,lightSpan:(levels[Math.floor(levels.length*.9)]??0)-(levels[Math.floor(levels.length*.1)]??0)};
}

if (target && failures.length === 0) {
  const width = 660;
  const rowHeight = 570;
  const height = 88 + rowHeight * ages.length + 20;
  const variants = [
    ['sports-card','A · Sportskort', '#ede8de','#302c40'],
    ['screen-print','B · Serigrafi', '#edccaa','#281e37'],
  ];
  for (const [style,label,background,foreground] of variants) {
    const tiles = [];
    const labels = [];
    for (const [i, age] of ages.entries()) {
      const top = 88 + i * rowHeight;
      const portrait = path.join(stage, style + '-' + age + '-512.png');
      const icon = path.join(stage, style + '-' + age + '-40.png');
      tiles.push({input:portrait,left:24,top:top+30}, {input:icon,left:570,top:top+30});
      labels.push('<text x="24" y="'+(top+20)+'">'+age+' år</text><text x="570" y="'+(top+20)+'" font-size="12">40 px</text>');
    }
    const header = '<svg width="'+width+'" height="'+height+'" xmlns="http://www.w3.org/2000/svg"><g font-family="Inter, Arial, sans-serif" fill="'+foreground+'"><text x="24" y="46" font-size="27" font-weight="700">'+label+'</text><text x="24" y="68" font-size="13">Én rytter · 16, 30 og 60 år · 512 og 40 px</text>'+labels.join('')+'</g></svg>';
    await sharp({create:{width,height,channels:3,background}})
      .composite([...tiles,{input:Buffer.from(header),left:0,top:0}])
      .png().toFile(path.join(target,style+'.png'));
  }

}
