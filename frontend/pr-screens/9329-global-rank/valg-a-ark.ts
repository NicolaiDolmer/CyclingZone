// #9447: før/efter-ark for valg A ved 1024 px (kontakten tændt i begge).
//
//   CZ_VALG=A CZ_NAVN=foer  pwsh -File scripts/verify-lock.ps1 -Max 2 -- node frontend/pr-screens/9329-global-rank/shots.ts <build før valg A> efter <ud-mappe>
//   CZ_VALG=A CZ_NAVN=efter pwsh -File scripts/verify-lock.ps1 -Max 2 -- node frontend/pr-screens/9329-global-rank/shots.ts <build med valg A> efter <ud-mappe>
//   pwsh -File scripts/verify-lock.ps1 -Max 2 -- node frontend/pr-screens/9329-global-rank/valg-a-ark.ts <ud-mappe> [ark-mappe]
//
// Røde rammer viser pointkolonnen: før er tallene skåret af ved rammens kant.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

const IN = resolve(process.argv[2] || HERE);
const OUT = resolve(process.argv[3] || HERE);
type State = "foer" | "efter";
const facts = (state: State) => JSON.parse(readFileSync(join(IN, `maalinger-valg-a-1024-${state}.json`), "utf8"))[`verdensrangliste-1024-valg-a-${state}`];
const png = (state: State) => `data:image/png;base64,${readFileSync(join(IN, `verdensrangliste-1024-valg-a-${state}.png`)).toString("base64")}`;

function panel(title: string, state: State, note: string) {
  const f = facts(state);
  const k = f.pointKolonne;
  return `<div class="col"><h3>${title}</h3><p>Tabel ${f.tabelBredde} px i ramme ${f.rammeBredde} px · ${f.vandretRul ? "vandret rul" : "intet vandret rul"} · point skåret af i ${f.pointAfskaaret} af ${f.pointCeller} rækker${note}</p>
  <div class="shot"><img src="${png(state)}"><div class="mark" style="left:${k.x}px;top:${k.y}px;width:${k.w}px;height:${k.h}px"><span>${f.pointAfskaaret ? "Point skåret af" : "Hele tallet"}</span></div></div></div>`;
}

const html = `<html><head><style>
  body { margin: 24px; font: 14px system-ui, sans-serif; background: #fff; }
  h2 { margin: 0 0 6px; } h3 { margin: 0 0 4px; } p { margin: 0 0 8px; color: #333; }
  .row { display: flex; gap: 24px; } .shot { position: relative; line-height: 0; border: 1px solid #999; width: 1024px; }
  .shot img { width: 1024px; display: block; }
  .mark { position: absolute; border: 3px solid #d00; box-sizing: border-box; }
  .mark span { position: absolute; left: -3px; bottom: 100%; background: #d00; color: #fff; font: 600 14px/1.3 system-ui, sans-serif; padding: 3px 8px; white-space: nowrap; }
</style></head><body>
<h2>Verdensranglisten 1024 × 700, kontakt tændt: før og efter valg A (#9447)</h2>
<p>Kun mock-data. Før er grenen uden valg A, efter er grenen med valg A (holdnavnet afkortes med «…», hele navnet i title).</p>
<div class="row">${panel("Før", "foer", "")}${panel("Efter (valg A)", "efter", ` · ${facts("efter").afkortedeNavne} navne afkortet`)}</div>
</body></html>`;

const browser = await chromium.launch({ executablePath: process.env.CZ_CHROMIUM || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 2120, height: 800 }, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.screenshot({ path: join(OUT, "valg-a-1024.png"), fullPage: true });
  console.log("ok valg-a-1024");
} finally {
  await browser.close();
}
