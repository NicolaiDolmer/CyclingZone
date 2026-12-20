// #5087 • privat billedrunde. Start VITE_PREVIEW_MOCK som i #8069, angiv CZ_PREVIEW_URL.
// node scripts/audit/5087-club-shots.mjs   (Node 24, Playwright fra frontend)
// Referencer:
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

const { chromium } = createRequire(new URL("../../frontend/package.json", import.meta.url))("playwright");
const base = new URL(process.env.CZ_PREVIEW_URL || "http://localhost:5173");
assert(["localhost", "127.0.0.1"].includes(base.hostname) && base.protocol === "http:");
const out = resolve(import.meta.dirname, "../../frontend/pr-screens/5087-club");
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
  // Afgrænset startpunkt, ikke et billede af forum eller et bevis for alle appens links.
  await page.setContent('<a href="' + url.href + '">' + scene.team.name + '</a>');
  await page.getByRole("link", { name: scene.team.name }).click();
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
  writeFileSync(resolve(out, "foer-" + state + "-" + width + "-" + theme + ".png"), before);
  return { page, context, before, original, scene, width, height, theme, state, photo };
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

const browser = await chromium.launch({executablePath:process.env.CZ_CHROMIUM || undefined});
try {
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
} finally { await browser.close(); }
