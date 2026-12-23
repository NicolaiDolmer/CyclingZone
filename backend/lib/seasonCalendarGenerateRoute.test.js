import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// #2449 — admin-endpoint der eksponerer den REPRODUCERBARE per-division kalender-
// generator (jf. #1125). Efter unify (#2449) er tierCalendarMaterializer den kanoniske
// generator: preview bygger den RENE plan (buildTierMaterializationPlan, ingen writes),
// apply materialiserer (materializeTierCalendars). Kilde-scan (samme mønster som
// seasonTransitionRoute.test.js): låser wiring uden en live server/supertest-harness.
// Generator-determinismen + tier/kaskade-korrektheden er dækket af
// tierCalendarMaterializer.test.js — denne fil dækker KUN at admin-fladen kalder dem
// korrekt (gate, dryRun-default, ingen writes i preview).

const __dirname = dirname(fileURLToPath(import.meta.url));
const apiSource = readFileSync(resolve(__dirname, "../routes/api.js"), "utf8");

function handlerBlock(marker) {
  const idx = apiSource.indexOf(marker);
  assert.ok(idx !== -1, `${marker} skal findes`);
  const next = apiSource.indexOf("\nrouter.", idx + 1);
  return apiSource.slice(idx, next === -1 ? idx + 5000 : next);
}

test("routes/api.js importerer buildTierMaterializationPlan + materializeTierCalendars", () => {
  assert.match(
    apiSource,
    /import\s*\{\s*buildTierMaterializationPlan\s*,\s*materializeTierCalendars\s*\}\s*from\s*"\.\.\/lib\/tierCalendarMaterializer\.js"/,
  );
});

test("GET /admin/seasons/:id/generate-calendar/preview er requireAdmin-gated og skriver ALDRIG", () => {
  const block = handlerBlock('router.get("/admin/seasons/:id/generate-calendar/preview"');
  assert.match(block, /requireAdmin/, "preview skal kræve admin");
  assert.match(block, /buildTierMaterializationPlan\(/, "preview skal bygge den rene plan direkte");
  assert.doesNotMatch(block, /materializeTierCalendars\(/, "preview må ALDRIG kalde materializeren (den kan skrive)");
  assert.doesNotMatch(block, /\.insert\(/, "preview må ALDRIG indeholde en insert-kode-sti");
});

// #5841 (review): previewet skal give planen sæsonnummeret, ellers pakkes et S6+-preview
// uden placeringsreglerne og viser andre invariant-brud end det "Generér" skriver.
test("GET preview giver buildTierMaterializationPlan seasonNumber (S6-placeringsregler, #5841)", () => {
  const block = handlerBlock('router.get("/admin/seasons/:id/generate-calendar/preview"');
  assert.match(
    block,
    /buildTierMaterializationPlan\(\{[\s\S]*?seasonNumber:\s*Number\(season\.number\)[\s\S]*?\}\)/,
    "preview skal sende seasonNumber som materializeTierCalendars gør",
  );
});

// #9431: fra S7 skal knappen og previewet bygge PRÆCIS den kalender værktøjet bygger.
test("admin-vejen bruger værktøjets faste frø fra S7 og sæsonnummeret før (#9431)", async () => {
  const { calendarSeedForSeason, FIXED_CALENDAR_SEED } = await import("./calendarTierCaps.js");
  assert.deepEqual([3, 4, 5, 6].map(calendarSeedForSeason), [3, 4, 5, 6]);
  for (const season of [7, 8, 20]) assert.equal(calendarSeedForSeason(season), FIXED_CALENDAR_SEED);
  assert.equal(calendarSeedForSeason(null), FIXED_CALENDAR_SEED);
  assert.match(apiSource, /seedQ >= 0 \? seedQ : calendarSeedForSeason\(season\.number\)/);
});

test("POST skriver kun med det faste frø fra S7; et andet frø er kun til tørkørsel (#9431)", () => {
  const block = handlerBlock('router.post("/admin/seasons/:id/generate-calendar"');
  const guard = block.search(/if \(!dryRun && s7CalendarRulesApply\(Number\(season\.number\)\) && baseSeed !== calendarSeedForSeason\(season\.number\)\) \{\s*return res\.status\(400\)/);
  assert.ok(guard > -1, "frø-guarden mangler");
  assert.ok(guard < block.indexOf("materializeTierCalendars("), "guarden skal stå før materializeren");
});

test("GET preview henter de felter terræntrinnet vælger efter, og ingen pensionerede løb (#9431)", () => {
  const block = handlerBlock('router.get("/admin/seasons/:id/generate-calendar/preview"');
  const columns = block.match(/columns: "([^"]+)"/)[1].split(/,\s*/);
  for (const column of ["external_id", "date_text", "terrain_archetype", "race_identity_type", "signature", "authored_route"]) {
    assert.ok(columns.includes(column), `preview mangler ${column}`);
  }
  assert.match(block, /\.is\("retired_at", null\)/);
});

test("Preview og Generér springer de grupper over, som sæsonskiftet lukker (#9431)", () => {
  const preview = handlerBlock('router.get("/admin/seasons/:id/generate-calendar/preview"');
  assert.match(preview, /closingPoolIds = new Set\(await poolIdsClosedByCutover\(/);
  assert.match(preview, /filter\(\(p\) => !closingPoolIds\.has\(p\.id\)\)/);
  const post = handlerBlock('router.post("/admin/seasons/:id/generate-calendar"');
  assert.match(post, /materializeTierCalendars\(\{[\s\S]*?cutoverRetiredPoolIds: await poolIdsClosedByCutover\(/);
});

test("POST /admin/seasons/:id/generate-calendar er requireAdmin + adminWriteLimiter-gated", () => {
  assert.match(
    apiSource,
    /router\.post\(\s*"\/admin\/seasons\/:id\/generate-calendar"\s*,\s*requireAdmin\s*,\s*adminWriteLimiter/,
  );
});

test("POST-handler dryRun-default er true (eksplicit ?dryRun=false kræves for writes)", () => {
  const block = handlerBlock('router.post("/admin/seasons/:id/generate-calendar"');
  assert.match(block, /dryRun\s*=\s*req\.query\.dryRun\s*!==\s*"false"/, "dryRun skal defaulte til true (samme mønster som generate-entries)");
  assert.match(block, /materializeTierCalendars\(\{[\s\S]*?dryRun/, "POST skal videresende dryRun til materializeren");
});

test("POST-handler logger kun til admin_log ved ægte writes (ikke dry-run)", () => {
  const block = handlerBlock('router.post("/admin/seasons/:id/generate-calendar"');
  assert.match(block, /if\s*\(!dryRun\)\s*\{[\s\S]*?logActivity\(\s*"season_calendar_generated"/, "logActivity skal stå inde i !dryRun-grenen");
});

test("POST-handler 404'er på ukendt sæson-id FØR nogen generator-kode kaldes", () => {
  const block = handlerBlock('router.post("/admin/seasons/:id/generate-calendar"');
  assert.match(block, /if\s*\(!season\)\s*return res\.status\(404\)/, "manglende sæson skal svare 404");
  assert.ok(
    block.indexOf("status(404)") < block.indexOf("materializeTierCalendars("),
    "404-guarden skal stå FØR materializeTierCalendars-kaldet",
  );
});

// #6367 (review P1): S5-benchmark-gaten koeres i materializeTierCalendars, saa admin-knappen
// faar den uden egen kode. Laaser at knappen (a) ikke giver gaten andet input end defaulten,
// (b) kalder materializeren FOER admin_log-raekken, og (c) svarer en fejl (500) naar
// materializeren naegter, i stedet for success. Selve naegtelsen (ingen raekker skrevet) er
// testet i tierCalendarMaterializer.test.js ("#6367 gate: ...").
test("POST-handler: S5-benchmark-gaten kan ikke omgaas, og en naegtelse svarer 500 (#6367)", () => {
  const block = handlerBlock('router.post("/admin/seasons/:id/generate-calendar"');
  assert.doesNotMatch(block, /s5BenchmarkInputs/, "knappen maa ikke give benchmark-gaten input (ingen omgaaelse)");
  const iCall = block.indexOf("materializeTierCalendars(");
  assert.ok(iCall > -1 && iCall < block.indexOf("logActivity("), "materializeren (med gaten) koerer foer admin_log");
  assert.ok(block.indexOf("try {") < iCall, "materializer-kaldet skal staa i try-blokken");
  assert.match(block, /catch \(e\) \{[\s\S]*?res\.status\(500\)/, "en naegtelse skal svare 500, ikke success");
});
