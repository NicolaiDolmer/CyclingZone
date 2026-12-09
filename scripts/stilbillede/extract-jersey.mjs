import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [source, target, toolkit, component = 'jersey'] = process.argv.slice(2);
const decoderPath = path.join(toolkit, 'node_modules/three/examples/jsm/libs/meshopt_decoder.module.js');
const { MeshoptDecoder } = await import(pathToFileURL(decoderPath));
await MeshoptDecoder.ready;
const data = fs.readFileSync(source);
const pinned = 'e345ba216132d32217d099b6c4bbbdb2e8370d58a1c5bee38ee107facd80ebc5';
if (createHash('sha256').update(data).digest('hex') !== pinned) {
  throw new Error('Expected the documented tevy Cyclist v1 LOD0 archive.');
}
const length = data.readUInt32LE(12);
const json = JSON.parse(data.subarray(20, 20 + length));
const binary = data.subarray(28 + length);
function accessor(id) {
  const descriptor = json.accessors[id];
  const view = json.bufferViews[descriptor.bufferView];
  const extension = view.extensions?.EXT_meshopt_compression;
  if (!extension) return binary.subarray(view.byteOffset, view.byteOffset + view.byteLength);
  const bytes = new Uint8Array(extension.count * extension.byteStride);
  MeshoptDecoder.decodeGltfBuffer(bytes, extension.count, extension.byteStride,
    binary.subarray(extension.byteOffset, extension.byteOffset + extension.byteLength), extension.mode, extension.filter);
  return Buffer.from(bytes);
}
const p = json.meshes[0].primitives[0];
const attr = json.accessors[p.attributes.POSITION];
const i = json.accessors[p.indices];
const index = accessor(p.indices);
const position = accessor(p.attributes.POSITION);
const normals = accessor(p.attributes.NORMAL);
const normalStride = normals.length / attr.count;
const parent = new Int32Array(attr.count).map((_,k)=>k);
const coord = (j,k) => position.readInt16LE(j * (position.length/attr.count) + 2*k);
const welded = new Map();
function root(j) {
  if (parent[j] !== j) parent[j] = root(parent[j]);
  return parent[j];
}
for(let j=0;j<attr.count;++j) {
  const key = [0,1,2].map(k=>coord(j,k)).join(',');
  if (welded.has(key)) parent[j]=welded.get(key);
  else welded.set(key,j);
}
const read = k => i.componentType === 5123 ? index.readUInt16LE(k*2) : index.readUInt32LE(k*4);
for(let k=0;k<i.count;k+=3) {
  const first = root(read(k));
  parent[root(read(k+1))]=first;
  parent[root(read(k+2))]=first;
}
const groups = new Map();
for(const j of welded.values()) {
  const r = root(j);
  const group = groups.get(r) ?? {count:0,min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]};
  group.count++;
  for(let k=0;k<3;++k) {
    group.min[k]=Math.min(group.min[k],coord(j,k));
    group.max[k]=Math.max(group.max[k],coord(j,k));
  }
  groups.set(r,group);
}

const highest = [...groups.entries()].find(([,region])=>region.max[1]===32767)?.[0];
const shirt = component === "helmet" ? highest : [...groups.entries()].find(([,region]) =>
  region.max[1] > 22000 && region.min[1] < 0 && region.count > 3000)?.[0];
if (shirt === undefined) throw new Error('Cannot identify the requested original stock component');
const faces = [];
const edges = new Map();
for (let k=0;k<i.count;k+=3) {
  const face = [read(k),read(k+1),read(k+2)];
  if (root(face[0]) !== shirt) continue;
  faces.push(face);
  for (let e=0;e<3;e++) {
    const pair = [face[e],face[(e+1)%3]].map(j=>welded.get([0,1,2].map(k=>coord(j,k)).join(','))).sort((a,b)=>a-b);
    const key = pair.join(',');
    edges.set(key, (edges.get(key) ?? 0)+1);
  }
}
const boundary = new Set([...edges].filter(([,n])=>n===1).flatMap(([key])=>key.split(',').map(Number)));
console.log({faces:faces.length, boundary:boundary.size, neckBoundary:[...boundary].filter(j=>coord(j,1)>20000).length});
const used = [...new Set(faces.flat())];
const indices = new Map(used.map((j,k)=>[j,k+1]));
fs.writeFileSync(target, [
  '# Extracted original stock component from tevy Cyclist v1 LOD0 (CC0)',
  ...used.map(j=>'v ' + [0,1,2].map(k=>coord(j,k)/32767).join(' ')),
  ...used.map(j=>'vn ' + [0,1,2].map(k=>Math.max(-1,normals.readInt8(j*normalStride+k)/127)).join(' ')),
  's 1',
  ...faces.map(face=>'f ' + face.map(j=>indices.get(j)+'//'+indices.get(j)).join(' ')),
  '',
].join('\n'));
