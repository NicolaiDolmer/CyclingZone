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
const third = process.argv.includes("--round3");
const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright");
const base = new URL(process.env.CZ_PREVIEW_URL || "http://localhost:5173");
assert(["localhost", "127.0.0.1"].includes(base.hostname) && base.protocol === "http:");
const out = resolve(import.meta.dirname, "../../frontend/pr-screens/5087-club" + (third ? "-r3" : ""));
mkdirSync(out, { recursive: true });

async function openTeam(browser, state, width, theme) {
  const scene = clubScene(state);
  const height = width === 390 ? 844 : 900;
  const context = await browser.newContext({ viewport: { width, height }, locale: "en-GB",
    colorScheme: theme, reducedMotion: "reduce", deviceScaleFactor: 1, hasTouch: width === 390,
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
  if (!third) writeFileSync(resolve(out, "foer-" + state + "-" + width + "-" + theme + ".png"), before);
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

const browser = await chromium.launch({executablePath:process.env.CZ_CHROMIUM || undefined});
try {
  if (third) await roundThree(browser);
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
