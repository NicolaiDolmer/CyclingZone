import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const { values } = parseArgs({options:{
  out:{type:'string'}, modules:{type:'string'}, gltfpack:{type:'string'},
}});
if (!values.out || !values.modules || !values.gltfpack) throw new Error('Use --out, --modules and --gltfpack.');
const out = resolve(values.out);
const require = createRequire(join(resolve(values.modules),'..','package.json'));
const sharp = require('sharp');
sharp.concurrency(2);
const open = async name => JSON.parse(await readFile(join(out,name),'utf8'));
const study = JSON.parse(await readFile(new URL('./study.json',import.meta.url),'utf8'));
const tokens = JSON.parse(await readFile(new URL('../../frontend/src/theme/tokens.json',import.meta.url),'utf8')).light;
function token(name) {
  const values = tokens[name].$value.components;
  return '#' + values.map(value => Math.round(value * 255).toString(16).padStart(2,'0')).join('');
}
const colors = { page:token('bg-body'), card:token('bg-card'), ink:token('text-1'), muted:token('text-2'), border:token('border') };
const blender = await open('blender-metrics.json');
const three = await open('three-metrics.json');
const n = study.styles.length * study.liveries.length * study.ages.length;
if (Object.keys(blender.ms).length !== n || Object.keys(three.samples).length !== n || blender.cpuEnabled !== false) {
  throw new Error('Expected all paired GPU/Three.js renders');
}
const svg = (width,height,contents) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${contents}</svg>`);
const text = (x,y,label,size,weight=400,color=colors.ink) =>
  `<text x="${x}" y="${y}" font-family="Arial,sans-serif" font-size="${size}" font-weight="${weight}" fill="${color}">${String(label).replaceAll('&','&amp;')}</text>`;

async function glbStats(path, textures) {
  const bytes = await readFile(path);
  if (bytes.toString('ascii',0,4)!=='glTF' || bytes.readUInt32LE(8)!==bytes.length) throw Error(path);
  const jsonSize = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonSize));
  const primitives = json.meshes.flatMap(mesh => mesh.primitives);
  const triangles = primitives.reduce((sum,p) =>
    sum + json.accessors[p.indices ?? p.attributes.POSITION].count / 3, 0);
  const morphs = [...new Set(json.meshes.flatMap(mesh => mesh.extras?.targetNames ?? []))];
  const skin = json.nodes.find(node => node.name === 'mpfb-face');
  const hash = createHash('sha256');
  function hashBufferView(index) {
    if (index === undefined) return;
    const view = json.bufferViews[index];
    const start = 28 + jsonSize + (view.byteOffset ?? 0);
    hash.update(JSON.stringify([view.byteLength, view.byteStride]));
    hash.update(bytes.subarray(start, start + view.byteLength));
  }
  if (textures) for (const primitive of json.meshes[skin.mesh].primitives) {
    for (const i of [
      primitive.attributes.POSITION, primitive.indices,
      ...primitive.targets.map(target => target.POSITION),
    ]) {
      const accessor = json.accessors[i];
      const sparse = accessor.sparse;
      hash.update(JSON.stringify([accessor.count, accessor.componentType, accessor.type, accessor.byteOffset,
        sparse?.count, sparse?.indices.componentType, sparse?.indices.byteOffset, sparse?.values.byteOffset]));
      hashBufferView(accessor.bufferView);
      hashBufferView(sparse?.indices.bufferView);
      hashBufferView(sparse?.values.bufferView);
    }
  }
  const images = [];
  if (textures) for (const image of json.images ?? []) {
    const view = json.bufferViews[image.bufferView];
    const start = 28 + jsonSize + (view.byteOffset ?? 0);
    const info = await sharp(bytes.subarray(start, start + view.byteLength)).metadata();
    images.push({width:info.width,height:info.height,bytes:view.byteLength});
  }
  return {bytes:bytes.length,triangles,morphs,faceGeometry: textures ? hash.digest('hex') : undefined,textures:images,extensions:json.extensionsUsed ?? []};
}

await mkdir(join(out,'compressed'));
const models = {};
for (const kit of study.liveries) {
  const source = join(out,kit.id + '.glb');
  const profile = join(out,'compressed',kit.id+'-profile.glb');
  const replay = join(out,'compressed',kit.id+'-replay-bust.glb');
  for (const [file, args] of [[profile,[]],[replay,['-si','0.34','-se','0.04','-sp']]]) {
    const result = spawnSync(values.gltfpack, ['-i',source,'-o',file,
      '-cc','-ce','ext','-tc','-kn','-km','-ke','-vpf','-tj','1',...args],{encoding:'utf8'});
    if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr);
  }
  models[kit.id] = {
    original:await glbStats(source,true), profile:await glbStats(profile,false), replayBust:await glbStats(replay,false),
  };
  if (!models[kit.id].original.morphs.includes('face-fat') ||
      !models[kit.id].profile.extensions.includes('KHR_texture_basisu')) {
    throw new Error('Missing age morph or KTX2 for '+kit.id);
  }
}

if (new Set(Object.values(models).map(model => model.original.faceGeometry)).size !== 1) {
  throw new Error('Facial GLB geometry differs between liveries');
}

async function compare(left,right) {
  const get = file => sharp(file).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const [a,b] = await Promise.all([get(left),get(right)]);
  if (a.info.width !== b.info.width || a.info.height !== b.info.height) throw Error('Wrong image dimensions');
  let common=0, union=0, total=0;
  for(let i=0;i<a.data.length;i+=4) {
    const inA = a.data[i+3] >= 128;
    const inB = b.data[i+3] >= 128;
    if(inA || inB) union++;
    if(inA && inB) {
      common++;
      for(let channel=0;channel<3;channel++) total+=Math.abs(a.data[i+channel]-b.data[i+channel]);
    }
  }
  if(common===0) throw Error('No common visible portrait pixels');
  return { silhouetteIoU: common/union, meanRgbDelta: total/(3*common) };
}

const listing = join(out,'avif');
await mkdir(listing);
const metrics={models,blender,three,thumbnails:{},parity:{}};
for (const style of study.styles) {
  const width=1668, height=1792;
  const labels=[`<rect width="${width}" height="${height}" fill="${colors.page}"/>`,
    text(18,34,'Ét genom · '+style.label,27,700),
    text(18,58,'Blender og Three.js · 256 px samt 24, 40 og 96 px',15,400,colors.muted)];
  const tiles=[];
  for (const [column,kit] of study.liveries.entries()) {
    const x=18+column*548;
    labels.push(text(x+8,88,kit.label,17,700));
    for (const [row,age] of study.ages.entries()) {
      const fixture=style.id+'-'+age.age+'-'+kit.id;
      const y=100+row*418;
      labels.push(`<rect x="${x}" y="${y}" width="532" height="406" rx="5" fill="${colors.card}" stroke="${colors.border}"/>`);
      labels.push(text(x+10,y+23,age.age+' år',17,700));
      labels.push(text(x+90,y+23,'Blender',14,600));
      labels.push(text(x+360,y+23,'Three.js',14,600));
      const left=join(out,'blender',fixture+'.png'),right=join(out,'three',fixture+'.png');
      metrics.parity[fixture]=await compare(left,right);
      metrics.thumbnails[fixture]={};
      for (const [side,file] of [left,right].entries()) {
        const panelX=x+6+side*264;
        tiles.push({input:await sharp(file).resize(256).png().toBuffer(), top:y+30,left:panelX});
        let cursor=panelX+15;
        for (const size of study.delivery) {
          if (side===1) {
            const avif=await sharp(file).resize(size).avif({quality:66,effort:5}).toBuffer();
            metrics.thumbnails[fixture][size]=avif.length;
            await writeFile(join(listing,fixture+'-'+size+'.avif'),avif);
          }
          if (size===256) continue;
          tiles.push({input:await sharp(file).resize(size).png().toBuffer(),top:y+386-size,left:cursor});
          labels.push(text(cursor,y+400,size+' px',11,500,colors.muted));
          cursor+=size+16;
        }
      }
    }
  }
  await sharp(svg(width,height,labels.join(''))).composite(tiles).png().toFile(join(out,'kontaktark-'+style.id+'.png'));
}
await writeFile(join(out,'målinger.json'),JSON.stringify(metrics,null,2)+'\n');
console.log(JSON.stringify({pairs:Object.keys(metrics.parity).length,styles:study.styles.length,avifs:n*study.delivery.length,models}));
