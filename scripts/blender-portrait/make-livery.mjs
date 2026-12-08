import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const output = resolve(process.argv[2]);
const require = createRequire(join(resolve(process.argv[3]), '..', 'package.json'));
const sharp = require('sharp');
const study = JSON.parse(await readFile(new URL('./study.json', import.meta.url), 'utf8'));
await mkdir(output, { recursive: true });
const garments = join(output, 'livery');
await mkdir(garments);
for (const kit of study.liveries) {
  // Torso UV places the centre front at (0.5, 0.5); jersey and staff use the same unwrap.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="512" viewBox="0 0 1024 512">
<rect width="1024" height="512" fill="${kit.base}"/>
<path d="M0 64H1024V132H0zM0 282H1024V358H0z" fill="${kit.accent}"/>
<path d="M0 139H1024V152H0zM0 273H1024V282H0z" fill="${kit.secondary}"/>
<rect x="378" y="221" width="268" height="68" rx="4" fill="${kit.secondary}"/>
<text x="512" y="267" fill="${kit.base}" font-family="Arial, sans-serif" font-weight="700" font-size="46" text-anchor="middle">${kit.logo}</text>
<path d="M507 13H517V212H507z" fill="${kit.secondary}"/>
<path d="M503 26H521V61H503z" fill="${kit.accent}"/>
</svg>`;
  await writeFile(join(garments, kit.id + '.svg'), svg);
  await sharp(Buffer.from(svg)).png().toFile(join(garments, kit.id + '.png'));
}
