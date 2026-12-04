import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// #1162/#1242 — forward-guard mod potentiale-lækage i backend-API'et.
//
// Den sande riders.potentiale må ALDRIG forlade serveren for ikke-admin-klienter.
// Klienter får kun det viewer-maskerede estimat ({lo, hi, exact, level}) fra
// POST /api/scouting/estimates. Disse tests scanner routes/api.js + migrationen
// som kildetekst (samme mønster som auctionSchemaContract.test.js) så en
// regression fanges uden at kræve en live DB.

const __dirname = dirname(fileURLToPath(import.meta.url));
const apiSource = readFileSync(resolve(__dirname, "../routes/api.js"), "utf8");
const migrationSource = readFileSync(
  resolve(__dirname, "../../database/2026-06-10-riders-potentiale-column-privilege.sql"),
  "utf8",
);

test("GET /riders/:id stripper archetype_draw for ikke-admins (#3570)", () => {
  // Det trukne anlæg er samme oracle-klasse som potentiale (afslører sand
  // arketype + delvist invertibel mod potentiale via caps-formen). API'et kører
  // service_role og omgår kolonne-grants — maskeringen SKAL ske i api.js.
  assert.match(
    apiSource,
    /if \(!viewerIsAdmin\) delete data\.archetype_draw;/,
    "GET /riders/:id skal slette data.archetype_draw for ikke-admins før response",
  );
  assert.match(
    apiSource,
    /delete safe\.archetype_draw;/,
    "akademi-rosteret skal strippe archetype_draw (samme sti som potentiale)",
  );
});

test("GET /riders/:id stripper potentiale for ikke-admins (#1162)", () => {
  // Routen selecter `*` (service_role ser alt) og SKAL derfor slette feltet
  // før res.json for ikke-admin-viewers.
  assert.match(
    apiSource,
    /if \(!viewerIsAdmin\) delete data\.potentiale;/,
    "GET /riders/:id skal slette data.potentiale for ikke-admins før response",
  );
});

test("POST /scouting/estimates er registreret FØR POST /scouting/:riderId (#1162)", () => {
  // Express matcher i registreringsrækkefølge — ellers fanges "estimates" som
  // riderId af param-routen og estimat-endpointet bliver dødt.
  const estimatesIdx = apiSource.indexOf('router.post("/scouting/estimates"');
  const paramIdx = apiSource.indexOf('router.post("/scouting/:riderId"');
  assert.ok(estimatesIdx !== -1, "POST /scouting/estimates skal findes");
  assert.ok(paramIdx !== -1, "POST /scouting/:riderId skal findes");
  assert.ok(estimatesIdx < paramIdx, "estimates-routen skal registreres før :riderId-routen");
});

test("kun interne selects i api.js læser potentiale-kolonnen (#1162)", () => {
  // Whitelist: interne server-side reads der føder maskerede/afledte beregninger —
  // den rå potentiale sendes ALDRIG videre til klienten:
  //   1. POST /scouting/estimates — batch-estimater
  //   2. POST /scouting/:riderId   — enkelt-rytter scout
  //   3. GET  /academy/me          — akademi-kandidat potentiale-fetch (#1308)
  //   4. GET  /riders/:id/scouting-report — rapport-beregning (#1543); maskeres
  //      som bånd via buildScoutEstimate/buildTypeCeilingBands før response.
  //   5. GET  /admin/rider-valuation-preview-v4 — #2428 v4-NPV karriere-fremskrivning
  //      (predictBaseValueV4); ADMIN-only (requireAdmin), potentiale forlader aldrig
  //      responset (verificeret i egen test nedenfor).
  //   6. GET  /riders/:id/value-trend — v4-værditrend for ÉN rytter; potentiale
  //      fødes ind i recomputeRiderValue, kun delta-vinduer (ikke rå potentiale)
  //      returneres.
  // (den tidligere batch-variant, POST /riders/value-trend, blev fjernet som
  // orphaned endpoint — #2849 bølge 6 fjernede sidste frontend-caller.)
  //   7. GET  /development/transition — overgangs-panelet (trin 7, #3746/#3803):
  //      potentiale fødes KUN ind i buildTypePrognosisBands (maskeret bånd);
  //      responset bærer loft-ratings (rolle+alder-bestemte, ikke hemmelige)
  //      + prognose-bånd, aldrig rå potentiale (egen test nedenfor).
  // Dukker et ottende select med potentiale op, skal den reviewes bevidst —
  // den må ikke ende i et klient-response.
  const matches = apiSource.match(/\.select\([^)]*\bpotentiale\b[^)]*\)/g) ?? [];
  assert.equal(
    matches.length,
    7,
    `forventede præcis 7 interne potentiale-selects i api.js, fandt ${matches.length}: ${matches.join(" | ")}`,
  );
  for (const m of matches) {
    assert.match(
      m,
      /id,\s*(team_id,\s*potentiale|potentiale)|base_value, birthdate, potentiale/,
      `uventet potentiale-select: ${m}`,
    );
  }
});

test("development/transition returnerer aldrig rå potentiale eller ability_caps (#3746 overgangs-panel)", () => {
  const idx = apiSource.indexOf('router.get("/development/transition"');
  assert.ok(idx !== -1, "GET /development/transition skal findes");
  const block = apiSource.slice(idx, idx + 5500);
  assert.doesNotMatch(
    block,
    /res\.json\([^)]*\b(potentiale|ability_caps)\b/,
    "rå potentiale/ability_caps må ikke indgå i transition-payloaden",
  );
  // Prognosen SKAL komme fra den maskerede bånd-beregning; loft-tallene fra
  // rating-vægtningen (rolle+alder-bestemt under det flade tag, ikke hemmelige).
  assert.match(block, /buildTypePrognosisBands\(/, "transition skal bruge prognose-bånd-beregningen");
  assert.match(block, /roleCeilRating\(/, "loft nu skal komme fra roleCeilRating");
  // Graceful gates: manglende backup-tabel (begge kode-varianter) og manglende
  // dismiss-kolonne må aldrig 500'e dashboardet.
  assert.match(block, /42P01/, "manglende backup-tabel (42P01) skal være graceful");
  assert.match(block, /PGRST205/, "manglende backup-tabel (PGRST205) skal være graceful");
  assert.match(block, /42703/, "manglende dismiss-kolonne (42703) skal være graceful");
});

test("scouting-report returnerer aldrig rå potentiale eller ability_caps (#1543)", () => {
  const idx = apiSource.indexOf('"/riders/:id/scouting-report"');
  assert.ok(idx !== -1, "scouting-report-routen skal findes");
  // Hele handleren (til næste route), ikke et fast tegnvindue: #3854 gjorde handleren længere.
  const end = apiSource.indexOf("\nrouter.", idx);
  const block = apiSource.slice(idx, end === -1 ? undefined : end);
  assert.doesNotMatch(
    block,
    /res\.json\([^)]*\b(potentiale|ability_caps)\b/,
    "rå potentiale/ability_caps må ikke indgå i payloaden",
  );
  // #3746: loft-båndet er afløst af prognose-båndet — samme maskerings-kontrakt,
  // ny beregning (se buildTypePrognosisBands i scoutingReport.js).
  assert.match(block, /buildTypePrognosisBands\(/, "skal bruge prognose-bånd-beregningen");
  assert.match(block, /buildScoutEstimate\(/, "stjerne-båndet skal komme fra buildScoutEstimate");
});

test("development-projection returnerer aldrig rå potentiale eller ability_caps (#2100)", () => {
  const idx = apiSource.indexOf('"/riders/:id/development-projection"');
  assert.ok(idx !== -1, "development-projection-routen skal findes");
  const block = apiSource.slice(idx, idx + 3000);
  assert.doesNotMatch(
    block,
    /res\.json\([^)]*\b(potentiale|ability_caps)\b/,
    "rå potentiale/ability_caps må ikke indgå i projektions-payloaden",
  );
  // Projektionen skal bygge på det MASKEREDE loft-bånd + den rene projektions-funktion —
  // ikke rå caps direkte til klienten.
  assert.match(block, /buildTypeCeilingBands\(/, "projektionen skal bruge det maskerede loft-bånd");
  assert.match(block, /projectCeilingBand\(/, "projektionen skal komme fra projectCeilingBand");
  // Routen må IKKE selecte potentiale (loft-båndet bærer den allerede maskeret).
  const selectBlock = block.slice(0, block.indexOf(".maybeSingle()"));
  assert.doesNotMatch(selectBlock, /\bpotentiale\b/, "development-projection må ikke selecte potentiale");
});

test("v4 shadow-preview læser potentiale server-side men emitter det aldrig (#2428/#1162)", () => {
  const idx = apiSource.indexOf('"/admin/rider-valuation-preview-v4"');
  assert.ok(idx !== -1, "GET /admin/rider-valuation-preview-v4 skal findes");
  const block = apiSource.slice(idx, idx + 4500);
  // Potentiale læses i en smal whitelistet select og bruges KUN til NPV-inputtet.
  assert.match(block, /\.select\("id, potentiale, birthdate, team_id"\)/, "v4-preview skal læse potentiale i den smalle whitelistede select");
  // #5497: predictBaseValue (model-bevidst; for v4/v5 samme predictBaseValueV4).
  assert.match(block, /predictBaseValue\(\{ \.\.\.r, potentiale: potentialeByRider\.get\(r\.id\)/, "v4-preview skal beregne værdien via predictBaseValue med potentiale som input");
  // Den ENESTE brug af potentiale-værdien er som input til predictBaseValue —
  // det klient-vendte rows.push-objekt (id/name/type/overall/age/v3_value/v4_value/
  // delta/pct) må aldrig bære rå potentiale.
  const pushIdx = block.indexOf("rows.push({");
  assert.ok(pushIdx !== -1, "v4-preview skal bygge rows-objektet via rows.push");
  const pushBlock = block.slice(pushIdx, pushIdx + 500);
  assert.doesNotMatch(pushBlock, /\bpotentiale\b/, "rå potentiale må ikke indgå i den klient-vendte rytter-række");
});

test("migrationen maskerer både riders.potentiale og rider_derived_abilities.hidden_potential (#1162)", () => {
  assert.match(migrationSource, /REVOKE SELECT ON public\.riders FROM anon, authenticated/);
  assert.match(migrationSource, /column_name <> 'potentiale'/);
  assert.match(migrationSource, /REVOKE SELECT ON public\.rider_derived_abilities FROM anon, authenticated/);
  assert.match(migrationSource, /column_name <> 'hidden_potential'/);
});

test("#2244: nye scouting-central/assignments-endpoints emitter aldrig potentiale/exact-felter", () => {
  // GET /scouting/central + POST /scouting/assignments(/:id/cancel) returnerer
  // KUN assignment-metadata (rider_id-referencer, cost, dates, status) — aldrig
  // rå potentiale eller det udfasede `exact`-felt (#2244 A3 fjernede exact helt).
  for (const marker of ['"/scouting/central"', '"/scouting/assignments"', '"/scouting/assignments/:id/cancel"']) {
    const idx = apiSource.indexOf(marker);
    assert.ok(idx !== -1, `${marker}-routen skal findes`);
    const block = apiSource.slice(idx, idx + 1000);
    assert.doesNotMatch(block, /\bpotentiale\b/, `${marker} må ikke referere potentiale`);
    assert.doesNotMatch(block, /\bexact\b/, `${marker} må ikke referere det udfasede exact-felt`);
  }
});

test("#2244: POST /scouting/:riderId (slots) er kill-switch-gatet bag scout_system_enabled", () => {
  const idx = apiSource.indexOf('router.post("/scouting/:riderId"');
  assert.ok(idx !== -1, "POST /scouting/:riderId skal findes");
  const block = apiSource.slice(idx, idx + 1000);
  assert.match(block, /isScoutSystemEnabled\(req\)/, "routen skal tjekke scout_system_enabled-flaget (m. admin-preview, A4b-moenster)");
  assert.match(block, /410/, "routen skal returnere 410 når job-modellen er slået til");
});

test("scout-svaret returnerer kun det maskerede estimat — aldrig rå potentiale (#1162)", () => {
  // POST /scouting/:riderId returnerer estimate: buildScoutEstimate(...) — find
  // response-blokken og verificér at rå rider.potentiale ikke er i payloaden.
  const block = apiSource.slice(
    apiSource.indexOf('router.post("/scouting/:riderId"'),
    apiSource.indexOf('router.post("/scouting/:riderId"') + 2500,
  );
  assert.match(block, /estimate:\s*buildScoutEstimate\(/, "scout-svaret skal indeholde det maskerede estimat");
  assert.doesNotMatch(
    block,
    /potentiale:\s*rider\.potentiale|rider\.potentiale\s*,?\s*\n?\s*\}\);?\s*$/m,
    "scout-svaret må ikke indeholde rå rider.potentiale",
  );
});
