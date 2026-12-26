// #5087 • privat billedrunde. Start VITE_PREVIEW_MOCK som i #8069, angiv CZ_PREVIEW_URL.
// node scripts/audit/5087-club-shots.mjs   (Node 24, Playwright fra frontend)
// --round3 sammenligner I dag, A og D. Brug kun en lokal mock.
// Referencer:
// Smagsrunder: astra-runde-2/ i den private klubmappe, inklusive originale førbilleder.
// Låste beslutninger: runde 3 i #5087 er en billedprøve, ikke godkendelse af nye TASTE-regler.
// EJER-kommentarer: https://github.com/NicolaiDolmer/CyclingZone/issues/5087#issuecomment-7896381391
// Smagsrunder: private-handoffs/{2026-12-20-klub-og-spiloplevelse,5113-aabne-punkter-2026-12-20,table-standard-2026-12-14}
// Låste beslutninger: #7953, #7286, #9065, #5113 og #4235. Ingen regelændring.
// Wireframe: private-handoffs/table-standard-2026-12-08/wireframe.html + ovenstående klubeksempler.
// TASTE: docs/design/{TASTE,MOBILE_TASTE,PAGE_TEMPLATES (T3),CYCLINGZONE_VISUALS}.md
// EJER-kommentarer: https://github.com/NicolaiDolmer/CyclingZone/issues/5087#issuecomment-7894301336
// https://github.com/NicolaiDolmer/CyclingZone/issues/5087#issuecomment-7894927238
// https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7884610989
// https://github.com/NicolaiDolmer/CyclingZone/issues/9065#issuecomment-7809340783
// https://github.com/NicolaiDolmer/CyclingZone/issues/4235#issuecomment-5664145176
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { statStyle } from "../../frontend/src/lib/statColor.js";
import { clubScene } from "../../frontend/src/preview/club5087.ts";

import { ABILITY_KEYS, ABILITY_SHORT } from "../../frontend/src/lib/generated/abilityRegistry.js";
import { SEED_RACES, SEED_RACE_RESULTS, SEED_STAGE_SCHEDULE, TEST_TEAM } from "../../frontend/src/preview/seedData.js";
const fifth = process.argv.includes("--round5");
const fourth = fifth || process.argv.includes("--round4");
const third = process.argv.includes("--round3");
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright");
const base = new URL(process.env.CZ_PREVIEW_URL || "http://localhost:5173");
assert(["localhost", "127.0.0.1"].includes(base.hostname) && base.protocol === "http:");
const out = fourth ? resolve(process.env.CZ_CLUB_PRIVATE, fifth ? "astra-runde-5" : "astra-runde-4") : resolve(import.meta.dirname, "../../frontend/pr-screens/5087-club" + (third ? "-r3" : ""));
mkdirSync(out, { recursive: true });

async function openTeam(browser, state, width, theme) {
  const scene = clubScene(state);
  const height = width === 375 ? 667 : width === 390 ? 844 : 900;
  const context = await browser.newContext({ viewport: { width, height }, locale: "en-GB",
    colorScheme: theme, reducedMotion: "reduce", deviceScaleFactor: 1, hasTouch: width <= 390,
    serviceWorkers: "block" });
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === base.origin ? route.continue() : route.abort();
  });
  await context.addInitScript(mode => {
    localStorage.setItem("cz_consent_v1", JSON.stringify({ necessary: true, analytics: false, updated_at: "2026-12-20T00:00:00Z" }));
    localStorage.setItem("cz_lang", "en");
    localStorage.setItem("cz-theme", mode);
  }, theme);
  const page = await context.newPage();
  const url = new URL("/teams/" + scene.team.id + "?club=" + state, base);
  const track = { hits:0, misses:0 };
  if (third) {
    // Mål det faktiske TeamLink fra rytterprofilen. Efter ankomst genindlæses samme
    // adresse med klubbens fixture-nøgle. Det ændrer ingen links eller FØR-visning.
    await page.goto(new URL("/riders/rider-2",base).href);
    const link = page.locator('main a[href="'+url.pathname+'"]').first();
    await pressTarget(page,link,track,width);
    await page.waitForURL(dest=>dest.pathname===url.pathname);
    await page.goto(url.href);
  } else {
    // Afgrænset startpunkt, ikke et billede af forum eller et bevis for alle appens links.
    await page.setContent('<a href="' + url.href + '">' + scene.team.name + '</a>');
    await page.getByRole("link", { name: scene.team.name }).click();
  }
  await page.waitForURL(url.href);
  await page.getByRole("heading", { name: scene.team.name, exact: true }).waitFor({ timeout: 35000 });
  await page.locator("main tbody tr").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator("html").getAttribute("data-theme") === "dark", theme === "dark");
  assert.equal(await page.locator("main tbody tr").count(), scene.riders.length);
  const photo = () => page.screenshot({ animations: "disabled" });
  assert(await page.getByRole("tab", { name: /^Squad/ }).isVisible());
  assert.equal(await page.getByRole("button", { name: /^For sale/ }).count(),0);
  assert.equal(await page.locator("main tbody tr a[data-rider-link]").count(),scene.riders.length);
  const original = await page.locator("main tbody tr").evaluateAll(rows => ({
    top:Math.round(rows[0].getBoundingClientRect().top),
    n:rows.filter(r=>r.getBoundingClientRect().bottom<=innerHeight-(innerWidth<640?56:0)).length,
    ids:rows.map(r=>r.querySelector("a[data-rider-link]").getAttribute("data-rider-link"))
  }));
  assert.deepEqual(original.ids,scene.riders.map(r=>r.id));
  const before = await photo();
  if (!third && !fourth) writeFileSync(resolve(out, "foer-" + state + "-" + width + "-" + theme + ".png"), before);
  return { page, context, before, original, scene, width, height, theme, state, photo, track };
}

// Kun efterbilledet. Behold appens rigtige ydre ramme, tema, fonte og navigation.
// I previewen kan Nordvik aldrig forveksles med et rigtigt hold.
function sketch({ scene, variant, state, colors }) {
  const title = document.querySelector("main h1");
  const frame = title.closest("section").parentElement.parentElement;
  const { team, riders, former, history, honour, season } = scene;
  const back = frame.querySelector("button");
  const desk = document.createElement("article");
  frame.replaceWith(desk);
  desk.id = "nv";
  desk.className = "v" + variant;
  const mature = Boolean(honour);
  const magazine = variant === "B", split = variant === "C";
  const icon = (path, w = 16) => `<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
  const tag = icon("M3 3h8l10 10-8 8L3 11Z M7 7h.1");
  const star = icon("m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-3-5.5 3 1-6.2L3 9.6l6.2-.9Z",15);
  const dots = icon("M5 12h.2M12 12h.2M19 12h.2",18).replace("1.7","3");
  const person = icon("M5 20a7 7 0 0 1 14 0 M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",14);
  const shield = icon("M5 3h14v10q0 4-7 8-7-4-7-8Z M9 12l2 2 4-5");
  const cols = icon("M3 5h18v14H3Z M9 5v14 M15 5v14");
  const glass = icon("M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z");
  const prize = icon("M7 3h10v6a5 5 0 0 1-10 0ZM7 5H3c0 5 2 6 5 6m9-6h4c0 5-2 6-5 6m-4 3v6m-4 1h8",18);
  const shirt = `<svg class="kit" viewBox="0 0 212 198" role="img" aria-label="Nordvik red jersey with ivory chest band, Fjord and Kvist">
    <defs><path id="cut" d="M84 9 Q106 18 128 9L132 16 161 24Q172 26 178 37L207 88 167 109 157 93 160 185 Q106 196 52 185L55 93 45 109 5 88 34 37Q40 26 51 24L80 16Z"/><clipPath id="jer"><use href="#cut"/></clipPath></defs>
    <use href="#cut" fill="#b1282a" stroke="#70191e" stroke-width="1.2"/>
    <g clip-path="url(#jer)">
      <path d="M-5 74l56 30 9-17-55-27 M218 74l-56 30-9-17 55-27" fill="#721722"/>
      <path d="M-3 78l53 28m115 0 51-28" stroke="#efbc52" stroke-width="4"/>
      <path d="M52 62H160V99H52Z" fill="#fff5da"/><path d="M52 66H160M52 95H160" stroke="#cd9933" stroke-width="1.5"/>
      <path d="M40 23q18 48 10 151M172 23q-18 48-10 151" stroke="#79171e" stroke-width="7" fill="none"/>
      <path d="M43 23q18 48 10 151M169 23q-18 48-10 151M74 14Q69 61 47 60M138 14Q143 61 165 60" fill="none" stroke="#42131b" opacity=".4"/>
      <path d="M56 172Q106 179 158 172L160 195H52Z" fill="#8b1824"/>
      <path d="M54 181Q106 190 159 181" fill="none" stroke="#efbc52" stroke-width="2.5"/>
      <path d="M80 10Q106 35 132 10V0H80Z" fill="#431623"/><path d="M81 14Q106 38 131 14" stroke="#f4c664" stroke-width="3" fill="none"/>
      <path d="M106 27V190" stroke="#701928" stroke-width="2" opacity=".35"/><path d="M107 27V190" stroke="#fff" opacity=".27"/>
      <g text-anchor="middle" fill="#fff5da" font-family="Inter Tight,sans-serif" font-weight="850">
        <text x="106" y="90" fill="#761824" font-style="italic" font-size="28" letter-spacing="-1">FJORD</text>
        <text x="35" y="74" transform="rotate(-60 35 74)" font-size="10">KVIST</text><text x="177" y="74" transform="rotate(60 177 74)" font-size="10">KVIST</text>
        <text x="132" y="52" font-size="10" font-style="italic">NVK</text><text x="106" y="117" font-size="7" letter-spacing="2">NORDVIK</text>
      </g>
      <path d="M69 52l9-10 9 10h-5l-4-5-4 5Z" fill="#fff5da"/>
    </g></svg>`;
  const stat = v => `<span class="stat" style="background:${colors[v].backgroundColor};color:${colors[v].color}">${v}</span>`;
  const record = history.map(s => `<span><small>S0${s.season.number}</small><b>${s.rank_in_division + ({1:"st",2:"nd",3:"rd"}[s.rank_in_division]||"th")}</b></span>`).join("");
  const first = `<span class="beg">${shield} First squad</span>`;
  const memory = mature ? `<div class="memory">${prize}<span><small>Club highlight</small><b>Promotion · Season ${honour.season.number}</b></span></div>` : "";
  const past = mature ? `<div class="past"><div class="record">${record}</div><div class="alumni">Former riders <b>${former.map(r => r.firstname+" "+r.lastname).join(" · ")}</b></div></div>` : "";
  const manager = `<a class="mgr" href="/managers/${team.id}?club=${state}">${person}${team.manager_name}</a>`;
  const id = `<div class="identity"><h1>${team.name}</h1><div class="by">${manager}<span>Division ${team.division}</span></div></div>`;
  const stamp = `<div class="season">Season 0${season.number}</div>`;
  const meta = `<div class="facts"><span><small>Riders</small><b>${riders.length}</b></span><span><small>Stage wins</small><b>${scene.now.stage_wins}</b></span><span><small>GC wins</small><b>${scene.now.gc_wins}</b></span></div>`;
  const standard = `<div class="slot">${shirt}</div><div class="bio">${id}${stamp}${memory}</div>${past}${meta}`;
  const header = split
    ? `<div class="emblem">${shirt}<div>${stamp}${id}</div></div>${meta}${memory}${past}`
    : magazine
      ? `<div class="print"><div class="stamp">NVK <i>/</i> S0${season.number}</div>${shirt}</div>
        <div class="story"><div class="folio">${mature?"Club record":"Founding squad"}</div>${id}${memory || first}${past}</div>${meta}`
      : standard;
  const squads = ["Senior","U23","Junior"];
  const tabs = ["Squad","Results","Palmarès","Transfer history","Staff & Facilities"];
  desk.innerHTML = `<div class="go"><span class="delta"></span></div><div class="shell"><div class="crest delta">${header}</div>
    <div class="work"><div class="sections delta">${tabs.map(t=>`<span>${t}</span>`).join("")}</div>
    <div class="gridbox delta">
      <div class="rail"><div class="choose" role="group" aria-label="Squad">${squads.map(s => `<button data-unit="${s}">${s} <em>${riders.filter(r=>r.squad===s).length}</em></button>`).join("")}</div>
      <button class="sale" aria-pressed="false">${tag} For sale <em></em></button>
      <div class="tools">${glass} ${cols} <span>Columns</span></div></div>
      <table><thead><tr><th>Rider</th><th class="extra">Role</th><th>Age</th><th class="extra">Climb</th><th class="extra">Sprint</th><th class="extra">Tempo</th><th class="extra">Endurance</th><th>Market</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody></tbody></table>
      <div class="none" hidden><strong></strong><button>Show squad</button></div>
      <footer></footer>
    </div></div></div>`;
  desk.querySelector(".go .delta").append(back.cloneNode(true));
  const style = document.createElement("style");
  style.textContent = `
    #nv{--line:var(--border);--paper:var(--bg-card);--mute:var(--text-2);--gold:rgb(var(--accent));--ink:var(--text-1);--quiet:var(--bg-subtle);
      max-width:1100px;margin:auto;padding:24px 32px 86px;color:var(--ink);font:14px/1.35 "DM Sans",sans-serif;font-variant-numeric:tabular-nums}
    #nv *{box-sizing:border-box} #nv .go{height:30px;display:flex;align-items:flex-start} #nv .go span.delta{outline-offset:1px}
    #nv .delta{position:relative;outline:1.5px dashed #e54848;outline-offset:3px}
    #nv .crest{border:1px solid var(--line);border-top:2px solid var(--gold);border-radius:5px;background:var(--paper);display:flex;align-items:center;gap:22px;padding:20px 24px}
    #nv .kit{width:100%;height:auto;display:block}
    #nv .slot{width:96px;flex-shrink:0;background:var(--quiet);border:1px solid var(--line);padding:4px;border-radius:5px}
    #nv h1{font:400 40px/.95 "Bebas Neue",sans-serif;letter-spacing:.002em;margin:0;text-transform:uppercase}
    #nv .by,#nv .mgr,#nv .memory,#nv .beg,#nv .tools,#nv .sale,#nv .name,#nv .actions,#nv .market{display:flex;align-items:center;gap:6px}
    #nv .by{margin-top:7px;gap:16px;font-size:13px;color:var(--mute)}
    #nv .mgr{font-weight:600;color:inherit;text-decoration:underline;text-underline-offset:3px}
    #nv .season{color:var(--mute);font-size:12px;margin-top:8px}
    #nv .memory,#nv .beg{font-size:13px;margin-top:12px;gap:9px}
    #nv .memory small{display:none} #nv .memory b{font-weight:600}
    #nv .past{margin-left:auto} #nv .record,#nv .facts{display:flex;align-items:center}
    #nv .facts{margin-left:auto} #nv .record{gap:20px}
    #nv .facts span{padding:0 12px;border-left:1px solid var(--line)}
    #nv .facts span:last-child{padding-right:0}
    #nv small{display:block;color:var(--mute);font-size:11px}
    #nv .facts b,#nv .record b{font:650 20px/1.4 "Inter Tight",sans-serif;font-variant-numeric:tabular-nums}
    #nv .record b{font-size:16px}
    #nv .alumni{font-size:12px;color:var(--mute);margin-top:9px} #nv .alumni b{display:block;font-weight:600;color:var(--ink)}
    #nv .work{min-width:0} #nv .sections{margin:18px 0 16px;display:flex;gap:24px;border-bottom:1px solid var(--line);white-space:nowrap;overflow-x:auto;scrollbar-width:none;color:var(--mute)}
    #nv .sections span{padding:11px 6px;font-weight:500;line-height:20px}
    #nv .sections span:first-child{border-bottom:2px solid var(--gold);font-weight:650;color:var(--ink)}
    #nv .gridbox{border:1px solid var(--line);background:var(--paper);border-radius:5px;overflow:hidden}
    #nv .rail{display:flex;align-items:center;gap:16px;padding:6px 12px;min-height:44px}
    #nv .choose{display:flex;align-items:center;border:1px solid var(--border-strong);border-radius:5px}
    #nv button{cursor:pointer} #nv .choose button,#nv .sale,#nv .none button{font:600 13px "DM Sans";padding:6px 12px;border-radius:4px}
    #nv button[aria-pressed=true]{background:var(--ink);color:var(--paper)}
    #nv em{opacity:.82;font:500 12px "DM Sans";margin-left:3px}
    #nv .sale,#nv .none button{border:1px solid var(--border-strong)}
    #nv button:focus-visible,#nv a:focus-visible{outline:2px solid var(--gold);outline-offset:-2px}
    #nv .tools{margin-left:auto;color:var(--mute);font-size:12px} #nv .tools svg:first-child{margin-right:14px}
    #nv table{width:100%;border-collapse:collapse;font-size:13px;text-align:right}
    #nv th,#nv td{border-block-start:1px solid var(--line);height:33px;padding:0 12px;font-variant-numeric:tabular-nums}
    #nv th{font-weight:600;color:var(--mute);font-size:12px;background:var(--quiet)}
    #nv th:first-child,#nv td:first-child,#nv th:nth-child(2),#nv td:nth-child(2){text-align:left}
    #nv .name{font-weight:600;gap:9px} #nv .name svg{color:var(--mute)}
    #nv .nation{font-size:11px;font-weight:500;color:var(--mute);min-width:27px}
    #nv .market,#nv .actions{justify-content:end;white-space:nowrap} #nv .actions{gap:16px;color:var(--mute)}
    #nv .market{font-size:12px} #nv .flagged{font-weight:700}
    #nv .none{padding:18px;text-align:center;border-top:1px solid var(--line)}
    #nv .none button{margin:10px auto 0;display:block}
    #nv footer{font-size:12px;color:var(--mute);border-top:1px solid var(--line);padding:10px 12px}
    #nv.vB .crest{display:grid;grid-template-columns:235px auto 1fr;padding:0;gap:26px;overflow:hidden}
    #nv .print{align-self:stretch;display:grid;place-items:center;position:relative;background:#701626;color:#fff4d8;overflow:hidden;min-height:198px}
    #nv .print .kit{width:194px;position:absolute;top:26px;transform:rotate(-8deg)}
    #nv .folio{font:650 12px "Inter Tight";letter-spacing:.065em;color:var(--mute);margin-bottom:8px}
    #nv .stat{display:inline-grid;place-items:center;min-width:24px;height:24px;border-radius:5px;font-weight:600;font-size:12px}
    #nv .stamp{position:absolute;top:10px;left:14px;font:700 12px "Inter Tight";letter-spacing:.12em}
    #nv .stamp i{color:#eaba68} #nv .story{padding:20px 0} #nv .story .past{margin-top:14px}
    #nv .story .alumni b{display:inline;margin-left:10px} #nv.vB .facts{padding-right:24px}
    #nv.vC{max-width:1220px} #nv.vC .shell{display:grid;grid-template-columns:270px minmax(0,1fr);gap:24px;align-items:start}
    #nv.vC .crest{display:block;border:0;padding:0 0 18px;overflow:hidden}
    #nv .emblem{padding:16px;background:#701626;color:#fff5da} #nv .emblem .kit{width:192px;margin:6px auto 18px}
    #nv .emblem .by,#nv .emblem .season{color:#fff5da} #nv .emblem .season{letter-spacing:.08em;margin:4px 0 12px}
    #nv.vC .facts{justify-content:space-between;margin:18px 16px}
    #nv.vC .facts span:first-child{padding-left:0;border-left:0}
    #nv.vC .memory,#nv.vC .past{padding:14px 0 0;margin:16px 16px 0;border-top:1px solid var(--line)}
    #nv.vC .memory small{display:block} #nv.vC .sections{margin-top:0}
  `;
  document.head.append(style);

  style.textContent += `
    @media(max-width:639px){
      #nv{padding:0 16px 76px} #nv .go{height:45px;align-items:center}
      #nv .crest{display:grid;grid-template-columns:74px 1fr;gap:12px;padding:14px}
      #nv h1{font-size:32px}
      #nv .slot{width:74px} #nv .by{font-size:12px;gap:10px;margin-top:3px}
      #nv .mgr{min-height:44px;margin-block:-6px}
      #nv .memory,#nv .beg{font-size:12px;margin-top:7px}
      #nv .season{margin:0} #nv .facts{grid-column:1/-1;width:100%;margin:0;justify-content:space-between;border-top:1px solid var(--line);padding-top:8px}
      #nv .facts span{border:none;padding:0;display:flex;align-items:baseline;gap:6px}
      #nv .facts b{font-size:16px}
      #nv .past{grid-column:1/-1;margin:0}
      #nv .record{gap:0;justify-content:space-between}
      #nv .record span{display:flex;align-items:baseline;gap:5px}
      #nv .record b{font-size:14px}
      #nv .alumni{font-size:11px;margin-top:6px}
      #nv .alumni b{display:inline;margin-left:6px}
      #nv .sections{margin:11px 0;gap:8px;font-size:13px}
      #nv .sections span{padding:12px 6px}
      #nv .rail{padding:7px 5px;gap:6px;justify-content:space-between}
      #nv .choose button,#nv .sale,#nv .none button{min-height:44px;padding:0 7px;font-size:12px}
      #nv .choose button{min-width:52px} #nv .sale{gap:3px}
      #nv em{margin:0;font-size:11px}
      #nv .tools span,#nv .tools svg:first-child,#nv .extra,#nv .name svg{display:none}
      #nv .tools{min-width:44px;min-height:44px;justify-content:center;margin:0}
      #nv .nation{font-size:10px;min-width:22px}
      #nv .rail{gap:2px;padding:5px 3px}
      #nv .choose button,#nv .sale{padding:0 6px}
      #nv .name{gap:5px} #nv .folio{display:none}
      #nv td,#nv th{padding:0 5px;font-size:12px}
      #nv td{height:44px} #nv .name{font-size:13px;min-height:44px}
      #nv .actions{gap:0} #nv .actions span{width:44px;height:44px;display:grid;place-items:center}
      #nv td:last-child,#nv th:last-child{padding:0;width:88px} #nv td:first-child,#nv th:first-child{padding-left:9px}
      #nv .market{gap:3px;font-size:11px}
      #nv footer{font-size:11px}
      #nv.vB .crest{padding:0;grid-template-columns:100px 1fr;gap:0}
      #nv.vB .print{grid-row:1/3;min-height:172px}
      #nv.vB .print .kit{width:102px;top:52px;transform:rotate(-7deg)}
      #nv.vB .stamp{left:10px;font-size:11px}
      #nv .story{padding:11px 10px 8px}
      #nv.vB .facts{grid-column:2;padding:8px 10px;margin:0}
      #nv.vB .facts span{display:block}
      #nv .story .alumni b{display:block;margin-left:0}
      #nv .story .record span{display:block} #nv .story .record b{font-size:15px}
      #nv.vC .shell{display:block}
      #nv.vC .crest{padding:0 0 10px}
      #nv .emblem{display:flex;gap:12px;align-items:center;padding:10px 14px}
      #nv .emblem .kit{width:68px;margin:0}
      #nv .emblem .season{font-size:11px;margin:0 0 5px}
      #nv.vC .facts{margin:8px 14px 0;width:auto;padding:0;border:0}
      #nv.vC .memory,#nv.vC .past{padding:7px 0 0;margin:7px 14px 0}
      #nv.vC .memory small{display:none} #nv.vC .sections{margin-top:11px}
    }
  `;
  const roles = { sprinter:"Sprinter", climber:"Climber", rouleur:"Rouleur", puncheur:"Puncheur" };
  const names = { dk:"DEN", se:"SWE", no:"NOR", fr:"FRA", pt:"POR", nl:"NED", it:"ITA", de:"GER", gb:"GBR", es:"ESP" };
  let unit = mature ? "Senior" : "Junior";
  let only = false;
  const sale = desk.querySelector(".sale");
  const empty = desk.querySelector(".none");
  const controls = [...desk.querySelectorAll("[data-unit]")];
  const draw = () => {
    const pool = riders.filter(r=>r.squad === unit);
    const list = pool.filter(r=>!only || r.listed);
    controls.forEach(b => b.setAttribute("aria-pressed", String(b.dataset.unit === unit)));
    sale.setAttribute("aria-pressed", String(only));
    sale.querySelector("em").textContent = pool.filter(r=>r.listed).length;
    desk.querySelector("tbody").innerHTML = list.map(r => `<tr data-row="${r.id}"><td>
      <a class="name" href="/riders/${r.id}"><span class="nation">${names[r.nationality_code]}</span>${person}${r.firstname} ${r.lastname}</a></td>
      <td class="extra">${roles[r.primary_type]}</td><td>${r.age}</td>
      <td class="extra">${stat(r.rider_derived_abilities.climbing)}</td><td class="extra">${stat(r.rider_derived_abilities.sprint)}</td>
      <td class="extra">${stat(r.rider_derived_abilities.tempo)}</td><td class="extra">${stat(r.rider_derived_abilities.endurance)}</td>
      <td><span class="market ${r.listed?"flagged":""}">${r.listed?tag+" For sale":"Not listed"}</span></td>
      <td><div class="actions"><span>${star}</span><span>${dots}</span></div></td></tr>`).join("");
    empty.hidden = list.length > 0;
    empty.querySelector("strong").textContent = pool.length ? "No riders for sale in this squad." : "Choose another squad.";
    empty.querySelector("button").textContent = pool.length ? "Show squad" : "View juniors";
    desk.querySelector("footer").textContent = unit + " · " + list.length + " of " + pool.length + " riders";
  };
  const work = () => {
    if (desk.classList.replace("vB","vA")) desk.querySelector(".crest").innerHTML = standard;
    draw();
  };
  controls.forEach(button => button.onclick = () => { unit=button.dataset.unit; work(); });
  sale.onclick = () => { only=!only; work(); };
  empty.querySelector("button").onclick = () => {
    if (!riders.some(r=>r.squad === unit)) unit="Junior";
    only=false;
    draw();
  };
  draw();
}

async function trial(run, variant) {
  const { page, scene, state, width, photo } = run;
  const colors = Object.fromEntries(scene.riders.flatMap(r=>Object.values(r.rider_derived_abilities).map(n=>[n,statStyle(n)])));
  await page.evaluate(sketch, { scene, variant, state, colors });
  await page.evaluate(() => document.fonts.ready);
  const measure = await page.evaluate(() => {
    const el = document.querySelector("#nv");
    const rows = [...el.querySelectorAll("tbody tr")].map(r=>r.getBoundingClientRect());
    const limit = innerHeight - (innerWidth < 640 ? 56 : 0);
    return { top: Math.round(rows[0].top), n: rows.filter(r=>r.bottom<=limit).length,
      clip: [...el.querySelectorAll(".gridbox,.crest,.rail,.by,td,.choose")].filter(x=>x.scrollWidth>x.clientWidth+1).map(x=>x.className),
      manager: el.querySelector(".mgr").pathname, width:document.documentElement.scrollWidth };
  });
  assert.equal(measure.manager,"/managers/" + scene.team.id);
  assert(measure.width <= width);
  assert.deepEqual(measure.clip, []);
  const png = await photo();
  const sale = page.locator("#nv .sale");
  // Afprøv også det korte forløb fra starttruppen direkte til salgsfilteret.
  const selected = state === "s4" ? "Senior" : "Junior";
  const wanted = state === "s4" ? "U23" : "Junior";
  const snapshot = async () => {
    const clip = await page.locator("#nv .shell").boundingBox();
    return page.screenshot({ animations:"disabled", clip:{
      x:0, y:Math.round(clip.y)-5, width, height:Math.ceil(clip.height)+12 } });
  };
  await sale.click();
  assert.deepEqual(await page.locator("#nv tbody tr").evaluateAll(rows=>rows.map(r=>r.dataset.row)),
    scene.riders.filter(r=>r.squad===selected && r.listed).map(r=>r.id));
  if (variant === "B") assert(await page.locator("#nv.vA .slot").isVisible());
  if (state === "day1") assert(await page.locator(".none strong").isVisible());
  let task = selected === wanted ? await snapshot() : undefined;
  await sale.click();
  for (const squad of ["U23","Junior","Senior"]) {
    await page.locator('[data-unit="'+squad+'"]').click();
    const pool = scene.riders.filter(r=>r.squad===squad);
    assert.equal(await page.locator("#nv tbody tr").count(),pool.length);
    await sale.click();
    assert.deepEqual(await page.locator("#nv tbody tr").evaluateAll(rows=>rows.map(r=>r.dataset.row)),
      pool.filter(r=>r.listed).map(r=>r.id));
    if (!task && squad === wanted) task = await snapshot();
    if (squad === "U23" && state === "s4" && variant === "A") {
      assert.equal(await page.locator("#nv .name").innerText().then(s=>s.includes("Felix Holm")),true);
    }
    await sale.click();
  }
  await page.locator("#nv .mgr").click();
  await page.waitForURL(url=>url.pathname===measure.manager);
  await page.getByRole("heading",{name:scene.team.name, exact:true}).waitFor();
  assert(task);
  return { png, measure, task };
}
const names = ["I dag","A  ·  Forfinet TASTE","B  ·  Sportsmagasin","C  ·  Klub og trup side om side"];
const gains = [
  "Hele holdet i én liste. Alle eksisterende faner er synlige eller kan rulles frem.",
  "Trøjen står i det kendte profilkort. Salg og trupvalg står sammen.",
  "Trøjen og klubbens historie genkendes ved ankomst. Samme arbejdsbord som A.",
  "På computer starter truppen ved siden af klubben. Begge kan ses under ét.",
];
const costs = [
  "Man kan hverken vælge en aldersgruppe eller filtrere aktive salg her.",
  "Det samlede overblik over alle aldre og de brede nøgletal forsvinder.",
  "Truppen starter længere nede. Knapperne flytter sig ved første valg.",
  "Sidefeltet tager plads fra kolonner. På telefon må det ligge over tabellen.",
];
const taps = ["Kan ikke fuldføres på profilen","2 tryk i valgt trup · 3 ved skift","2 tryk i valgt trup · 3 ved skift","2 tryk i valgt trup · 3 ved skift"];
const dependency = "kræver data: trup, aktiv salgsannonce og trøje.";

// Uændrede png-filer skaleres kun på oversigtstavlen.
const img = (png, width) => `<img width="${width}" src="data:image/png;base64,${png.toString("base64")}" alt="">`;
const palette = `
  *{box-sizing:border-box}body{margin:0;padding:30px;background:#eeede7;color:#152139;font:16px/1.4 "Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
  h1,h2,h3,p{margin:0} header{display:flex;align-items:end;justify-content:space-between;border-top:4px solid #172238;padding:18px 0 24px;gap:12px}
  h1{font-size:38px;letter-spacing:-.04em;line-height:1.15} h2{font-size:24px;letter-spacing:-.02em} h3{font-size:19px}
  .rubric{color:#8e2230;font-size:13px;font-weight:700;letter-spacing:.13em;text-transform:uppercase;margin-bottom:8px}
  .row{display:grid;grid-template-columns:repeat(4,1fr);gap:18px}
  .item{min-width:0;background:#fffefa;border:1px solid #d5d4cb}
  .label{padding:14px 15px;display:flex;align-items:center;gap:12px}
  .label b{color:#9e2433;margin-left:auto;font-size:14px}
  .item img{display:block;max-width:100%;margin:auto}
  .copy{display:grid;gap:6px;margin:12px 15px 16px;font-size:15px}
  .copy b{font-weight:650} .notes{display:grid;grid-template-columns:1fr 1fr;gap:28px;padding-top:20px;margin-top:20px;border-top:1px solid #aeb3b7}
  p{max-width:100ch;margin-top:5px} .alert{color:#8d1d2b;font-weight:600}
  aside{font-size:15px;text-align:right} .sep{margin:22px 0 12px;border-top:1px solid #b7b7b2;padding-top:12px;display:flex;justify-content:space-between;align-items:baseline}
  .pair{display:flex;align-items:flex-start;justify-content:center;gap:8px;background:#e6e5df;padding:10px 0}
  .fine{font-size:14px;color:#425069} .wide{font-size:22px} .wide .copy,.wide aside,.wide .label b{font-size:20px}
  .wide h1{font-size:48px}.wide h2{font-size:32px}.wide .rubric{font-size:18px}
`;
async function board(browser, file, width, body, extra="") {
  const page = await browser.newPage({viewport:{width,height:900},deviceScaleFactor:1});
  try {
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>${palette}${extra}</style>${body}`);
    await page.evaluate(async () => { await Promise.all([...document.images].map(i=>i.decode())); });
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await page.screenshot({path:resolve(out,file+".png"),fullPage:true});
  } finally { await page.close(); }
}

function bar(title, note) {
  return `<header><div><div class="rubric">Cycling Zone　 /　Astra 02　 /　Nordvik Cycling</div><h1>${title}</h1></div><aside>${note}<br>Fiktiv klub · Engelsk spilvisning · Røde rammer viser ændringer</aside></header>`;
}
const ageLabel = s => s==="day1" ? "Dag ét" : "Efter fire afsluttede sæsoner";
const intro = (n,m) => `<div class="label"><h3>${names[n]}</h3><b>${m.top} px</b></div>`;
const caption = i => `<div class="copy"><div><b>Gevinst　</b>${gains[i]}</div><div><b>Tab　</b>${costs[i]}</div><div><b>Til salg　</b>${taps[i]}</div></div>`;
const p24 = `<h3>C · Forslag efter P24 for den besøgte holdprofil alene</h3>
<p><b>1 · T3 og P23.</b> Før står kortet over fanerne. Forslag: ved plads til begge dele står identiteten til venstre for truppen. På touch stables de med 44 px mål. Tab går fra manager til trup, og et springlink fører til truppen. Skærmlæseren får én overskrift og en navngivet trup.</p>
<p><b>2 · P3 og T3.</b> Før har klubben en neutral flade, et fast billedfelt og guldkant. Forslag: et større felt i klubfarven uden guldkant. Managerlinket er stadig understreget og har synligt tastaturfokus. Samme trykmål. Trøjen beskrives én gang, og farven bærer ingen status.</p>
<p><b>3 · T3, P10 og P21, også i A og B.</b> Før ses hele truppen, flere nøgletal og værdi på telefonen. Forslag: kort status, aldersgruppe og salg i tabelrammen. Giv øvrige kolonner plads i kolonnearket. Brug 44 px trykmål, Tab og Enter, og oplæs det valgte filter og resultatantal. Kolonneark og hjælpemidler er ikke testet.</p>`;
async function comparison(browser, set) {
  const { state, width, theme, panels } = set;
  const [before,a,b,c] = panels.map(p=>p.measure);
  const title = ageLabel(state)+"  /  "+width+" px  /  "+(theme==="light"?"Lys":"Mørk");
  const content = panels.map(({png,measure},i)=>`<div class="item">${intro(i,measure)}${img(png,width)}${caption(i)}</div>`).join("");
  const step = state==="s4" ? "U23 → For sale" : "Junior er valgt → For sale";
  const work = `<div class="sep"><h2>Arbejdsvisning · ${step}</h2><span>Udsnit efter valg af filter</span></div>
    <div class="row"><div class="item"><div class="copy"><h3>I dag · trin mangler</h3>
      <p>Holdlinket åbner profilen. Listen viser hele truppen på én gang. Der er intet salgsfilter at trykke på.</p>
      <p>${state==="s4"?"I skitserne kan du finde Felix Holm på U23-holdet.":"I skitserne er ingen juniorer til salg. Knappen fører tilbage til truppen."}</p>
      <p>B skifter til A ved første valg af trup eller salg. Dermed rykker også det næste trykmål. Det er en ulempe ved gentagne besøg.</p></div></div>
      ${panels.slice(1).map(({task},i)=>`<div class="item"><div class="label"><h3>${["A","B → A","C"][i]}</h3></div>${img(task,width)}</div>`).join("")}</div>`;
  const note = `<div class="notes"><div><h3>Hvad koster det store klubhoved?</h3>
    <p>Første række begynder ${b.top-a.top} px længere nede i B end i A. Hele rækker uden rul i skærmbillederne: I dag ${before.n}, A ${a.n}, B ${b.n}, C ${c.n}. I dag vises hele truppen samlet. A, B og C viser ${state==="day1"?"juniorerne":"seniorerne"}.</p>
    <p>Tryk tælles fra holdlinket, inklusive linket. Vælg evt. en anden trup og tryk “For sale”. Et tomt resultat er gyldigt. Aldersmærker og aftalte skift er ikke salgsannoncer.</p>
    <p class="alert">${dependency}${state==="s4"?" Ærespladsen kræver et aktivt delt valg.":""}</p>
    <p>Før er den kørende side. Efter er skitser. Afprøvet i skitserne: trupvalg, salgsfilter og managerlink. Øvrige kontroller er vist for sammenhæng.</p></div><div>${p24}</div></div>`;
  await board(browser,[state,width,theme].join("-"),60+4*(width+2)+3*18,
    `<main class="${width>400?"wide":""}">${bar(title,"Fra holdlink til ryttere på markedet · px måles fra skærmens top til første række")}<div class="row">${content}</div>${work}${note}</main>`);
}

async function overview(browser, sets) {
  let html=bar("Hvilken klub vil du besøge igen?","Samme hold i alle fire søjler · Første række målt fra skærmens top");
  html+='<div class="row">'+names.map((n,i)=>'<div class="item"><div class="label"><h2>'+n+'</h2></div>'+caption(i)+'</div>').join("")+'</div>';
  for (const state of ["day1","s4"]) {
    const get=(w,t)=>sets.find(s=>s.state===state&&s.width===w&&s.theme===t).panels;
    const mobile=get(390,"light"),dark=get(390,"dark"),full=get(1440,"light"),night=get(1440,"dark");
    html+=`<div class="sep"><h2>${ageLabel(state)}</h2><span>Computer 1440 × 900 · telefon 390 × 844 · lys og mørk</span></div><div class="row">`;
    for (let i=0;i<4;i++) {
      html+=`<div class="item">${intro(i,full[i].measure)}${img(full[i].png,650)}${img(night[i].png,650)}
        <div class="label">Telefon · ${mobile[i].measure.n} hele rækker<b>${mobile[i].measure.top} px</b></div>
        <div class="pair">${img(mobile[i].png,293)}${img(dark[i].png,293)}</div></div>`;
    }
    html+="</div>";
  }
  const metrics = sets.find(s=>s.state==="s4"&&s.width===1440&&s.theme==="light").panels.map(p=>p.measure);
  html+=`<div class="notes"><div><h2>Mit valg til næste beslutning er A</h2>
  <p>A giver klubben et ansigt og bevarer den velkendte læseretning. I B kommer første række ${metrics[2].top-metrics[1].top} px længere nede på computer hos den erfarne manager. På telefon er forskellen ${sets.find(s=>s.state==="s4"&&s.width===390).panels[2].measure.top-sets.find(s=>s.state==="s4"&&s.width===390).panels[1].measure.top} px. B skifter til A ved første valg. Næste trykmål flytter sig, uden at man sparer et tryk. Det er en ulempe, når man besøger flere klubber for at sammenligne ryttere.</p>
  <p>C viser truppen højest på computer, men tager plads fra brede tabeller, og gevinsten ved to spalter forsvinder på telefonen. B er stærkest, når selve trøjen er grunden til besøget.</p>
  <p class="alert">${dependency} Den valgte æresplads kræver offentlig deling.</p></div><div>${p24}</div></div>`;
  await board(browser,"00-overblik",2722,html);
}

async function discussion(browser) {
  const thread = `<div class="topic"><b>Stage 3 discussion</b><span>Fjordløbet</span></div>`;
  const lock = `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3"/></svg>`;
  const safe = `<div class="protected">${thread}<div class="shield">${lock}<h3>Result hidden</h3><p>Open the result to read this discussion.</p><button>Open result</button></div></div>`;
  const screen = (label,title,nav,body)=>`<div><div class="rubric">${label}</div><section><div class="brand">CYCLING ZONE</div><article><h2>${title}</h2><nav>${nav}</nav>${body}</article></section></div>`;
  const left=screen("Ved løbet · før åbning","Fjordløbet","Route　　Results　　<b>Discussion</b>",safe);
  const mid=screen("I oversigten · før åbning","Community","Latest　　<b>Races</b>　　Following",safe);
  const right=screen("Samme tråd · efter åbning","Fjordløbet","Route　　Results　　<b>Discussion</b>",`<div class="protected">${thread}
    <div class="message"><b>Alma Friis</b> · Nordvik Cycling<p>What did you make of the last climb?</p></div>
    <div class="message"><b>Liv Storm</b> · Kysten<p>I expected the crosswind to matter more. Did you change your plan?</p></div>
    <div class="message reply">Write a reply</div></div>`);
  await board(browser,"09-samtale",1420,bar("Ét løb, én samtale","Første indtryk · ingen beslutning om kanaler")+
    `<div class="trip">${left}${mid}${right}</div><div class="notes"><div><h3>Den samme lås begge steder</h3><p>Før resultatet åbnes, vises kun løbet, etapen og vejen til resultatet. Ingen uddrag, forfatternavne, reaktioner eller afslørende overskrifter.</p></div>
      <div><h3>Ét fælles læsepunkt</h3><p>Efter åbning fører begge indgange til samme tråd. Beskederne er fiktive.</p><p class="alert">kræver data: fælles tråd-id og managerens åbning af resultatet.</p></div></div>`,
    `.trip{display:grid;grid-template-columns:repeat(3,1fr);gap:26px;margin-top:12px}
      section{background:#f6f5ee;min-height:510px;border:1px solid #d5d4cb}
      .brand{background:#192139;color:#f8cc4a;padding:14px 20px;font:bold 17px 'Arial Narrow',sans-serif;letter-spacing:-.4px}
      article{padding:22px}nav{margin:18px 0 20px;border-bottom:1px solid #ccc9bd;color:#546176;font-size:15px;padding-bottom:12px}
      nav b{border-bottom:2px solid #e8ba2a;padding:0 6px 11px;color:#192139}
      .protected{background:#fffefa;border:1px solid #dfdbd1;border-radius:5px;outline:1.5px dashed #c93140;outline-offset:4px}
      .topic,.message{padding:15px 18px;font-size:15px;border-bottom:1px solid #e4e0d7}
      .topic span{display:block;color:#546176;font-size:13px;margin-top:4px}
      .shield{text-align:center;padding:24px 12px;font-size:14px}.shield h3{margin-top:8px}.message p{font-size:16px}
      button{background:#efc642;border:0;border-radius:5px;font-weight:600;min-height:44px;padding:0 22px;margin-top:18px}
      .reply{background:#f6f5ef;color:#53617b;margin:14px;border:1px solid #ccc9bd;border-radius:5px}`);
}

// Runde 3. En misser betyder, at et fysisk koordinattryk rammer et andet element.
// Det er et teknisk mål. Ingen mennesker er observeret.
async function pressTarget(page,locator,track,width){
  await locator.waitFor({state:"visible",timeout:12000});
  const box=await locator.boundingBox();
  assert(box && box.width>0 && box.height>0);
  const x=Math.floor(box.x+box.width/2),y=Math.floor(box.y+box.height/2);
  assert(x>0 && x<width && y>0 && y<page.viewportSize().height, "Trykmål uden for skærmen");
  const landed=await locator.evaluate((el,{x,y})=>el.contains(document.elementFromPoint(x,y)),{x,y});
  if (!landed) track.misses++;
  if(width===390) await page.touchscreen.tap(x,y);
  else await page.mouse.click(x,y);
  track.hits++;
  assert(landed,"Midtertryk ramte ikke den tilsigtede kontrol");
}

function sharedRaces(scene,guest){
  if (!scene.honour || guest===scene.team.id) return [];
  return SEED_RACES.filter(r=>r.status==="completed").flatMap(r=>{
    const clubs=new Set(SEED_RACE_RESULTS.filter(t=>t.race_id===r.id).map(t=>t.team_id));
    if(!clubs.has(guest) || !clubs.has(scene.team.id)) return [];
    const dates=SEED_STAGE_SCHEDULE.filter(s=>s.race_id===r.id).map(s=>s.scheduled_at).sort();
    return dates.length ? [{id:r.id,name:r.name,date:dates.at(-1)}] : [];
  }).sort((a,b)=>b.date.localeCompare(a.date));
}

const clubCss = `#nvd{--sep:var(--border);--ink:var(--text-1);--quiet:var(--text-2);--paper:var(--bg-card);--soft:var(--bg-subtle);--key:rgb(var(--accent));--fabric:#62182a;--print:#fff6e2;--hem:#f6cb83;--rail:0px;
max-width:1600px;margin:auto;padding:21px 24px 96px;color:var(--ink);font:14px/1.35 "DM Sans",sans-serif;font-variant-numeric:tabular-nums}
#nvd.pin{--rail:48px}#nvd *{box-sizing:border-box}
#nvd.sun{--fabric:#fbefbf;--print:#19263c;--hem:#76621c}
#nvd .go{height:34px;display:flex;align-items:start} #nvd .go .delta{outline:1.5px dashed #e54848;outline-offset:1px}
#nvd .frame,#nvd .versus{outline:1.5px dashed #e54848;outline-offset:3px}
#nvd .banner{background:var(--fabric);color:var(--print);border-radius:5px;position:relative;overflow:hidden;isolation:isolate;z-index:6}
#nvd.pin .banner{position:sticky;top:var(--fold)}
#nvd .hero{position:relative;display:grid;grid-template-columns:154px minmax(0,1.3fr) minmax(340px,1fr);align-items:center;padding:0 25px 0 0;min-height:132px;gap:0 20px}
#nvd .hero:before{content:"";position:absolute;inset:0 auto 0 0;width:180px;background:repeating-linear-gradient(115deg,transparent 0 5px,currentColor 5px 6px);opacity:.11;transform:skewX(-16deg);transform-origin:top left;pointer-events:none}
#nvd .kitbox{position:relative;display:grid;place-items:center;grid-row:1/3;min-height:145px;background:linear-gradient(105deg,transparent 65%,#0001 65%)}
#nvd .kitbox .kit{width:128px;transform:rotate(-5deg)}
#nvd .identity{grid-row:1/3;padding:18px 0}
#nvd .eyebrow{display:flex;align-items:center;gap:10px;font:700 12px "Inter Tight";text-transform:uppercase;letter-spacing:.13em;color:var(--hem)}
#nvd .eyebrow i{display:block;width:24px;border-top:1px solid currentColor}
#nvd h1{max-width:100%;margin:7px 0 6px;font:400 44px/.99 "Bebas Neue",sans-serif;letter-spacing:.005em;color:inherit;text-wrap:balance}
#nvd .by,#nvd .mgr,#nvd .mini,#nvd .story,#nvd .versus,#nvd .controls,#nvd .sale,#nvd .rowname,#nvd .flags,#nvd .listed,#nvd .extra,#nvd .bar{display:flex;align-items:center}
#nvd .by{gap:16px;font-size:13px}#nvd .mgr{gap:5px;min-height:32px;margin:-4px 0;text-decoration:underline;text-underline-offset:3px;color:inherit;font-weight:600}
#nvd .chronicle{align-self:end}
#nvd .past{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
#nvd .year{display:grid;grid-template-columns:auto auto;align-items:baseline;line-height:1.2}
#nvd .year small{grid-column:span 2;color:var(--hem);font-weight:600;font-size:12px;letter-spacing:.1em;margin-bottom:4px}
#nvd .year b{font:650 22px/1.1 "Inter Tight"}#nvd .year span{font-size:12px}
#nvd .story{align-self:start;margin-top:12px;padding-top:10px;gap:6px;border-top:1px solid color-mix(in srgb,currentColor 28%,transparent);font-size:12px;flex-wrap:wrap}
#nvd .story span:first-of-type{margin-left:auto;opacity:.78}#nvd .story b{font-weight:650}
#nvd .first{display:flex;flex-direction:column;align-items:end;justify-content:center;gap:2px;font-size:14px}
#nvd .chronicle:has(.first){grid-row:1/3;align-self:center}
#nvd .first strong{font:650 29px/1.2 "Inter Tight"}
#nvd .mini{position:absolute;bottom:0;left:0;right:0;height:48px;display:none;padding:0 14px;gap:10px;background:var(--fabric)}
#nvd .mini .kit{width:40px}#nvd .mini b{font:400 26px/1 "Bebas Neue";text-overflow:ellipsis;overflow:hidden;white-space:nowrap}#nvd .mini small{letter-spacing:.14em;margin-left:auto}
#nvd .condensed .mini{display:flex}#nvd .condensed:focus-within .mini{display:none}
#nvd .versus{gap:10px;padding:12px 10px;margin-top:10px;border-bottom:1px solid var(--sep);font-size:13px}
#nvd .versus a{margin-left:auto;text-decoration:underline;text-underline-offset:3px}
#nvd .navline{display:flex;gap:24px;font-weight:500;overflow-x:auto;scrollbar-width:none;white-space:nowrap;margin:14px 0;border-bottom:1px solid var(--sep);color:var(--quiet)}
#nvd .navline span{padding:12px 6px}#nvd .navline span:first-child{border-bottom:2px solid var(--key);font-weight:650;color:var(--ink)}
#nvd .roster{background:var(--paper);border:1px solid var(--sep);border-radius:5px}
#nvd .controls{position:sticky;top:var(--rail);background:var(--paper);z-index:3;gap:16px;height:50px;padding:6px 12px;border-radius:5px 5px 0 0;border-bottom:1px solid var(--sep)}
#nvd .squads{display:flex;border:1px solid var(--border-strong);border-radius:5px}
#nvd button{font:600 13px "DM Sans",sans-serif;color:inherit;cursor:pointer}
#nvd button:focus-visible,#nvd a:focus-visible{outline:2px solid currentColor;outline-offset:1px}
#nvd .squads button,#nvd .sale,#nvd .empty button,#nvd .close{min-height:32px;border-radius:4px;padding:0 12px}
#nvd button[aria-pressed=true]{color:var(--paper);background:var(--ink)}
#nvd .controls button span{font-weight:500;margin-left:6px;opacity:.85}
#nvd .sale span{width:12px;text-align:center;font-variant-numeric:tabular-nums} #nvd .sale,#nvd .empty button,#nvd .close{gap:5px;border:1px solid var(--border-strong)}
#nvd .legend{font-size:12px;color:var(--quiet);margin-left:auto}
#nvd table{border-collapse:separate;border-spacing:0;width:100%;font-size:13px}
#nvd th,#nvd td{text-align:right;white-space:nowrap;height:39px;padding:0 6px;border-bottom:1px solid var(--sep)}
#nvd th{font-size:11px;font-weight:650;color:var(--quiet);height:34px;background:var(--soft);position:sticky;top:calc(var(--rail) + 50px);z-index:2}
#nvd td:first-child,#nvd th:first-child{text-align:left;padding-left:13px}
#nvd th:nth-child(2),#nvd th:nth-child(4),#nvd .role{text-align:left}
#nvd th.ab,#nvd td.ab{width:34px;padding:0 3px;text-align:center}
#nvd .rowname{gap:8px;font-weight:600}#nvd .rowname small{font-weight:500;min-width:28px;font-size:11px;color:var(--quiet)}
#nvd .flags{gap:3px}#nvd .flags span{background:var(--soft);color:var(--quiet);border:1px solid var(--sep);font-size:10px;padding:1px 4px;border-radius:3px;font-weight:600}
#nvd .listed{gap:3px;font-weight:600;font-size:11px}
#nvd .stat{display:inline-grid;place-items:center;min-width:24px;height:23px;border-radius:4px;font:650 12px/1 "Inter Tight"}
#nvd .value{font-weight:650}#nvd .unknown{color:var(--quiet)}
#nvd .total{padding:10px 12px;font-size:12px;color:var(--quiet)}
#nvd .empty{text-align:center;padding:18px;border-bottom:1px solid var(--sep)}
#nvd .empty button{display:block;margin:10px auto 0}
#nvd dialog{border:1px solid var(--sep);border-radius:8px 8px 0 0;position:fixed;inset:auto 0 0;margin:auto auto 0;background:var(--paper);color:var(--ink);padding:16px;width:100%;max-width:100%;max-height:85dvh}
#nvd dialog::backdrop{background:#10182988}
#nvd .bar{justify-content:space-between;font-size:17px;margin-bottom:12px}
#nvd .picker{display:grid;grid-template-columns:1fr 1fr;gap:6px}
#nvd .picker button{text-align:left;padding:8px;border:1px solid var(--sep);border-radius:4px;min-height:44px}
#nvd .picker button span{font-size:12px;font-weight:400;text-transform:capitalize}
@media(max-width:639px){
 #nvd{padding:0 16px 98px}#nvd .go{height:45px;align-items:center}
 #nvd .hero{grid-template-columns:82px minmax(0,1fr);padding:0 12px 0 0;gap:0 9px;min-height:0}
 #nvd .hero:before{width:82px;height:90px}
 #nvd .kitbox{min-height:0;grid-row:1;align-self:stretch}
 #nvd .kitbox .kit{width:80px}#nvd .identity{padding:13px 0 4px;grid-row:1}
 #nvd .eyebrow{font-size:10px;gap:7px}#nvd .eyebrow i{width:15px}
 #nvd h1{font-size:30px;line-height:1.01;margin:5px 0 0}
 #nvd .mgr{min-height:44px;margin:-4px 0}#nvd .by{gap:12px;font-size:12px}
 #nvd .chronicle,#nvd .chronicle:has(.first){grid-column:1/-1;grid-row:2;margin:0 0 0 12px;padding:9px 0 10px;border-top:1px solid color-mix(in srgb,currentColor 30%,transparent)}
 #nvd .year b{font-size:16px}#nvd .year small{font-size:10px;margin-bottom:2px}#nvd .year span{font-size:11px}
 #nvd .first{flex-direction:row;justify-content:space-between;align-items:center;font-size:12px}#nvd .first strong{font-size:16px}
 #nvd .story{grid-column:1/-1;font-size:11px;padding:0 0 11px;margin:0 0 0 12px;border:0;gap:4px;justify-content:space-between}
 #nvd .story span:first-of-type{display:none}#nvd .story span:last-of-type:before{content:"Former · ";opacity:.85}#nvd .story span:last-of-type{margin-left:auto}
 #nvd .mini b{font-size:21px}#nvd .mini small{display:none}
 #nvd .navline{font-size:13px;gap:8px;margin:10px 0}
 #nvd .navline span{padding:12px 5px}
 #nvd .versus{font-size:12px;gap:5px;padding:8px 3px;flex-wrap:wrap;min-height:44px}
 #nvd .controls{padding:4px 5px;justify-content:space-between;gap:4px;height:56px}
 #nvd .squads button,#nvd .sale,#nvd .empty button,#nvd .close{min-height:44px;font-size:12px;padding:0 5px}
 #nvd .squads button{min-width:44px}#nvd .controls button span{margin-left:3px;font-size:11px}
 #nvd .sale{gap:3px}#nvd .legend{display:none}
 #nvd td,#nvd th{font-size:12px;padding:0 3px;height:50px}
 #nvd th{height:44px;top:calc(var(--rail) + 56px)}
 #nvd th:nth-child(2){text-align:right}
 #nvd th.ab,#nvd td.ab{width:49px;padding:0 1px}
 #nvd th.ab button{display:flex;align-items:center;gap:2px;font-size:11px;justify-content:center;min-width:46px;min-height:44px}
 #nvd td:first-child,#nvd th:first-child{padding-left:8px}
 #nvd .rowname{font-size:13px;gap:5px} #nvd .kitbox .kit{filter:none}
 #nvd .extra{gap:5px;font-size:11px;color:var(--quiet);margin-top:3px}
 #nvd .extra .flags span{font-size:9px;padding:0 2px}
 #nvd .stat{min-width:25px;height:24px}
 #nvd .person{white-space:normal}
}`;
function clubD({scene,keys,labels,colors,meetings,paper,roleLine,mode,css}){
  const old=document.querySelector("#nv");
  const kit=old.querySelector(".kit").outerHTML;
  const back=old.querySelector(".go").cloneNode(true);
  const manager=old.querySelector(".mgr").outerHTML;
  const shirt=paper ? kit.replace(/#b1282a/gi,"#fbd143").replaceAll("#fff5da","#ffffff")
    .replace(/#(70191e|721722|79171e|8b1824|431623|761824|42131b|701928)/gi,"#243045")
    .replace(/#(efbc52|cd9933|f4c664)/gi,"#ffffff").replace("red jersey with ivory","yellow jersey with white") : kit;
  const {team,riders,former,honour,history}=scene;
  const title=paper?"Nordvik Fjord & Kvist International Cycling Club":team.name;
  const mobile=innerWidth<640;
  const label={dk:"DEN",se:"SWE",no:"NOR",fr:"FRA",pt:"POR",nl:"NED",it:"ITA",de:"GER",gb:"GBR",es:"ESP"};
  const root=document.createElement("article");
  root.id="nvd";
  root.className=(paper?"sun ":"")+(mode==="pin"?"pin":"free");
  old.replaceWith(root);
  const style=document.createElement("style");
  style.textContent=css;
  document.head.append(style);
  const suffix=v=>v+({1:"st",2:"nd",3:"rd"}[v]||"th");
  const icon=(d,size=14)=>`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const cup=icon("M7 3h10v6a5 5 0 0 1-10 0ZM7 5H3c0 5 2 6 5 6m9-6h4c0 5-2 6-5 6m-4 3v6m-4 1h8",16);
  const tag=icon("M3 3h8l10 10-8 8L3 11Z M7 7h.1");
  const down=icon("M6 9l6 6 6-6",12);
  const past=history.map(s=>`<div class="year"><small>S0${s.season.number}</small><b>${suffix(s.rank_in_division)}</b><span>Div ${s.division}</span></div>`).join("");
  const first=`<div class="first"><span>Founding squad</span><strong>${riders.length} juniors</strong></div>`;
  const tabs=["Squad","Results","Palmarès","Transfer history","Staff & Facilities"];
  const units=["All","Senior","U23","Junior"];
  const versus=meetings.length>1 ? `<div class="versus">${icon("M3 18h18M4 13l5-7 4 5 3-4 5 6")}<strong>${meetings.length} races together</strong><a href="/races/${meetings[0].id}">Latest · ${meetings[0].name} ↗</a></div>` : "";
  root.innerHTML=`<div class="banner frame" aria-label="Club identity">
    <div class="hero">
      <div class="kitbox">${shirt}</div>
      <div class="identity"><div class="eyebrow">NVK <i></i> ${honour?"Season 05":"Founded in Season 01"}</div><h1>${title}</h1>
        <div class="by">${manager}<span>Division ${team.division}</span></div></div>
      <div class="chronicle">${honour ? `<div class="past">${past}</div>` : first}</div>
      ${honour?`<div class="story">${cup}<b>Promotion · S0${honour.season.number}</b><span>Former riders</span><span>${former.map(r=>r.firstname+" "+r.lastname).join(" · ")}</span></div>`:""}
    </div>
    <div class="mini" aria-hidden="true"><span></span><b>${title}</b><small>NVK</small></div></div>
    ${versus}
    <div class="navline frame">${tabs.map(t=>`<span>${t}</span>`).join("")}</div>
    <section class="frame roster" aria-label="Squad">
      <div class="controls"><div class="squads" role="group" aria-label="Squad">${units.map(s=>`<button data-unit="${s}">${s}<span>${s==="All"?riders.length:riders.filter(r=>r.squad===s).length}</span></button>`).join("")}</div>
        <button class="sale">${tag}For sale <span></span></button>
        <div class="legend">ACAD · Academy &nbsp; / &nbsp; U23 · Age group</div></div>
      <table><thead></thead><tbody></tbody></table>
      <div class="empty" hidden><strong></strong><button>Show squad</button></div>
      <div class="total" aria-live="polite"></div></section>
      <dialog aria-label="Choose ability"><div class="bar"><strong>Choose ability</strong><button class="close">Close</button></div><div class="picker"></div></dialog>`;
  root.prepend(back);
  const banner=root.querySelector(".banner");
  const mini=root.querySelector(".mini span");
  const replica=shirt.replaceAll("cut","mini-cut").replaceAll("jer)","mini-jer)").replace('id="jer"','id="mini-jer"');
  mini.innerHTML=replica;
  const table=root.querySelector("table");
  const dialog=root.querySelector("dialog");
  const sale=root.querySelector(".sale");
  const buttons=[...root.querySelectorAll("[data-unit]")];
  const empty=root.querySelector(".empty");
  const picked=["climbing","sprint"];
  let unit=honour?"All":"Junior",only=false,index=0;
  const active=()=>mobile ? picked:keys;
  const chip=(v)=>{
    if(v==null) return '<span class="unknown" aria-label="Unknown">–</span>';
    return `<span class="stat" style="background:${colors[v].backgroundColor};color:${colors[v].color}">${v}</span>`;
  };
  function head(){
    table.tHead.innerHTML=`<tr><th>Rider</th>${mobile?"":"<th>Status</th><th>Age</th><th>Role</th>"}<th>Value ↓</th>`+
      active().map((key,i)=>`<th class="ab" title="${key.replaceAll("_"," ")}">${mobile?`<button data-pick="${i}" aria-label="Change ${key}">${labels[key]} ${down}</button>`:labels[key]}</th>`).join("")+"</tr>";
    table.tHead.querySelectorAll("button").forEach(button=>button.onclick=()=>{
      index=Number(button.dataset.pick);
      dialog.querySelector(".picker").innerHTML=keys.map(key=>`<button data-key="${key}" aria-pressed="${picked[index]===key}">${labels[key]} <span>${key.replaceAll("_"," ")}</span></button>`).join("");
      dialog.showModal();
    });
  }
  dialog.querySelector(".close").onclick=()=>dialog.close();
  dialog.querySelector(".picker").onclick=e=>{
    const choice=e.target.closest("button");
    if(!choice) return;
    if(choice.dataset.key===picked[1-index]) picked[1-index]=picked[index];
    picked[index]=choice.dataset.key;
    dialog.close();
    head();draw();
    table.tHead.querySelector(`[data-pick="${index}"]`).focus({preventScroll:true});
  };
  function draw(){
    const pool=riders.filter(r=>unit==="All"||r.squad===unit);
    const list=pool.filter(r=>!only||r.listed===true);
    buttons.forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.unit===unit)));
    sale.setAttribute("aria-pressed",String(only));
    sale.querySelector("span").textContent=pool.filter(r=>r.listed===true).length;
    table.tBodies[0].innerHTML=list.map(r=>{
      const role=r.primary_type.charAt(0).toUpperCase()+r.primary_type.slice(1);
      const age=r.age<23?"U23":r.age<=25?"U25":"";
      const flags=(r.is_academy?'<span>ACAD</span>':"")+(age?`<span>${age}</span>`:"");
      const badge=r.listed===true?`<span class="listed" aria-label="For sale" title="For sale">${tag}${mobile?"":"For sale"}</span>`:
        r.listed==null?'<span aria-label="Sale status unknown">?</span>':"";
      const sub=[label[r.nationality_code],r.age].join(" · ")+(roleLine?`<span class="second"> · ${role}</span>`:"");
      return `<tr data-row="${r.id}"><td class="person"><div class="rowname">${mobile?"":`<small>${label[r.nationality_code]}</small>`}<a href="/riders/${r.id}">${r.firstname} ${r.lastname}</a>${badge}</div>`+
        (mobile?`<div class="extra"><span>${sub}</span><span class="flags">${flags}</span></div>`:"")+"</td>"+
        (mobile?"":`<td><div class="flags">${flags}</div></td><td>${r.age}</td><td class="role">${role}</td>`)+
        `<td class="value">${r.market_value.toLocaleString("en-US")}</td>`+
        active().map(key=>`<td class="ab" data-stat="${key}">${chip(r.rider_derived_abilities[key])}</td>`).join("")+"</tr>";
    }).join("");
    empty.hidden=list.length>0;
    empty.querySelector("strong").textContent=pool.length?"No riders for sale in this squad.":"No riders in this squad.";
    empty.querySelector("button").textContent=pool.length?"Show squad":"All riders";
    root.querySelector(".total").textContent=`${unit==="All"?"All squads":unit} · ${list.length} of ${pool.length} riders`;
  }
  for(const button of buttons)button.onclick=()=>{unit=button.dataset.unit;draw();};
  sale.onclick=()=>{only=!only;draw();};
  empty.querySelector("button").onclick=()=>{if(!riders.some(r=>r.squad===unit))unit="All";only=false;draw();};
  head();draw();
  const update=()=>{
    const h=banner.offsetHeight;
    root.style.setProperty("--fold",`${48-h}px`);
    const collapsed=root.classList.contains("pin")&&banner.getBoundingClientRect().bottom<=48.5;
    banner.classList.toggle("condensed",collapsed);
  };
  addEventListener("scroll",update,{passive:true});
  new ResizeObserver(update).observe(banner);
  update();
}
async function newDesk(run,opts={}){
  const {scene,page}=run;
  const colors = Object.fromEntries(scene.riders.flatMap(r=>Object.values(r.rider_derived_abilities).map(n=>[n,statStyle(n)])));
  if (!await page.locator("#nv").count()) await page.evaluate(sketch,{scene,variant:"A",state:run.state,colors});
  if(!opts.a){
    const meetings=sharedRaces(scene,opts.rival?TEST_TEAM.id:scene.team.id);
    assert.equal(meetings.length,opts.rival&&run.state==="s4"?2:0);
    await page.evaluate(clubD,{scene,keys:ABILITY_KEYS,labels:ABILITY_SHORT,colors,meetings,paper:opts.paper,
      roleLine:opts.roleLine??true,mode:opts.mode??"pin",css:clubCss});
  }
  await page.evaluate(()=>document.fonts.ready);
}

async function settle(page){
  await page.evaluate(async()=>{
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  });
}

async function snap(run,variant){
  const {page,width,photo}=run;
  await settle(page);
  const values=await page.evaluate(variant=>{
    const holder=document.querySelector(variant==="D"?"#nvd":variant==="A"?"#nv":"main");
    const rows=[...holder.querySelectorAll("tbody tr")];
    const head=holder.querySelector("table thead th");
    const bound=head.getBoundingClientRect().bottom;
    const floor=innerHeight-(innerWidth<640?56:0);
    const rects=rows.map(row=>row.getBoundingClientRect());
    const full=rects.filter(r=>r.top>=Math.max(0,bound)-.25 && r.bottom<=floor+.25);
    const overflow=variant==="D" ? [...holder.querySelectorAll(".controls,.roster,.banner,.year,.hero,.rowname,td,th,h1,.by,.versus")].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className || el.nodeName):[];
    return {n:full.length,y:Math.round(scrollY),top:Math.round(rects[0]?.top??0),overflow,
      w:document.documentElement.scrollWidth,count:rows.length,pin:!!holder.querySelector(".condensed"),
      abilities:holder.querySelectorAll("thead .ab").length,
      shown:full.length?rows.filter((row,i)=>full.includes(rects[i])).map(row=>row.dataset.row):[]};
  },variant);
  assert(values.w<=width);
  assert.deepEqual(values.overflow,[]);
  if(variant==="D") assert.equal(values.abilities,width===390?2:ABILITY_KEYS.length);
  return {...values,png:await photo()};
}

async function moveTo(run,y){
  await run.page.evaluate(y=>window.scrollTo({top:y,behavior:"instant"}),y);
  await settle(run.page);
}

async function throughRoster(run,variant){
  const {page,scene,width,state}=run;
  const track={...run.track};
  const loc=selector=>page.locator((variant==="A"?"#nv ":"#nvd ")+selector);
  const tap=selector=>pressTarget(page,loc(selector),track,width);
  const start=await snap(run,variant);
  const distance=width===390?355:286;
  await moveTo(run,distance);
  const rolled=await snap(run,variant);
  await moveTo(run,0);
  if(variant==="I")return {start,rolled,track};
  let floating,free,extension=0;
  if(variant==="D"){
    // Kun rulleillustrationen paa korte sider faar et tomt areal EFTER dokumentet.
    // Ingen ekstra rytter eller anden information tilfoejes, og det bruges ikke i testen.
    extension=await page.evaluate(y=>{
      const space=Math.max(0,y+innerHeight-document.documentElement.scrollHeight);
      if(space){
        const spacer=document.createElement("div");
        spacer.id="scroll-only";spacer.style.height=space+"px";document.body.append(spacer);
      }
      return space;
    },distance);
    await moveTo(run,distance);
    floating=await snap(run,variant);
    assert(floating.pin);
    await page.evaluate(()=>{
      document.querySelector("#nvd").classList.replace("pin","free");
      document.querySelector("#nvd .banner").classList.remove("condensed");
    });
    free=await snap(run,variant);
    assert(!free.pin && free.y===floating.y);
    assert(await page.locator(".banner").evaluate(b=>b.getBoundingClientRect().bottom<=0));
    await moveTo(run,0);
    await page.evaluate(()=>{
      document.querySelector("#nvd").classList.replace("free","pin");
      document.querySelector("#scroll-only")?.remove();
    });
    await settle(page);
  }
  const pos=async()=>loc(".sale").boundingBox();
  const box=await pos();
  if(state==="s4")await tap('[data-unit="U23"]');
  const after=await pos();
  const drift=Math.hypot((after.x+after.width/2)-(box.x+box.width/2),after.y-box.y);
  if(variant==="D")assert.deepEqual(after,box,"Salgsfilteret flyttede sig ved trupvalg");
  const unit=state==="s4"?"U23":"Junior";
  assert.equal(await loc('[data-unit="'+unit+'"]').getAttribute("aria-pressed"),"true");
  await tap(".sale");
  assert.equal(await loc(".sale").getAttribute("aria-pressed"),"true");
  const ready=await snap(run,variant);
  const ids=async()=>loc("tbody tr").evaluateAll(rows=>rows.map(r=>r.dataset.row));
  const known=scene.riders.filter(r=>r.squad===unit);
  assert.deepEqual(await ids(),known.filter(r=>r.listed).map(r=>r.id));
  const find={...track};
  const result={start,rolled,ready,floating,free,extension,track,find,drift};
  if(state==="day1"){
    assert.equal(ready.count,0);
    assert(await loc(variant==="A"?".none":".empty").isVisible());
    return result;
  }
  assert.deepEqual(await ids(),["nv-holm"]);
  assert.deepEqual(ready.shown,["nv-holm"]);
  assert.equal(ready.y,0);
  if(variant==="A") {
    await tap(".sale");
    assert.equal(await loc("td.value").count(),0);
    result.compared=await snap(run,variant);
    return result;
  }
  // Behold salgsfilteret og vis alle trupper. Ingen data aendres for at
  // fremtvinge to forskellige U23-annoncer, naar der reelt kun er en.
  assert.deepEqual(await pos(),box);
  await tap('[data-unit="All"]');
  const compare=await snap(run,variant);
  assert.deepEqual(await ids(),scene.riders.filter(r=>r.listed).map(r=>r.id));
  assert.equal(await loc(".sale").getAttribute("aria-pressed"),"true");
  assert(new URL(page.url()).pathname==="/teams/"+scene.team.id);
  result.compared=compare;
  result.task={...track};
  const pair=["nv-holm","nv-vidal"].map(id=>scene.riders.find(r=>r.id===id));
  async function checkPair(view,k){
    for(const rider of pair){
      assert(view.shown.includes(rider.id));
      const row=loc('[data-row="'+rider.id+'"]');
      assert.equal(await row.locator(".value").innerText(),rider.market_value.toLocaleString("en-US"));
      for(const field of k)assert.equal(await row.locator('[data-stat="'+field+'"]').innerText(),String(rider.rider_derived_abilities[field]));
    }
  }
  await checkPair(compare,["climbing","sprint"]);
  if(width===390){
    await tap('[data-pick="0"]');
    assert.equal(await loc(".picker button").count(),ABILITY_KEYS.length);
    result.select=await snap(run,variant);
    await tap('[data-key="positioning"]');
    await tap('[data-pick="1"]');
    await tap('[data-key="time_trial"]');
    result.changed=await snap(run,variant);
    await checkPair(result.changed,["positioning","time_trial"]);
  }
  return result;
}

async function scenario(browser,state,width,theme){
  const run=await openTeam(browser,state,width,theme);
  const {page}=run;
  try{
    const before=await throughRoster(run,"I");
    assert.equal(before.start.n,run.original.n);
    assert.equal(before.start.top,run.original.top);
    await newDesk(run,{a:true});
    const a=await throughRoster(run,"A");
    await newDesk(run);
    const d=await throughRoster(run,"D");
    assert.equal(await page.locator(".versus").count(),0);
    if(width===390 && state==="s4"){
      await page.locator("#nvd .sale").tap();
      await page.locator('#nvd [data-unit="U23"]').tap();
      await page.evaluate(()=>document.querySelectorAll(".second").forEach(s=>s.hidden=true));
      d.roleOff=await snap(run,"D");
      await page.evaluate(()=>document.querySelectorAll(".second").forEach(s=>s.hidden=false));
      d.roleOn=await snap(run,"D");
    }
    const manager=page.locator("#nvd .mgr");
    assert.equal(await manager.evaluate(el=>el.pathname),"/managers/"+run.scene.team.id);
    await pressTarget(page,manager,{hits:0,misses:0},width);
    await page.waitForURL(u=>u.pathname==="/managers/"+run.scene.team.id);
    await page.getByRole("heading",{name:run.scene.team.name,exact:true}).waitFor();
    return {state,width,theme,before,a,d};
  }finally{await run.context.close();}
}

async function special(browser,state,width,theme){
  const run=await openTeam(browser,state,width,theme);
  try{
    await newDesk(run,{paper:true,rival:true});
    const count=await run.page.locator("#nvd .versus").count();
    assert.equal(count,state==="s4"?1:0);
    const view=await snap(run,"D");
    if(state==="s4"){
      assert.equal(await run.page.locator(".versus a").getAttribute("href"),"/races/"+sharedRaces(run.scene,TEST_TEAM.id)[0].id);
      await moveTo(run,width===390?365:294);
      assert((await snap(run,"D")).pin);
    }
    return view;
  }finally{await run.context.close();}
}

// Tavlerne har hver sit mål. Kun oversigten nedskalerer spilbillederne.
const evidenceStyle = `
  body{padding:28px 30px;background:#eeede8;font:16px/1.45 'Segoe UI',sans-serif;color:#142036}
  main{--lead:#782337;--rule:#c9c9c0}main.xl{font-size:23px}
  .series{font-weight:700;color:var(--lead);font-size:.83em;letter-spacing:.13em;text-transform:uppercase;margin-bottom:8px}
  header{border-top:5px solid var(--lead);align-items:end;gap:22px;padding:18px 0 24px}h1{font-size:2.16em;font-weight:650}
  h2{font-size:1.39em;line-height:1.25}h3{font-size:1.1em}
  .caption{max-width:48ch;text-align:right;font-size:.95em}
  .pack{display:grid;grid-template-columns:repeat(var(--cols),minmax(0,1fr));gap:18px;align-items:stretch}
  .panel{border:1px solid #cccac1;background:#fffefa;min-width:0}
  .panel img{display:block;width:100%;height:auto}
  .head{padding:11px 12px;display:flex;align-items:center;justify-content:space-between;font-size:1.02em;font-weight:650;gap:8px}
  .head span{font-size:.85em;color:var(--lead);text-align:right}
  .panel p{font-size:.95em;padding:8px 13px 15px;margin:0}
  .cap{display:flex;align-items:baseline;gap:16px;margin:22px 0 12px;padding-top:13px;border-top:1px solid #bdbdb7}
  .cap span{margin-left:auto;color:#4a5260}
  .facts{display:grid;grid-template-columns:repeat(var(--cols),1fr);gap:20px;margin-top:18px}
  .facts div{border-top:2px solid #aeb1b1;padding:13px 0}
  .facts div:first-child{border-color:var(--lead)}
  .facts b,.warn{color:var(--lead)}.desc{padding:16px}
  .warn{border-top:1px solid var(--rule);padding:12px 0 0;margin-top:14px;max-width:none}
  .result{border-collapse:collapse;font-size:1.04em;width:100%;background:#fffefa;margin-top:12px}
  .result th,.result td{text-align:right;font-variant-numeric:tabular-nums;padding:.65em .8em;border-bottom:1px solid var(--rule)}
  .result th:first-child,.result td:first-child{text-align:left}.result th{background:#1b263b;color:#fffefa}
  .result tr:last-child{font-weight:650}
  .empty-note{height:100%;background:#faf9f5;display:flex;justify-content:center;flex-direction:column;padding:6%;gap:16px}
  .empty-note p{padding:0;max-width:55ch}
  .empty-note h2{color:var(--lead)}
  .choice{font-weight:650;padding:8px;background:#fffefa}
`;
const makePanel=(picture,title,right,desc="")=>`<section class="panel"><div class="head">${title}<span>${right}</span></div>${img(picture.png,1440)}${desc?"<p>"+desc+"</p>":""}</section>`;
const countLabel=v=>v.n+(v.n===1?" hel række":" hele rækker");
const group=(...panels)=>`<div class="pack" style="--cols:${panels.length}">${panels.join("")}</div>`;
const sub=(title,note="")=>`<div class="cap"><h2>${title}</h2><span>${note}</span></div>`;
const facts=(...parts)=>`<div class="facts" style="--cols:${parts.length}">${parts.map(([t,p])=>"<div><b>"+t+"</b><p>"+p+"</p></div>").join("")}</div>`;
const themeTitle=t=>t==="light"?"Lyst":"Mørkt";
async function plate(browser,id,cols,w,title,caption,content){
  const width=60+cols*(w+2)+(cols-1)*18;
  const html=`<main class="${w>=1000?"xl":""}"><header><div><div class="series">Cycling Zone　/　Astra 03　/　Nordvik</div><h1>${title}</h1></div><div class="caption">${caption}</div></header>${content}</main>`;
  await board(browser,id,width,html,evidenceStyle);
}

async function compareThree(browser,s){
  const {before:i,a,d,state,width,theme}=s;
  const mature=state==="s4";
  const which=mature?"U23 og salg":"Junior og salg";
  const arrival=(v,name)=>makePanel(v.start,name,countLabel(v.start),`Første række ved ${v.start.top} px.`);
  const scroll=(v,name)=>makePanel(v.rolled,name,`${v.rolled.y} px · ${countLabel(v.rolled)}`);
  const chosen=(v,name)=>makePanel(v.ready,name,`${v.find.hits} tryk · ${countLabel(v.ready)}`);
  const note=`<section class="panel"><div class="empty-note"><div class="series">I dag　/　opgaven stopper</div><h2>Intet salgsfilter på holdprofilen</h2><p>Det virkelige holdlink åbner truppen. Der kan hverken vælges aldersgruppe eller filtreres på aktive annoncer. Statusmærker fortæller noget andet.</p><p>${mature?"Efter filtrering viser A og D samme annonce. A mangler værdien. Vælg Alle i D for at beholde salg og se ryttere fra flere trupper.":"Ingen juniorer er til salg. Et tomt resultat er korrekt. Der er ingen U23-opgave på dag ét."}</p></div></section>`;
  const body=sub("01 · Ankomst","Hele rækker mellem tabelhoved og nederste skærmkant")+
    group(arrival(i,"I dag"),arrival(a,"A · Forfinet"),arrival(d,"D · Klub og trup"))+
    sub("02 · Efter rul",`Ønsket rul ${width===390?355:286} px. Faktisk afstand vises pr. søjle.`)+
    group(scroll(i,"I dag"),scroll(a,"A"),scroll(d,"D · Krympende"))+
    sub("03 · "+which,"Fra ankomst. Holdlinket tæller som første tryk.")+
    group(note,chosen(a,"A"),chosen(d,"D"))+
    facts(["I dag","Kørende profil med fiktive data. A og D er ændringer i billedscriptets browser. Rød ramme viser det ændrede område."],
      ["A",mature?"Starter på seniorerne. Salg findes direkte. En numerisk sammenligning mangler værdi og på telefon også evner.":"Juniorerne står først. En stor del af oplysningerne i den nuværende tabel går tabt."],
      ["D",mature?"Starter med alle trupper. Aldersmærket U23 og truppen U23 har forskellig betydning. Den delte oprykning er valgt i eksemplet.":"Starter med juniorerne og stiftelsessæsonen. Ingen opdigtet løbsdato, hædersplads eller rival."])+
    `<p class="warn">kræver data: trup, aktiv annonce og klubtrøje${mature?", deling af hædersplads og tidligere ryttere":""}. En streg betyder manglende evnedata i previewen. Kun skærmens lodrette plads tælles her. Se opgavetavlen for læsbare felter.</p>`;
  await plate(browser,`${state}-${width}-${theme}`,3,width,`${ageLabel(state)} · ${width} px`,themeTitle(theme)+" tema · fiktive data<br>Før og efter i samme størrelse",body);
}

async function scrollThree(browser,sets,width){
  let body="";
  for(const s of sets.filter(s=>s.width===width)){
    const {d}=s;
    const desc=d.extension?`Kort side · ${d.extension} px tom plads tilføjet under siden kun i denne rulleprøve`:"Naturlig sidelængde";
    body+=sub(ageLabel(s.state)+" · "+themeTitle(s.theme),desc)+
      group(makePanel(d.floating,"D · 48 px bliver",countLabel(d.floating)),makePanel(d.free,"D · Helt væk",countLabel(d.free)));
  }
  await plate(browser,"rul-"+width,2,width,"Hvad skal blive? · "+width+" px","Samme rul i begge billeder<br>Begge bevarer truppevalg og kolonneoverskrifter",
    body+facts(["Krympende","Den lille trøje og navnet viser, hvilket hold man læser. Båndet optager 48 px, også når man kun ønsker at sammenligne."],["Helt væk","Truppen får pladsen. Ved mange klubbesøg kan man miste overblikket over, hvilken klub man ser."])+
    `<p class="warn">Hver række er en særskilt rulleprøve. På korte sider bruges kun her ekstra tom plads under sidste element. De uændrede rulleafstande står på sammenligningstavlerne.</p>`);
}

async function taskThree(browser,sets,width){
  let body="";
  for(const s of sets.filter(s=>s.state==="s4"&&s.width===width)){
    const {d}=s;
    body+=sub(themeTitle(s.theme)+" tema","Salg er stadig valgt i billedet til højre")+
      group(makePanel(d.ready,"U23 · Til salg",`${d.find.hits} tryk`),makePanel(d.compared,"Alle · Til salg",`${d.task.hits} tryk i alt`));
    if(width===390)body+=sub("Skift begge evner","Supplerende prøve")+
      group(makePanel(d.select,"Vælg evne","Alle evner"),makePanel(d.changed,"POS og TT",`${d.track.hits-d.task.hits} ekstra tryk`));
  }
  await plate(browser,"opgave-"+width,2,width,"Fra opslag til sammenligning","Efter fire sæsoner · "+width+" px<br>Tryk fra holdlinket på en rytterprofil",
    body+facts(["Første opgave","Holdlink → U23 → For sale. Felix Holm er den eneste i den valgte trup med en aktiv annonce. U23-filteret bruger trup, ikke alder."],
      ["Anden opgave","Vælg All. Salg forbliver valgt. Sammenlign Felix Holm og Iker Vidal på værdi, CLM og SPR uden at åbne deres profiler. Begge skal være synlige med alle tre tal."])+
    `<p class="warn">Der er ikke to U23-annoncer i disse data. Anden opgave sammenligner derfor annoncer på tværs af trupper. ${width===390?"Vælgeren er desuden afprøvet med POS og TT.":"Alle evner står i tabellen. En streg markerer en ukendt værdi."}</p>`);
}

async function edgeThree(browser,sets,width){
  let body="";
  for(const t of ["light","dark"]){
    const find=age=>sets.find(s=>s.width===width&&s.theme===t&&s.state===age).edge;
    body+=sub(themeTitle(t)+" tema")+group(makePanel(find("day1"),"Dag ét","Ingen fælles løb"),makePanel(find("s4"),"Efter fire sæsoner","Fælles løb dokumenteret"));
  }
  await plate(browser,"besoeg-"+width,2,width,"Gult, hvidt og langt navn","Samme fiktive klub med et prøvenavn og en lys trøje<br>Besøg af et andet hold · "+width+" px",body+
    facts(["Læsbarhed","Den gule trøje har et hvidt brystbånd. Mørk tekst på en lys udgave af klubfarven skal kunne læses i begge temaer. Guld i fanerne tilhører spillet."],
      ["Prøvens grundlag","Omloop Preview og Giro di Preview har begge holds id i de afsluttede løbs resultater. Hvert løb tælles én gang. Der vises hverken placering eller personlige bidrag."])+
    `<p class="warn">kræver data: dokumenterede fælles resultater og besøgendes hold. Striben vises kun ved gentagne møder. Uden fælles historik er pladsen fri.</p>`);
}

async function roleThree(browser,sets){
  let body="";
  for(const s of sets.filter(s=>s.state==="s4"&&s.width===390)){
    body+=sub(themeTitle(s.theme)+" tema","Samme U23-trup og evner")+
      group(makePanel(s.d.roleOff,"Før · D","Uden rolle"),makePanel(s.d.roleOn,"Efter · D","Med rolle"));
  }
  await plate(browser,"p24-rolle",2,390,"Skal rollen stå ved navnet?","P24 · Kun den besøgte holdprofil<br>390 px · isoleret valg i D",
    body+facts(["Før · Mobilstandarden","Ryttertype skal have sin egen kolonne. Til venstre er rollen udeladt af anden linje. Dagens kørende profil viser allerede rollen der. Se originalen på sammenligningstavlen."],
      ["Efter · Mit forslag","Tillad rollen efter land og alder på den besøgte holdprofil. Bevar navn, værdi og to valgte evner. Lad navnet bryde ved ord og prioriter læsbarhed frem for en fast rækkehøjde."])+
    `<p class="warn">Ingen ekstra tryk. Navnet beholder sit fokuspunkt. Rollen skal læses én gang med rækken og må ikke være en selvstændig knap. Afprøv lange navne, tekstforstørrelse og skærmlæser før en eventuel regelændring. Ingen regel er ændret.</p>`);
}

async function overviewThree(browser,sets){
  const s4=sets.filter(s=>s.state==="s4");
  const desk=s4.find(s=>s.width===1440&&s.theme==="light");
  const phone=s4.find(s=>s.width===390&&s.theme==="light");
  const panels=[desk.before,desk.a,desk.d];
  const names=["I dag","A · Forfinet","D · Klub og trup"];
  let body=group(...panels.map((v,i)=>makePanel(v.start,names[i],countLabel(v.start))));
  body+=sub("Kan man både finde og sammenligne?","Efter fire sæsoner · lodret hele rækker, begge temaer");
  body+=`<table class="result"><thead><tr><th>Visning</th><th>Første række</th><th>Hele rækker</th><th>U23 til salg</th><th>Sammenlign i alt</th><th>Tekniske fejltryk</th></tr></thead><tbody>`;
  for(const s of s4){
    [s.before,s.a,s.d].forEach((v,i)=>{
      const stops=["Efter holdlink","Værdi mangler",v.task?.hits+" tryk"][i];
      const track=v.task??v.find??v.track;
      body+=`<tr><td>${names[i]} · ${s.width} · ${themeTitle(s.theme)}</td><td>${v.start.top} px</td><td>${v.start.n}</td><td>${v.find?v.find.hits+" tryk":"Intet filter"}</td><td>${stops}</td><td>${track.misses} af ${track.hits}</td></tr>`;
    });
  }
  body+="</tbody></table>";
  body+=facts(["I dag","En rigtig side med fiktive data. Tabellen kan rulles vandret på computer. Efter fire sæsoner ses kun en del af DUR i første udsnit. Mobil viser værdi og to evner."],
    ["A","Salg kan findes i truppen. Selv med flere synlige rækker er værdien væk. Alle trupper kan ikke vælges samtidig. De øvrige kolonnevalg var kun tegnet."],
    ["D","Alle trupper er samlet fra start. Salg overlever trupskift. Rækken genvinder værdi, statusmærker og evner. U23 som alder betyder ikke nødvendigvis en plads i U23-truppen."]);
  body+=sub("Mit valg · D med hele tabellen under klubben","Mobil ved 390 px · efter fire sæsoner");
  body+=group(makePanel(phone.d.start,"Ankomst",countLabel(phone.d.start)),makePanel(phone.d.floating,"Båndet krymper",countLabel(phone.d.floating)),makePanel(phone.d.free,"Båndet forsvinder",countLabel(phone.d.free)),makePanel(phone.d.ready,"Salg i U23",countLabel(phone.d.ready)),makePanel(phone.d.compared,"Salg i alle trupper",countLabel(phone.d.compared)));
  body+=facts(["Båndet","Jeg foretrækker at lade det rulle væk på telefonen. Der bliver mere plads til sammenligning. På computer foretrækker jeg det lille bånd, når klubbens navn ellers ville gå tabt."],
    ["Rollen","Mit forslag er anden linje, så rollen kan læses sammen med de tre tal. Trup, status og salg er forskellige oplysninger. Se den separate P24-prøve, før der vælges."],
    ["Afgrænsning","Det målte holdlink kommer fra en rigtig rytterprofil i preview. Efter klik på holdets adresse genindlæses samme hold med prøvens data. Managerlinket er prøvet separat."]);
  body+=`<p class="warn">Metode · Playwright trykker på midten af hver knap og kontrollerer målet og svaret. Fejltryk er tekniske træffejl i de udførte trin. Afbrudte forløb er ikke succeser. Der er ingen menneskelig test af hastighed eller fejlrate. Vandrette klip påvirker ikke den lodrette optælling. Pile, faner og kolonnevalg uden for opgaverne er visuelle eksempler. Røde rammer markerer ændrede områder.</p>`;
  await plate(browser,"00-overblik",3,740,"Klubben og arbejdsbordet","Runde 3 · fiktive data · uændret førbillede<br>Fuld størrelse i de enkelte PNG-filer",body);
}

async function roundThree(browser){
  const sets=[];
  for(const state of ["s4","day1"]) for(const width of [390,1440]) for(const theme of ["light","dark"]){
    const s=await scenario(browser,state,width,theme);
    const {before:i,a,d}=s;
    s.edge=await special(browser,state,width,theme);
    console.log(state,width,theme,"whole rows",i.start.n,a.start.n,d.start.n,"scroll",d.rolled.y,d.floating.n,d.free.n,"attempts",d.find,d.task,"sale drift",d.drift);
    await compareThree(browser,s);
    sets.push(s);
  }
  for(const width of [390,1440]){
    await scrollThree(browser,sets,width);
    await taskThree(browser,sets,width);
    await edgeThree(browser,sets,width);
  }
  await roleThree(browser,sets);
  await overviewThree(browser,sets);
}


// Referencer:
// Smagsrunder: private-handoffs/2026-12-20-klub-og-spiloplevelse/{astra-runde-2,astra-runde-3,claude-22-december}
// Låste beslutninger: 22/12, 5-klubfarve.png D og 6-telefon.png B, punkt 6 og 9. Kun billeder.
// Wireframe: private-handoffs/table-standard-2026-12-08/wireframe.html + nordvik-troejer.html
// TASTE: docs/design/{TASTE,MOBILE_TASTE,PAGE_TEMPLATES,TABLE_STANDARD,CYCLINGZONE_VISUALS}.md
// EJER-kommentarer: https://github.com/NicolaiDolmer/CyclingZone/issues/5087#issuecomment-7895572786
// Byg frontend med VITE_PREVIEW_MOCK=1 og vite build. Angiv CZ_PREVIEW_URL (lokal vite preview)
// og CZ_CLUB_PRIVATE (mappen med nordvik-troejer.html). Kør med --round4.
import { readFileSync } from "node:fs";
import { riderBestRole } from "../../frontend/src/lib/riderRating.js";
import { statPlateStyle } from "../../frontend/src/lib/statColor.js";

// Læs kun den færdige trøje fra den private reference i en isoleret offline-ramme.
async function shirtSource(browser) {
  const page = await browser.newPage({ offline: true, serviceWorkers: "block" });
  try {
    const source = readFileSync(resolve(out, "../nordvik-troejer.html"), "utf8");
    const markup = await page.evaluate(html =>
      new DOMParser().parseFromString(html, "text/html").querySelector("iframe").dataset.srcdoc, source);
    await page.setContent('<iframe sandbox="allow-scripts"></iframe>');
    await page.locator("iframe").evaluate((frame, html) => { frame.srcdoc = html.replace("__CODEX_VISUALIZATION_WIDGET_STATE__","{}"); }, markup);
    return await page.frameLocator("iframe").locator("#nk-shirt-a svg").evaluate(el => el.outerHTML);
  } finally { await page.close(); }
}

function jersey(source, kind) {
  const fabric = kind === "snow" ? ["#f3f5f8","#d2e7ee","#9db9ca","#537188","#b9deea","#17334a"]
    : ["#152637","#243e53","#0e1828","#91acb8","#31566b","#f4f8fa"];
  const colors = new Map([
    ["922324","932629"],["ad3432","ad3030"],["701822","651826","661e22","601822","49101d","3c1822"],["65131b","701624","4a1219","dd8a77","802127"],
    ["cfa83e","eac764","deb243","d3b04d","d4b14e","f0c750"],["691d20","fff3cd","f3d16b","f8eaca"]
  ].flatMap((group,i) => group.map(key => ["#"+key,fabric[i]])));
  const svg = kind ? source.replace(/#[a-f0-9]{6}/gi, hex => colors.get(hex) ?? hex)
    .replace(">NVK<",kind === "snow" ? ">ISV<" : ">KST<") : source;
  return "data:image/svg+xml;base64,"+Buffer.from(svg).toString("base64");
}

function r4Players(scene,theme,extended) {
  // statColor læser temaet synkront. Ingen ændring af selve spillets farvefunktioner.
  const list = [...scene.riders];
  if (extended) {
    for (const [i,r] of scene.riders.slice(0,14).entries()) {
      list.push({...r, id:"extra-"+i, firstname:scene.riders[i+2].firstname, listed:false});
    }
  }
  const role = key => key === "tt" ? (fifth ? "Time-trialist" : "Time trialist") : key.charAt(0).toUpperCase()+key.slice(1);
  const old = globalThis.document;
  try {
    globalThis.document = {documentElement:{getAttribute:()=>theme}};
    return list.map(r => {
      // Ældre ungdomseksempler mangler to felter. Genbrug de syntetiske basisværdier.
      const ab = r.rider_derived_abilities;
      const skills = {teamwork:ab.tactics,leadership:ab.aggression,...ab};
      const best = riderBestRole({...r,...skills});
      const status = r.listed ? "For sale" : r.squad === "Junior" ? "Academy" : r.squad === "U23" ? "U23" : "";
      const cells = {name:r.firstname+" "+r.lastname,rating:best.rating,best:role(best.role),
        natural:role(r.primary_type),age:r.age,value:r.market_value,status,...skills};
      const styles = Object.fromEntries(["rating",...ABILITY_KEYS].map(k=>{
        const {backgroundColor,color,border} = k === "rating" ? statPlateStyle(cells[k]) : statStyle(cells[k]);
        return [k,"background:"+backgroundColor+";color:"+color+";border:"+(border||"none")];
      }));
      return {id:r.id,first:r.firstname,last:r.lastname,flag:r.nationality_code,squad:r.squad,cells,styles};
    });
  } finally {
    if (old === undefined) delete globalThis.document;
    else globalThis.document = old;
  }
}

const fourthCss = `
#r4{color:var(--text-1);font:14px/1.3 "DM Sans",sans-serif;font-variant-numeric:tabular-nums;
 max-width:1600px;margin:auto;padding:0 16px 70px;--rule:1px solid var(--border);--key:rgb(var(--accent))}
#r4 :is(.above,.tabs,.tools,.id,.story,.stats,.group,.who,.story>div,button){display:flex;align-items:center}
#r4 .above{height:52px;justify-content:space-between;color:var(--text-2);font-size:13px}
#r4 .above span{display:flex;align-items:center;gap:6px}
#r4 svg{width:16px;height:16px;flex:none}
#r4 .hero{border:var(--rule);border-top:2px solid var(--key);border-radius:5px;background:var(--bg-card);
 padding:16px 26px;display:grid;grid-template-columns:208px 1fr;gap:34px;align-items:center}
#r4 .jersey{width:208px;display:block}
#r4 .identity{min-width:0}
#r4 h1{font:400 56px/.99 "Bebas Neue";overflow-wrap:anywhere;margin:0}
#r4 .long h1{line-height:61px;text-wrap:balance}
#r4 .meta{font-size:14px;color:var(--text-2);margin-top:5px}
#r4 .story{margin:14px 0;gap:24px}
#r4 .story>div{flex-direction:column;align-items:start;gap:2px}
#r4 .story>div+div,#r4 .stats>div+div{border-left:var(--rule);padding-left:24px}
#r4 .story small,#r4 .stats small{font-size:13px;color:var(--text-2);display:block}
#r4 .story b{font:400 29px/1 "Bebas Neue"}
#r4 .stats{border-top:var(--rule);padding-top:12px;gap:24px}
#r4 .stats strong{font:650 20px/1.3 "Inter Tight";display:block}
#r4 .stats .noRace{font:500 15px/26px "DM Sans"}
#r4 .tabs{gap:26px;height:52px;color:var(--text-2)}
#r4 .tabs span{line-height:38px}
#r4 .tabs span:first-child{border-bottom:2px solid var(--key);font-weight:700;color:var(--text-1)}
#r4 .tools{background:var(--bg-card);height:50px;padding:0 14px;gap:14px;border:var(--rule);border-radius:5px 5px 0 0}
#r4 button,#r4 select{color:inherit;cursor:pointer;justify-content:center;gap:5px;font:inherit}
#r4 .tools button,#r4 select,#r4 dialog button{font-size:13px;font-weight:550;min-height:32px;border:1px solid var(--border-strong);padding:0 12px;border-radius:5px}
#r4 .group button+button{border-left:0;border-top-left-radius:0;border-bottom-left-radius:0}
#r4 .group button:not(:last-child){border-top-right-radius:0;border-bottom-right-radius:0}
#r4 [aria-pressed=true]{background:var(--bg-subtle);font-weight:700!important}
#r4 .columns{margin-left:auto}
#r4 .sale[aria-pressed=true]{color:rgb(var(--success-t));background:var(--success-bg)}
#r4 .tools .views,#r4 .mobilePick{display:none}
#r4 table{border-spacing:0;border-collapse:separate;table-layout:fixed;width:100%;background:var(--bg-card);
 border-inline:var(--rule);padding-right:6px}
#r4 th,#r4 td{height:33px;text-align:left;padding:0 7px;border-bottom:var(--rule);font-size:13px}
#r4 th{position:sticky;top:0;z-index:3;height:38px;background:var(--bg-card);font-size:12px;font-weight:500;color:var(--text-2)}
#r4 th button{width:100%;height:100%;justify-content:start;white-space:nowrap;position:relative}
#r4 th svg{width:13px;height:13px}
#r4 td:is(.rating,.value,.age,.skill){font:600 14px/1 "Inter Tight"}
#r4 :is(.age,.value,.status),#r4 :is(.age,.value,.status) button{text-align:right;justify-content:end}
#r4 .status{padding-right:14px}
#r4 .who{gap:8px;line-height:16px}
#r4 .who b{font-weight:600}
#r4 .fi{width:20px;height:15px;flex:none;outline:1px solid var(--border)}
#r4 .skill,#r4 .rating{padding:0;text-align:center}
#r4 :is(.skill,.rating) button{justify-content:center}
#r4 .skill button{font:500 11px/1 "Inter Tight"}
#r4 .skill svg,#r4 .rating svg{position:absolute;bottom:0;height:12px}
#r4 .tile{display:inline-grid;place-items:center;width:24px;height:23px;border-radius:5px;font-size:13px}
#r4 .rating .tile{width:31px;height:24px;font-size:14px;font-weight:700}
#r4 .badge{display:inline-block;padding:3px 7px;font:600 12px/16px "DM Sans";background:var(--success-bg);color:rgb(var(--success-t));border-radius:4px}
#r4 .badge.Academy{color:rgb(var(--warning-t));background:var(--warning-bg)}
#r4 .badge.U23{color:rgb(var(--info));background:var(--info-bg)}
#r4 dialog{margin:auto;padding:20px;background:var(--bg-card);color:var(--text-1);width:min(420px,94vw);max-height:80vh;border:var(--rule);border-radius:5px}
#r4 dialog::backdrop{background:#12162577}
#r4 dialog label{display:flex;align-items:center;gap:10px;min-height:44px}
#r4 dialog div{display:flex;position:sticky;top:0;justify-content:space-between;background:var(--bg-card);padding:6px 0;align-items:center}
@media(max-width:640px){
 #r4{padding-inline:0;padding-bottom:116px}
 #r4 .above{height:44px;padding:0 16px}
 #r4 .hero{margin:0 16px;padding:10px 11px;grid-template-columns:90px minmax(0,1fr);gap:9px 11px}
 #r4 .jersey{width:90px}
 #r4 h1{font-size:35px}
 #r4 .long h1{font-size:35px;line-height:30.5px}
 #r4 .meta{font-size:11.5px;margin-top:3px}
 #r4 .story{gap:10px;margin:7px 0 0}
 #r4 .story>div{gap:0}
 #r4 .story>div+div,#r4 .stats>div+div{padding-left:8px}
 #r4 .story b{font-size:22px}
 #r4 .story small,#r4 .stats small{font:450 11px/14px "Inter Tight";white-space:nowrap}
 #r4 .stats{grid-column:1/-1;gap:0;justify-content:space-between;padding-top:6px}
 #r4 .stats strong{font-size:15px;line-height:19px}
 #r4 .stats .noRace{font:500 12px/19px "DM Sans"}
 #r4 .bold{grid-template-columns:135px minmax(0,1fr);padding-block:13px;gap:14px}
 #r4 .bold .jersey{width:135px}
 #r4 .bold h1{font-size:44px;line-height:.96}
 #r4 .bold .meta{font-size:13px;line-height:18px;text-wrap:balance}
 #r4 .bold .story{grid-column:1/-1;margin:0;justify-content:space-evenly}
 #r4 .bold .story>div{flex-direction:row-reverse;align-items:center;gap:7px}
 #r4 .bold .story b{font-size:28px}
 #r4 .bold .story small{font-size:12px}
 #r4 .bold .story>div+div{padding-left:15px}
 #r4 .small{margin-top:6px;grid-template-columns:74px minmax(0,1fr) 44px;gap:8px 6px;padding:8px 8px 8px 10px}
 #r4 .small .jersey{width:74px}
 #r4 .small h1{font-size:33px}
 #r4 .small .meta{font:400 11px/15px "Inter Tight"}
 #r4 .small .above{height:88px;padding:0;flex-direction:column}
 #r4 .small .above span{width:44px;height:44px;justify-content:center}
 #r4 .small .above svg{width:18px;height:18px}
 #r4 .small .story{gap:6px}
 #r4 .small .story>div+div{padding-left:6px}
 #r4 .tabs{gap:0;justify-content:space-between;height:44px;padding:0 16px;font-size:12.5px}
 #r4 .tabs span{line-height:42px}
 #r4 .mobilePick{display:flex;align-items:center;position:relative;gap:3px}
 #r4 .mobilePick select{position:absolute;inset:0;opacity:0;width:100%;height:44px}
 #r4 .tools .views{display:flex}
 #r4 .tools .squads{display:none}
 #r4 .tools{border:0;border-radius:0;height:44px;gap:4px;padding:0 12px;justify-content:space-between}
 #r4 .tools button{font-size:12px;padding:0 7px;min-height:30px;position:relative}
 #r4 .tools button:after{content:"";position:absolute;inset:-8px 0}
 #r4 .columns{margin:0}
 #r4 .tools svg{width:14px;height:14px}
 #r4 table{border:0;padding:0}
 #r4 th,#r4 td{padding:0 4px;height:44px}
 #r4 th{height:42px;box-shadow:inset 0 1px var(--border)}
 #r4 th button:after{content:"";position:absolute;inset:0 0 -3px}
 #r4 th:first-child,#r4 td:first-child{padding-left:16px}
 #r4 .status{padding-right:16px}
 #r4 td{font-size:13.5px}
 #r4 td.skill button{font-size:12px}
 #r4 .skill button{font-size:12px}
 #r4 .rating svg,#r4 .skill svg{bottom:1px}
 #r4 .tools .sale{border-color:transparent;padding:0 3px}
 #r4 .tools .sale:before{content:"";width:13px;height:13px;border:1px solid var(--border-strong);border-radius:3px}
 #r4 .tools .sale[aria-pressed=true]:before{background:rgb(var(--success-t))}
}
`;

function drawFourth({scene,players,shirt,keys,short,css,bold,long,kind,small,five}) {
  const phone = innerWidth < 640;
  const frame = document.querySelector("main h1").closest("section").parentElement.parentElement;
  const root = document.createElement("article");
  root.id = "r4";
  frame.replaceWith(root);
  const icon = d => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+d+'"/></svg>';
  const down = icon("M6 9l6 6 6-6");
  const history = scene.history;
  const item = (title,rank) => '<div><small>'+title+'</small><b>'+rank+'</b></div>';
  const record = (name,s) => item(name+" · S"+String(s.season.number).padStart(2,"0")+" · Div "+s.division,
    s.rank_in_division+({1:"st",2:"nd",3:"rd"}[s.rank_in_division]||"th"));
  const story = '<div class="story">'+(history.length
    ? record("Best",scene.honour)+record("Last",history.at(-1))
    : item("Founded","Season 1")+item("First squad",players.length+" juniors"))+'</div>';
  const name = long ? "Nordvik International Cycling Club of the Northern Fjords" :
    kind === "snow" ? "Isvik Cycling" : kind === "night" ? "Kysten Cycling" : scene.team.name;
  const code = kind === "snow" ? "ISV" : kind === "night" ? "KST" : "NVK";
  const fmt = n => n.toLocaleString("en-US");
  const metric = (key,n,cls="") => '<div><small>'+key+'</small><strong class="'+cls+'">'+n+'</strong></div>';
  const stats = metric("Riders now",players.length)+
    ["Incoming","Outgoing"].map(k=>{
      const count = players.filter(p=>p.transfer===k).length;
      return count ? metric(k,count) : "";
    }).join("")+metric("Team value",fmt(players.reduce((sum,p)=>sum+p.cells.value,0))+" CZ$")+
    metric("Points · Stage wins · GC wins","No races yet · Season "+scene.season.number,"noRace");
  const squads = ["All","Senior","U23","Junior"];
  const button = (action,text) => '<button data-action="'+action+'">'+text+'</button>';
  root.innerHTML = `<style>${css}</style>
    <div class="above"><span>${icon("M15 5l-7 7 7 7")}Back</span><span>${icon("M3 5h18v14H3z M3 6l9 7 9-7")}Message</span></div>
    <section class="hero ${long?"long":""} ${bold?"bold":""}">
      <img class="jersey" src="${shirt}" alt="Team jersey">
      <div class="identity"><h1>${name}</h1><div class="meta">${code} · Division ${scene.team.division} · Manager ${scene.team.manager_name}</div>
      ${bold?"":story}</div>${bold?story:""}<div class="stats">${stats}</div>
    </section>
    <div class="tabs"><span class="mobilePick"><b>Squad</b>${down}<select aria-label="Squad">${squads.map(s=>"<option>"+s+"</option>").join("")}</select></span>
    ${phone?"":"<span style='border-bottom:2px solid var(--key);font-weight:700;color:var(--text-1)'>Squad ("+players.length+")</span>"}
    <span>Results</span><span>Palmarès</span><span>${phone?"Transfers":"Transfer history"}</span><span>${phone?"Club":"Staff & Facilities"}</span></div>
    <div class="tools">
      <div class="group squads">${squads.map(s=>button(s,s)).join("")}</div>
      <div class="group views">${button("overview","Overview")}${button("abilities","Abilities")}</div>
      <button class="sale" data-action="sale">For sale</button><button class="columns" data-action="columns"></button>
    </div><table><colgroup></colgroup><thead></thead><tbody></tbody></table>
    <dialog><div><strong>Columns</strong><button data-action="done">Done</button></div><section></section></dialog>`;
  if(small){
    const tools = root.querySelector(".above");
    root.querySelector(".hero").classList.add("small");
    root.querySelector(".hero").insertBefore(tools,root.querySelector(".stats"));
    for (const el of tools.children) {
      el.setAttribute("aria-label",el.textContent);
      el.lastChild.remove();
    }
  }
  if(!phone) root.querySelector(".identity").append(root.querySelector(".stats"));
  const titles = {name:"Rider",rating:"Rating",best:"Best role now",natural:"Natural role",age:"Age",value:"Value",status:"Status",...short};
  const all = ["rating","best","natural","age","value","status",...keys];
  let columns = phone ? ["rating","value","status"] : [...all];
  let squad = "All", sale = false, sort = "value", dir = -1;
  const dialog = root.querySelector("dialog");
  const size = phone ? {rating:52,value:87,status:88,best:92,natural:89,age:48} :
    {rating:62,best:121,natural:116,age:54,value:104,status:99};
  if(five) Object.assign(size,five.widths);
  const cell = k=>keys.includes(k)?"skill":k;
  function show(p,k) {
    const v=p.cells[k];
    if(k==="name") return `<span class="who"><span class="fi fi-${p.flag}" role="img"></span><span>${p.first} <b>${p.last}</b></span></span>`;
    if(five && k==="status"){
      const youth = p.squad!=="Senior";
      const tier = five.academy && youth ? "Academy" : p.squad;
      const badges = [...(v==="For sale"?[v]:[]),...(youth?[tier]:[])];
      if(five.tierFirst)badges.reverse();
      return '<span class="tags">'+badges.map(b=>'<span class="badge '+b+'">'+b+'</span>').join("")+'</span>';
    }
    if(k==="status") return v?'<span class="badge '+v+'">'+v+'</span>':"";
    if(p.styles[k]) return '<span class="tile" style="'+p.styles[k]+'">'+v+'</span>';
    return k==="value" ? fmt(v) : v;
  }
  function render() {
    const visible = ["name",...columns];
    const rows = players.filter(p=>(squad==="All"||squad===p.squad)&&(!sale||p.cells.status==="For sale"));
    rows.sort((a,b)=>{
      const x=a.cells[sort],y=b.cells[sort];
      return dir*(typeof x==="string"?x.localeCompare(y):x-y);
    });
    if(five && phone){
      const pick=root.querySelector("[data-action=pick]");
      if(pick){
        pick.innerHTML="<span>"+(squad==="All"?"All riders":squad)+(sale?"<small>Only for sale</small>":"")+"</span>"+down;
        for(const el of root.querySelectorAll(".choices button"))
          el.setAttribute("aria-pressed",el.dataset.action==="sale"?sale:el.dataset.action===squad);
      }
    } else if(!five) root.querySelector(".mobilePick b").textContent=squad==="All"?"Squad":squad;
    for(const el of root.querySelectorAll(".tools button:not(.columns)")){
      const a=el.dataset.action;
      el.setAttribute("aria-pressed",a==="sale"?sale:a==="overview"?!columns.every(k=>keys.includes(k)):
        a==="abilities"?columns.every(k=>keys.includes(k)):a===squad);
    }
    root.querySelector(".columns").innerHTML=icon("M3 4h18v16H3z M9 4v16 M15 4v16")+"Columns "+columns.length+(phone?"":"/"+all.length);
    root.querySelector("colgroup").innerHTML=visible.map(k=>k==="name"?"<col>":'<col style="width:'+(size[k]??(phone?62:28))+'px">').join("");
    root.querySelector("thead").innerHTML="<tr>"+visible.map(k=>{
      const active=sort===k;
      const arrow=active?icon(dir<0?"M12 4v16m-6-6 6 6 6-6":"M12 20V4m-6 6 6-6 6 6"):"";
      return '<th scope="col" class="'+cell(k)+'" '+(active?'aria-sort="'+(dir<0?"descending":"ascending")+'"':"")+'><button data-key="'+k+'">'+titles[k]+arrow+'</button></th>';
    }).join("")+"</tr>";
    root.querySelector("tbody").innerHTML=rows.map(p=>'<tr data-id="'+p.id+'">'+visible.map(k=>
      '<td class="'+cell(k)+'">'+show(p,k)+'</td>').join("")+'</tr>').join("")||
      '<tr><td colspan="'+visible.length+'">No riders match these filters.</td></tr>';
  }
  root.querySelector("select").onchange=e=>{squad=e.target.value;render();};
  root.onclick=e=>{
    const btn=e.target.closest("button");
    if(!btn)return;
    const {action,key}=btn.dataset;
    if(five && phone){
      const choices=root.querySelector(".choices");
      const pick=root.querySelector("[data-action=pick]");
      if(action==="pick")choices.hidden=!choices.hidden;
      else if(action!=="sale")choices.hidden=true;
      pick.setAttribute("aria-expanded",String(!choices.hidden));
    }
    if(key){dir=sort===key?-dir:key==="name"?1:-1;sort=key;}
    if(squads.includes(action)) squad=action;
    if(action==="sale") sale=!sale;
    if(action==="overview")columns=["rating","value","status"];
    if(action==="abilities")columns=keys.slice(0,3);
    if(action==="columns"){
      dialog.querySelector("section").innerHTML=all.map(k=>'<label><input type="checkbox" value="'+k+'" '+(columns.includes(k)?"checked":"")+'>'+titles[k]+'</label>').join("");
      dialog.showModal();
    }
    if(action==="done")dialog.close();
    render();
  };
  dialog.onchange=e=>{
    const k=e.target.value;
    if(e.target.checked){
      if(phone && columns.length===3){
        const prev=columns.pop();
        dialog.querySelector('input[value="'+prev+'"]').checked=false;
      }
      columns.push(k);
    }else columns=columns.filter(c=>c!==k);
    render();
  };
  render();
}

async function measureFour(page) {
  await settle(page);
  return page.evaluate(async()=>{
    const rect = el=>el.getBoundingClientRect();
    const hero=rect(document.querySelector("main h1").closest("section"));
    const rows=[...document.querySelectorAll("main tbody tr")].map(rect);
    const edge=document.querySelector("nav.fixed")?.getBoundingClientRect().top||innerHeight;
    const top=rows[0].y;
    const sub = document.querySelector("main table").parentElement;
    const floor = Math.min(edge,...[...document.querySelectorAll("main *")].filter(el=>el.contains(sub) && /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el=>rect(el).bottom));
    const head=rect([...document.querySelectorAll("main th")].find(el=>el.offsetWidth));
    const flags=[...document.querySelectorAll("main tbody .fi")].filter(el=>el.offsetWidth);
    const sources=new Set(flags.map(f=>getComputedStyle(f).backgroundImage));
    for (const url of sources) {
      if(!url.startsWith("url("))throw Error("Missing flag");
      const image=new Image();
      image.src=url.split('"')[1];
      await image.decode();
    }
    const issues=[];
    if(document.querySelector("#r4")){
      if (flags.length!==rows.length) issues.push("flags");
      for(const el of document.querySelectorAll("#r4 :is(h1,td,th,small,button,.meta,.above,.stats,.tabs,.tools,.who,table)")){
        if(el.scrollWidth>el.clientWidth+1&&el.clientWidth)issues.push(el.className+" "+el.textContent.slice(0,15)+" "+el.scrollWidth+"/"+el.clientWidth);
      }
      if(document.documentElement.scrollWidth>innerWidth)issues.push("width");
      if(rows.some(r=>r.height!==(innerWidth<640?44:33)))issues.push("height");
      await document.querySelector(".jersey").decode();
    }
    return {y:hero.y,h:hero.height,x:hero.x,w:hero.width,gap:top-hero.bottom,top,edge,floor,rowH:rows[0].height,head:head.y,
      n:rows.filter(r=>r.top>=Math.max(0,head.bottom-0.5)&&r.bottom<=floor).length,issues};
  });
}


async function exercise4(page,players,width,menu=false){
  const phone=width<640;
  const click=async target=>phone?target.tap():target.click();
  const act=key=>click(page.locator('#r4 [data-action="'+key+'"]:visible'));
  const check=async expected=>assert.deepEqual(
    await page.locator("#r4 tr[data-id]").evaluateAll(rows=>rows.map(r=>r.dataset.id).sort()),
    expected.map(p=>p.id).sort());
  const choose=async name=>{
    if(!phone)return act(name);
    if(!menu)return page.locator("#r4 select").selectOption(name);
    await act("pick");
    await act(name);
  };
  for (const name of ["Junior","Senior","U23","All"]){
    await choose(name);
    const group=players.filter(p=>name==="All"||p.squad===name);
    await check(group);
    if(menu && phone) await act("pick");
    await act("sale");
    await check(group.filter(p=>p.cells.status==="For sale"));
    await act("sale");
    if(menu && phone) await act("pick");
  }
  for(const key of ["rating","value"]){
    for(const dir of [-1,1]){
      await click(page.locator('#r4 [data-key="'+key+'"]'));
      const values=await page.locator("#r4 td."+key).allTextContents();
      const nums=values.map(n=>Number(n.replaceAll(",","")));
      assert.deepEqual(nums,[...nums].sort((a,b)=>dir*(a-b)));
    }
  }
  await act("columns");
  const input=page.locator('#r4 input[value="age"]');
  assert.equal(await page.locator("#r4 dialog input").count(),ABILITY_KEYS.length+6);
  await click(input);
  await act("done");
  assert.equal(await page.locator("#r4 th.age").count(),phone?1:0);
  if(phone){
    await act("abilities");
    assert.equal(await page.locator("#r4 th.skill").count(),3);
    await act("overview");
    assert.equal(await page.locator("#r4 th.status").count(),1);
  }
  await check(players);
  console.log("Kontroller OK",width);
}

const heading4 = (title,subtitle)=>`<div class="eyebrow">CYCLING ZONE　/　HOLDPROFIL　　${fifth?"05":"04"}</div>
<h1>${title}</h1><p>${subtitle}</p>`;
const pack4 = (...items)=>'<div class="pack4">'+items.join("")+'</div>';
const screen4 = (s,label,scale=1,boxes=false)=> {
  const {m,width,png}=s;
  const frame=(x,y,w,h)=>`<i style="left:${x*scale}px;top:${y*scale}px;width:${w*scale}px;height:${h*scale}px"></i>`;
  const tableX = width===1440 ? m.x : 0;
  const mark=boxes ? frame(m.x,m.y,m.w,m.h)+frame(tableX,m.y+m.h+3,width===1440?m.w:width,Math.min(m.edge,m.top+2*m.rowH)-m.y-m.h-3) : "";
  return `<section style="width:${width*scale}px"><h2>${label}</h2><div class="screen">${img(png,width*scale)}${mark}</div></section>`;
};
const line4 = s=>Math.round(s.m.h)+" px hoved  ·  "+s.m.n+" hele rækker";
async function plate4(browser,file,html) {
  const page=await browser.newPage({viewport:{width:1600,height:1000}});
  const font=readFileSync(resolve(import.meta.dirname,"../../frontend/dist/fonts/dm-sans-latin-wght-normal.woff2")).toString("base64");
  try {
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    @font-face{font-family:DM;src:url(data:font/woff2;base64,${font});font-weight:100 900}
    *{box-sizing:border-box}body{margin:0;color:#171c32;font:16px/1.35 DM,sans-serif}
    main{display:inline-block;background:#e8e6e0;padding:24px;width:max-content}
    .eyebrow{font-size:12px;letter-spacing:1.6px;font-weight:800;color:#49516a}
    h1{font-size:30px;letter-spacing:-.7px;margin:6px 0}p,h2{margin:0}
    p{color:#424b61;font-size:15px;max-width:880px}
    .pack4{display:flex;justify-content:space-between;gap:20px;margin-top:18px;align-items:start}
    h2{font-size:16px;margin-bottom:8px;font-weight:700}
    .screen{position:relative;outline:1px solid #c7c6c2}
    img{display:block}i{position:absolute;border:2px solid #e12a35;border-radius:4px}
    footer{margin-top:16px;font-size:13px;color:#4b546b}
    </style><main>${html}<footer>Holdprofil${fifth?'':' · En anden managers hold'}　/　Alle hold, løb og tal er opdigtede.</footer></main>`);
    await page.evaluate(async()=>{await document.fonts.ready; await Promise.all([...document.images].map(i=>i.decode()));});
    const box=await page.locator("main").boundingBox();
    await page.setViewportSize({width:Math.ceil(box.width),height:Math.ceil(box.height)});
    await page.screenshot({path:resolve(out,file+".png")});
  } finally {await page.close();}
}

async function case4(browser,source,state,width,theme,options={}) {
  const run=await openTeam(browser,state,width,theme);
  const {page,scene}=run;
  try {
    const before={m:await measureFour(page),png:await run.photo(),width};
    const players=r4Players(scene,theme,options.scroll && width===1440);
    await page.evaluate(drawFourth,{scene,players,shirt:jersey(source,options.kind),keys:ABILITY_KEYS,short:ABILITY_SHORT,css:fourthCss,...options});
    const m=await measureFour(page);
    if(options.scroll){
      await page.evaluate(y=>window.scrollTo(0,Math.round(y)),m.head+(width===1440?66:88));
      const rolled=await measureFour(page);
      assert.equal(rolled.head,0);
      assert(rolled.y+rolled.h<0);
      assert.deepEqual(rolled.issues,[]);
      assert.equal(rolled.n,width===1440?26:16);
    }
    const png=await run.photo();
    console.log(state,width,theme,JSON.stringify(options),...[before.m,m].map(x=>[x.h,x.gap,x.top,x.n,x.floor].map(Math.round).join("/")),m.issues);
    assert.deepEqual(m.issues,[]);
    if(options.click)await exercise4(page,players,width);
    return {m,png,width,before};
  } finally {await run.context.close();}
}

async function roundFour(browser){
  const source=await shirtSource(browser);
  const shot=(width,options={},theme="light",state="s4")=>case4(browser,source,state,width,theme,options);
  const phone=await shot(390,{click:true}), bold=await shot(390,{bold:true});
  await plate4(browser,"01-telefon",heading4("To hoveder til holdprofilen","390 × 844 · Efter fire sæsoner. Jeg anbefaler A. Du ser to ekstra ryttere og begge sæsoner.")+
    pack4(screen4(phone,"A　Kompakt　·　"+line4(phone)),screen4(bold,"B　Modigt　·　"+line4(bold))));
  const desk=await shot(1440,{click:true});
  const base375=await shot(375), small=await shot(375,{small:true,click:true});
  await plate4(browser,"00-overblik",heading4("Holdprofilen i dag og i retning D","1　Trøje, navn og sæsoner øverst.　 2　Trupvalg, salgsfilter og ny tabel nedenunder. Til højre ses løsningen på 375 px.")+
    pack4(screen4(desk.before,"I dag　/　1440 px",0.6,true),screen4(desk,"D　/　1440 px",0.6,true))+
    pack4(screen4(phone.before,"I dag　/　390 px",1,true),screen4(phone,"D　/　390 px",1,true),screen4(base375,"375 px　/　A · "+line4(base375)),screen4(small,"Ikoner · "+line4(small))));
  await plate4(browser,"02-lille-telefon",heading4("Seks hele rækker på en lille telefon","375 × 667 · Back og Message bliver ikoner på kortet. Trøje, navn og afstande bliver lidt mindre.")+
    pack4(screen4(base375,"A　·　"+line4(base375)),screen4(small,"A med ikoner　·　"+line4(small))));

  const single=async(file,s,title,note)=>{
    await plate4(browser,file,heading4("Holdprofil · "+title,note)+pack4(screen4(s,"D　/　"+s.width+" px")));
  };
  const metrics=[];
  for(const state of ["s4","day1"])for(const theme of ["light","dark"])for(const width of [375,390,1440]){
    const s=theme==="light"&&state==="s4"?({375:small,390:phone,1440:desk})[width]:
      await shot(width,{small:width===375,click:width!==375},theme,state);
    const {m,before}=s;
    metrics.push({state,theme,width,before:before.m,after:m});
    if(width===375){
      assert(m.n>=6 && m.gap<=130);
      continue;
    }
    const label=state==="day1"?"Dag ét":"Efter fire sæsoner";
    await single("D-"+state+"-"+width+"-"+theme,s,label,
      (theme==="light"?"Lyst":"Mørkt")+" tema · "+m.n+" hele rækker");
  }
  writeFileSync(resolve(out,"maal.json"),JSON.stringify(metrics,null,2));
  for (const width of [390,1440]){
    await single("langt-"+width,await shot(width,{long:true}),"Langt navn","Hele holdnavnet på flere linjer");
    await single("rul-"+width,await shot(width,{scroll:true},"dark"),"Efter rul",
      width===390?"Kolonnerne bliver øverst":"Udvidet eksempeltrup til rulleprøven");
  }
  for(const theme of ["light","dark"]){
    const panels=[];
    for(const kind of ["snow","night"]){
      const s=await shot(1440,{kind},theme);
      const page=await browser.newPage({viewport:{width:1440,height:900}});
      try {
        await page.setContent('<body style="margin:0">'+img(s.png,1440));
        await page.evaluate(()=>document.images[0].decode());
        const png=await page.screenshot({clip:{x:s.m.x-12,y:s.m.y-12,width:s.m.w+24,height:Math.ceil(s.m.h)+24}});
        panels.push(pack4(screen4({png,width:s.m.w+24,m:s.m},kind==="snow"?"Lys trøje":"Mørk trøje")));
      } finally {await page.close();}
    }
    await plate4(browser,"troejer-"+theme,heading4("Holdprofil · "+(theme==="light"?"Lyst":"Mørkt")+" tema",
      "To eksempelklubber på det samme neutrale kort. Farverne er prøver.")+panels.join(""));
  }
}


// Referencer:
// Smagsrunder: private-handoffs/2026-12-20-klub-og-spiloplevelse/{astra-runde-4,claude-runde-4}
// Låste beslutninger: 22/12, 3-telefon C, 2-computerhoved B, 3-dag-et B, 4-uden-troeje B og 5-trupvalg B.
// Wireframe: private-handoffs/table-standard-2026-12-08/wireframe.html og claude-runde-4/3-telefon.png
// TASTE: docs/design/{TASTE,MOBILE_TASTE,PAGE_TEMPLATES,TABLE_STANDARD,CYCLINGZONE_VISUALS}.md
// EJER-kommentarer: https://github.com/NicolaiDolmer/CyclingZone/issues/5087#issuecomment-7933044683
// --round5 bruger samme lokale opsætning som --round4. CZ_CLUB_EXAMPLE er en kommasepareret
// række opdigtede heltal: point, etapesejre, samlede sejre, plads, Global Rank, ind, ud, stifternummer, loft, kilometer.

async function checkFive(run,options){
  const {page,width}=run;
  const m=await measureFour(page);
  const proof=await page.evaluate(()=>{
    const rect=el=>el.getBoundingClientRect();
    const root=document.querySelector("#r4");
    const find=key=>root.querySelector(key);
    const phone=innerWidth<640;
    const elements=[...root.querySelectorAll(".tabs span,.above span,.tools button,th button"),
      ...document.querySelectorAll("[data-mobile-quick-nav] a")].filter(el=>el.offsetWidth);
    const hit=elements.map(rect);
    const bad=elements.filter((el,i)=>phone&&(hit[i].width<44||hit[i].height<44 ||
      hit.slice(i+1).some(r=>Math.min(hit[i].right,r.right)-Math.max(hit[i].left,r.left)>0.1 &&
      Math.min(hit[i].bottom,r.bottom)-Math.max(hit[i].top,r.top)>0.1))).map(e=>e.innerText);
    const identity=rect(find(".identity")),bar=rect(find(".stats"));
    const h1=find("h1");
    const mistakes=[];
    if(phone && (identity.bottom>bar.top || identity.top<rect(find(".hero")).top))mistakes.push("identity");
    if(phone && rect(find(".jersey")).bottom>bar.top)mistakes.push("shirt");
    for(const el of root.querySelectorAll(".stats div,.identity,.story,.current,.tags,.badge,.choices,.event")){
      if(el.clientWidth && el.scrollWidth>el.clientWidth+1)mistakes.push(el.className+" "+el.textContent);
    }
    if(find(".seven") && rect(find(".seven")).bottom>rect(find(".hero")).bottom) mistakes.push("stats");
    const last=rect(find("thead th:last-child"));
    if(last.right>innerWidth)mistakes.push("right");
    if(phone && find("table").scrollWidth>innerWidth)mistakes.push("table");
    if(!phone && root.querySelectorAll("th.skill").length!==17) mistakes.push("skills");
    if(find(".hero").innerText.includes("NVK"))mistakes.push("code");
    if(phone && rect(find(".above")).top!==0)mistakes.push("top");
    return {bad,mistakes,jersey:rect(find(".jersey")).width,lines:Math.round(rect(h1).height/parseFloat(getComputedStyle(h1).lineHeight)),
      target:Math.min(...hit.map(r=>Math.min(r.width,r.height)))};
  });
  const result={...proof,card:m.h,gap:m.gap,top:m.top,rows:m.n,issues:m.issues};
  console.log(width,run.theme,JSON.stringify(options),JSON.stringify(result));
  assert.deepEqual([...m.issues,...proof.bad,...proof.mistakes],[]);
  assert.equal(proof.jersey,width===375?92:width===390?126:208);
  assert(m.gap<=130 && proof.lines<=2);
  if(width===375) assert(m.n>=6);
  return result;
}

async function shotFive(browser,source,example,width,theme="light",options={}){
  const run=await openTeam(browser,options.day?"day1":"s4",width,theme);
  const {scene,page}=run;
  try {
    const players=r4Players(scene,theme,options.scroll);
    // Vend dobbeltstatus på en synlig ungdomsrytter i sammenligningen.
    if(options.vocab)players[3].squad="U23";
    if(options.double)players.find(p=>p.squad==="Junior").cells.status="For sale";
    const widths=width<640?{rating:51,value:86,status:93}:
      width===1280?{rating:48,best:94,natural:86,age:40,value:79,status:82}:{};
    const shirt=jersey(source.replace(/<text[^>]*>NVK<\/text>/,""),options.night?"night":undefined);
    await page.evaluate(drawFourth,{scene,players,shirt,keys:ABILITY_KEYS,short:ABILITY_SHORT,css:fourthCss,five:{...options,widths}});
    await page.evaluate(paintFive,{scene,players,options,example,css:fifthCss});
    await page.evaluate(()=>document.fonts.ready);
    if(options.long){
      const lines=await page.locator("#r4 h1").evaluate(el=>{
        const title=el.textContent;
        const fit=text=>{
          el.textContent=text;
          el.style.fontSize="";
          const line=parseFloat(getComputedStyle(el).lineHeight);
          let size=parseFloat(getComputedStyle(el).fontSize);
          while(el.offsetHeight>2*line && size>16) el.style.fontSize=--size+"px";
          return el.offsetHeight/line;
        };
        return [fit("Æ".repeat(title.length)),fit(title)];
      });
      assert(lines.every(n=>n<=2));
    }
    const metrics=await checkFive(run,options);
    if(options.scroll){
      await page.evaluate(y=>window.scrollTo(0,y),metrics.top);
      const rolled=await measureFour(page);
      assert.equal(rolled.head,0);
      assert(rolled.y+rolled.h<0);
      assert.deepEqual(rolled.issues,[]);
      metrics.scrolledRows=rolled.n;
    }
    const png=await run.photo();
    if(options.test)await exercise4(page,players,width,true);
    const result={png,width,m:{},metrics};
    if(options.menu){
      const tap=key=>page.locator('#r4 [data-action="'+key+'"]:visible').tap();
      await tap("pick");
      assert(await page.locator("#r4 .choices button").evaluateAll(btn=>btn.length===5&&btn.every(b=>b.offsetHeight>=44&&b.offsetWidth>=44)));
      result.opened=await run.photo();
      await tap("Senior");
      await tap("pick");
      await tap("sale");
      await tap("pick");
      assert.deepEqual(await page.locator("#r4 tr[data-id]").evaluateAll(rows=>rows.map(r=>r.dataset.id).sort()),
        players.filter(p=>p.squad==="Senior"&&p.cells.status==="For sale").map(p=>p.id).sort());
      result.selected=await run.photo();
    }
    return result;
  }finally{await run.context.close();}
}


const fifthCss = `
#r4.five .above{height:63px}
#r4.five .above span{height:44px;min-width:44px}
#r4.five .own{font-weight:650;color:var(--text-1)}
#r4.five .hero{height:245px;grid-template-columns:208px minmax(0,1fr) 30%;gap:30px}
#r4.five .jersey{width:208px}
#r4.five .blank{position:relative}
#r4.five .blank span{position:absolute;inset:0;display:grid;place-items:center;font:400 56px/1 "Bebas Neue";color:var(--text-2)}
#r4.five .current{border-left:var(--rule);padding-left:28px;height:100%;display:flex;flex-direction:column;justify-content:center;gap:0}
#r4.five .current b{font-size:14px;color:var(--text-2);font-weight:600;margin-bottom:8px}
#r4.five .current>div{border-top:var(--rule);display:flex;justify-content:space-between;align-items:center;height:36px}
#r4.five .current small{font-size:14px;color:var(--text-2)}
#r4.five .current strong{font:650 19px/1 "Inter Tight"}
#r4.five .initial .current strong{font-size:16px}
#r4.five .story strong{font:650 20px/29px "Inter Tight"}
#r4.five .online{font-weight:600;color:rgb(var(--success-t));white-space:nowrap;margin-left:4px}
#r4.five .online:before{content:"";display:inline-block;width:6px;height:6px;background:currentColor;border-radius:50%;margin-right:4px;vertical-align:2px}
#r4.five .founder{font-size:12px;color:var(--text-2)}
#r4.five .extra .story{margin:8px 0}
#r4.five .length h1{font-size:39px;line-height:38px;text-wrap:balance}
#r4.five .tags{display:inline-flex;gap:4px}
#r4.five .badge.Junior{color:rgb(var(--warning-t));background:var(--warning-bg)}
#r4.five .tabs{height:44px;margin-top:-2px}
#r4.five .tabs span{display:flex;align-items:center;min-width:44px;height:44px;line-height:15px}
#r4.five .tools{height:44px;border-block:0;position:relative}
#r4.five .tools button{min-width:44px;min-height:44px;position:relative;border:0;padding:0 12px;border-radius:0;background:transparent}
#r4.five .tools button:after{content:"";position:absolute;inset:6px 0;border:1px solid var(--border-strong);border-radius:5px}
#r4.five .group button+button:after{border-left:0;border-top-left-radius:0;border-bottom-left-radius:0}
#r4.five .group button:not(:last-child):after{border-top-right-radius:0;border-bottom-right-radius:0}
#r4.five .tools button[aria-pressed=true]:after{background:color-mix(in srgb,var(--text-2) 10%,transparent)}
#r4.five th{height:44px;border:0;box-shadow:none;background:var(--bg-card)}
#r4.five th button{height:44px}
#r4.five tbody tr td{border-bottom:0;border-top:var(--rule)}
#r4.five th button:after{display:none}
#r4.five .choices[hidden]{display:none}
#r4.five dialog button{min-height:44px}
@media(min-width:641px){
 #r4.five .tags{flex-direction:column;gap:0;vertical-align:middle}
 #r4.five .tags:has(:nth-child(2)) .badge{font-size:11px;line-height:14px;padding:0 5px}
 #r4.five .identity{display:flex;flex-direction:column;justify-content:center;height:100%}
}
@media(min-width:641px) and (max-width:1320px){
 #r4.five .hero{gap:22px;padding-inline:20px}
 #r4.five th,#r4.five td{padding-inline:3px}
 #r4.five .status{padding-right:7px}
 #r4.five .name{padding-left:9px}
 #r4.five .skill{padding:0}
 #r4.five .who{gap:6px}
}
@media(max-width:640px){
 [data-mobile-quick-nav] a{font-size:11px;font-weight:600}
 #r4.five .above{height:44px}
 #r4.five .hero{--shirt:126px;height:174px;padding:4px 9px 5px;column-gap:9px;row-gap:3px;
  grid-template-columns:var(--shirt) minmax(0,1fr);grid-template-rows:minmax(0,1fr) 35px}
 #r4.five .jersey{width:var(--shirt)}
 #r4.five .blank span{font-size:32px}
 #r4.five h1{font-size:34px;line-height:1;white-space:nowrap}
 #r4.five .length h1{font-size:24px;line-height:23px;white-space:normal}
 #r4.five .meta{font:450 12px/16px "Inter Tight";margin-top:3px;white-space:nowrap}
 #r4.five .founder{font:500 11px/14px "Inter Tight"}
 #r4.five .story{gap:8px;margin:7px 0 0}
 #r4.five .story b{font-size:24px}
 #r4.five .story small{font-size:11.5px}
 #r4.five .extra .story{margin:3px 0 0}
 #r4.five .extra .meta{line-height:15px;margin-top:1px}
 #r4.five .extra .story b{font-size:22px}
 #r4.five .event{margin-top:5px}
 #r4.five .event small,#r4.five .event b{display:block;font:450 11.5px/14px "Inter Tight";color:var(--text-2)}
 #r4.five .event b{font:650 14px/17px "Inter Tight";color:var(--text-1)}
 #r4.five .stats{height:35px;padding-top:2px}
 #r4.five .stats strong{font-size:14px}
 #r4.five .stats>div+div{padding-left:6px}
 #r4.five .stats.seven{display:block;height:auto;padding-top:3px}
 #r4.five .hero:has(.seven){grid-template-rows:minmax(0,1fr) 43px}
 #r4.five .seven>div{display:flex;justify-content:space-between;align-items:center}
 #r4.five .seven>div+div{padding:0;border:0}
 #r4.five .seven>div>div{display:flex;gap:4px;align-items:baseline}
 #r4.five .seven strong{font-size:13px;white-space:nowrap}
 #r4.five .seven>div{gap:7px}
 #r4.five .stats.seven>div+div{padding-left:0}
 #r4.five .tabs{font:500 12px/15px "Inter Tight";padding-inline:10px;justify-content:space-between;gap:0}
 #r4.five .tabs span{justify-content:center;text-align:center}
 #r4.five .tabs span:nth-last-child(-n+2){width:68px;text-wrap:balance}
 #r4.five .tools{padding:0 10px;gap:4px}
 #r4.five .tools button{padding-inline:8px;gap:4px}
 #r4.five .tools [data-action=pick] small{display:block;font-size:10px;color:rgb(var(--success-t))}
 #r4.five .tools [data-action=pick]:has(small):after{inset:3px 0}
 #r4.five .choices{position:absolute;top:44px;right:0;z-index:6;border:1px solid var(--border-strong);background:var(--bg-card);border-radius:5px;width:180px}
 #r4.five .tools .choices button{width:100%;justify-content:flex-start;padding:0 14px;font-size:14px}
 #r4.five .choices button:after{display:none}
 #r4.five .choices button[aria-pressed=true]{background:var(--bg-subtle)}
 #r4.five .choices .sale{border-top:var(--rule);gap:9px}
 #r4.five .tags{flex-direction:column;align-items:flex-end;vertical-align:middle;gap:1px}
 #r4.five .tags:has(:nth-child(2)) .badge{font-size:11.5px;padding:1px 6px}
 #r4.five .badge{padding-inline:6px}
 #r4.five .status{padding-right:14px}
 #r4.five .who{gap:7px}
 #r4.five .value{padding-right:7px}
}
@media(max-width:380px){
 #r4.five .hero{--shirt:92px;height:173px;padding-block:6px 7px;column-gap:11px;row-gap:4px}
 #r4.five .blank span{font-size:26px}
 #r4.five h1{font-size:33px}
 #r4.five .story{margin-top:4px}
 #r4.five .extra .story{margin:3px 0 0}
 #r4.five .extra h1{font-size:29px}
 #r4.five .hero:has(.seven){padding-block:3px}
 #r4.five .length h1{font-size:23px;line-height:21px}
 #r4.five .meta{font-size:11.5px;line-height:15px}
 #r4.five .story b{font-size:22px}
 #r4.five .stats>div+div{padding-left:4px}
 #r4.five .tools button{padding-inline:6px}
}
`;

function paintFive({scene,players,example,options,css}){
  const root=document.querySelector("#r4");
  const phone=innerWidth<640;
  const [points,stage,gc,place,rank,incoming,outgoing,founder,cap,km]=example;
  const first=scene.history.length===0;
  const {own,long,neutral,seven,founding,registered,edge}=options;
  const division="Division "+scene.team.division;
  const date="28 Dec";
  const race=registered?"First race":"Next race in "+division;
  const fmt=n=>n.toLocaleString("en-US");
  const money=fmt(players.reduce((sum,p)=>sum+p.cells.value,0))+" CZ$";
  const club=long?"Nordvik Fjord Cycling Alliance":scene.team.name;
  const hero=root.querySelector(".hero");
  root.classList.add("five");
  root.querySelector("style").textContent+=css;
  const q=selector=>root.querySelector(selector);
  const el=(tag,html,cls="")=>`<${tag} class="${cls}">${html}</${tag}>`;
  const item=(label,val)=>el("div",el("small",label)+el("strong",val));
  const result=(label,row)=>el("div",el("small",label)+el("b",row.rank_in_division+({1:"st",2:"nd",3:"rd"}[row.rank_in_division]||"th")));
  const stats=(list)=>list.map(([k,n])=>item(k,n)).join("");
  const left=[["Riders now",players.length],["Team value",money]];
  const right=[["Points",fmt(points)],["Stage wins",stage],["GC wins",gc]];
  const transfers=seven?[["Incoming",incoming],["Outgoing",outgoing]].filter(([,n])=>n):[];
  const manager=`Manager: ${scene.team.manager_name} <strong class="online">Online now</strong>`;
  const stifter=`<div class="founder">Founder no. ${founder} of ${cap}</div>`;
  const ordinal=place+([11,12,13].includes(place%100)?"th":({1:"st",2:"nd",3:"rd"}[place%10]||"th"));
  const now=first?`${division} · Not ranked yet`:`${division}, ${ordinal} · Global Rank #${rank}`;
  const top=q(".above");
  if(own) top.lastElementChild.outerHTML='<span class="own">Your team</span>';
  if(founding==="top") top.firstElementChild.insertAdjacentHTML("afterend",stifter);
  const stat=q(".stats");
  const identity=q(".identity");
  identity.innerHTML=`<h1>${club}</h1>
    <div class="meta">${phone?now+"<br>":division+" · "}${manager}</div>
    ${founding==="manager"?stifter:""}`;
  const history=first?phone?
    `<div class="event"><small>${race}</small><b>${date} · Fjord Classic</b><small>Hilly · ${km} km</small></div>`:
    `<div class="story">${item("Founded","Season "+scene.season.number)}${item("Global Rank","Not ranked yet")}</div>`:
    `<div class="story">${result("Best, S02, Div "+scene.honour.division,scene.honour)}${result("Last season, Div "+scene.history.at(-1).division,scene.history.at(-1))}</div>`;
  identity.insertAdjacentHTML("beforeend",history);

  stat.innerHTML=stats(left);
  if(phone){
    document.querySelector("main > .bg-cz-sidebar").remove();
    if(first)stat.innerHTML+=item("Points and wins","No races yet");
    else stat.innerHTML+=stats(right);
    if(seven){
      stat.classList.add("seven");
      stat.innerHTML=el("div",stats([...left,right[0]]))+el("div",stats([...transfers,...right.slice(1)]));
    }
    const nav=document.querySelector("[data-mobile-quick-nav] > div");
    const links=[...nav.children];
    const tab=(label,markup)=>{
      const link=links[0].cloneNode(true);
      link.removeAttribute("href");
      link.querySelector("svg").innerHTML=markup;
      link.querySelector("span").textContent=label;
      return link;
    };
    links[4].querySelector("svg").innerHTML='<circle cx="9" cy="8" r="3" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0M16 6.2a3 3 0 0 1 0 5.6M17 14.2a5.5 5.5 0 0 1 3.5 4.8"/>';
    nav.replaceChildren(links[0],links[1],links[4],
      tab("Planning",'<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 9h16M8 3v4M16 3v4"/>'),
      tab("Menu",'<path d="M4 7h16M4 12h16M4 17h16"/>'));
  }else{
    identity.append(stat);
    const season=first?[[ "Race","Fjord Classic"],["Starts","28 December, 11:00"],["Route","Hilly · "+km+" km"]]:
      [[division,ordinal],["Global Rank","#"+rank],...right];
    hero.insertAdjacentHTML("beforeend",`<aside class="current"><b>${first?race:"Season "+scene.season.number}</b>${stats(season)}</aside>`);
  }
  hero.classList.toggle("initial",first);
  hero.classList.toggle("extra",!!(long||founding==="manager"||seven));
  if(long)hero.classList.add("length");
  if(neutral||edge){
    const jersey=q(".jersey");
    const doc=new DOMParser().parseFromString(atob(jersey.src.split(",")[1]),"image/svg+xml");
    const svg=doc.documentElement;
    if(neutral){
      for(const node of svg.querySelectorAll("g[style], text, g[fill='#f3d16b']"))node.remove();
      for(const path of svg.querySelectorAll("[fill],[stroke]")){
        for(const key of ["fill","stroke"]){
          const color=path.getAttribute(key);
          if(!color?.startsWith("#"))continue;
          const dark=document.documentElement.dataset.theme==="dark";
          const trim=key==="stroke" || ["#cfa83e","#d3b04d","#701822","#651826"].includes(color);
          path.setAttribute(key,dark?(trim?"#555868":"#383b4b"):(trim?"#bbb9b0":"#d4d2cb"));
        }
      }
      const holder=document.createElement("div");
      holder.className="blank";
      jersey.replaceWith(holder);
      holder.append(jersey);
      holder.insertAdjacentHTML("beforeend",el("span",club.split(" ").map(w=>w[0]).slice(0,2).join("")));
    }
    if(edge){
      for(const path of svg.querySelectorAll("path")){
        if(/^M122 22|^M84 279|^M120 23/.test(path.getAttribute("d"))||path.closest("defs g")){
          path.setAttribute("stroke","#a3a6b0");
          path.setAttribute("stroke-width","1.7");
        }
      }
    }
    jersey.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(new XMLSerializer().serializeToString(svg));
  }
  const tabs=q(".tabs");
  tabs.innerHTML=["Squad","Results","Palmarès","Transfer history","Staff & Facilities"].map(t=>el("span",t)).join("");
  if(phone){
    const menu=q(".squads");
    const sale=q(".sale");
    sale.textContent="Only for sale";
    menu.firstElementChild.textContent="All riders";
    menu.className="choices";
    menu.append(sale);
    menu.hidden=true;
    q(".columns").insertAdjacentHTML("beforebegin",'<button data-action="pick" aria-expanded="false"></button>');
    const trigger=q("[data-action=pick]");
    trigger.addEventListener("keydown",ev=>{if(ev.key==="Escape"&&!menu.hidden)trigger.click();});
    q('[data-action=overview]').click();
  }
}

async function roundFive(browser){
  const source=await shirtSource(browser);
  const example=process.env.CZ_CLUB_EXAMPLE?.split(",").map(Number);
  assert(example?.length===10 && example.every(n=>Number.isSafeInteger(n)&&n>0),"CZ_CLUB_EXAMPLE mangler positive eksempeltal");
  const log=[];
  const shot=async(width,options={},theme="light")=>{
    const s=await shotFive(browser,source,example,width,theme,options);
    log.push({width,theme,options,...s.metrics});
    return s;
  };
  const display=(s,title)=>screen4(s,title+"　·　"+s.width+" px");
  const measured=s=>display(s,s.metrics.card+" px kort　·　"+s.metrics.rows+" hele rækker");
  const plate=(file,title,description,items,day=false)=>{
    const phrases=day?"Next race in Division …, First race, Not ranked yet, Founded, Starts, Points and wins, No races yet":
      "Best, S…, Div …, Last season, Div …";
    const note='<p style="font-size:13px;margin-top:16px;max-width:760px">Nye formuleringer i skitserne　/　'+phrases+' · Only for sale</p>';
    return plate4(browser,file,heading4(title,description)+pack4(...items)+note);
  };
  const duo=async(options,theme)=>[measured(await shot(375,options,theme)),measured(await shot(390,options,theme))];
  for(const theme of ["light","dark"]){
    const label=theme==="light"?"Lyst tema":"Mørkt tema";
    for(const width of [1440,1280]){
      const mid=await shot(width,{test:true},theme);
      await plate("01-saeson-"+width+"-"+theme,"Midt i sæsonen",label+" · Historikken står ved holdet. Sæsonens fem tal står til højre.",[measured(mid)]);
    }
    await plate("01-saeson-telefon-"+theme,"Midt i sæsonen",label+" · 92 og 126 px trøje. Fra kortet til første rytter er der 130 px.",await duo({test:true},theme));
    await plate("03-neutral-1440-"+theme,"Før klubben har en trøje",label+" · Holdets initialer på en neutral trøje.",[measured(await shot(1440,{neutral:true},theme))]);
    await plate("03-neutral-telefon-"+theme,"Før klubben har en trøje",label+" · De samme mål som klubbens egen trøje.",await duo({neutral:true},theme));
  }
  for(const registered of [false,true]){
    const options={day:true,registered};
    const title=registered?"Dag ét · Holdet er tilmeldt":"Dag ét · Holdet er endnu ikke tilmeldt";
    const file="02-dag-et-"+(registered?"tilmeldt":"division");
    const line=registered?"Holdets første løb har en bekræftet startplads.":"Næste løb i divisionen. Intet løfte om en startplads.";
    await plate(file+"-1440",title,line,[measured(await shot(1440,options))],true);
    await plate(file+"-telefon",title,line,await duo(options),true);
  }
  const phone=await shot(390,{menu:true});
  await plate("04-eget-og-andet","På besøg og på hjemmebane","Samme eksempelhold set fra to konti.",
    [display(phone,"En anden managers hold"),display(await shot(390,{own:true}),"Dit eget hold")]);
  for(const width of [1440,1280]){
    await plate("05-navn-"+width,"Langt holdnavn","Opdigtet navn med samme antal tegn som det længste i målingen.",[measured(await shot(width,{long:true}))]);
  }
  await plate("05-navn-telefon","Langt holdnavn","Mindre skrift holder hele eksemplet på to linjer.",await duo({long:true}));
  await plate("06-syv-tal","Når ryttere kommer og går","Trup, værdi og point øverst. Overgange og sejre på linjen nedenunder.",await duo({seven:true}));
  await plate("07-trupvalg","Vælg en trup og afgræns den","Squad er en fane. Filteret åbner over tabellen og viser begge aktive valg efter lukning.",
    [display(phone,"Lukket"),display({...phone,png:phone.opened},"Åben"),display({...phone,png:phone.selected},"Valgt")]);
  const pair=async(file,title,sub,a,b,theme="light",width=390)=>{
    await plate("08-"+file,title,sub,[display(await shot(width,a[1],theme),"A · "+a[0]),display(await shot(width,b[1],theme),"B · "+b[0])]);
  };
  await pair("1-stifter","Hvor skal stifteren stå?","Samme oplysning på den mindste skærm.",
    ["Under manageren",{founding:"manager"}],["Mellem Back og Message",{founding:"top"}],"light",375);
  await pair("2-ordvalg","Hvad skal ungdomsrytterne hedde?","Trupvælgeren bruger Junior og U23 i begge forslag.",
    ["Academy",{academy:true,vocab:true}],["Junior og U23",{vocab:true}]);
  await pair("3-status","Når en junior er til salg","Begge mærker er synlige i samme række.",
    ["For sale øverst",{double:true}],["Junior øverst",{double:true,tierFirst:true}]);
  await pair("4-kant","Mørk trøje i mørkt tema","Den samme klub med og uden en lys kontur.",
    ["Uden kant",{night:true}],["Med neutral kant",{night:true,edge:true}],"dark");
  for(const width of [375,390,1280,1440])await shot(width,{scroll:true});
  writeFileSync(resolve(out,"maal.json"),JSON.stringify(log,null,2));
}
const browser = await chromium.launch({executablePath:process.env.CZ_CHROMIUM || undefined});
try {
  if (fifth) await roundFive(browser);
  else if (fourth) await roundFour(browser); else if (third) await roundThree(browser);
  else {
  const sets=[];
  for(const state of ["day1","s4"]) for(const width of [390,1440]) for(const theme of ["light","dark"]) {
    const panels=[];
    for (const variant of ["A","B","C"]) {
      const run=await openTeam(browser,state,width,theme);
      try {
        if (!panels.length) panels.push({png:run.before,measure:run.original});
        else assert(run.before.equals(panels[0].png),"Førbilledet ændrede sig mellem varianter");
        panels.push(await trial(run,variant));
      } finally { await run.context.close(); }
    }
    const set={state,width,theme,panels};
    console.log(state,width,theme,panels.map(p=>p.measure.top+"/"+p.measure.n).join(" "));
    await comparison(browser,set);
    sets.push(set);
  }
  await overview(browser,sets);
  await discussion(browser);
  }
} finally { await browser.close(); }
