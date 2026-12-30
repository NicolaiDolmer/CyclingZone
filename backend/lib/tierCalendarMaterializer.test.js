import test from "node:test";
import { countDistinctRaceDays } from "./seasonRaceDays.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildTierMaterializationPlan, materializeTierCalendars, resolveSeasonProfileModel, reconcilePoolCalendarOnActivation, detectCalendarViolations, detectPoolSignatureMismatch, TIER_CLASS_WHITELIST, isMissingRetiredAtColumnError, loadCalendarPools, prepareExtraSeniorPoolCalendar, tierGameDayQuotasFor, DEFAULT_CALENDAR_REAL_DAYS } from "./tierCalendarMaterializer.js";
import { quotasForRaceDays as supplyQuotasForRaceDays } from "./catalogSupplyCheck.js";
import { detectPlanRaceDayViolations, gatePlan } from "./seasonCalendarGate.js";
import { resolveCalendarFrom } from "./calendarStartDate.js";
import { SEASON_RACE_DAY_TARGET } from "./calendarRaceDayTargets.js";
import { TIER_GAME_DAY_QUOTA } from "./tierRaceSelection.js";
import { TIER_DENSITY, SQUAD_CALENDAR } from "./calendarTierCaps.js";
import { generateRaceStageProfiles, balanceFinaleQuotas, GENERATOR_VERSION, S5_GENERATOR_VERSION } from "./raceStageProfileGenerator.js";
import { resolveEarliestSeasonTransition, latestInstant, TIER_STAGE_SLOTS } from "./calendarPlanningWindow.js";
import { benchmarkGapIntervals, loadS5Benchmark, MOTOR_REQUIRED_WINNERS } from "./s5BenchmarkGate.js";

const FROM = new Date("2026-06-28T00:00:00Z");

// #3327/#3328 (2026-08-04): eksplicit opt-out af de nye kalender-dækningsgarantier
// (endagsløb/etapeløb-mix, klasse↔længde-bånd, terræn-familie-minimum, mountain-free-
// minimum) for tests der bevidst bruger små/kunstige katalog-fixtures til at teste ANDEN
// mekanik (GT-gate, overlap-cap, kronologi, dedup, quote-hit-mekanik). Tomme objekter
// slår hver garanti fra (samme konvention som selectTierRaceSet: `?.[tier]` → undefined
// → springes). Dedikerede #3327/#3328-tests nedenfor bruger IKKE denne — de tester
// netop de nye garantier med formålsbyggede fixtures.
const LEGACY_MIX = {
  oneDayShareTargets: {}, classStageLengthBand: null, priorityArchetypes: null,
  oneDayShareMin: {}, terrainFamilyMin: {}, mountainFreeMin: {},
};

// Mock-supabase (samme mønster som resten af materializer-testene; #4479: her
// stod seasonCalendarMaterializer, filens navn før omdøbningen): insert().select()
// returnerer HELE den indsatte række, så materializeren får pool_race_id + name/stages.
function makeSupabase(initial = {}) {
  let idSeq = 1;
  const state = {
    league_divisions: [], teams: [], race_pool: [],
    races: [], race_stage_profiles: [], race_stage_schedule: [],
    ...JSON.parse(JSON.stringify(initial)),
  };
  function from(table) {
    if (!state[table]) state[table] = [];
    const rows = () => state[table];
    const filters = [];
    // #5330: .or("squad.is.null,squad.eq.senior") — PostgREST-or'ens mini-grammatik
    // (kolonne.operator.værdi, komma-separeret). Kun is/eq bruges af race_pool-
    // senior-filteret, og mocken skal fælde ENHVER anden operator hellere end at
    // matche alt tavst.
    const matchOrCond = (row, cond) => {
      const [col, op, ...rest] = String(cond).split(".");
      const raw = rest.join(".");
      if (op === "is") return (row[col] ?? null) === (raw === "null" ? null : raw);
      if (op === "eq") return row[col] === raw;
      throw new Error(`mock-supabase: uunderstøttet .or()-operator "${op}" i "${cond}"`);
    };
    const matches = (row) => filters.every((f) =>
      f.t === "eq" ? row[f.c] === f.v : f.t === "in" ? f.v.includes(row[f.c])
        : f.t === "is" ? (row[f.c] ?? null) === f.v
          : f.t === "or" ? f.conds.some((cond) => matchOrCond(row, cond)) : true);
    let selectOpts = null;
    const builder = {
      select(_cols, opts) { selectOpts = opts || null; return builder; },
      eq(c, v) { filters.push({ t: "eq", c, v }); return builder; },
      in(c, v) { filters.push({ t: "in", c, v }); return builder; },
      is(c, v) { filters.push({ t: "is", c, v }); return builder; },
      or(expr) { filters.push({ t: "or", conds: String(expr).split(",") }); return builder; },
      order() { return builder; },
      limit() { return builder; },
      // #2962 · materializeTierCalendars' teams-select pagineres nu via fetchAllRows
      // (.order("id").range()) — mocken slicer den filtrerede tabel som en enkelt side.
      range(from, to) { return Promise.resolve({ data: rows().filter(matches).slice(from, to + 1), error: null }); },
      maybeSingle() { return Promise.resolve({ data: rows().filter(matches)[0] ?? null, error: null }); },
      // #3990: recomputeSeasonRaceDays skriver seasons.race_days_total via
      // .update(patch).eq("id", seasonId). Mutationen UDSKYDES til await-tidspunktet,
      // så alle .eq()-filtre er registreret først — ellers ville et update før .eq
      // ramme hele tabellen.
      update(patch) {
        const apply = () => {
          if (state.__updateThrows === table) {
            return { data: null, error: { message: `simuleret ${table}-skrivefejl` } };
          }
          const touched = [];
          for (const row of rows()) {
            if (!matches(row)) continue;
            Object.assign(row, JSON.parse(JSON.stringify(patch)));
            touched.push(row);
          }
          return { data: touched, error: null };
        };
        const chain = {
          eq(c, v) { filters.push({ t: "eq", c, v }); return chain; },
          in(c, v) { filters.push({ t: "in", c, v }); return chain; },
          then(res, rej) { return Promise.resolve(apply()).then(res, rej); },
        };
        return chain;
      },
      insert(payload) {
        const arr = Array.isArray(payload) ? payload : [payload];
        const inserted = arr.map((r) => ({ id: `${table}-${idSeq++}`, ...r }));
        rows().push(...inserted.map((r) => JSON.parse(JSON.stringify(r))));
        return {
          select() { return Promise.resolve({ data: inserted.map((r) => ({ ...r })), error: null }); },
          then(res, rej) { return Promise.resolve({ data: null, error: null }).then(res, rej); },
        };
      },
      then(res, rej) {
        // #2743: head:true count-queries (activeSeasonLookup.js' fler-aktiv-alarm) →
        // returnér { count } i stedet for { data }, ligesom rigtig PostgREST.
        if (selectOpts?.head) {
          return Promise.resolve({ count: rows().filter(matches).length, data: null, error: null }).then(res, rej);
        }
        return Promise.resolve({ data: rows().filter(matches), error: null }).then(res, rej);
      },
    };
    return builder;
  }
  return { from, state };
}

const routeStr = (profiles) => profiles.slice().sort((a, b) => a.stage_number - b.stage_number)
  .map((p) => `${p.stage_number}:${p.profile_type}|${p.finale_type ?? ""}`).join(">");

// #5405: det materializeren skriver for en tier = hvert løb genereret med sit eget seed,
// og finale-typerne kvote-fordelt over HELE tierens løbssæt. entries: [[nøgle, seedRace]].
function expectedTierRoutes(entries, toRoute) {
  const balanced = balanceFinaleQuotas(entries.map(([, seedRace]) => generateRaceStageProfiles(seedRace)));
  return new Map(entries.map(([key], i) => [key, toRoute(balanced[i])]));
}

// Tier-3-katalog: ProSeries + Class1, > kvote 84.
// #3469 (2026-08-07 morgen, ejer-beslutning om endagsløbs-balancen): D3's endagsløb-
// TARGET faldt 0,76→0,58 — under DEFAULT (ikke-LEGACY_MIX) settings vil to-fase-budgettet
// nu bede om FLERE etapeløbs-game-days end før. ProSeries-etapeløbene på 8/6 falder uden
// for #3328's klasse-bånd [3,5] og udgår derfor af det tilgængelige udvalg under default —
// Class1-etapeløbs-udvalget er derfor udvidet (Class1 har intet bånd) så fixturen har nok
// forsyning til at ramme 84 UDEN shortfall under de nye default-mål (verificeret mod det
// rigtige katalog: D3 rammer 84/84 uændret — det er KUN denne lille syntetiske fixture der
// var for sparsom).
function tier3Catalog() {
  const rows = [];
  [8, 6, 5, 5, 4].forEach((st, i) => rows.push({ id: `ps-sr-${i}`, name: `Stage ${i}`, race_class: "ProSeries", race_type: "stage_race", stages: st }));
  for (let i = 0; i < 40; i++) rows.push({ id: `ps-od-${i}`, name: `Classic ${i}`, race_class: "ProSeries", race_type: "single", stages: 1 });
  [5, 4, 4, 4, 3, 5, 4, 4, 4, 3, 5, 4, 4, 4, 3].forEach((st, i) => rows.push({ id: `c1-sr-${i}`, name: `C1 ${i}`, race_class: "Class1", race_type: "stage_race", stages: st }));
  for (let i = 0; i < 10; i++) rows.push({ id: `c1-od-${i}`, name: `C1 Classic ${i}`, race_class: "Class1", race_type: "single", stages: 1 });
  return rows;
}

const pools = [
  { id: 4, tier: 3, realManagerCount: 11 },
  { id: 5, tier: 3, realManagerCount: 10 },
  { id: 6, tier: 3, realManagerCount: 0 },
  { id: 7, tier: 3, realManagerCount: 10 },
];

test("plan: kun LIVE puljer får en kalender (pulje 6 uden managere udeladt)", () => {
  const { tierPlans } = buildTierMaterializationPlan({ pools, catalog: tier3Catalog(), from: FROM });
  assert.equal(tierPlans.length, 1);
  assert.deepEqual(tierPlans[0].pools.map((p) => p.leagueDivisionId).sort((a, b) => a - b), [4, 5, 7]);
});

test("plan: div 3 rammer præcis 84, tæthed 3 hver dag, alt placeret", () => {
  const t = buildTierMaterializationPlan({ pools, catalog: tier3Catalog(), from: FROM, ...LEGACY_MIX }).tierPlans[0];
  assert.equal(t.quota, 84);
  assert.equal(t.totalGameDays, 84);
  assert.equal(t.quotaHit, true, `shortfall=${t.shortfall}`);
  assert.equal(t.emptyDays, 0);
  assert.ok(t.load.every((x) => x === 3), `tæthed ikke 3 hver dag: ${t.load.join(",")}`);
  assert.equal(t.unplacedStages, 0);
  assert.equal(t.unplacedSingles, 0);
});

test("plan: div 3 har masser af overlap (≥2 løb de fleste dage)", () => {
  const t = buildTierMaterializationPlan({ pools, catalog: tier3Catalog(), from: FROM }).tierPlans[0];
  assert.ok(t.overlapDays >= 20, `for få overlap-dage i div3: ${t.overlapDays}/28`);
});

test("plan: alle puljer i tieren kører PRÆCIS samme løb-sæt", () => {
  const { tierPlans } = buildTierMaterializationPlan({ pools, catalog: tier3Catalog(), from: FROM });
  const sets = tierPlans[0].pools.map((p) => p.raceRows.map((r) => r.pool_race_id).sort().join(","));
  assert.equal(new Set(sets).size, 1);
});

test("plan: races-rækker beriges (name + race_class + game_day_start i [0,28))", () => {
  const { tierPlans } = buildTierMaterializationPlan({ pools, catalog: tier3Catalog(), from: FROM });
  for (const r of tierPlans[0].pools[0].raceRows) {
    assert.ok(typeof r.name === "string" && r.name.length > 0);
    assert.ok(["ProSeries", "Class1"].includes(r.race_class));
    assert.ok(Number.isInteger(r.game_day_start) && r.game_day_start >= 0 && r.game_day_start < 28);
  }
});

test("plan: deterministisk", () => {
  const a = buildTierMaterializationPlan({ pools, catalog: tier3Catalog(), from: FROM });
  const b = buildTierMaterializationPlan({ pools, catalog: tier3Catalog(), from: FROM });
  assert.deepEqual(a, b);
});

// Fuldt prestige-katalog til Div 1+2+3.
function fullCatalog() {
  const rows = [];
  rows.push({ id: "gt-0", name: "Tour", race_class: "TourFrance", race_type: "stage_race", stages: 21, terrain_archetype: "grand_tour" });
  rows.push({ id: "gt-1", name: "Giro", race_class: "GiroVuelta", race_type: "stage_race", stages: 21, terrain_archetype: "grand_tour" });
  rows.push({ id: "gt-2", name: "Vuelta", race_class: "GiroVuelta", race_type: "stage_race", stages: 21, terrain_archetype: "grand_tour" });
  for (let i = 0; i < 5; i++) rows.push({ id: `mon-${i}`, name: `Mon ${i}`, race_class: "Monuments", race_type: "single", stages: 1 });
  [8, 8, 7, 7, 6, 6, 6, 5].forEach((st, i) => rows.push({ id: `owa-sr-${i}`, name: `OWA ${i}`, race_class: "OtherWorldTourA", race_type: "stage_race", stages: st }));
  for (let i = 0; i < 6; i++) rows.push({ id: `owa-od-${i}`, name: `OWA OD ${i}`, race_class: "OtherWorldTourA", race_type: "single", stages: 1 });
  [7, 5].forEach((st, i) => rows.push({ id: `owb-sr-${i}`, name: `OWB ${i}`, race_class: "OtherWorldTourB", race_type: "stage_race", stages: st }));
  for (let i = 0; i < 8; i++) rows.push({ id: `owb-od-${i}`, name: `OWB OD ${i}`, race_class: "OtherWorldTourB", race_type: "single", stages: 1 });
  for (let i = 0; i < 24; i++) rows.push({ id: `ps-sr-${i}`, name: `PS ${i}`, race_class: "ProSeries", race_type: "stage_race", stages: 5 });
  for (let i = 0; i < 70; i++) rows.push({ id: `ps-od-${i}`, name: `PS OD ${i}`, race_class: "ProSeries", race_type: "single", stages: 1 });
  [5, 4, 4, 4, 3].forEach((st, i) => rows.push({ id: `c1-sr-${i}`, name: `C1 ${i}`, race_class: "Class1", race_type: "stage_race", stages: st }));
  for (let i = 0; i < 12; i++) rows.push({ id: `c1-od-${i}`, name: `C1 OD ${i}`, race_class: "Class1", race_type: "single", stages: 1 });
  return rows;
}
const fullPools = [
  { id: 1, tier: 1, realManagerCount: 5 },
  { id: 2, tier: 2, realManagerCount: 5 },
  { id: 4, tier: 3, realManagerCount: 5 },
];

test("plan: cross-division dedup — intet løb deles mellem to divisioner", () => {
  const { tierPlans } = buildTierMaterializationPlan({ pools: fullPools, catalog: fullCatalog(), from: FROM });
  const idSets = tierPlans.map((tp) => new Set(tp.pools[0].raceRows.map((r) => r.pool_race_id)));
  for (let i = 0; i < idSets.length; i++) for (let j = i + 1; j < idSets.length; j++) {
    const shared = [...idSets[i]].filter((id) => idSets[j].has(id));
    assert.equal(shared.length, 0, `tier ${tierPlans[i].tier}&${tierPlans[j].tier} deler: ${shared.slice(0, 3)}`);
  }
});

test("plan: hver division rammer sin præcise kvote (140/112/84)", () => {
  const byTier = Object.fromEntries(buildTierMaterializationPlan({ pools: fullPools, catalog: fullCatalog(), from: FROM, ...LEGACY_MIX }).tierPlans.map((t) => [t.tier, t]));
  assert.equal(byTier[1].totalGameDays, 140);
  assert.equal(byTier[2].totalGameDays, 112);
  assert.equal(byTier[3].totalGameDays, 84);
  for (const t of [1, 2, 3]) assert.equal(byTier[t].quotaHit, true, `tier ${t} shortfall ${byTier[t].shortfall}`);
});

test("plan: Div 1 får alle 3 Grand Tours + alle 5 monumenter; div 3 ingen Grand Tour", () => {
  const tp = buildTierMaterializationPlan({ pools: fullPools, catalog: fullCatalog(), from: FROM }).tierPlans;
  const div1 = new Set(tp.find((t) => t.tier === 1).pools[0].raceRows.map((r) => r.pool_race_id));
  const div3 = tp.find((t) => t.tier === 3).pools[0].raceRows;
  assert.ok(["gt-0", "gt-1", "gt-2"].every((id) => div1.has(id)), "GT i div1");
  assert.ok([0, 1, 2, 3, 4].every((i) => div1.has(`mon-${i}`)), "monumenter i div1");
  assert.ok(!div3.some((r) => ["TourFrance", "GiroVuelta"].includes(r.race_class)), "ingen GT i div3");
});

// #3470: fullCatalog() har INGEN date_text på nogen løb — GT'erne rammer derfor
// #3469/#3470s fraction-/hviledags-FRIE fallback-sti (perGap, bit-identisk med før
// #3469), som SKAL forblive 100% kontinuert (0 hviledage, ingen date_text at udlede dem
// af). Se "#3470: GT-hviledage" nedenfor for den NYE kontrakt (span = stages-1+restDays)
// når date_text ER sat på GT'erne.
test("plan: overlap-cap pr. division — Div 1/2 max 3, Div 3 max 2", () => {
  const tp = buildTierMaterializationPlan({ pools: fullPools, catalog: fullCatalog(), from: FROM }).tierPlans;
  const byTier = Object.fromEntries(tp.map((t) => [t.tier, t]));
  assert.equal(byTier[1].overlapCap, 3);
  assert.equal(byTier[3].overlapCap, 2);
  assert.ok(byTier[1].maxOverlap <= 3, `div1 maxOverlap ${byTier[1].maxOverlap}`);
  assert.ok(byTier[2].maxOverlap <= 3, `div2 maxOverlap ${byTier[2].maxOverlap}`);
  assert.ok(byTier[3].maxOverlap <= 2, `div3 maxOverlap ${byTier[3].maxOverlap}`);
});

// ── I/O-wrapper: seed-threading (v2-fix) — samme løb = samme parcours i alle puljer ──
test("apply: en divisions puljer får IDENTISK parcours pr. løb, seedet på external_id", async () => {
  // To LIVE tier-3-puljer → den IDENTISKE kalender fan-out'es til begge. Hvert delt
  // pool_race_id skal give samme parcours (kernen i v2-fixet), og parcourset skal være
  // external_id-seedet (ikke race.id/pool_race_id) — så en revert af threading fanges.
  const catalog = tier3Catalog().map((c) => ({ ...c, external_id: `ext-${c.id}` }));
  const externalById = new Map(catalog.map((c) => [c.id, c.external_id]));
  const metaById = new Map(catalog.map((c) => [c.id, c]));
  const league_divisions = [
    { id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" },
    { id: 5, tier: 3, pool_index: 1, label: "Division 3 — B" },
  ];
  const mgr = (id, pool) => ({ id, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, league_division_id: pool });
  const teams = [mgr("a1", 4), mgr("a2", 4), mgr("a3", 4), mgr("b1", 5), mgr("b2", 5), mgr("b3", 5)];
  const sb = makeSupabase({ league_divisions, teams, race_pool: catalog });

  const summary = await materializeTierCalendars({ supabase: sb, seasonId: "s1", seasonStartDate: "2026-06-22", from: FROM, dryRun: false, ...LEGACY_MIX });
  assert.ok(summary.racesInserted > 0, "der skal indsættes løb");

  // generator_version stemplet med DEN AKTUELLE GENERATOR_VERSION på hver profil (#2769:
  // pass 2 rute-berigelse wired ind; #3326: bumpet til 5 — assert mod konstanten fremfor
  // et hårdkodet literal, så fremtidige bumps ikke kræver en usynlig genopdatering her).
  for (const p of sb.state.race_stage_profiles) {
    assert.equal(p.generator_version, GENERATOR_VERSION);
    // Rute-felterne (pass 2) skal være persisteret på hver indsat profil-række.
    assert.equal(typeof p.distance_km, "number");
    assert.ok(Array.isArray(p.climbs));
  }

  const profByRaceId = new Map();
  for (const p of sb.state.race_stage_profiles) {
    if (!profByRaceId.has(p.race_id)) profByRaceId.set(p.race_id, []);
    profByRaceId.get(p.race_id).push(p);
  }
  const racesByPoolRace = new Map();
  for (const r of sb.state.races) {
    if (!racesByPoolRace.has(r.pool_race_id)) racesByPoolRace.set(r.pool_race_id, []);
    racesByPoolRace.get(r.pool_race_id).push(r);
  }

  // #3347: materializeren rapporterer hvilken re-draw-variant tieren blev skrevet med.
  const tier3Attempt = summary.tiers.find((t) => t.tier === 3)?.realismDraw?.attempt ?? 0;
  assert.equal(typeof tier3Attempt, "number");

  // (2)'s forventning: tierens løbssæt genereret med external_id-seed (id "ignored"), og
  // finalerne kvote-fordelt over HELE sættet (#5405, balanceFinaleQuotas) — det er det
  // materializeren skriver. Terræntyperne afhænger stadig kun af løbets eget seed.
  const tierPoolRaceIds = [...new Set(sb.state.races.filter((r) => r.league_division_id === 4).map((r) => r.pool_race_id))];
  const expectedByPoolRace = expectedTierRoutes(tierPoolRaceIds.map((poolRaceId) => {
    const meta = metaById.get(poolRaceId);
    // season_id "s1" matcher materializerens seedRace (sæson-akse, Task 6); season_variant
    // er tierens #3347-re-draw som materializeren selv rapporterer — så assertionen
    // beskriver "det materializeren skrev", også hvis et gen-træk var nødvendigt.
    return [poolRaceId, { id: "ignored", external_id: externalById.get(poolRaceId), race_type: meta.race_type, stages: meta.stages, season_id: "s1", season_variant: tier3Attempt }];
  }), routeStr);

  let shared = 0;
  for (const [poolRaceId, rs] of racesByPoolRace) {
    if (rs.length < 2) continue; // kun løb der optræder i begge puljer
    shared++;
    // (1) Identisk parcours på tværs af puljerne.
    const variants = new Set(rs.map((r) => routeStr(profByRaceId.get(r.id) || [])));
    assert.equal(variants.size, 1, `pool_race ${poolRaceId}: parcours afviger mellem puljer`);
    // (2) Parcourset er external_id-seedet (ikke pool_race_id/race.id). external_id != pool_race_id
    // i denne fixture, så en revert til en anden seed-kilde ville give et andet parcours.
    assert.equal([...variants][0], expectedByPoolRace.get(poolRaceId), `pool_race ${poolRaceId}: parcours er ikke seedet på external_id+sæson`);
  }
  assert.ok(shared > 0, "mindst ét løb skal optræde i begge puljer (fan-out)");
});

// ── #3347: skrive-stien bruger PRÆCIS det træk realisme-gaten scorer ──────────
// Gaten (raceRouteRealismScorecard) og materializeren løser re-draw-varianten med
// samme rene funktion (resolveTierDraw). Går de fra hinanden, scorer gaten ét
// parcours mens databasen får et andet — gaten ville være en løgn.
test("#3347 apply: de indsatte profiler er tierens RESOLVEREDE re-draw, ikke altid attempt 0", async () => {
  // Katalog hvor tier 3's bånd (summit ≥ 8 · M-Down ≤ 55 % · 1 fritstående ITT ·
  // 1 brosten-i-etapeløb · #3469: bunch-sprint ≥ 10 · nedkørsels-finale ≥ 4 ·
  // enkeltstart-slutfinale ≥ 1) er OPNÅELIGE — ellers ville hvert træk fejle og attempt
  // altid lande på 0 (udtømt), og testen ville ikke måle det den påstår. flat_sprint-
  // løbene (#3469-tilføjelse) leverer bunch-sprint-forsyning; uden dem har kataloget
  // næsten ingen "flat"-etaper (kun de garanterede flad-åbningsetaper i summit_tour/
  // cobbled_tour), og bunch_sprint_min ville aldrig kunne opfyldes.
  //
  // #4273 (løst 26/8): itt_classic 3 → 8 og hilly_classic 30 → 25. SYMPTOMET var at
  // testen ikke længere kunne finde en sæson hvor re-draw-stien fyrede; DIAGNOSEN (målt
  // ved at printe draw.firstDrawFailures) var at HVERT træk brød `fritstående ITT 0 < 1`
  // og derfor UDTØMTE alle 12 gen-træk — attempt faldt tilbage til 0, og testens
  // `attempt > 0 && !exhausted` blev aldrig sand. Med kun 3 itt_classic mod 30
  // hilly_classic valgte selection-walket slet ingen enkeltstart, og re-draw kan pr.
  // konstruktion IKKE rette det: det varierer parcours for et allerede fastlåst
  // løbsudvalg, aldrig hvilke løb der blev valgt (samme pointe som #3469-noten i
  // raceRouteRealismDraw.test.js). Forsyningen er derfor hævet så en fritstående
  // enkeltstart rent faktisk vælges — så er ITT-båndet opfyldt, og det ENESTE
  // resterende brud (nedkørsels-finale 3 < 4) er præcis den slags et gen-træk KAN
  // rette. Fixturen er skærpet, ikke testen svækket.
  const catalog = [
    ...[6, 5, 5, 4].map((stages, i) => ({ id: `st-${i}`, name: `Summit Tour ${i}`, race_class: "ProSeries", race_type: "stage_race", stages, external_id: `ext-st-${i}`, terrain_archetype: "summit_tour" })),
    ...[5, 4].map((stages, i) => ({ id: `cb-${i}`, name: `Cobbled Tour ${i}`, race_class: "ProSeries", race_type: "stage_race", stages, external_id: `ext-cb-${i}`, terrain_archetype: "cobbled_tour" })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: `itt-${i}`, name: `Chrono ${i}`, race_class: "ProSeries", race_type: "single", stages: 1, external_id: `ext-itt-${i}`, terrain_archetype: "itt_classic" })),
    ...Array.from({ length: 25 }, (_, i) => ({ id: `hc-${i}`, name: `Classic ${i}`, race_class: "ProSeries", race_type: "single", stages: 1, external_id: `ext-hc-${i}`, terrain_archetype: "hilly_classic" })),
    ...Array.from({ length: 15 }, (_, i) => ({ id: `fs-${i}`, name: `Sprint Classic ${i}`, race_class: "ProSeries", race_type: "single", stages: 1, external_id: `ext-fs-${i}`, terrain_archetype: "flat_sprint" })),
  ];
  const metaById = new Map(catalog.map((c) => [c.id, c]));
  const league_divisions = [{ id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" }];
  const mgr = (id) => ({ id, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, league_division_id: 4 });
  const teams = [mgr("a1"), mgr("a2"), mgr("a3")];

  // Deterministisk søgning efter en sæson hvis kanoniske træk bryder båndene — netop
  // det tilfælde #3347 handler om. Generatoren er deterministisk, så listen er stabil.
  //
  // #5405 (23/9): finale-typerne kvote-fordeles nu over tierens løbssæt, så finale-gulvene
  // (fx nedkørsels-finaler) ikke længere svinger fra træk til træk — de afhænger kun af hvor
  // mange etaper af hvert terræn trækket gav. Færre kanoniske træk bryder derfor båndene, og
  // de første 12 sæsoner rummer ikke længere ét. Søgningen er udvidet; fixturen er uændret.
  let hit = null;
  for (let i = 0; i < 80 && !hit; i++) {
    const seasonId = `s-3347-${i}`;
    const sb = makeSupabase({ league_divisions, teams, race_pool: catalog });
    const summary = await materializeTierCalendars({ supabase: sb, seasonId, seasonStartDate: "2026-06-22", from: FROM, dryRun: false, ...LEGACY_MIX });
    const draw = summary.tiers.find((t) => t.tier === 3)?.realismDraw;
    if (draw && draw.attempt > 0 && !draw.exhausted) hit = { seasonId, sb, draw };
  }
  assert.ok(hit, "fandt ingen sæson hvor det kanoniske træk brød båndene — fixturen måler ikke re-draw-stien");
  assert.ok(hit.draw.firstDrawFailures.length > 0, "et re-draw skal kunne begrundes med det kanoniske træks brud");

  // Hver persisteret profil-række skal matche generatoren MED tierens variant — og
  // IKKE attempt 0. Gør den det, er skrive-stien og gaten beviseligt samme træk.
  const racesById = new Map(hit.sb.state.races.map((r) => [r.id, r]));
  const persisted = new Map();
  for (const p of hit.sb.state.race_stage_profiles) {
    const poolRaceId = racesById.get(p.race_id).pool_race_id;
    if (!persisted.has(poolRaceId)) persisted.set(poolRaceId, []);
    persisted.get(poolRaceId).push(p);
  }
  assert.ok(persisted.size > 0);
  const seedFor = (poolRaceId) => {
    const meta = metaById.get(poolRaceId);
    return { id: "ignored", external_id: meta.external_id, race_type: meta.race_type, stages: meta.stages, terrain_archetype: meta.terrain_archetype, season_id: hit.seasonId };
  };
  // #5405: forventningen er tierens resolverede træk MED kvote-fordelte finaler — samme
  // skridt som drawTierAttempt tager, så gaten og skrive-stien er beviseligt samme træk.
  const toRouteList = (profiles) => profiles.map(routeStr2);
  const withVariantByPoolRace = expectedTierRoutes(
    [...persisted.keys()].map((poolRaceId) => [poolRaceId, { ...seedFor(poolRaceId), season_variant: hit.draw.attempt }]),
    toRouteList,
  );
  let differsFromCanonical = 0;
  for (const [poolRaceId, rows] of persisted) {
    const withVariant = withVariantByPoolRace.get(poolRaceId);
    assert.deepEqual(rows.map(routeStr2), withVariant, `pool_race ${poolRaceId}: persisteret parcours ≠ det resolverede træk`);
    if (JSON.stringify(generateRaceStageProfiles(seedFor(poolRaceId)).map(routeStr2)) !== JSON.stringify(withVariant)) differsFromCanonical++;
  }
  assert.ok(differsFromCanonical > 0, "re-drawet skal faktisk ændre mindst ét løbs parcours ift. attempt 0");
});
const routeStr2 = (p) => `${p.stage_number}:${p.profile_type}|${p.finale_type ?? ""}|${p.distance_km}`;

test("apply: arketype driver parcours (cobbled_classic endagsløb → brosten dominerer)", async () => {
  const catalog = tier3Catalog().map((c) => ({ ...c, external_id: `ext-${c.id}`, terrain_archetype: c.race_type === "stage_race" ? "mountain_tour" : "cobbled_classic" }));
  const league_divisions = [
    { id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" },
    { id: 5, tier: 3, pool_index: 1, label: "Division 3 — B" },
  ];
  const mgr = (id, pool) => ({ id, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, league_division_id: pool });
  const teams = [mgr("a1", 4), mgr("a2", 4), mgr("a3", 4), mgr("b1", 5), mgr("b2", 5), mgr("b3", 5)];
  const sb = makeSupabase({ league_divisions, teams, race_pool: catalog });
  await materializeTierCalendars({ supabase: sb, seasonId: "s1", seasonStartDate: "2026-06-22", from: FROM, dryRun: false, ...LEGACY_MIX });

  const oneDayProfiles = sb.state.race_stage_profiles.filter((p) => {
    const r = sb.state.races.find((x) => x.id === p.race_id);
    const meta = catalog.find((c) => c.id === r.pool_race_id);
    return meta && meta.race_type === "single";
  });
  const cobbles = oneDayProfiles.filter((p) => p.profile_type === "cobbles").length;
  assert.ok(oneDayProfiles.length > 0, "der skal være endagsløb");
  assert.ok(cobbles >= oneDayProfiles.length * 0.6, `forventede brosten-dominans, fik ${cobbles}/${oneDayProfiles.length}`);
});

test("forceTiers: en tier-4-pulje uden rigtige managers får alligevel en kalender, når tier 4 er i forceTiers", () => {
  const pools = [
    { id: 1, tier: 1, label: "Division 1", realManagerCount: 5 },
    { id: 8, tier: 4, label: "Division 4 — A", realManagerCount: 0 },
    { id: 9, tier: 4, label: "Division 4 — B", realManagerCount: 0 },
  ];
  const catalog = [
    { id: "r1", name: "Test Tour", race_class: "TourFrance", race_type: "stage_race", stages: 21 },
    { id: "r2", name: "Test Class2", race_class: "Class2", race_type: "single", stages: 1 },
  ];

  const { tierPlans } = buildTierMaterializationPlan({
    pools, catalog, quotas: { 1: 21, 4: 1 }, forceTiers: [4],
  });

  const tier4Plan = tierPlans.find((p) => p.tier === 4);
  assert.ok(tier4Plan, "tier 4 skal have en plan, selvom realManagerCount=0, fordi forceTiers inkluderer den");
  assert.equal(tier4Plan.pools.length, 2, "begge tier-4-puljer skal have fået samme plan");
});

test("forceTiers: uden flaget (default) springes en managerløs tier-3-pulje stadig over (uændret adfærd)", () => {
  // #5644: tier 4 er altid live fra S4 (#4592 A3); den sovende regel gælder nu kun tier 3.
  const pools = [
    { id: 1, tier: 1, label: "Division 1", realManagerCount: 5 },
    { id: 4, tier: 3, label: "Division 3 — A", realManagerCount: 0 },
  ];
  const catalog = [
    { id: "r1", name: "Test Tour", race_class: "TourFrance", race_type: "stage_race", stages: 21 },
  ];

  const { tierPlans } = buildTierMaterializationPlan({ pools, catalog, quotas: { 1: 21, 3: 1 } });

  assert.equal(tierPlans.find((p) => p.tier === 3), undefined, "uden forceTiers er adfærden uændret: tier 3 uden managers får ingen plan");
});

// ── #5644 / #4592 A3: 4 aktive D4-puljer, pensionerede puljer uden kalender ──────────

test("#5644 plan: aktive tier-4-puljer får kalender uden ægte managers; pensionerede får ingen — heller ikke via forceTiers", () => {
  const pools = [
    ...[0, 1, 2, 3].map((i) => ({ id: 40 + i, tier: 4, realManagerCount: 0 })),
    ...[4, 5, 6, 7].map((i) => ({ id: 40 + i, tier: 4, realManagerCount: 3, retiredAt: "2026-09-27T20:00:00Z" })),
  ];
  const catalog = [];
  [5, 4, 4, 4, 3].forEach((st, i) => catalog.push({ id: `c1-sr-${i}`, name: `C1 ${i}`, race_class: "Class1", race_type: "stage_race", stages: st }));
  for (let i = 0; i < 30; i++) catalog.push({ id: `c2-od-${i}`, name: `C2 Classic ${i}`, race_class: "Class2", race_type: "single", stages: 1 });

  for (const forceTiers of [[], [4]]) {
    const { tierPlans } = buildTierMaterializationPlan({ pools, catalog, quotas: { 4: 20 }, forceTiers, ...LEGACY_MIX });
    const t4 = tierPlans.find((p) => p.tier === 4);
    assert.ok(t4, "tier 4 skal have en plan");
    assert.deepEqual(t4.pools.map((p) => p.leagueDivisionId), [40, 41, 42, 43], `kun de 4 aktive puljer (forceTiers=${JSON.stringify(forceTiers)})`);
  }
});

test("#5644 materialize: læser kun aktive puljer (retired_at IS NULL) — E-H får 0 løb", async () => {
  const league_divisions = [
    ...[0, 1, 2, 3].map((i) => ({ id: 40 + i, tier: 4, pool_index: i, label: `Division 4 — ${i}`, retired_at: null })),
    ...[4, 5, 6, 7].map((i) => ({ id: 40 + i, tier: 4, pool_index: i, label: `Division 4 — ${i}`, retired_at: "2026-09-27T20:00:00Z" })),
  ];
  const catalog = [];
  [5, 4, 4, 4, 3].forEach((st, i) => catalog.push({ id: `c1-sr-${i}`, name: `C1 ${i}`, race_class: "Class1", race_type: "stage_race", stages: st }));
  for (let i = 0; i < 30; i++) catalog.push({ id: `c2-od-${i}`, name: `C2 Classic ${i}`, race_class: "Class2", race_type: "single", stages: 1 });
  const sb = makeSupabase({ league_divisions, teams: [], race_pool: catalog });
  const summary = await materializeTierCalendars({
    supabase: sb, seasonId: "s4", from: FROM, dryRun: false, quotas: { 4: 20 }, seasonTransitionAt: null, ...LEGACY_MIX,
  });
  assert.ok(summary.racesInserted > 0);
  const byPool = new Map();
  for (const r of sb.state.races) byPool.set(r.league_division_id, (byPool.get(r.league_division_id) ?? 0) + 1);
  assert.deepEqual([...byPool.keys()].sort((a, b) => a - b), [40, 41, 42, 43], "kun de aktive D4-puljer har løb");
  assert.ok(sb.state.races.every((r) => r.squad === "senior"), "seniorløb skrives med squad = 'senior'");
});

// #5795: S4-kalenderen skrives FØR pensioneringen. E-H står aktive i databasen, men planen
// behandler dem som pensioneret (cutoverRetiredPoolIds). Resultatet skal være PRÆCIS den
// kalender der ville være skrevet efter pensioneringen, og retired_at må ikke røres.
test("#5795 materialize: cutoverRetiredPoolIds giver E-H 0 løb, identisk med en rigtig pensionering", async () => {
  const d4 = (retiredEH) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
    id: 40 + i, tier: 4, pool_index: i, label: `Division 4 — ${i}`, retired_at: retiredEH && i >= 4 ? "2026-09-27T20:00:00Z" : null,
  }));
  const catalog = [];
  [5, 4, 4, 4, 3].forEach((st, i) => catalog.push({ id: `c1-sr-${i}`, name: `C1 ${i}`, race_class: "Class1", race_type: "stage_race", stages: st }));
  for (let i = 0; i < 30; i++) catalog.push({ id: `c2-od-${i}`, name: `C2 Classic ${i}`, race_class: "Class2", race_type: "single", stages: 1 });
  const args = { seasonId: "s4", from: FROM, dryRun: false, quotas: { 4: 20 }, seasonTransitionAt: null, ...LEGACY_MIX };

  const projected = makeSupabase({ league_divisions: d4(false), teams: [], race_pool: catalog });
  await materializeTierCalendars({ supabase: projected, ...args, cutoverRetiredPoolIds: [44, 45, 46, 47] });
  const real = makeSupabase({ league_divisions: d4(true), teams: [], race_pool: catalog });
  await materializeTierCalendars({ supabase: real, ...args });

  const pools = (sb) => [...new Set(sb.state.races.map((r) => r.league_division_id))].sort((a, b) => a - b);
  assert.deepEqual(pools(projected), [40, 41, 42, 43], "kun D4 A-D har løb");
  const shape = (sb) => sb.state.races
    .map((r) => `${r.league_division_id}|${r.pool_race_id}|${r.name}|${r.game_day_start ?? r.game_day ?? ""}`).sort();
  assert.deepEqual(shape(projected), shape(real), "samme kalender som efter en rigtig pensionering");
  assert.ok(projected.state.league_divisions.every((d) => d.retired_at === null), "retired_at røres ikke");
});

test("#5795 materialize: cutoverRetiredPoolIds på en trups kalender kastes", async () => {
  const sb = makeSupabase({ league_divisions: [], teams: [], race_pool: [] });
  await assert.rejects(
    () => materializeTierCalendars({ supabase: sb, seasonId: "s4", from: FROM, squad: "u23", cutoverRetiredPoolIds: [1] }),
    /senior-only/,
  );
});

test("#5644 reconcile: en pensioneret pulje og en trups gruppe aktiveres aldrig af seniorens reconcile", async () => {
  const state = tier4ActivationState();
  state.league_divisions.push({ id: 90, tier: 1, pool_index: 0, label: "U23 — A", squad: "u23" });
  const sb = makeSupabase(state);
  const retired = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 9, now: FROM });
  assert.equal(retired.skipped, "retired-pool");
  const youth = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 90, now: FROM });
  assert.equal(youth.skipped, "squad-pool");
  assert.equal(sb.state.races.length, 0);
});

// ── #2251 · GT-gate + kalender-invarianter ──────────────────────────────────────

test("#2251 plan: tier 4 vælger ALDRIG Grand Tours, selv når kataloget har ledige GT'er", () => {
  // GT'er ud over div 1's behov må ikke kaskadere ned: tier 4 skal fylde sin kvote
  // med ikke-GT-løb. Katalog: 2 GT'er + rigeligt småløb.
  const tier4EligibleRows = [];
  [5, 4, 4, 4, 3].forEach((st, i) => tier4EligibleRows.push({ id: `c1-sr-${i}`, name: `C1 ${i}`, race_class: "Class1", race_type: "stage_race", stages: st }));
  // #5658: 90 endagsløb, fordi tier 4's standardkvote nu er density × løbsdatoer
  // (tierGameDayQuotasFor) og ikke den gamle, lavere konstant. Kataloget skal kunne fylde den.
  for (let i = 0; i < 90; i++) tier4EligibleRows.push({ id: `c2-od-${i}`, name: `C2 Classic ${i}`, race_class: "Class2", race_type: "single", stages: 1 });
  const catalog = [
    { id: "gt-a", name: "GT A", race_class: "TourFrance", race_type: "stage_race", stages: 21 },
    { id: "gt-b", name: "GT B", race_class: "GiroVuelta", race_type: "stage_race", stages: 21 },
    ...tier4EligibleRows,
  ];
  const t4pools = [{ id: 8, tier: 4, realManagerCount: 2 }];
  const { tierPlans } = buildTierMaterializationPlan({ pools: t4pools, catalog, from: FROM, ...LEGACY_MIX });
  const t4 = tierPlans.find((p) => p.tier === 4);
  assert.ok(t4, "tier 4 skal have en plan");
  const stagesById = new Map(catalog.map((c) => [c.id, c.stages]));
  for (const r of t4.pools[0].raceRows) {
    assert.ok((stagesById.get(r.pool_race_id) ?? 1) < 15, `GT i tier 4: ${r.pool_race_id}`);
  }
  assert.equal(t4.calendarViolations.length, 0);
  assert.equal(t4.quotaHit, true, `tier 4 skal stadig ramme kvoten (shortfall=${t4.shortfall})`);
});

test("#2251 detectCalendarViolations: GT i tier >1 + overlappende GT-rygrad flages; spredt rygrad i tier 1 er ren", () => {
  const gt = (id, gdStart) => ({
    id, stages: 21,
    stagesPlaced: Array.from({ length: 21 }, (_, k) => ({ stage_number: k + 1, game_day: gdStart + k })),
  });
  // Prod-tilstanden 5-10/7: to GT'er begge gd 0-20 i tier 4 → begge regler brudt.
  const bad = detectCalendarViolations({ tier: 4, placements: [gt("ib", 0), gt("hex", 0)] });
  assert.equal(bad.length, 2, bad.join(" · "));
  // Div 1's faktiske form (0-20 / 30-50 / 60-80): ingen brud.
  const good = detectCalendarViolations({ tier: 1, placements: [gt("a", 0), gt("b", 30), gt("c", 60)] });
  assert.deepEqual(good, []);
  // Småløb trigger aldrig.
  const small = detectCalendarViolations({ tier: 4, placements: [{ id: "s", stages: 6, stagesPlaced: [{ game_day: 0 }] }] });
  assert.deepEqual(small, []);
});

test("#2251 dryRun rapporterer calendarViolations pr. tier (tom liste når planen er ren)", async () => {
  const catalog = tier3Catalog();
  const league_divisions = [{ id: 8, tier: 4, pool_index: 0, label: "Division 4 — A" }];
  const teams = [mgrTeam("m1", 8)];
  const sb = makeSupabase({ league_divisions, teams, race_pool: catalog });
  const summary = await materializeTierCalendars({ supabase: sb, seasonId: "s1", from: FROM, dryRun: true, ...LEGACY_MIX });
  assert.ok(summary.tiers.length > 0);
  assert.ok(summary.tiers.every((t) => Array.isArray(t.calendarViolations) && t.calendarViolations.length === 0));
});

test("#2251 reconcile: kvote-override MERGES oven på defaults, så tier 1-3's selections stadig optager løb i cross-tier-dedup'en", async () => {
  // Rod-årsagen bag GT'erne i div 4: quotas = { [tier4]: X } gav tier 1-3 kvote 0 i
  // plan-genberegningen → tom selection → tom dedup → tier 4 valgte frit (GT'er først).
  const state = tier4ActivationState();
  state.league_divisions.push({ id: 1, tier: 1, pool_index: 0, label: "Division 1" });
  state.teams.push(mgrTeam("d1-m1", 1));
  state.races = [{ id: "race-d1", season_id: "s1", league_division_id: 1, pool_race_id: "eksisterende-d1" }];
  state.race_stage_schedule = [
    { race_id: "race-d1", stage_number: 1, scheduled_at: "2026-07-01T16:00:00Z", game_day: 3 },
    { race_id: "race-d1", stage_number: 2, scheduled_at: "2026-07-10T16:00:00Z", game_day: 12 },
  ];
  const sb = makeSupabase(state);
  const calls = [];
  const recording = async (args) => { calls.push(args); return { racesInserted: 0, tiers: [] }; };

  await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM, materialize: recording });
  assert.equal(calls.length, 1);
  const q = calls[0].quotas;
  // #5658: defaulten er density × et fuldt standard-vindue, ikke TIER_GAME_DAY_QUOTA.
  const fuld = tierGameDayQuotasFor(DEFAULT_CALENDAR_REAL_DAYS);
  assert.equal(q[1], fuld[1], "tier 1 skal beholde sin default-kvote i dedup-genberegningen");
  assert.equal(q[2], fuld[2]);
  assert.equal(q[3], fuld[3]);
  assert.equal(q[4], TIER_DENSITY[4] * 11, "den aktiverede tiers kvote = density × rest-dage");
});

// ── #2149 · reconcilePoolCalendarOnActivation: forward-guard ved pulje-aktivering ──
// Signup i en sovende tier 3/4-pulje gør poolHasCalendar true, men intet materialiserede
// historisk kalenderen. Reconcile'n skal materialisere KUN den ramte puljes tier — og være
// et billigt no-op i alle normale tilfælde (pulje har allerede løb / ingen aktiv sæson).

const mgrTeam = (id, pool) => ({ id, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, league_division_id: pool });

function tier4ActivationState() {
  return {
    seasons: [{ id: "s1", number: 2, status: "active", start_date: "2026-06-22" }],
    league_divisions: [
      { id: 8, tier: 4, pool_index: 0, label: "Division 4 — A" },
      // #5644: tier 4 er altid live fra S4 (#4592 A3). Søster-puljen er derfor PENSIONERET
      // her (retired_at, #4592 A2) — det er den eneste måde en D4-pulje står uden kalender.
      { id: 9, tier: 4, pool_index: 1, label: "Division 4 — B", retired_at: "2026-09-27T20:00:00Z" },
    ],
    teams: [mgrTeam("m1", 8)], // første ægte manager aktiverer pulje 8; pulje 9 er pensioneret
    race_pool: tier3Catalog(),
  };
}

test("#2149 aktivering af sovende tier-4-pulje materialiserer kalender for den pulje (søster-pulje forbliver tom)", async () => {
  const sb = makeSupabase(tier4ActivationState());
  const summary = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM, coverageOverrides: LEGACY_MIX });

  assert.equal(summary.skipped, null);
  assert.equal(summary.tier, 4);
  assert.ok(summary.racesInserted > 0, "der skal indsættes løb for den aktiverede pulje");
  assert.ok(sb.state.races.filter((r) => r.league_division_id === 8).length > 0, "pulje 8 har løb");
  assert.equal(sb.state.races.filter((r) => r.league_division_id === 9).length, 0, "pensioneret pulje 9 må IKKE få kalender (#5644)");
  // from = næste dags UTC-midnat efter now — dagens afvikling forstyrres ikke.
  assert.equal(summary.from, "2026-06-29T00:00:00.000Z");
});

test("#2149 idempotent: andet kald er no-op (has-calendar) og duplikerer intet", async () => {
  const sb = makeSupabase(tier4ActivationState());
  await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM, coverageOverrides: LEGACY_MIX });
  const racesAfterFirst = sb.state.races.length;

  const second = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM, coverageOverrides: LEGACY_MIX });
  assert.equal(second.skipped, "has-calendar");
  assert.equal(sb.state.races.length, racesAfterFirst, "ingen dubletter ved dobbelt-kald");
});

test("#2149 pulje med eksisterende kalender: no-op UDEN at røre materialiseringen", async () => {
  const state = tier4ActivationState();
  state.races = [{ id: "race-1", season_id: "s1", league_division_id: 8, pool_race_id: "ps-od-0" }];
  const sb = makeSupabase(state);
  const materializeCalls = [];
  const recording = async (args) => { materializeCalls.push(args); return { racesInserted: 0 }; };

  const summary = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM, materialize: recording });
  assert.equal(summary.skipped, "has-calendar");
  assert.equal(materializeCalls.length, 0, "precheck skal kortslutte før den tunge materialisering");
});

test("#2149 ingen aktiv sæson / ukendt pulje / null pulje: no-op uden kast", async () => {
  const noSeason = makeSupabase({ ...tier4ActivationState(), seasons: [] });
  assert.equal((await reconcilePoolCalendarOnActivation({ supabase: noSeason, poolId: 8, now: FROM })).skipped, "no-active-season");
  assert.equal(noSeason.state.races.length, 0);

  const sb = makeSupabase(tier4ActivationState());
  assert.equal((await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 9999, now: FROM })).skipped, "unknown-pool");
  assert.equal((await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: null, now: FROM })).skipped, "no-pool");
});

// #2743: en delvist fejlet sæson-transition (S2→active FØR S1→completed,
// seasonTransition.js) kan efterlade 2 rækker med status='active'. Det gamle
// .eq("status","active").maybeSingle() KASTEDE hårdt her; nu skal reconcile fortsætte
// med nyeste sæson og alarmere separat (activeSeasonLookup.js).
test("#2743: to aktive sæsoner → reconcile kaster IKKE, bruger nyeste + alarmerer via captureExceptionFn", async () => {
  const state = tier4ActivationState();
  // Mocken implementerer ikke rigtig .order() (no-op passthrough) — array-rækkefølgen
  // ER den "sorterede" rækkefølge her, ligesom andre tests i denne fil. s2 (højeste
  // number) står derfor først, så testen reelt verificerer "tag nyeste".
  state.seasons = [
    { id: "s2", number: 2, status: "active", start_date: "2026-06-22" },
    { id: "s1", number: 1, status: "active", start_date: "2026-01-01" },
  ];
  const sb = makeSupabase(state);
  const captured = [];
  const summary = await reconcilePoolCalendarOnActivation({
    supabase: sb, poolId: 8, now: FROM, coverageOverrides: LEGACY_MIX,
    captureExceptionFn: (err, ctx) => captured.push({ err, ctx }),
  });

  assert.equal(summary.skipped, null);
  assert.ok(summary.racesInserted > 0, "reconcile skal stadig gennemføre materialiseringen (mod den nyeste sæson)");
  assert.equal(captured.length, 1);
  assert.match(captured[0].err.message, /Flere aktive sæsoner fundet \(2\)/);
  assert.equal(captured[0].ctx.tags.cron, "reconcile-pool-calendar-on-activation");
});

test("#2149 midt-sæson-aktivering afkortes til de-facto sæson-slut (ingen etaper efter sidste eksisterende etape)", async () => {
  // Ejer-krav 4/7: alle divisioner slutter deres kalender SAMME dag. En pulje aktiveret midt i
  // sæsonen skal derfor kun have rest-horisonten — ikke materializerens fulde 28-dages default.
  const state = tier4ActivationState();
  state.league_divisions.push({ id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" });
  state.teams.push(mgrTeam("m2", 4));
  state.races = [{ id: "race-d3", season_id: "s1", league_division_id: 4, pool_race_id: "eksisterende-d3" }];
  // Eksisterende sæson slutter 2026-07-10 (sidste planlagte etape).
  state.race_stage_schedule = [
    { race_id: "race-d3", stage_number: 1, scheduled_at: "2026-07-01T16:00:00Z", game_day: 10 },
    { race_id: "race-d3", stage_number: 2, scheduled_at: "2026-07-10T16:00:00Z", game_day: 40 },
  ];
  const sb = makeSupabase(state);

  const summary = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM, coverageOverrides: LEGACY_MIX }); // now=28/6 → from=29/6
  assert.equal(summary.skipped, null);
  assert.equal(summary.realDays, 11, "29/6 → 10/7 = 11 rest-dage");
  assert.equal(summary.tiers[0].quota, TIER_DENSITY[4] * 11, "kvote = density × 11 rest-dage (D4 hævet til 3 pr. 3/9, #4270)");
  assert.ok(summary.racesInserted > 0);

  const insertedRaceIds = new Set(sb.state.races.filter((r) => r.league_division_id === 8).map((r) => r.id));
  const seasonEnd = Date.parse("2026-07-10T23:59:59Z");
  for (const s of sb.state.race_stage_schedule.filter((s) => insertedRaceIds.has(s.race_id))) {
    assert.ok(Date.parse(s.scheduled_at) <= seasonEnd, `etape ${s.scheduled_at} ligger efter sæson-slut 10/7`);
  }
});

test("#2149 aktivering på/efter sæsonens sidste dag: no-op (season-ending) i stedet for 0-dages kalender", async () => {
  const state = tier4ActivationState();
  state.races = [{ id: "race-d3", season_id: "s1", league_division_id: 4, pool_race_id: "eksisterende-d3" }];
  state.race_stage_schedule = [{ race_id: "race-d3", stage_number: 1, scheduled_at: "2026-06-29T16:00:00Z", game_day: 1 }];
  const sb = makeSupabase(state);

  const summary = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM }); // from=29/6 = sidste dag
  assert.equal(summary.skipped, "season-ending");
  assert.equal(sb.state.races.filter((r) => r.league_division_id === 8).length, 0, "ingen kalender de sidste dage af sæsonen");
});

test("#2149 sovende pulje der STADIG er managerløs: materializeren gater selv (0 løb indsat)", async () => {
  // Defensivt hjørne: kaldes reconcile'n for en pulje uden ægte manager (fx race mellem
  // insert og læsning), holder poolHasCalendar-gaten i materializeren stadig — intet indsættes.
  // #5644: tier 4 er altid live fra S4 (#4592 A3), så det sovende hjørne findes kun i tier 3.
  const state = tier4ActivationState();
  state.league_divisions = [{ id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" }];
  state.teams = []; // ingen managere overhovedet
  const sb = makeSupabase(state);
  const summary = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 4, now: FROM });
  assert.equal(summary.skipped, null, "reconcile'n når materialiseringen");
  assert.equal(summary.racesInserted, 0, "poolHasCalendar-gaten holder — 0 løb");
  assert.equal(sb.state.races.length, 0);
});

// ── #2276 · prestige-kaskade brudt i Div 4 — klasse-whitelist + cross-tier dedup + pool-signatur ──

function fullCascadeCatalog() {
  const rows = [];
  rows.push({ id: "gt-tdf", name: "Tour de France", race_class: "TourFrance", race_type: "stage_race", stages: 21 });
  rows.push({ id: "gt-giro", name: "Giro d'Italia", race_class: "GiroVuelta", race_type: "stage_race", stages: 21 });
  rows.push({ id: "gt-vuelta", name: "Vuelta a España", race_class: "GiroVuelta", race_type: "stage_race", stages: 21 });
  ["Paris-Roubaix", "Milano-Sanremo", "Ronde van Vlaanderen", "Liège-Bastogne-Liège", "Il Lombardia"].forEach((name, i) =>
    rows.push({ id: `mon-${i}`, name, race_class: "Monuments", race_type: "single", stages: 1 }));
  for (let i = 0; i < 6; i++) rows.push({ id: `owta-${i}`, name: `OWT-A ${i}`, race_class: "OtherWorldTourA", race_type: "single", stages: 1 });
  for (let i = 0; i < 30; i++) rows.push({ id: `owtb-${i}`, name: `OWT-B ${i}`, race_class: "OtherWorldTourB", race_type: "single", stages: 1 });
  for (let i = 0; i < 30; i++) rows.push({ id: `owtc-${i}`, name: `OWT-C ${i}`, race_class: "OtherWorldTourC", race_type: "single", stages: 1 });
  for (let i = 0; i < 40; i++) rows.push({ id: `ps-${i}`, name: `ProSeries ${i}`, race_class: "ProSeries", race_type: "single", stages: 1 });
  for (let i = 0; i < 40; i++) rows.push({ id: `c1-${i}`, name: `Class1 ${i}`, race_class: "Class1", race_type: "single", stages: 1 });
  for (let i = 0; i < 60; i++) rows.push({ id: `c2-${i}`, name: `Class2 ${i}`, race_class: "Class2", race_type: "single", stages: 1 });
  return rows;
}

const cascadePools = [
  { id: 101, tier: 1, realManagerCount: 10 },
  { id: 201, tier: 2, realManagerCount: 10 }, { id: 202, tier: 2, realManagerCount: 10 },
  { id: 301, tier: 3, realManagerCount: 10 }, { id: 302, tier: 3, realManagerCount: 10 },
  { id: 401, tier: 4, realManagerCount: 10 }, { id: 402, tier: 4, realManagerCount: 10 }, { id: 403, tier: 4, realManagerCount: 10 },
];

test("#2276 invariant 1: klasse-whitelist pr. tier — tier 2/3/4 får ALDRIG Monuments/GrandTour/OtherWorldTourA", () => {
  const { tierPlans } = buildTierMaterializationPlan({ pools: cascadePools, catalog: fullCascadeCatalog(), from: FROM });
  for (const tp of tierPlans) {
    if (tp.tier === 1) continue;
    const allowed = new Set(TIER_CLASS_WHITELIST[tp.tier]);
    for (const pool of tp.pools) {
      for (const r of pool.raceRows) {
        assert.ok(allowed.has(r.race_class), `tier ${tp.tier} pool ${pool.leagueDivisionId}: ulovlig klasse ${r.race_class} (${r.name})`);
      }
    }
    assert.equal(tp.calendarViolations.length, 0, `tier ${tp.tier} violations: ${tp.calendarViolations.join(" · ")}`);
  }
});

test("#2276 invariant 2: cross-tier dedup — intet løbsnavn optræder i to tiers samme sæson", () => {
  const { tierPlans } = buildTierMaterializationPlan({ pools: cascadePools, catalog: fullCascadeCatalog(), from: FROM });
  const nameToTiers = new Map();
  for (const tp of tierPlans) {
    const namesInTier = new Set(tp.pools[0].raceRows.map((r) => r.name));
    for (const name of namesInTier) {
      if (!nameToTiers.has(name)) nameToTiers.set(name, new Set());
      nameToTiers.get(name).add(tp.tier);
    }
  }
  for (const [name, tiersSet] of nameToTiers) {
    assert.equal(tiersSet.size, 1, `løb "${name}" optræder i flere tiers: ${[...tiersSet].join(",")}`);
  }
});

test("#2276 invariant 2b: detectCalendarViolations flager et løbsnavn genbrugt fra en højere tier", () => {
  const placements = [{ id: "dup-1", stages: 1, stagesPlaced: [{ stage_number: 1, game_day: 0 }] }];
  const catalogById = new Map([["dup-1", { name: "Il Lombardia", race_class: "Class1" }]]);
  const violations = detectCalendarViolations({
    tier: 4, placements, catalogById, usedRaceNamesBeforeTier: new Set(["Il Lombardia"]),
  });
  assert.ok(violations.some((v) => v.includes("#2276 cross-tier dedup")), violations.join(" · "));
});

test("#2276 invariant 3: alle puljer i en division får identisk kalender-signatur (navn+game_day+stages)", () => {
  const { tierPlans } = buildTierMaterializationPlan({ pools: cascadePools, catalog: fullCascadeCatalog(), from: FROM });
  for (const tp of tierPlans) {
    assert.equal(detectPoolSignatureMismatch({ tier: tp.tier, pools: tp.pools }).length, 0, `tier ${tp.tier} puljer divergerer`);
  }
});

test("#2276 invariant 3b: detectPoolSignatureMismatch flager en pulje med afvigende raceRows", () => {
  const pools4 = [
    { leagueDivisionId: 1, raceRows: [{ pool_race_id: "a", name: "A", game_day_start: 0, stages: 1 }] },
    { leagueDivisionId: 2, raceRows: [{ pool_race_id: "a", name: "A", game_day_start: 5, stages: 1 }] },
  ];
  const violations = detectPoolSignatureMismatch({ tier: 4, pools: pools4 });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /#2276 identical-pools invariant/);
});

test("#2276 reconcile: aktivering af en enkelt tier-4-pulje senere respekterer allerede-materialiserede tier 1-3-navne (usedRaceNames seedet fra DB)", async () => {
  // Simulerer prod-scenariet: tier 1-3 er allerede materialiseret (races i DB); tier 4
  // aktiveres separat via reconcilePoolCalendarOnActivation, som IKKE har tier 1-3's
  // selection i hukommelsen — kun usedRaceNames seedet fra eksisterende DB-rækker forhindrer
  // at tier 4 vælger et navn der allerede kører i en højere tier.
  const catalog = fullCascadeCatalog();
  const divisions = [
    { id: 101, tier: 1 }, { id: 201, tier: 2 }, { id: 301, tier: 3 }, { id: 401, tier: 4 },
  ];
  const teams = divisions.map((d) => ({ league_division_id: d.id, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }));
  // Tier 1 har allerede fået Il Lombardia (Monuments) materialiseret.
  const existingRaces = [{ id: "existing-1", season_id: "s1", league_division_id: 101, pool_race_id: "mon-4", name: "Il Lombardia" }];
  const state = { league_divisions: divisions, teams, race_pool: catalog, races: existingRaces, race_stage_profiles: [], race_stage_schedule: [] };
  const sb = makeSupabase(state);
  const summary = await materializeTierCalendars({ supabase: sb, seasonId: "s1", from: FROM, tiers: [4], dryRun: false, realDays: 28, ...LEGACY_MIX });
  const tier4Names = new Set(sb.state.races.filter((r) => r.league_division_id === 401).map((r) => r.name));
  assert.ok(!tier4Names.has("Il Lombardia"), "tier 4 må ikke vælge et navn allerede brugt i tier 1");
  assert.equal(summary.tiers.find((t) => t.tier === 4)?.calendarViolations?.length ?? 0, 0);
});

test("#2276 rest-af-sæson override: buildTierMaterializationPlan tager eksplicit density/quota-override for ét tier uden at røre andre tiers' design-defaults", () => {
  const overrideRealDays = 16; // forkortet vindue (reparationsdag+1..sæson-slut)
  const overrideDensity = 3;
  const { tierPlans } = buildTierMaterializationPlan({
    pools: cascadePools, catalog: fullCascadeCatalog(), from: FROM,
    realDays: overrideRealDays,
    quotas: { ...TIER_GAME_DAY_QUOTA, 4: overrideDensity * overrideRealDays },
    density: { 1: 5, 2: 4, 3: 3, 4: overrideDensity },
    ...LEGACY_MIX,
  });
  const tier4 = tierPlans.find((t) => t.tier === 4);
  const tier3 = tierPlans.find((t) => t.tier === 3);
  // kvote = density × vinduesdage (48 for tier 4 i #2276-scenariet: 3 × 16).
  assert.equal(tier4.quota, overrideDensity * overrideRealDays);
  assert.equal(tier4.density, overrideDensity);
  assert.ok(tier4.load.every((x) => x === overrideDensity), `tier 4 tæthed ikke ${overrideDensity} hver dag: ${tier4.load.join(",")}`);
  // andre tiers uændrede design-defaults (tier 3 kører stadig tæthed 3 / kvote 84, IKKE 16-dages-vinduet).
  assert.equal(tier3.quota, TIER_GAME_DAY_QUOTA[3]);
  assert.equal(tier3.density, 3);
  // #2276-invarianter (klasse-whitelist, cross-tier-dedup, identisk pulje-signatur) håndhæves stadig.
  assert.equal(tier4.calendarViolations.length, 0, tier4.calendarViolations.join(" · "));
  const allowed4 = new Set(TIER_CLASS_WHITELIST[4]);
  for (const r of tier4.pools[0].raceRows) assert.ok(allowed4.has(r.race_class), `ulovlig klasse ${r.race_class} i override-plan`);
});

test("#2276 rest-af-sæson override: materializeTierCalendars respekterer density-parameteren og slutdatoen ligger inden for vinduet", async () => {
  const overrideRealDays = 10;
  const overrideDensity = 3;
  const divisions = [
    { id: 101, tier: 1 }, { id: 201, tier: 2 }, { id: 301, tier: 3 },
    { id: 401, tier: 4 }, { id: 402, tier: 4 },
  ];
  const teams = divisions.map((d) => ({ league_division_id: d.id, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }));
  const state = { league_divisions: divisions, teams, race_pool: fullCascadeCatalog(), races: [], race_stage_profiles: [], race_stage_schedule: [] };
  const sb = makeSupabase(state);
  const summary = await materializeTierCalendars({
    supabase: sb, seasonId: "s1", from: FROM, tiers: [4], dryRun: false,
    realDays: overrideRealDays,
    quotas: { ...TIER_GAME_DAY_QUOTA, 4: overrideDensity * overrideRealDays },
    density: { 1: 5, 2: 4, 3: 3, 4: overrideDensity },
    ...LEGACY_MIX,
  });
  const tier4Line = summary.tiers.find((t) => t.tier === 4);
  assert.equal(tier4Line.quota, overrideDensity * overrideRealDays);
  assert.equal(tier4Line.calendarViolations.length, 0);
  // buildScheduleRows planlægger real_day 0..realDays-1 på from+1..from+realDays (real_day+1
  // dage efter `from`) — windowEnd er derfor from + (realDays+1) dage.
  const scheduled = sb.state.race_stage_schedule.map((s) => new Date(s.scheduled_at).getTime());
  const windowEnd = new Date(FROM.getTime() + (overrideRealDays + 1) * 86_400_000).getTime();
  assert.ok(scheduled.every((t) => t < windowEnd), "en etape-tid ligger uden for det forkortede vindue");
  // begge tier 4-puljer får identisk kalender (invariant 3).
  const pool401 = sb.state.races.filter((r) => r.league_division_id === 401).map((r) => r.name).sort();
  const pool402 = sb.state.races.filter((r) => r.league_division_id === 402).map((r) => r.name).sort();
  assert.deepEqual(pool401, pool402);
});

// ── #3327/#3328 · dækningsgarantier — genereringen fejler HØJLYDT, aldrig stille underdækning ──

// D2-lignende katalog (tier 2-whitelist: OtherWorldTourB/ProSeries/OtherWorldTourC), rigeligt
// forsynet med alt UNDTAGEN brosten-arketyper (cobbled_classic/cobbled_tour) — INGEN
// cobbles-etaper er mulige uanset hvad selection vælger. Klasse↔længde-bånd overholdes
// (ProSeries 3-5, WorldTour B/C 6-8), så #3328-båndet ikke selv trigger violations her.
function d2CatalogWithoutCobbles() {
  const rows = [];
  for (let i = 0; i < 20; i++) rows.push({ id: `ps-flat-${i}`, name: `PS Flat ${i}`, race_class: "ProSeries", race_type: "single", stages: 1, terrain_archetype: "flat_sprint" });
  for (let i = 0; i < 20; i++) rows.push({ id: `ps-hilly-${i}`, name: `PS Hilly ${i}`, race_class: "ProSeries", race_type: "single", stages: 1, terrain_archetype: "hilly_classic" });
  for (let i = 0; i < 5; i++) rows.push({ id: `ps-itt-${i}`, name: `PS ITT ${i}`, race_class: "ProSeries", race_type: "single", stages: 1, terrain_archetype: "itt_classic" });
  for (let i = 0; i < 30; i++) rows.push({ id: `ps-sr-${i}`, name: `PS Tour ${i}`, race_class: "ProSeries", race_type: "stage_race", stages: 4, terrain_archetype: "balanced_week" });
  for (let i = 0; i < 10; i++) rows.push({ id: `ps-ht-${i}`, name: `PS Hilly Tour ${i}`, race_class: "ProSeries", race_type: "stage_race", stages: 4, terrain_archetype: "hilly_tour" });
  for (let i = 0; i < 10; i++) rows.push({ id: `owb-sr-${i}`, name: `OWB Tour ${i}`, race_class: "OtherWorldTourB", race_type: "stage_race", stages: 7, terrain_archetype: "mountain_tour" });
  for (let i = 0; i < 10; i++) rows.push({ id: `owc-sr-${i}`, name: `OWC Tour ${i}`, race_class: "OtherWorldTourC", race_type: "stage_race", stages: 7, terrain_archetype: "sprinters_week" });
  return rows;
}

test("#3327 dryRun: en brosten-fri katalog-tier rapporterer coverageStats + calendarViolations, kaster IKKE (dryRun=true)", async () => {
  const league_divisions = [{ id: 2, tier: 2, pool_index: 0, label: "Division 2 — A" }, { id: 3, tier: 2, pool_index: 1, label: "Division 2 — B" }];
  const teams = [mgrTeam("m1", 2), mgrTeam("m2", 3)];
  const sb = makeSupabase({ league_divisions, teams, race_pool: d2CatalogWithoutCobbles() });

  const summary = await materializeTierCalendars({ supabase: sb, seasonId: "s1", from: FROM, dryRun: true });
  const tier2Line = summary.tiers.find((t) => t.tier === 2);
  assert.ok(tier2Line, "tier 2 skal have en rapport-linje");
  assert.equal(tier2Line.coverageStats.familyCounts.cobbles, 0, "intet cobbled_classic/cobbled_tour i kataloget → 0 brosten-etaper");
  assert.ok(
    tier2Line.calendarViolations.some((v) => v.includes('terræn-familie "cobbles"') && v.includes("#3327")),
    tier2Line.calendarViolations.join(" · "),
  );
  // dryRun rapporterer, men SKRIVER intet og kaster intet.
  assert.equal(summary.racesInserted, 0);
});

test("#3327 apply: samme brosten-fri kalender NÆGTES appliet (dryRun=false kaster højlydt, ingen stille underdækning)", async () => {
  const league_divisions = [{ id: 2, tier: 2, pool_index: 0, label: "Division 2 — A" }, { id: 3, tier: 2, pool_index: 1, label: "Division 2 — B" }];
  const teams = [mgrTeam("m1", 2), mgrTeam("m2", 3)];
  const sb = makeSupabase({ league_divisions, teams, race_pool: d2CatalogWithoutCobbles() });

  await assert.rejects(
    materializeTierCalendars({ supabase: sb, seasonId: "s1", from: FROM, dryRun: false }),
    /terræn-familie "cobbles".*#3327/,
  );
  // Intet blev skrevet — refusal-gaten er FØR nogen insert.
  assert.equal(sb.state.races.length, 0);
});

test("#3328 apply: en klasse↔længde-bånd-brydende plan (band-filter omgået via forceTiers/allowedClasses=null) nægtes appliet", async () => {
  // Byg et rent tier-2-katalog der OPFYLDER #3327's dækningsgarantier fint, men indeholder
  // en ProSeries-etapeløb på 8 etaper — over #3328's ProSeries-bånd [3,5]. classStageLengthBand
  // filtrerer den fra i SELECTION, så vi tvinger den ind via en direkte raceRows-konstruktion
  // for at bevise at detectCoverageViolations selv (defense-in-depth) fanger et brud, hvis
  // en fremtidig selection-ændring nogensinde skulle lade den slippe igennem.
  const { computeTierCoverageStats, detectCoverageViolations, CLASS_STAGE_LENGTH_BAND } = await import("./tierCalendarGuarantees.js");
  const raceRows = [
    { pool_race_id: "ps-8", race_class: "ProSeries", race_type: "stage_race", stages: 8 },
  ];
  const profilesByPoolRaceId = new Map([["ps-8", Array.from({ length: 8 }, () => ({ profile_type: "flat" }))]]);
  const stats = computeTierCoverageStats({ raceRows, profilesByPoolRaceId, classStageLengthBand: CLASS_STAGE_LENGTH_BAND });
  const violations = detectCoverageViolations({ tier: 2, stats, oneDayShareMin: {}, terrainFamilyMin: {}, mountainFreeMin: {} });
  assert.ok(violations.some((v) => v.includes("klasse↔længde-bånd brudt") && v.includes("ps-8") && v.includes("#3328")), violations.join(" · "));
});

// ── #3469 (ejer-fund 8/8): downstreamProtectedArchetypes — cross-tier integrationstest ──
// Rod-årsag: D2 (processeres FØR D3/D4) havde rigeligt budget til at tage MERE end sin
// egen cobbled_tour-reservation, og sultede D4's tilsvarende reservation tavst (kataloget
// rummer kun 4 cobbled_tour i alt, 1 pr. tier). buildTierMaterializationPlan skal nu selv
// beregne + videresende downstreamProtectedArchetypes, så den ØVERSTE af to tiers der
// begge reserverer samme arketype IKKE dobbelt-dypper.
function crossTierScarceCatalog() {
  const rows = [];
  for (let i = 0; i < 30; i++) rows.push({ id: `ps-big-${i}`, name: `Stort ${i}`, race_class: "ProSeries", race_type: "stage_race", stages: 5 });
  for (let i = 0; i < 30; i++) rows.push({ id: `ps-od-${i}`, name: `Endags ${i}`, race_class: "ProSeries", race_type: "single", stages: 1 });
  // KUN 2 cobbled_tour i hele kataloget, delt mellem to tiers der HVER reserverer 1 —
  // efterligner det rigtige katalogs knaphed (4 cobbled_tour, 4 tiers, 1 hver).
  rows.push({ id: "ps-cob-1", name: "Brostensløb 1", race_class: "ProSeries", race_type: "stage_race", stages: 3, terrain_archetype: "cobbled_tour" });
  rows.push({ id: "ps-cob-2", name: "Brostensløb 2", race_class: "ProSeries", race_type: "stage_race", stages: 3, terrain_archetype: "cobbled_tour" });
  return rows;
}

test("#3469 cross-tier arketype-knaphed: en øvre tier med rigeligt budget sulter IKKE en nedre tiers reservation af samme arketype", () => {
  const pools2 = [
    { id: 10, tier: 2, realManagerCount: 8 },
    { id: 11, tier: 3, realManagerCount: 8 },
  ];
  const { tierPlans } = buildTierMaterializationPlan({
    pools: pools2, catalog: crossTierScarceCatalog(), from: FROM,
    archetypeReservations: { 2: { cobbled_tour: 1 }, 3: { cobbled_tour: 1 } },
    oneDayShareTargets: {}, classStageLengthBand: null, priorityArchetypes: null,
  });
  const tier2 = tierPlans.find((t) => t.tier === 2);
  const tier3 = tierPlans.find((t) => t.tier === 3);
  const cobbledCount = (tp) => tp.pools[0].raceRows.filter((r) => r.pool_race_id === "ps-cob-1" || r.pool_race_id === "ps-cob-2").length;
  assert.equal(cobbledCount(tier2), 1, "tier 2 (processeres først) skal kun tage SIN egen reservation, ikke begge");
  assert.equal(cobbledCount(tier3), 1, "tier 3's egen reservation skal stadig kunne opfyldes — intet dobbelt-dyp fra tier 2");
});

test("#3469 nedre tier (ingen senere tier reserverer arketypen) kan stadig frit tage mere end sin egen reservation", () => {
  // Modstykke til testen ovenfor: en tier der er den SIDSTE til at reservere en arketype
  // (her: kun tier 4 reserverer cobbled_tour) skal IKKE begrænses — intet nedstrøms at
  // beskytte. Regressionsvagt mod at "downstreamProtectedArchetypes" fejlagtigt anvendes
  // for bredt (det brød oprindeligt D4's egen kvote-udfyldning under implementeringen).
  const pools2 = [{ id: 40, tier: 4, realManagerCount: 8 }];
  const { tierPlans } = buildTierMaterializationPlan({
    pools: pools2, catalog: crossTierScarceCatalog(), from: FROM,
    // #5658: kvoten er låst eksplicit. Testen handler om reservationen, ikke kvoten, og
    // fixturens etapelængder (5 og 3) giver kun plads til begge brostensløb når resten af
    // kvoten går op i femmere. Standardkvoten er nu density × løbsdatoer.
    quotas: { 4: 56 },
    archetypeReservations: { 4: { cobbled_tour: 1 } },
    oneDayShareTargets: {}, classStageLengthBand: null, priorityArchetypes: null,
    classWhitelist: { 4: null },
  });
  const tier4 = tierPlans.find((t) => t.tier === 4);
  const cobbledCount = tier4.pools[0].raceRows.filter((r) => r.pool_race_id === "ps-cob-1" || r.pool_race_id === "ps-cob-2").length;
  assert.equal(cobbledCount, 2, "den eneste tier der reserverer arketypen skal frit kunne tage begge — intet nedstrøms at beskytte");
});

// ---------------------------------------------------------------------------
// #3990 — seasons.race_days_total materialiseres sammen med kalenderen.
// ---------------------------------------------------------------------------

function raceDaysState() {
  const catalog = tier3Catalog();
  const league_divisions = [{ id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" }];
  const mgr = (id) => ({ id, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, league_division_id: 4 });
  return {
    league_divisions,
    teams: [mgr("a1"), mgr("a2"), mgr("a3")],
    race_pool: catalog,
    // Schema-defaulten, præcis som sæson 3 stod i prod 20/8 før fixet.
    seasons: [{ id: "s1", number: 3, status: "upcoming", race_days_total: 60, race_days_completed: 0 }],
  };
}

test("#3990 apply: race_days_total materialiseres fra kalenderen (28), ikke schema-defaulten (60)", async () => {
  const sb = makeSupabase(raceDaysState());

  const summary = await materializeTierCalendars({
    supabase: sb, seasonId: "s1", seasonStartDate: "2026-06-22", from: FROM, dryRun: false, ...LEGACY_MIX,
  });

  assert.ok(summary.racesInserted > 0, "forudsætning: der skal indsættes løb");
  assert.equal(summary.raceDaysTotalError, undefined, "recompute må ikke fejle");

  const faktiskeDage = new Set(sb.state.races.map((r) => r.game_day_start)).size;
  const season = sb.state.seasons.find((s) => s.id === "s1");
  assert.equal(season.race_days_total, faktiskeDage, "race_days_total skal spejle kalenderens distinkte løbsdage");
  assert.equal(season.race_days_total, 28, "S3-invarianten: 28 kalenderdage");
  assert.notEqual(season.race_days_total, 60, "schema-defaulten må ikke overleve materialiseringen");
  // Ingen løb er kørt endnu — completed skal stå på 0, ikke arve totalen.
  assert.equal(season.race_days_completed, 0);
});

test("#3990 dryRun rører ALDRIG seasons-rækken", async () => {
  const sb = makeSupabase(raceDaysState());

  await materializeTierCalendars({
    supabase: sb, seasonId: "s1", seasonStartDate: "2026-06-22", from: FROM, dryRun: true, ...LEGACY_MIX,
  });

  assert.equal(sb.state.seasons.find((s) => s.id === "s1").race_days_total, 60, "dryRun skriver intet");
});

test("#3990 fail-safe: en fejlende seasons-skrivning vælter ikke kalender-materialiseringen", async () => {
  const sb = makeSupabase({ ...raceDaysState(), __updateThrows: "seasons" });

  const summary = await materializeTierCalendars({
    supabase: sb, seasonId: "s1", seasonStartDate: "2026-06-22", from: FROM, dryRun: false, ...LEGACY_MIX,
  });

  assert.ok(summary.racesInserted > 0, "kalenderen skal stå selvom race-day-recompute fejler");
  assert.match(summary.raceDaysTotalError ?? "", /race_days/, "fejlen skal rapporteres på summary");
});


// ── #4075: invariant 4 (within-tier navne-dedup) + invariant 5 (GT-arketype) ──
test("#4075 detectCalendarViolations: samme navn to gange i SAMME tier flages", () => {
  const catalogById = new Map([
    ["a", { name: "Giro della Penisola", race_class: "GiroVuelta", terrain_archetype: "grand_tour" }],
    ["b", { name: "Giro della Penisola", race_class: "GiroVuelta", terrain_archetype: "grand_tour" }],
  ]);
  const pl = (id) => ({ id, stages: 5, stagesPlaced: [{ game_day: 0 }] });
  const v = detectCalendarViolations({ tier: 1, placements: [pl("a"), pl("b")], catalogById });
  assert.ok(v.some((x) => x.includes("#4075 within-tier dedup")), v.join(" · "));
});

test("#4075 detectCalendarViolations: GT-klasse uden grand_tour-arketype flages", () => {
  const catalogById = new Map([
    ["ok", { name: "Tour", race_class: "TourFrance", terrain_archetype: "grand_tour" }],
    ["bad", { name: "Vuelta", race_class: "GiroVuelta", terrain_archetype: null }],
  ]);
  const pl = (id) => ({ id, stages: 5, stagesPlaced: [{ game_day: 0 }] });
  const v = detectCalendarViolations({ tier: 1, placements: [pl("ok"), pl("bad")], catalogById });
  assert.equal(v.length, 1, v.join(" · "));
  assert.ok(v[0].includes("grand_tour archetype"), v[0]);
});


test("#4075 materialize: pensionerede katalog-rækker (retired_at) er usynlige for selektionen", async () => {
  const catalog = fullCatalog();
  // Den gamle 21-etapers Giro er pensioneret — kun den nye 18-etapers må vælges.
  catalog.push({ id: "gt-1-old", name: "Giro", race_class: "GiroVuelta", race_type: "stage_race", stages: 21, terrain_archetype: "grand_tour", retired_at: "2026-08-21T12:00:00Z" });
  const league_divisions = [{ id: 1, tier: 1, pool_index: 0, label: "Division 1" }];
  const teams = [mgrTeam("m1", 1)];
  const sb = makeSupabase({ league_divisions, teams, race_pool: catalog });
  const summary = await materializeTierCalendars({ supabase: sb, seasonId: "s1", from: FROM, dryRun: true, ...LEGACY_MIX });
  const t1 = summary.tiers.find((t) => t.tier === 1);
  assert.ok(t1, "tier 1 er i planen");
  // dry-run-summary bærer ikke raceRows — verificér i stedet at katalog-læsningen
  // (samme query-form som materializeTierCalendars bruger) filtrerer pensionerede.
  const { data: catalogSeen } = await sb.from("race_pool").select("id").is("retired_at", null).range(0, 999);
  const seen = new Set(catalogSeen.map((c) => c.id));
  assert.ok(!seen.has("gt-1-old"), "pensioneret række er filtreret fra katalog-læsningen");
  assert.ok(seen.has("gt-1"), "den aktive Giro er stadig i kataloget");
});


// ── #5330: seniorlæseren filtrerer på squad ────────────────────────────────────
// race_pool rummer efter #4620/#5262 også U23- og juniorløb. Seniorkalenderen skal
// være BIT-IDENTISK før og efter de rækker findes — derfor køres den samme
// materialisering to gange: én gang mod et rent seniorkatalog, én gang mod det samme
// katalog plus ungdomsrækker, og de to resultater sammenlignes række for række.
// Ungdomsrækker der ER attraktive for Div 3's selektion (ProSeries/Class1), så en
// manglende filtrering beviseligt ville ændre kalenderen — se kontrol-assertionen.
const YOUTH_ROWS = [
  { id: "u23-ps-od-0", name: "U23 PS OD 0", race_class: "ProSeries", race_type: "single", stages: 1, squad: "u23" },
  { id: "u23-ps-sr-0", name: "U23 PS 0", race_class: "ProSeries", race_type: "stage_race", stages: 5, squad: "u23" },
  { id: "u23-c1-od-0", name: "U23 C1 OD 0", race_class: "Class1", race_type: "single", stages: 1, squad: "u23" },
  { id: "jr-ps-od-0", name: "Junior PS OD 0", race_class: "ProSeries", race_type: "single", stages: 1, squad: "junior" },
  { id: "jr-c1-sr-0", name: "Junior C1 0", race_class: "Class1", race_type: "stage_race", stages: 4, squad: "junior" },
];

const seniorRaceFingerprint = (sb) => sb.state.races
  .map((r) => `${r.league_division_id}|${r.pool_race_id}|${r.name}|${r.race_type}|${r.stages}`)
  .sort();

// Div 3 alene: fullCatalog()'s tre 21-etapers GT'er har ingen date_text og ville
// overlappe i Div 1 (samme fallback-sti som #3470-testene). Tier 3 har ingen GT'er,
// så apply-gaten er ren — og det er netop ProSeries/Class1-udvalget ungdomsrækkerne
// konkurrerer om.
async function materializeDiv3WithCatalog(catalog) {
  const league_divisions = [
    { id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" },
    { id: 5, tier: 3, pool_index: 1, label: "Division 3 — B" },
  ];
  const teams = [mgrTeam("a1", 4), mgrTeam("a2", 4), mgrTeam("b1", 5), mgrTeam("b2", 5)];
  const sb = makeSupabase({ league_divisions, teams, race_pool: catalog });
  await materializeTierCalendars({
    supabase: sb, seasonId: "s1", seasonStartDate: "2026-06-22", from: FROM, tiers: [3], dryRun: false, ...LEGACY_MIX,
  });
  return sb;
}

test("#5330 materialize: U23-/juniorrækker i race_pool er usynlige for seniorselektionen", async () => {
  const seniorOnly = fullCatalog().map((c) => ({ ...c, squad: "senior" }));
  const withYouth = [...seniorOnly, ...YOUTH_ROWS.map((r) => ({ ...r }))];
  // Kontrol: de SAMME ekstra løb mærket 'senior' SKAL ændre kalenderen. Uden den
  // assertion kunne testen bestå fordi rækkerne var uinteressante, ikke fordi de blev
  // filtreret fra.
  const asSenior = [...seniorOnly, ...YOUTH_ROWS.map((r) => ({ ...r, squad: "senior" }))];

  const before = await materializeDiv3WithCatalog(seniorOnly);
  const after = await materializeDiv3WithCatalog(withYouth);
  const control = await materializeDiv3WithCatalog(asSenior);

  assert.ok(before.state.races.length > 0, "fixturen skal faktisk materialisere løb");
  const youthIds = new Set(YOUTH_ROWS.map((r) => r.id));
  assert.equal(
    after.state.races.filter((r) => youthIds.has(r.pool_race_id)).length, 0,
    "ingen U23-/juniorløb må materialiseres i seniorkalenderen",
  );
  assert.deepEqual(
    seniorRaceFingerprint(after), seniorRaceFingerprint(before),
    "seniorkalenderen skal være identisk før og efter ungdomsrækkerne findes i race_pool",
  );
  assert.notDeepEqual(
    seniorRaceFingerprint(control), seniorRaceFingerprint(before),
    "kontrol: som seniorrækker ville de samme løb ændre kalenderen — testen har tænder",
  );
});

test("#5330 materialize: NULL squad (og en race_pool uden squad-kolonne) tæller som senior", async () => {
  // Rækker helt UDEN feltet = skemaet før #5262's migration. Kataloget skal være
  // uændret synligt — det er hele bagudkompatibiliteten.
  const noColumn = await materializeDiv3WithCatalog(fullCatalog());
  const explicitNull = await materializeDiv3WithCatalog(fullCatalog().map((c) => ({ ...c, squad: null })));
  assert.ok(noColumn.state.races.length > 0, "katalog uden squad-kolonne skal stadig give en kalender");
  assert.deepEqual(
    seniorRaceFingerprint(explicitNull), seniorRaceFingerprint(noColumn),
    "squad=NULL skal behandles præcis som en række uden feltet",
  );
});

// ── #5272 · reconcile giver materializeren et LØBSDAGS-mål ────────────────────────────
// Kalenderdagene har altid været afkortet til sæson-slut (#2149 ovenfor), men
// løbsdags-aksen (`game_day`) har været et rent søgeresultat. En pulje der vågner på dag
// 18 af 28 fik derfor en anden udviklingstakt end alle andre i divisionen. Målet er
// sæsonens antal løbsdage MINUS de allerede afviklede — se calendarActivationRaceDays.js.
//
// Testene her måler hvad reconcile SENDER VIDERE (materialize er injectable). At
// `raceDayTarget` også ÆNDRER den pakkede kalender kræver #4845/#5169's packer-støtte;
// indtil PR #5169 er merget, destruktureres nøglen ikke af materializeTierCalendars.

/** D1-kalender i den aktive sæson: etaper på (game_day, dato)-par. */
function medDiv1Kalender(state, par) {
  state.league_divisions.push({ id: 1, tier: 1, pool_index: 0, label: "Division 1" });
  state.teams.push(mgrTeam("d1-m1", 1));
  state.races = [{ id: "race-d1", season_id: "s1", league_division_id: 1, pool_race_id: "eksisterende-d1" }];
  state.race_stage_schedule = par.map(([game_day, dato], i) => ({
    race_id: "race-d1", stage_number: i + 1, scheduled_at: `${dato}T16:00:00Z`, game_day,
  }));
  return state;
}

test("#5272 reconcile: en pulje aktiveret MIDT i sæsonen får sæsonens mål minus de afviklede løbsdage", async () => {
  // D1's akse er 0-79 (80 løbsdage). game_day 0-39 er afviklet før from (29/6), så der er
  // 40 tilbage. Uden #5272 fik pulje 8 i stedet den akse pakkeren tilfældigvis fandt.
  const state = medDiv1Kalender(tier4ActivationState(), [
    [0, "2026-06-15"], [39, "2026-06-28"], [40, "2026-06-29"], [79, "2026-07-09"],
  ]);
  const sb = makeSupabase(state);
  const calls = [];
  const recording = async (args) => { calls.push(args); return { racesInserted: 0, tiers: [] }; };

  const summary = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM, materialize: recording });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].raceDayTarget, 40, "remaining-horizon: 80 − 40 afviklede");
  assert.equal(summary.raceDayTarget, 40, "målet skal også kunne efterprøves fra returværdien");
  assert.equal(summary.raceDayPlan.seasonRaceDayTarget, 80);
  assert.equal(summary.raceDayPlan.elapsedRaceDays, 40);
  assert.equal(summary.raceDayPlan.sourceDivisionId, "1");
  // Kalenderdags-horisonten er uændret af #5272 — de to akser er stadig adskilte (§0).
  assert.equal(summary.realDays, 10, "29/6 → 9/7 = 10 rest-dage");
});

test("#5272 reconcile: en pulje aktiveret ved SÆSONSTART får hele målet (uændret adfærd)", async () => {
  const state = medDiv1Kalender(tier4ActivationState(), [[0, "2026-06-29"], [79, "2026-07-09"]]);
  const sb = makeSupabase(state);
  const calls = [];
  const recording = async (args) => { calls.push(args); return { racesInserted: 0, tiers: [] }; };

  const summary = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM, materialize: recording });

  assert.equal(calls[0].raceDayTarget, 80, "intet er afviklet, så målet er ikke afkortet");
  assert.equal(summary.raceDayPlan.elapsedRaceDays, 0);
});

test("#5272 reconcile: helt frisk sæson uden andre kalendere sender INTET mål videre", async () => {
  // Der er intet at måle mod, og et gæt ville være værre end ingenting. Adfærden skal
  // være bit-identisk med før #5272.
  const sb = makeSupabase(tier4ActivationState());
  const calls = [];
  const recording = async (args) => { calls.push(args); return { racesInserted: 0, tiers: [] }; };

  const summary = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM, materialize: recording });

  assert.ok(!("raceDayTarget" in calls[0]), "nøglen må slet ikke sendes, ikke sendes som null");
  assert.equal(summary.raceDayTarget, null);
  assert.equal(summary.raceDayPlan, null);
});

test("#5272 reconcile: et eksplicit sæson-mål slår det målte (indgangen for #4845/#5169)", async () => {
  const state = medDiv1Kalender(tier4ActivationState(), [
    [0, "2026-06-15"], [39, "2026-06-28"], [40, "2026-06-29"], [79, "2026-07-09"],
  ]);
  const sb = makeSupabase(state);
  const calls = [];
  const recording = async (args) => { calls.push(args); return { racesInserted: 0, tiers: [] }; };

  await reconcilePoolCalendarOnActivation({
    supabase: sb, poolId: 8, now: FROM, materialize: recording, seasonRaceDayTarget: 140,
  });

  assert.equal(calls[0].raceDayTarget, 100, "140 (#4845's S4-mål) − 40 afviklede");
});

// ── #5517 (A2) · materializeren er en SENIORlæser af puljer og løb ───────────────────
// Efter A2 kan league_divisions rumme ungdomspuljer (samme tier 1-4, adskilt af squad),
// og races kan rumme ungdomsløb. Begge tests har en kontrol: de SAMME rækker mærket
// 'senior' skal ændre resultatet, ellers kunne testen bestå fordi fixturen var
// uinteressant og ikke fordi scopet virker.

test("#5517 materialize: en ungdomspulje i league_divisions får ingen seniorkalender", async () => {
  const run = async (youthSquad) => {
    const league_divisions = [
      { id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" },
      { id: 5, tier: 3, pool_index: 1, label: "Division 3 — B" },
      // Samme tier og pool_index som pulje 4 — kun squad adskiller dem (den nye nøgle).
      { id: 40, tier: 3, pool_index: 0, label: "U23 Division 3 — A", squad: youthSquad },
    ];
    // Mocken giver bevidst ungdomspuljen "managere", så den VILLE være levende hvis
    // den blev læst som seniorpulje — ellers havde testen ingen tænder.
    const teams = [mgrTeam("a1", 4), mgrTeam("b1", 5), mgrTeam("y1", 40)];
    const sb = makeSupabase({ league_divisions, teams, race_pool: fullCatalog() });
    await materializeTierCalendars({
      supabase: sb, seasonId: "s1", seasonStartDate: "2026-06-22", from: FROM, tiers: [3], dryRun: false, ...LEGACY_MIX,
    });
    return sb;
  };

  const youth = await run("u23");
  const control = await run("senior");
  const racesIn = (sb, poolId) => sb.state.races.filter((r) => r.league_division_id === poolId);

  assert.ok(racesIn(youth, 4).length > 0, "seniorpuljen skal stadig få sin kalender");
  assert.equal(racesIn(youth, 40).length, 0, "ungdomspuljen må ALDRIG få en seniorkalender");
  assert.ok(racesIn(control, 40).length > 0, "kontrol: mærket 'senior' ville puljen få en kalender");
  const fingerprint = (sb) => sb.state.races
    .filter((r) => r.league_division_id !== 40)
    .map((r) => `${r.league_division_id}|${r.pool_race_id}|${r.name}`)
    .sort();
  assert.deepEqual(fingerprint(youth), fingerprint(control), "seniorpuljernes kalender er identisk (fan-out)");
});

test("#5517 reconcile: ungdomsløb i sæsonen trækker hverken løbsdags-målet eller sæson-slut", async () => {
  // D1's seniorakse er 0-79 (40 afviklet før from, slut 9/7). Et ungdomsløb i en
  // U23-pulje har en LÆNGERE akse der også er længere fremme (0-60 afviklet, slut 20/7).
  const run = (youthSquad) => {
    const state = medDiv1Kalender(tier4ActivationState(), [
      [0, "2026-06-15"], [39, "2026-06-28"], [40, "2026-06-29"], [79, "2026-07-09"],
    ]);
    state.league_divisions.push({ id: 41, tier: 1, pool_index: 0, label: "U23 Division 1", squad: youthSquad });
    state.races.push({ id: "race-u23", season_id: "s1", league_division_id: 41, pool_race_id: "u23-eksisterende", squad: youthSquad });
    state.race_stage_schedule.push(
      { race_id: "race-u23", stage_number: 1, scheduled_at: "2026-06-10T16:00:00Z", game_day: 0 },
      { race_id: "race-u23", stage_number: 2, scheduled_at: "2026-06-28T16:00:00Z", game_day: 60 },
      { race_id: "race-u23", stage_number: 3, scheduled_at: "2026-07-20T16:00:00Z", game_day: 79 },
    );
    return state;
  };

  const measure = async (state) => {
    const calls = [];
    const recording = async (args) => { calls.push(args); return { racesInserted: 0, tiers: [] }; };
    const summary = await reconcilePoolCalendarOnActivation({ supabase: makeSupabase(state), poolId: 8, now: FROM, materialize: recording });
    return { target: calls[0]?.raceDayTarget, realDays: summary.realDays };
  };

  const youth = await measure(run("u23"));
  const control = await measure(run("senior"));

  assert.equal(youth.target, 40, "målet måles KUN på seniorakserne: 80 − 40 afviklede");
  assert.equal(youth.realDays, 10, "sæson-slut er seniorernes sidste etape (9/7)");
  assert.notDeepEqual(control, youth, "kontrol: som seniorløb ville ungdomsløbet flytte mål og/eller sæson-slut");
});

// ── #5592 · mindst 24 timer til trupudtagelse, KUN ved sæsonskiftet (ejer 23/9 + 24/9) ──

const localClock = (iso) => new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Copenhagen", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false,
}).format(new Date(iso));
const localDate = (iso) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Copenhagen", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(iso));
const localHHMM = (iso) => localClock(iso).slice(-5);

// FROM = søn 28/6 00:00Z → første kalenderdag mandag 29/6, sidste (realDays 28) søndag 26/7.
const PLAN_FIRST_DAY = "2026-06-29";
const PLAN_LAST_DAY = "2026-07-26";

test("#5592 plan: KUN sæsonens første og sidste løbsdag afviger; alle andre datoer (også søndage og mandage) er som før #5592", () => {
  const { tierPlans } = buildTierMaterializationPlan({ pools: fullPools, catalog: fullCatalog(), from: FROM });
  // Før-#5592-formen: begge regler slået fra = TIER_STAGE_SLOTS på alle dage (bane k → slot k).
  const before = buildTierMaterializationPlan({ pools: fullPools, catalog: fullCatalog(), from: FROM, seasonTransitionAt: null, seasonLastRaceDay: null });
  for (const [i, tp] of tierPlans.entries()) {
    const b = before.tierPlans[i];
    assert.equal(b.tier, tp.tier);
    assert.deepEqual(tp.calendarViolations.filter((v) => v.includes("#5592")), [], `tier ${tp.tier}`);
    assert.equal(tp.planningWindow.seasonLastRaceDay, PLAN_LAST_DAY, `tier ${tp.tier}: kalenderens sidste dato`);
    const normal = new Set(TIER_STAGE_SLOTS[tp.tier]);
    for (const s of b.pools[0].stageRows) assert.ok(normal.has(localHHMM(s.scheduled_at)), `tier ${tp.tier}: før-formen ${localClock(s.scheduled_at)}`);
    const beforeAt = new Map(b.pools[0].stageRows.map((s) => [`${s.pool_race_id}:${s.stage_number}:${s.game_day}`, s.scheduled_at]));
    const changed = new Set();
    let sundays = 0;
    let mondays = 0;
    for (const s of tp.pools[0].stageRows) {
      const prev = beforeAt.get(`${s.pool_race_id}:${s.stage_number}:${s.game_day}`);
      assert.ok(prev, `tier ${tp.tier}: ${s.pool_race_id}:${s.stage_number} findes i før-formen`);
      assert.equal(localDate(s.scheduled_at), localDate(prev), `tier ${tp.tier}: datoen flytter sig aldrig`);
      const date = localDate(s.scheduled_at);
      if (s.scheduled_at !== prev) changed.add(date);
      if (date !== PLAN_FIRST_DAY && date !== PLAN_LAST_DAY) {
        assert.equal(s.scheduled_at, prev, `tier ${tp.tier}: ${localClock(s.scheduled_at)} ${date} skal være uændret`);
        if (localClock(s.scheduled_at).startsWith("Sun")) sundays += 1;
        if (localClock(s.scheduled_at).startsWith("Mon")) mondays += 1;
      }
      if (date === PLAN_LAST_DAY) assert.ok(localHHMM(s.scheduled_at) <= "15:00", `tier ${tp.tier}: sidste løbsdag ${localClock(s.scheduled_at)}`);
    }
    assert.ok(sundays > 0 && mondays > 0, `tier ${tp.tier}: almindelige søndage og mandage er målt`);
    assert.deepEqual([...changed].sort(), [PLAN_FIRST_DAY, PLAN_LAST_DAY], `tier ${tp.tier}: præcis to datoer ændret`);
    assert.equal(tp.pools[0].stageRows.length, b.pools[0].stageRows.length);
  }
});

test("#5592 plan: sæsonens første dag starter tidligst 24 t efter sæsonskiftet — og efter forrige sæsons sidste etape", () => {
  // FROM = søn 28/6 00:00Z → første kalenderdag er mandag 29/6; konventionens skifte er 28/6 kl. 17.
  const byTier = (args) => Object.fromEntries(buildTierMaterializationPlan({ pools: fullPools, catalog: fullCatalog(), from: FROM, ...args }).tierPlans.map((t) => [t.tier, t]));
  const derived = byTier({});
  for (const tp of Object.values(derived)) {
    assert.equal(tp.planningWindow.notBefore, "2026-06-29T15:00:00.000Z", `tier ${tp.tier}: 29/6 kl. 17`);
    assert.ok(tp.planningWindow.firstStageAt >= "2026-06-29T15:00:00.000Z", `tier ${tp.tier}: ${tp.planningWindow.firstStageAt}`);
  }
  const withPrev = byTier({ previousSeasonLastStageAtByTier: { 1: "2026-06-28T17:00:00Z" } });
  assert.equal(withPrev[1].planningWindow.notBefore, "2026-06-29T17:00:00.000Z", "D1: 24 t efter forrige sæsons 19:00");
  assert.equal(withPrev[1].planningWindow.firstStageAt, "2026-06-29T17:00:00.000Z");
  assert.equal(withPrev[2].planningWindow.notBefore, "2026-06-29T15:00:00.000Z", "D2 har intet eget anker → sæsonskiftet");
  const off = byTier({ seasonTransitionAt: null });
  for (const tp of Object.values(off)) {
    assert.equal(tp.planningWindow.notBefore, null);
    assert.equal(localClock(tp.planningWindow.firstStageAt), `Mon ${TIER_STAGE_SLOTS[tp.tier][0]}`, `tier ${tp.tier}: almindelig mandag uden sæsonskifte`);
  }
});

test("#5592 plan: sidste løbsdag — undefined = kalenderens sidste dato, en dato = eksplicit, null = slået fra", () => {
  const byTier = (args) => Object.fromEntries(buildTierMaterializationPlan({ pools: fullPools, catalog: fullCatalog(), from: FROM, ...args }).tierPlans.map((t) => [t.tier, t]));
  const lastDayClock = (tp, date) => tp.pools[0].stageRows.filter((s) => localDate(s.scheduled_at) === date).map((s) => localHHMM(s.scheduled_at));
  const explicit = byTier({ seasonLastRaceDay: PLAN_LAST_DAY });
  const derived = byTier({});
  const off = byTier({ seasonLastRaceDay: null });
  for (const t of Object.keys(derived)) {
    assert.deepEqual(explicit[t].pools[0].stageRows, derived[t].pools[0].stageRows, `tier ${t}: eksplicit = udledt`);
    const offTimes = lastDayClock(off[t], PLAN_LAST_DAY);
    assert.ok(offTimes.length > 0, `tier ${t}: har etaper på sidste dato`);
    assert.ok(offTimes.some((h) => h > "15:00"), `tier ${t}: uden reglen slutter dagen som normalt`);
    assert.equal(off[t].planningWindow.seasonLastRaceDay, null);
    assert.ok(lastDayClock(derived[t], PLAN_LAST_DAY).every((h) => h <= "15:00"), `tier ${t}: med reglen senest kl. 15`);
  }
});

test("#5592 plan: det tidligst mulige skifte (seneste etape på tværs af divisioner + buffer) gælder HVER division", () => {
  // Forrige sæson slutter søndag 28/6: D1 kl. 19, D2-D4 kl. 18 (samme form som S3 27/9).
  const lastByTier = { 1: "2026-06-28T17:00:00Z", 2: "2026-06-28T16:00:00Z", 3: "2026-06-28T16:00:00Z", 4: "2026-06-28T16:00:00Z" };
  const transition = resolveEarliestSeasonTransition({ previousSeasonLastStageAt: latestInstant(Object.values(lastByTier)), firstRaceDay: "2026-06-29" });
  assert.equal(transition.at.toISOString(), "2026-06-28T17:30:00.000Z", "28/6 kl. 19:30, ikke konventionens kl. 18");
  const { tierPlans } = buildTierMaterializationPlan({
    pools: fullPools, catalog: fullCatalog(), from: FROM,
    seasonTransitionAt: transition.at, previousSeasonLastStageAtByTier: lastByTier,
  });
  for (const tp of tierPlans) {
    assert.equal(tp.planningWindow.notBefore, "2026-06-29T17:30:00.000Z", `tier ${tp.tier}: samme anker som D1`);
    assert.ok(Date.parse(tp.planningWindow.firstStageAt) - transition.at.getTime() >= 24 * 3_600_000, `tier ${tp.tier}: ${tp.planningWindow.firstStageAt}`);
    assert.deepEqual(tp.calendarViolations.filter((v) => v.includes("#5592")), [], `tier ${tp.tier}`);
    for (const s of tp.pools[0].stageRows) assert.ok(localHHMM(s.scheduled_at) <= "22:00", `tier ${tp.tier}: ${localClock(s.scheduled_at)}`);
  }
});

test("#5592 reconcile: en pulje der vågner midt i sæsonen er ikke en sæsonstart; sidste løbsdag følger horisonten", async () => {
  const calls = [];
  const recording = async (args) => { calls.push(args); return { racesInserted: 0, tiers: [] }; };
  await reconcilePoolCalendarOnActivation({ supabase: makeSupabase(tier4ActivationState()), poolId: 8, now: FROM, materialize: recording });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].seasonTransitionAt, null);
  assert.equal(calls[0].seasonLastRaceDay, undefined, "udledes af horisonten, der slutter på sæsonens sidste etape-dato");
});

// ── #5644 (Y5) · kalender pr. trup fra katalogerne (u23 + junior) ──────────────────────

const YOUTH_CATALOG = JSON.parse(readFileSync(new URL("./__fixtures__/racePoolCatalog.youth.json", import.meta.url), "utf8")).catalog;

// S4-formen (ejer 24/9): ca. 9 grupper à 24 pr. trup, alle i tier 1, pool_index 0-8.
function youthState(squad, { seniorRaces = true } = {}) {
  const groups = Array.from({ length: 9 }, (_, i) => ({
    id: (squad === "u23" ? 500 : 600) + i, tier: 1, pool_index: i, label: `${squad} — ${i}`, squad, retired_at: null,
  }));
  return {
    league_divisions: [
      { id: 1, tier: 1, pool_index: 0, label: "Division 1", squad: "senior" },
      ...groups,
    ],
    teams: [],
    race_pool: [...tier3Catalog(), ...YOUTH_CATALOG],
    races: seniorRaces
      ? [{ id: "senior-1", season_id: "s4", league_division_id: 1, pool_race_id: "ps-od-0", name: "Classic 0", squad: "senior" }]
      : [],
  };
}

async function materializeSquad(sb, squad, extra = {}) {
  return materializeTierCalendars({
    supabase: sb, seasonId: "s4", seasonStartDate: "2026-09-28", from: FROM, dryRun: false,
    raceDayTarget: 140, seasonTransitionAt: null, squad, ...extra,
  });
}

const startsPerWeek = (races) => {
  const weeks = [0, 0, 0, 0];
  for (const r of races) weeks[Math.floor(r.game_day_start / 7)] += 1;
  return weeks;
};

test("#5644 materialize squad u23: skriver races.squad = 'u23' i de 9 grupper, identisk kalender, rører ikke seniorløb", async () => {
  const sb = makeSupabase(youthState("u23"));
  const before = JSON.stringify(sb.state.races.filter((r) => r.squad === "senior"));
  const summary = await materializeSquad(sb, "u23");

  assert.equal(summary.squad, "u23");
  const u23 = sb.state.races.filter((r) => r.squad === "u23");
  assert.ok(u23.length > 0, "U23-løb skal indsættes");
  assert.equal(u23.length, summary.racesInserted, "alle indsatte løb er U23-løb");
  assert.deepEqual([...new Set(u23.map((r) => r.league_division_id))].sort((a, b) => a - b), Array.from({ length: 9 }, (_, i) => 500 + i), "alle 9 grupper, ingen seniorpulje");
  assert.equal(JSON.stringify(sb.state.races.filter((r) => r.squad === "senior")), before, "seniorløbet er urørt");
  assert.ok(u23.every((r) => YOUTH_CATALOG.some((c) => c.id === r.pool_race_id && c.squad === "u23")), "kun løb fra U23-kataloget");

  const perGroup = (id) => u23.filter((r) => r.league_division_id === id).map((r) => `${r.pool_race_id}:${r.game_day_start}`).sort().join("|");
  for (let i = 1; i < 9; i++) assert.equal(perGroup(500 + i), perGroup(500), `gruppe ${i} har samme kalender som gruppe 0`);
});

test("#5644 tæthed: U23 1-2 løb pr. uge, junior 1 pr. uge (efter start-dato), aldrig to ungdomsløb samme dato", async () => {
  for (const squad of ["u23", "junior"]) {
    const sb = makeSupabase(youthState(squad));
    await materializeSquad(sb, squad);
    const groupId = squad === "u23" ? 500 : 600;
    const races = sb.state.races.filter((r) => r.league_division_id === groupId);
    const { min, max } = SQUAD_CALENDAR[squad].racesPerWeek;
    for (const [w, n] of startsPerWeek(races).entries()) {
      assert.ok(n >= min && n <= max, `${squad} uge ${w + 1}: ${n} løb, skal være ${min}-${max}`);
    }
    const raceIds = new Set(races.map((r) => r.id));
    const dates = sb.state.race_stage_schedule.filter((s) => raceIds.has(s.race_id)).map((s) => s.scheduled_at.slice(0, 10));
    assert.equal(new Set(dates).size, dates.length, `${squad}: højst én etape pr. dato`);
    assert.ok(new Set(dates).size <= 28 * SQUAD_CALENDAR[squad].maxRacingDayShare, `${squad}: de fleste datoer er træningsdage`);
  }
});

test("#5644 idempotent pr. trup: anden U23-kørsel indsætter 0, og en junior-kørsel ser ikke U23-løbene", async () => {
  const state = youthState("u23");
  state.league_divisions.push(...youthState("junior").league_divisions.filter((d) => d.squad === "junior"));
  const sb = makeSupabase(state);
  const first = await materializeSquad(sb, "u23");
  const second = await materializeSquad(sb, "u23");
  assert.ok(first.racesInserted > 0);
  assert.equal(second.racesInserted, 0, "samme trup: dedup på (pulje, pool_race)");
  const junior = await materializeSquad(sb, "junior");
  assert.ok(junior.racesInserted > 0, "junior bygges uafhængigt af U23");
  assert.ok(sb.state.races.filter((r) => r.squad === "junior").every((r) => r.league_division_id >= 600));
});

test("#5644 dry-run for en trup: senior-dæknings-gulvene er måling, ikke brud; ukendt trup kastes", async () => {
  const sb = makeSupabase(youthState("u23"));
  const plan = await materializeTierCalendars({
    supabase: sb, seasonId: "s4", from: FROM, dryRun: true, raceDayTarget: 140, seasonTransitionAt: null, squad: "u23",
  });
  assert.equal(sb.state.races.length, 1, "dry-run skriver intet");
  const t1 = plan.tiers[0];
  assert.deepEqual(t1.calendarViolations, [], "ingen brud i U23-planen");
  assert.ok(Array.isArray(t1.coverageMeasurements));
  assert.equal(plan.planTiers[0].raceDayAxisLength, 140, "samme løbsdags-akse som senioren");
  await assert.rejects(() => materializeTierCalendars({ supabase: sb, seasonId: "s4", from: FROM, squad: "U23" }), /ukendt trup/);
});

test("#5644 retired_at: 42703 på retired_at → læs uden filteret (ingen pulje kan være pensioneret endnu); PGRST204 fejler lukket", async () => {
  assert.equal(isMissingRetiredAtColumnError({ code: "42703", message: "column league_divisions.retired_at does not exist" }), true);
  assert.equal(isMissingRetiredAtColumnError({ code: "PGRST204", message: "Could not find the 'retired_at' column in the schema cache" }), false);
  assert.equal(isMissingRetiredAtColumnError({ code: "42703", message: "column league_divisions.squad does not exist" }), false);

  const calls = [];
  const rows = [{ id: 1, tier: 1, pool_index: 0, label: "Division 1" }];
  const supabase = {
    from() {
      const call = { filters: [] };
      calls.push(call);
      const b = {
        select(cols) { call.cols = cols; return b; },
        or(expr) { call.filters.push(`or:${expr}`); return b; },
        eq(c, v) { call.filters.push(`eq:${c}=${v}`); return b; },
        is(c, v) { call.filters.push(`is:${c}=${v}`); return b; },
        then(res, rej) {
          const missing = call.filters.some((f) => f.startsWith("is:retired_at"));
          const out = missing
            ? { data: null, error: { code: "42703", message: "column league_divisions.retired_at does not exist" } }
            : { data: rows, error: null };
          return Promise.resolve(out).then(res, rej);
        },
      };
      return b;
    },
  };
  const { data, error } = await loadCalendarPools({ supabase, squad: "senior" });
  assert.equal(error ?? null, null);
  assert.deepEqual(data, rows);
  assert.equal(calls.length, 2, "ét forsøg med filteret, ét uden");
  assert.ok(calls[1].filters.includes("or:squad.is.null,squad.eq.senior"), "senior-scopet bevares i fallback'et");
});

// ── #5658 · auto-stiens kvote = density × løbsdatoer, og gaten dømmer §1d ─────────────
//
// Fund 3 fra #5608: auto-stien (seasonTransition.js's auto_calendar_enabled-fase og en
// pulje-aktivering i en frisk sæson) sender ingen kvote-tabel og faldt tilbage på
// TIER_GAME_DAY_QUOTA, hvis division 4 ikke følger tætheden. Division 4 fik så en kortere
// løbsdags-akse end de andre og nåede ikke sæsonens mål (TRAINING_RULES.md §13.3).

test("#5658 tierGameDayQuotasFor: density × løbsdatoer, samme afledning som forsynings-kontrollen", () => {
  for (const days of [1, 10, DEFAULT_CALENDAR_REAL_DAYS, 31]) {
    const q = tierGameDayQuotasFor(days);
    for (const [tier, d] of Object.entries(TIER_DENSITY)) assert.equal(q[Number(tier)], d * days, `tier ${tier}, ${days} dage`);
    assert.deepEqual({ ...q }, { ...supplyQuotasForRaceDays(days) }, `CLI-/forsynings-kvoten og auto-kvoten er uenige ved ${days} dage`);
  }
  // En eksplicit tæthed (fx #2276's rest-af-sæson-override) følges.
  assert.equal(tierGameDayQuotasFor(10, { 4: 3 })[4], 30);
  // Uden brugbart antal dage er kvoten 0, aldrig NaN.
  assert.equal(tierGameDayQuotasFor(undefined)[1], 0);
});

test("#5658 den gamle konstant følger IKKE tætheden for division 4 (præmissen for fixet)", () => {
  // Brækker testen fordi konstanten er rettet, er præmissen væk. Så kan den slettes.
  assert.notEqual(TIER_GAME_DAY_QUOTA[4], tierGameDayQuotasFor(DEFAULT_CALENDAR_REAL_DAYS)[4]);
});

test("#5658 plan uden kvote-tabel: hver tiers kvote = density × realDays (også division 4)", () => {
  const realDays = 10;
  const { tierPlans } = buildTierMaterializationPlan({ pools: cascadePools, catalog: fullCascadeCatalog(), from: FROM, realDays });
  assert.deepEqual(tierPlans.map((t) => t.tier), [1, 2, 3, 4]);
  for (const t of tierPlans) assert.equal(t.quota, TIER_DENSITY[t.tier] * realDays, `tier ${t.tier}`);
});

test("#5658 plan MED kvote-tabel: tabellen bruges uændret (CLI-stien og #2276-overrides)", () => {
  const { tierPlans } = buildTierMaterializationPlan({
    pools: cascadePools, catalog: fullCascadeCatalog(), from: FROM, realDays: 10, quotas: { 1: 7, 2: 6, 3: 5, 4: 4 },
  });
  assert.deepEqual(tierPlans.map((t) => t.quota), [7, 6, 5, 4]);
});

test("#5658 dry-run-summary bærer løbsdags-aksen og målet pr. tier, så gatePlan kan dømme §1d", async () => {
  const divisions = [{ id: 101, tier: 1 }, { id: 401, tier: 4 }];
  const teams = divisions.map((d) => mgrTeam(`m-${d.id}`, d.id));
  const sb = makeSupabase({ league_divisions: divisions, teams, race_pool: fullCascadeCatalog() });
  const summary = await materializeTierCalendars({
    supabase: sb, seasonId: "s1", from: FROM, dryRun: true, realDays: 10, raceDayTarget: 50, seasonTransitionAt: null, ...LEGACY_MIX,
  });
  assert.equal(summary.tiers.length, 2);
  for (const line of summary.tiers) {
    const plan = summary.planTiers.find((p) => p.tier === line.tier);
    assert.equal(line.raceDayTarget, 50, `tier ${line.tier}: målet skal stå på summary-linjen`);
    assert.ok(line.raceDayAxisLength > 0, `tier ${line.tier}: aksen skal være målt`);
    assert.equal(line.raceDayAxisLength, plan.raceDayAxisLength, `tier ${line.tier}: summary og plan skal måle samme akse`);
  }
});

// Den committede prod-katalog-fixture, samme som raceCalendarLanePackerRaceDayTarget.test.js
// bruger. Et syntetisk katalog ville ikke vise hullet: det er katalogets etapelængder der
// afgør om en division kan nå målet.
function s4PlanOnCommittedCatalog({ quotas } = {}) {
  const { pools, catalog } = JSON.parse(readFileSync(new URL("./__fixtures__/racePoolCatalog.prod.json", import.meta.url), "utf8"));
  const from = resolveCalendarFrom({ firstRaceDate: "2026-08-28", now: new Date("2026-08-25T12:00:00Z") });
  return buildTierMaterializationPlan({
    pools, catalog, from, baseSeed: 1, realDays: DEFAULT_CALENDAR_REAL_DAYS,
    raceDayTarget: SEASON_RACE_DAY_TARGET[4], ...(quotas ? { quotas } : {}),
  }).tierPlans;
}

test("#5658 auto-stien på det committede katalog: alle fire divisioner rammer sæson 4's mål, og §1d-gaten er grøn", () => {
  const tierPlans = s4PlanOnCommittedCatalog();
  assert.deepEqual(tierPlans.map((t) => t.tier), [1, 2, 3, 4]);
  for (const t of tierPlans) {
    assert.equal(t.quota, TIER_DENSITY[t.tier] * DEFAULT_CALENDAR_REAL_DAYS, `tier ${t.tier}: kvoten skal være density × løbsdatoer`);
    assert.equal(t.raceDayAxisLength, SEASON_RACE_DAY_TARGET[4], `tier ${t.tier}: aksen skal ramme sæsonens mål`);
  }
  assert.deepEqual(detectPlanRaceDayViolations({ tiers: tierPlans }).violations, []);
  const { blocking } = gatePlan({ tiers: tierPlans });
  assert.deepEqual(blocking.filter((b) => b.startsWith("løbsdage pr. division")), [], "gatePlan må ikke dømme §1d rødt");
});

test("#5658 regressionsvagt: med den gamle konstant får division 4 en kortere akse, og gatePlan blokerer", () => {
  const tierPlans = s4PlanOnCommittedCatalog({ quotas: TIER_GAME_DAY_QUOTA });
  const d4 = tierPlans.find((t) => t.tier === 4);
  assert.ok(d4.raceDayAxisLength < SEASON_RACE_DAY_TARGET[4], "præmissen: den gamle kvote giver division 4 en kortere akse");
  const { blocking, raceDayViolations } = gatePlan({ tiers: tierPlans });
  assert.ok(raceDayViolations.some((v) => v.startsWith("tier 4:")), `division 4's afstand til målet skal stå som brud: ${raceDayViolations.join(" · ")}`);
  assert.ok(blocking.some((b) => b.startsWith("løbsdage pr. division")), "auto-stien skal nægte at skrive kalenderen");
});

// ── #6367: saesonens profil-model (v5 til og med S4, "s5" fra S5) ─────────────────────
// Hullet: materializeren kaldte generatoren uden profileModel, saa en S5-kalender blev
// genereret med v5, og benchmark-gaten (profileModelForSeason) var roed paa en kalender den
// aldrig ville se skrevet. Modellen afledes af saesonnummeret, aldrig af et flag.

test("#6367 resolveSeasonProfileModel: S1-S4 = v5, S5+ = s5; eksplicit nummer vinder over opslaget", async () => {
  const sb = makeSupabase({ seasons: [{ id: "s5", number: 5 }, { id: "s4", number: 4 }] });
  assert.deepEqual(await resolveSeasonProfileModel({ supabase: sb, seasonId: "x", seasonNumber: 4 }), { seasonNumber: 4, profileModel: "v5" });
  assert.deepEqual(await resolveSeasonProfileModel({ supabase: sb, seasonId: "x", seasonNumber: 5 }), { seasonNumber: 5, profileModel: "s5" });
  assert.deepEqual(await resolveSeasonProfileModel({ supabase: sb, seasonId: "x", seasonNumber: 6 }), { seasonNumber: 6, profileModel: "s5" });
  // Opslag paa seasonId naar kalderen ikke sender nummeret (admin-knappen, relaunch, reparationer).
  assert.deepEqual(await resolveSeasonProfileModel({ supabase: sb, seasonId: "s5" }), { seasonNumber: 5, profileModel: "s5" });
  assert.deepEqual(await resolveSeasonProfileModel({ supabase: sb, seasonId: "s4" }), { seasonNumber: 4, profileModel: "v5" });
  // Ukendt saeson: nummeret kan ikke afgoeres -> v5 (derfor sender buildSeasonCalendar det eksplicit).
  assert.deepEqual(await resolveSeasonProfileModel({ supabase: sb, seasonId: "findes-ikke" }), { seasonNumber: null, profileModel: "v5" });
});

test("#6367 resolveSeasonProfileModel fejler lukket: laesefejl og ugyldigt nummer kaster", async () => {
  const failing = { from: () => ({ select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: null, error: { message: "netvaerk" } }) }) };
  await assert.rejects(() => resolveSeasonProfileModel({ supabase: failing, seasonId: "s5" }), /seasons \(profil-model, #6367\): netvaerk/);
  const sb = makeSupabase({});
  await assert.rejects(() => resolveSeasonProfileModel({ supabase: sb, seasonId: "s5", seasonNumber: "fem" }), /ikke et heltal/);
  await assert.rejects(() => resolveSeasonProfileModel({ supabase: sb, seasonId: "s5", seasonNumber: 0 }), /ikke et heltal/);
});

function s5Tier3State(seasons = []) {
  // Division 1 findes (som i prod), saa `tiers: [3]` er et UDSNIT af saesonen: benchmark-gaten
  // doemmer det med scope "partial" (del 1, 2 for GT'er der er med, 4). Grand Tours ligger i
  // division 1, og en hel saeson uden dem er roed (se #6367-gate-testene nedenfor).
  const league_divisions = [{ id: 1, tier: 1, pool_index: 0, label: "Division 1" }, { id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" }];
  const teams = [mgrTeam("a1", 4), mgrTeam("a2", 4)];
  return { seasons, league_divisions, teams, race_pool: tier3Catalog().map((c) => ({ ...c, external_id: `ext-${c.id}` })) };
}

// Det materializeren SKAL have genereret for et loeb: samme seed-form som seedRaceFor,
// tierens resolverede gen-traek og den givne model.
function expectedProfilesFor(row, { seasonId, seasonVariant, profileModel, catalog }) {
  const c = catalog.find((x) => x.id === row.pool_race_id);
  return generateRaceStageProfiles({
    id: row.pool_race_id, name: row.name, race_type: row.race_type, stages: row.stages,
    external_id: c.external_id ?? null, terrain_archetype: c.terrain_archetype ?? null,
    race_class: row.race_class ?? null, season_id: seasonId, season_variant: seasonVariant,
  }, { profileModel });
}

test("#6367 dry-run: saeson 5 genereres med S5-modellen, saeson 4 er uaendret v5", async () => {
  for (const [seasonNumber, model, version] of [[5, "s5", S5_GENERATOR_VERSION], [4, "v5", undefined]]) {
    const state = s5Tier3State();
    const sb = makeSupabase(state);
    const summary = await materializeTierCalendars({ supabase: sb, seasonId: `s${seasonNumber}`, seasonNumber, from: FROM, dryRun: true, tiers: [3], ...LEGACY_MIX });
    assert.equal(summary.profileModel, model, `saeson ${seasonNumber}: summary skal sige ${model}`);
    assert.equal(summary.seasonNumber, seasonNumber);
    const t3 = summary.planTiers.find((t) => t.tier === 3);
    const rows = t3.pools[0].raceRows;
    assert.ok(rows.length > 0, "praemissen: tier 3 har loeb");
    const seasonVariant = summary.tiers.find((t) => t.tier === 3).realismDraw?.attempt ?? 0;
    for (const row of rows) {
      const got = t3.profilesByPoolRaceId.get(row.pool_race_id);
      for (const p of got) assert.equal(p.generator_version, version, `saeson ${seasonNumber}: ${row.name} etape ${p.stage_number} stemplet ${p.generator_version}`);
      if (model === "s5") {
        // S5 har ingen finale-kvotefordeling: parcourset er PRAECIS generatorens S5-traek.
        assert.deepEqual(got, expectedProfilesFor(row, { seasonId: `s${seasonNumber}`, seasonVariant, profileModel: "s5", catalog: state.race_pool }), `${row.name}: S5-parcours`);
      }
    }
  }
});

// #6362: en GROEN motor-maaling (dommen "inside" pr. afslutning, ingen tal). Standard-motoren
// er den rigtige bench, hvis dom kan vaere roed; tests der skal skrive under en groen gate
// injicerer derfor en groen maaling i stedet for at arve benchens aktuelle dom.
const GREEN_MOTOR = { s5BenchmarkInputs: { motor: { stub: false, source: "test", verdicts: Object.fromEntries(Object.keys(benchmarkGapIntervals(loadS5Benchmark())).map((f) => [f, "inside"])), winners: Object.fromEntries(Object.entries(MOTOR_REQUIRED_WINNERS).map(([f, expected]) => [f, { expected, verdict: "pass" }])) } } };

test("#6367 apply: saeson 5 skriver S5-profiler (v6) i race_stage_profiles; modellen slaas op paa seasonId naar nummeret mangler", async () => {
  const state = s5Tier3State([{ id: "season-5", number: 5, status: "upcoming" }]);
  const sb = makeSupabase(state);
  const summary = await materializeTierCalendars({ supabase: sb, seasonId: "season-5", from: FROM, dryRun: false, tiers: [3], ...LEGACY_MIX, ...GREEN_MOTOR });
  assert.equal(summary.profileModel, "s5");
  assert.ok(sb.state.race_stage_profiles.length > 0, "der skal skrives profiler");
  for (const p of sb.state.race_stage_profiles) {
    assert.equal(p.generator_version, S5_GENERATOR_VERSION, "hver skrevet etape skal vaere S5 (generator_version 6)");
    assert.ok(p.elevation_profile != null, "S5-etaper skriver hoejdeprofilen (#6594)");
  }
});

test("#6367 apply: saeson 4 skriver stadig v5 (generator_version 5, ingen hoejdeprofil-noegle)", async () => {
  const sb = makeSupabase(s5Tier3State([{ id: "season-4", number: 4, status: "upcoming" }]));
  const summary = await materializeTierCalendars({ supabase: sb, seasonId: "season-4", from: FROM, dryRun: false, tiers: [3], ...LEGACY_MIX });
  assert.equal(summary.profileModel, "v5");
  assert.ok(sb.state.race_stage_profiles.length > 0);
  for (const p of sb.state.race_stage_profiles) {
    assert.equal(p.generator_version, GENERATOR_VERSION);
    assert.equal("elevation_profile" in p, false);
  }
});

test("#6367 reconcile: en pulje der vaagner i S5 faar S5-profiler (aktiv saesons nummer sendes videre)", async () => {
  const state = tier4ActivationState();
  state.seasons = [{ id: "s1", number: 5, status: "active", start_date: "2026-10-28" }];
  // Division 1 findes (som i prod): aktiveringen er et UDSNIT af saesonen, og benchmark-gaten
  // doemmer det med scope "partial".
  state.league_divisions.push({ id: 1, tier: 1, pool_index: 0, label: "Division 1" });
  const calls = [];
  const recording = async (args) => { calls.push(args); return materializeTierCalendars({ ...args, ...GREEN_MOTOR }); };
  const sb = makeSupabase(state);
  const summary = await reconcilePoolCalendarOnActivation({ supabase: sb, poolId: 8, now: FROM, coverageOverrides: LEGACY_MIX, materialize: recording });
  assert.equal(calls[0].seasonNumber, 5);
  assert.equal(summary.profileModel, "s5");
  assert.ok(sb.state.race_stage_profiles.length > 0);
  for (const p of sb.state.race_stage_profiles) assert.equal(p.generator_version, S5_GENERATOR_VERSION);
});

// ── #6367 review (P1): benchmark-gaten paa HVER skrivesti ─────────────────────────────
// Hullet: kun buildSeasonCalendar.js koerte gaten. Admin-knappen, seasonTransition's
// auto_calendar-fase, relaunch og pulje-aktiveringen kunne skrive en S5-kalender med roed
// gate. Gaten koeres nu i materializeTierCalendars, som ALLE stier skriver igennem.
// En motor-maaling uden tal er en RIGTIG maaling (ikke stubben) og altid roed paa del (4).
const RED_MOTOR = { s5BenchmarkInputs: { motor: { source: "test", medians: {} } } };
const writtenRows = (sb) => sb.state.races.length + sb.state.race_stage_profiles.length + sb.state.race_stage_schedule.length;

test("#6367 gate: roed S5-gate naegter apply FOER foerste insert; dry-run rapporterer den uden at kaste", async () => {
  const state = s5Tier3State([{ id: "season-5", number: 5, status: "upcoming" }]);
  const dry = await materializeTierCalendars({ supabase: makeSupabase(state), seasonId: "season-5", from: FROM, dryRun: true, tiers: [3], ...LEGACY_MIX, ...RED_MOTOR });
  assert.equal(dry.s5Benchmark.applies, true);
  assert.equal(dry.s5Benchmark.scope, "partial");
  assert.equal(dry.s5Benchmark.green, false);
  assert.ok(dry.s5Benchmark.blocking.some((b) => b.startsWith("S5 (4) motor")), dry.s5Benchmark.blocking.join(" · "));

  const sb = makeSupabase(state);
  await assert.rejects(
    () => materializeTierCalendars({ supabase: sb, seasonId: "season-5", from: FROM, dryRun: false, tiers: [3], ...LEGACY_MIX, ...RED_MOTOR }),
    /S5 benchmark gate red \(apply refused, #6367\)/,
  );
  assert.equal(writtenRows(sb), 0, "en roed gate maa ikke efterlade en eneste skrevet raekke");
});

test("#6367 gate: groen S5-gate skriver; apply-summary'en er kompakt (logges i admin-loggen)", async () => {
  const sb = makeSupabase(s5Tier3State([{ id: "season-5", number: 5, status: "upcoming" }]));
  const summary = await materializeTierCalendars({ supabase: sb, seasonId: "season-5", from: FROM, dryRun: false, tiers: [3], ...LEGACY_MIX, ...GREEN_MOTOR });
  assert.deepEqual(summary.s5Benchmark, { applies: true, scope: "partial", green: true, blockingCount: 0 });
  assert.ok(sb.state.races.length > 0);
});

test("#6367 gate: en HEL saeson uden Grand Tours er roed (scope season) — ogsaa med motor-stubben", async () => {
  const state = s5Tier3State([{ id: "season-5", number: 5, status: "upcoming" }]);
  state.league_divisions = state.league_divisions.filter((d) => d.tier === 3);
  const dry = await materializeTierCalendars({ supabase: makeSupabase(state), seasonId: "season-5", from: FROM, dryRun: true, ...LEGACY_MIX });
  assert.equal(dry.s5Benchmark.scope, "season");
  assert.equal(dry.s5Benchmark.green, false);
  const sb = makeSupabase(state);
  await assert.rejects(
    () => materializeTierCalendars({ supabase: sb, seasonId: "season-5", from: FROM, dryRun: false, ...LEGACY_MIX }),
    /ingen Grand Tours i sæsonen/,
  );
  assert.equal(writtenRows(sb), 0);
});

test("#6367 gate: S4 doemmes ikke (v5-modellen) — heller ikke med en roed motor-maaling", async () => {
  const sb = makeSupabase(s5Tier3State([{ id: "season-4", number: 4, status: "upcoming" }]));
  const summary = await materializeTierCalendars({ supabase: sb, seasonId: "season-4", from: FROM, dryRun: false, tiers: [3], ...LEGACY_MIX, ...RED_MOTOR });
  assert.equal(summary.s5Benchmark.applies, false);
  assert.ok(sb.state.races.length > 0, "S1-S4 skriver uaendret");
});

test("#6367 gate: en pulje der vaagner i S5 med roed gate faar INGEN kalender (reconcile kaster videre)", async () => {
  const state = tier4ActivationState();
  state.seasons = [{ id: "s1", number: 5, status: "active", start_date: "2026-10-28" }];
  state.league_divisions.push({ id: 1, tier: 1, pool_index: 0, label: "Division 1" });
  const sb = makeSupabase(state);
  await assert.rejects(
    () => reconcilePoolCalendarOnActivation({
      supabase: sb, poolId: 8, now: FROM, coverageOverrides: LEGACY_MIX,
      materialize: (args) => materializeTierCalendars({ ...args, ...RED_MOTOR }),
    }),
    /S5 benchmark gate red/,
  );
  assert.equal(writtenRows(sb), 0);
});

// #8914 (ejer 30/11): traeningens dato-kontrakt er BLOKERENDE i generatoren for saesoner der
// traener paa den (fra TRAINING_DATE_CONTRACT_FIRST_SEASON). Den syntetiske tier 3-kalender her
// er pakket uden kontrakten, saa den har datoer med faerre loebsdage end kontrakten: apply skal
// naegte FOER foerste insert, dry-run skal rapportere bruddet, og en saeson uden nummer er uroert.
test("#8914 gate: dato-kontrakten naegter apply af en seniorsaeson der ikke passer; dry-run rapporterer", async () => {
  const state = () => ({
    league_divisions: [{ id: 4, tier: 3, pool_index: 0, label: "Division 3 — A" }, { id: 5, tier: 3, pool_index: 1, label: "Division 3 — B" }],
    teams: [mgrTeam("a1", 4), mgrTeam("b1", 5)],
    race_pool: fullCatalog(),
  });
  const args = { seasonId: "s6", seasonStartDate: "2026-06-22", from: FROM, tiers: [3], ...LEGACY_MIX };

  const dry = await materializeTierCalendars({ supabase: makeSupabase(state()), ...args, seasonNumber: 6, dryRun: true });
  assert.equal(dry.trainingCalendarFit?.ok, false, "dry-run skal doemme kontrakten for saeson 6");
  assert.ok(dry.trainingCalendarFit.breachCount > 0);

  const sb = makeSupabase(state());
  await assert.rejects(
    () => materializeTierCalendars({ supabase: sb, ...args, seasonNumber: 6, dryRun: false }),
    /training date contract violated \(apply refused, #8914\)/,
  );
  assert.equal(writtenRows(sb), 0, "intet maa vaere skrevet");

  const legacy = await materializeTierCalendars({ supabase: makeSupabase(state()), ...args, dryRun: true });
  assert.equal(legacy.trainingCalendarFit, undefined, "en saeson uden kendt nummer doemmes ikke");
});

test("#9307 prepares the remaining ordinary calendar without copying an ongoing race", async () => {
  const ordinaryPoolIds = [10, 11];
  const season = { id: "fixture-season" };
  const races = [
    { id: "ongoing", league_division_id: 10, pool_race_id: 70, stages: 2, status: "active", stages_completed: 1 },
    { id: "future", league_division_id: 10, pool_race_id: 71, stages: 1, status: "scheduled", stages_completed: 0,
      scheduled_for: "2026-12-10T12:00:00Z", game_day_start: 2 },
  ];
  const schedules = [
    { league_division_id: 10, race_id: "ongoing", stage_number: 1, game_day: 7, scheduled_at: "2026-12-08T12:00:00Z" },
    { league_division_id: 10, race_id: "ongoing", stage_number: 2, game_day: 8, scheduled_at: "2026-12-09T12:00:00Z" },
    { league_division_id: 10, race_id: "future", stage_number: 1, game_day: 9, scheduled_at: "2026-12-10T12:00:00Z" },
  ];
  const result = await prepareExtraSeniorPoolCalendar({
    tier: 3, season, races, ordinaryPoolIds, now: new Date("2026-12-08T14:00:00Z"),
    stageRows: [...schedules, ...schedules.map(stage => ({ ...stage, league_division_id: 11, race_id: stage.race_id + "-B" }))],
    loadProfiles: async (raceIds) => {
      assert.deepEqual(raceIds, ["future"]);
      return [{ race_id: "future", stage_number: 1, profile_type: "flat", generator_version: 1 }];
    },
    materialize: async () => assert.fail("Cannot generate a different race calendar for the same division"),
  });
  assert.equal(result.horizon.remainingRaceDays, 2);
  assert.equal(result.races.length, 1);
  assert.equal(result.races[0].race.pool_race_id, 71);
  // #10021: the calendar day is the source race's own, not the stage's race-day number.
  assert.equal(result.races[0].race.game_day_start, 2);
  assert.equal(result.races[0].profiles[0].stage_number, 1);
  // #9700: same date, same race-day number as the ordinary pool (not counted from 0 again).
  assert.equal(result.races[0].schedule[0].game_day, 9);
});

test("#10021 a copied pool adds no race days to the season", async () => {
  const races = [];
  const stageRows = [];
  // Five race-day numbers per date: the two units differ from the second date on.
  for (const poolId of [10, 11]) {
    for (let day = 0; day < 6; day += 1) {
      const id = `${poolId}-${day}`;
      races.push({ id, league_division_id: poolId, pool_race_id: 100 + day, stages: 1, status: "scheduled", stages_completed: 0, game_day_start: day });
      stageRows.push({ race_id: id, league_division_id: poolId, stage_number: 1, game_day: day * 5 + 3,
        scheduled_at: new Date(Date.UTC(2026, 11, 8 + day, 12)).toISOString() });
    }
  }
  const args = {
    tier: 3, season: { id: "fixture-season" }, ordinaryPoolIds: [10, 11], stageRows, now: new Date("2026-12-08T14:00:00Z"),
    loadProfiles: async (ids) => ids.map((race_id) => ({ race_id, stage_number: 1, profile_type: "flat", generator_version: 1 })),
  };
  const { races: copied } = await prepareExtraSeniorPoolCalendar({ ...args, races });
  assert.equal(copied.length, 5);
  assert.equal(countDistinctRaceDays([...races, ...copied.map((entry) => entry.race)]), countDistinctRaceDays(races));

  const dayByDate = new Map(races.map((race) => [stageRows.find((stage) => stage.race_id === race.id).scheduled_at.slice(0, 10), race.game_day_start]));
  for (const { race } of copied) assert.equal(race.game_day_start, dayByDate.get(race.scheduled_for.slice(0, 10)), race.scheduled_for);

  // A source race without its calendar day must stop the copy, not store a wrong one.
  await assert.rejects(() => prepareExtraSeniorPoolCalendar({ ...args, races: races.map((race) => ({ ...race, game_day_start: null })) }), /calendar day/);
});

test("S9 generator apply (#9302): refuse an invalid S7 calendar before its first write", async () => {
  const state = {
    league_divisions: [{ id: 4, tier: 3, pool_index: 0, label: "Division 3" }],
    teams: [mgrTeam("a1", 4)],
    race_pool: fullCatalog(),
  };
  const args = {
    seasonId: "s7", seasonNumber: 7, seasonStartDate: "2026-12-27",
    from: new Date("2026-12-27T12:00:00Z"), realDays: 27, tiers: [3],
    raceDayTarget: 140, ...LEGACY_MIX,
  };
  const sb = makeSupabase(state);
  const plan = await materializeTierCalendars({ ...args, supabase: sb, dryRun: true });
  assert.equal(plan.trainingCalendarFit?.ok, false);
  assert.match(plan.trainingCalendarFit.breaches.join("\n"), /senior\/4 2026-12-28/);
  await assert.rejects(
    () => materializeTierCalendars({ ...args, supabase: sb, dryRun: false }),
    /training date contract violated \(apply refused, #9302\)/,
  );
  assert.equal(writtenRows(sb), 0);
});

test("S9 scoped generation (#9302): 28 race dates cannot bypass the S7 gate", async () => {
  const state = {
    league_divisions: [{ id: 4, tier: 3, pool_index: 0, label: "Division 3" }, { id: 8, tier: 4, pool_index: 0, label: "Division 4" }],
    teams: [mgrTeam("a1", 4)],
    race_pool: fullCatalog(),
  };
  const args = {
    seasonId: "s7", seasonNumber: 7, seasonStartDate: "2026-12-27",
    from: new Date("2026-12-27T12:00:00Z"), realDays: 28, tiers: [3],
    raceDayTarget: 140, ...LEGACY_MIX,
  };
  const sb = makeSupabase(state);
  const plan = await materializeTierCalendars({ ...args, supabase: sb, dryRun: true });
  assert.equal(plan.trainingCalendarFit?.ok, false);
  assert.match(plan.trainingCalendarFit.breaches.join("\n"), /senior\/4 2026-12-27.*expected 27 race dates/);
  await assert.rejects(
    () => materializeTierCalendars({ ...args, supabase: sb, dryRun: false }),
    /training date contract violated \(apply refused, #9302\)/,
  );
  assert.equal(writtenRows(sb), 0);
});

test("S9/S10 remaining pool calendar (#9302): preserve the S7 date axis when a pool becomes active", async () => {
  const sb = makeSupabase({
    league_divisions: [{ id: 4, tier: 3, pool_index: 0, label: "Division 3" }],
    teams: [mgrTeam("a1", 4)],
    race_pool: fullCatalog(),
  });
  const args = {
    supabase: sb, seasonId: "s7", seasonNumber: 7, seasonStartDate: "2026-12-27",
    from: new Date("2026-12-30T12:00:00Z"), realDays: 24, tiers: [3],
    remainingPoolCalendar: true, dryRun: true, ...LEGACY_MIX,
  };
  const plan = await materializeTierCalendars(args);
  assert.equal(plan.trainingCalendarFit?.ok, true, plan.trainingCalendarFit?.breaches.join("\n"));
  const rows = plan.planTiers[0].pools[0].stageRows;
  assert.ok(rows.some(row => row.scheduled_at.startsWith("2026-12-31") && row.game_day >= 15 && row.game_day < 20));
  assert.ok(rows.every(row => row.game_day >= 15 && row.game_day < 135));
  await assert.rejects(() => materializeTierCalendars({ ...args, realDays: 25 }), /remaining calendar.*outside season/);
  assert.equal(writtenRows(sb), 0);
});
