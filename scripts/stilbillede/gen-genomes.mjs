// #5113 trin 0: MPFB at full strength. Deterministic genome generator: seed -> 40-60 face targets
// (incl. MPFB's asym targets for real asymmetry), race macro, skin textures, hair and brows.
// The written genome JSON IS the stored identity; the generator only runs once per rider.
//
// node gen-genomes.mjs <MPFB targets dir> <out dir>
import fs from 'node:fs';
import path from 'node:path';

const [targetsDir, outDir] = process.argv.slice(2);
const DIRS = { nose: 9, mouth: 8, eyes: 9, eyebrows: 2, chin: 4, cheek: 4, forehead: 2, head: 4, ears: 3 };
const DIRECTION = /-(incr|decr|up|down|in|out|forward|backward|less|more|min|max|convex|concave|compress|uncompress|open|close|moveup|movedown|movein|moveout|rot-forward|rot-backward)$/;

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// Group targets by feature: side prefix (l-/r-) and direction suffix stripped.
function groups(dir) {
  const g = new Map();
  for (const f of fs.readdirSync(path.join(targetsDir, dir)).filter(f => f.endsWith('.target.gz'))) {
    const name = f.replace('.target.gz', '');
    const m = name.match(DIRECTION);
    const base = (m ? name.slice(0, m.index) : name).replace(/^(l|r)-/, '');
    const dirn = m ? m[1] : 'on';
    if (!g.has(base)) g.set(base, new Map());
    const d = g.get(base); if (!d.has(dirn)) d.set(dirn, []);
    d.get(dirn).push(`${dir}/${f}`);
  }
  return [...g.entries()].sort(([a], [b]) => a.localeCompare(b));
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

const RIDERS = [
  { id: 'cz-proto-g1', seed: 51131, race: { caucasian: .85, african: .05, asian: .10 }, skins: 'caucasian', hairStyle: 'short03', eyebrows: 'eyebrow003', hair: '#3a2618', skinTint: '#f0c7a8', eyes: 'brown' },
  { id: 'cz-proto-g2', seed: 51132, race: { caucasian: .10, african: .85, asian: .05 }, skins: 'african', hairStyle: 'short04', eyebrows: 'eyebrow007', hair: '#141010', skinTint: '#f3ddd0', eyes: 'brown' },
  { id: 'cz-proto-g3', seed: 51133, race: { caucasian: .15, african: .05, asian: .80 }, skins: 'asian', hairStyle: 'short01', eyebrows: 'eyebrow010', hair: '#0f0d0c', skinTint: '#f6dcc6', eyes: 'brown' },
];
const SKINS = {
  caucasian: { young: 'young_caucasian_male/young_lightskinned_male_diffuse.png', mid: 'middleage_caucasian_male/middleage_lightskinned_male_diffuse.png', old: 'old_caucasian_male/old_lightskinned_male_diffuse.png' },
  african: { young: 'young_african_male/young_darkskinned_male_diffuse.png', mid: 'middleage_african_male/middleage_darkskinned_male_diffuse.png', old: 'old_african_male/old_darkskinned_male_diffuse.png' },
  asian: { young: 'young_asian_male/young_lightskinned_male_diffuse3.png', mid: 'middleage_asian_male/middleage_lightskinned_male_diffuse2.png', old: 'old_asian_male/old_lightskinned_male_diffuse2.png' },
};

fs.mkdirSync(outDir, { recursive: true });
for (const rider of RIDERS) {
  const r = rng(rider.seed);
  const face = {};
  for (const [dir, n] of Object.entries(DIRS)) {
    const all = groups(dir);
    const chosen = new Set();
    while (chosen.size < Math.min(n, all.length)) chosen.add(Math.floor(r() * all.length));
    for (const i of chosen) {
      const [base, dirs] = all[i];
      const dirn = pick(r, [...dirs.keys()]);
      const w = +(0.35 + 0.65 * r()).toFixed(2);
      for (const file of dirs.get(dirn)) {
        // Paired left/right targets get slightly different weights: real faces are asymmetric.
        const side = /\/(l|r)-/.test(file) ? (file.includes('/l-') ? 1 + .12 * (r() - .5) : 1 - .12 * (r() - .5)) : 1;
        face[path.basename(file, '.target.gz')] = { target: file, weight: +Math.min(1, w * side).toFixed(2) };
      }
    }
  }
  // Asymmetry targets: 6 one-sided features.
  const asym = fs.readdirSync(path.join(targetsDir, 'asym')).filter(f => f.endsWith('.target.gz'));
  for (let k = 0; k < 6; k++) { const f = pick(r, asym); face[f.replace('.target.gz', '')] = { target: `asym/${f}`, weight: +(0.4 + 0.5 * r()).toFixed(2) }; }
  const genome = {
    version: 3, id: rider.id, seed: rider.seed, bodyType: 'climber', body: { muscle: .58, weight: .38 },
    race: rider.race, skins: SKINS[rider.skins], skinTint: rider.skinTint,
    skin: rider.skinTint, hair: rider.hair, hairStyle: rider.hairStyle, eyebrows: rider.eyebrows, eyes: rider.eyes, face,
  };
  fs.writeFileSync(path.join(outDir, `${rider.id}.json`), JSON.stringify(genome, null, 2) + '\n');
  console.log(rider.id, Object.keys(face).length, 'targets');
}
