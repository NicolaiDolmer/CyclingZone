// #9447: saetter foer- og efter-billederne fra shots.mjs side om side med overskrifter.
//
//   node pr-screens/9447-planning/compose.mjs
//
// Laeser kun PNG-filerne i denne mappe (data-URL'er i en tom side); ingen server, intet net.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(HERE, "../../frontend/package.json"));
const { chromium } = require("playwright");

const img = (name) => `data:image/png;base64,${readFileSync(join(HERE, name)).toString("base64")}`;
// Billederne er taget i dobbelt oploesning; `width` er CSS-bredden de vises i.
const pair = (title, stem, width) => `
  <section>
    <h2>${title}</h2>
    <div class="pair">
      <figure><figcaption>Før</figcaption><img src="${img(`${stem}-foer.png`)}" width="${width}"></figure>
      <figure><figcaption>Efter</figcaption><img src="${img(`${stem}-efter.png`)}" width="${width}"></figure>
    </div>
  </section>`;
const page = (body) => `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; padding: 24px; background: #fff; font: 14px/1.4 system-ui, sans-serif; color: #111; width: max-content; }
  h1 { font-size: 18px; margin: 0 0 16px; }
  h2 { font-size: 14px; margin: 24px 0 8px; }
  .pair { display: flex; gap: 24px; align-items: flex-start; }
  figure { margin: 0; }
  figcaption { font-weight: 600; margin-bottom: 6px; }
  img { display: block; border: 1px solid #bbb; height: auto; }
</style>${body}`;

const SHEETS = {
  "foer-efter-1440.png": page(`<h1>Planlægning, Holdudtagelse · computer 1440 px · prøvedata</h1>${pair("Hele siden", "planning-1440", 720)}`),
  "foer-efter-390.png": page(`<h1>Planlægning, Holdudtagelse · telefon 390 px · prøvedata</h1>${pair("Hele siden", "planning-390", 390)}`),
  "foer-efter-detaljer.png": page(`<h1>Planlægning, Holdudtagelse · udsnit · prøvedata</h1>
    ${pair("Båndet · computer 1440 px", "baand-1440", 584)}
    ${pair("Båndet · telefon 390 px", "baand-390", 358)}
    ${pair("Første løbskort · computer 1440 px", "kort-1440", 584)}
    ${pair("Første løbskort · telefon 390 px (bundmenuen skjult i udsnittet)", "kort-390", 358)}`),
};

const browser = await chromium.launch({ executablePath: process.env.CZ_CHROMIUM || undefined });
try {
  for (const [file, html] of Object.entries(SHEETS)) {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2 });
    await tab.setContent(html, { waitUntil: "load" });
    await tab.screenshot({ path: join(HERE, file), fullPage: true });
    await tab.close();
    console.log(`ok ${file}`);
  }
} finally {
  await browser.close();
}
