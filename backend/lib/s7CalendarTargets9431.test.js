// #9431: S7's seniorkalender rammer ALLE terræn- og afslutningsmål, uden undtagelser.
//
// Målt gennem hele kæden (udvalg, terræntrin, pakning, gen-træk, dækning, benchmark, gatePlan og
// scorecard) på testkataloget med repoets egne seed-kilder lagt oveni (identityCatalogFixture.mjs).
// Kataloget i prod kan have løb og rettelser, repoet ikke kender: en grøn test her erstatter aldrig
// tørkørslen mod prod.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { runOfflineSeasonGates, makeFixtureSupabase, fixtureTables } from "../scripts/dev/seasonCalendarGatesOffline.mjs";
import { quotasForRaceDays } from "../scripts/buildSeasonCalendar.js";
import { loadIdentityCatalogFixture } from "../scripts/dev/lib/identityCatalogFixture.mjs";
import { buildTierMaterializationPlan, materializeTierCalendars } from "./tierCalendarMaterializer.js";
import { generateRaceStageProfiles, grandTourTypeFor } from "./raceStageProfileGenerator.js";
import { S7_MAX_DRAW_ATTEMPTS } from "./raceRouteRealismDraw.js";
import { gatePlan, writtenRouteEntries } from "./seasonCalendarGate.js";
import { evaluateS5BenchmarkGate, isGrandTourRace, loadS5Benchmark } from "./s5BenchmarkGate.js";
import { scoreSeason } from "./raceRouteRealismMetrics.js";
import { TIER_IDENTITY_DISTRIBUTION } from "./raceIdentityTypes.js";
import { makeTierTerrainPlanner } from "./tierTerrainPlan.js";
import { gtFinishQuotaFor } from "./stageProfileTypes.js";
import { FIXED_CALENDAR_SEED } from "./calendarTierCaps.js";

const FIXTURE = loadIdentityCatalogFixture();
const S7 = { seasonNumber: 7, firstDay: "2026-12-28", lastDay: "2027-01-23", fixture: FIXTURE };
const seasonUuidFor = (/** @type {number} */ n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const S7_ID = seasonUuidFor(7);

const sorted = (/** @type {string[]} */ names) => [...names].sort();
const racesOf = (/** @type {any} */ plan, /** @type {number} */ tier) => plan.planTiers.find((/** @type {any} */ t) => t.tier === tier).pools[0].raceRows;
const namesOf = (/** @type {any} */ plan, /** @type {number} */ tier) => racesOf(plan, tier).map((/** @type {any} */ r) => r.name);
const swapsOf = (/** @type {any} */ plan, /** @type {number} */ tier) => plan.tiers.find((/** @type {any} */ t) => t.tier === tier).terrainSwaps;

const serialize = (/** @type {any} */ v) => JSON.stringify(v, (_k, x) => (x instanceof Map || x instanceof Set ? [...x] : x));

/**
 * Pakningen er langt det meste af en kørsel og kender ikke sæson-id'et. Den bygges derfor én gang
 * og genbruges, men KUN når argumenterne er ens; alt efter den køres rigtigt for hvert id.
 */
function reusePlan() {
  /** @type {{ key: string, plan: any } | null} */
  let first = null;
  return (/** @type {any} */ args) => {
    const key = serialize(args);
    first ??= { key, plan: buildTierMaterializationPlan(args) };
    assert.equal(key, first.key, "pakningen må kun genbruges for ens argumenter");
    return structuredClone(first.plan);
  };
}
const buildPlan = reusePlan();

// D1's 11 løb som ungdommens mini-udgaver hænger på. De må aldrig flytte sig.
const D1_ANCHORS = [
  "Tour de l'Hexagone", "Giro della Penisola", "Vuelta Ibérica",
  "Milano–Riviera", "De Vlaamse Ronde", "L'Enfer du Nord", "La Doyenne des Ardennes", "La Classica d'Autunno",
  "Le Mur de Huy", "Gran Premio de Valencia", "Chrono de la Loire",
];

test("#9431 S7 med det faste frø: alle mål er opfyldt, og det er præcis de aftalte løb der byttes", { timeout: 300000 }, async () => {
  const r = await runOfflineSeasonGates({ ...S7, seasonId: S7_ID, baseSeed: FIXED_CALENDAR_SEED, buildPlan });
  assert.deepEqual(r.hard, []);
  assert.deepEqual(r.overridable, []);

  const out = (/** @type {number} */ tier) => sorted(swapsOf(r.plan, tier).flatMap((/** @type {any} */ s) => s.out));
  const incoming = (/** @type {number} */ tier) => sorted(swapsOf(r.plan, tier).flatMap((/** @type {any} */ s) => s.in));
  assert.equal(swapsOf(r.plan, 1), undefined, "Division 1 er uden for terræntrinnet");
  assert.deepEqual(swapsOf(r.plan, 2), []);
  assert.deepEqual(out(3), sorted(["Tour des Hauts Plateaux", "Circuit des Frontières", "Omloop van Vlaams-Brabant", "Vlaamse Najaarsklassieker"]));
  assert.deepEqual(incoming(3), sorted(["Tour des Alpes Juliennes", "Brusselse Klassieker", "Prijs van de Schelde", "Classique de l'Avesnois"]));
  assert.deepEqual(out(4), sorted(["Gran Premio de Valladolid", "Gran Premio di Rovigo", "Trofeo Mediterraneo"]));
  assert.deepEqual(incoming(4), ["Tour des Cévennes"]);
  for (const tier of [3, 4]) {
    const names = namesOf(r.plan, tier);
    for (const name of out(tier)) assert.ok(!names.includes(name), `D${tier}: ${name} skal være ude`);
    for (const name of incoming(tier)) assert.ok(names.includes(name), `D${tier}: ${name} skal være inde`);
  }
  assert.ok(namesOf(r.plan, 3).includes("Tour du Larzac"));

  const d1 = namesOf(r.plan, 1);
  assert.deepEqual(D1_ANCHORS.filter((n) => !d1.includes(n)), [], "ungdommens 11 ankre skal alle være i Division 1");

  // Ingen bytter må flytte et løb med en fast rute, og ingen type må stå over ejerens tabel A.
  const byName = new Map(FIXTURE.catalog.map((/** @type {any} */ c) => [c.name, c]));
  for (const tier of [3, 4]) {
    assert.deepEqual(out(tier).filter((n) => byName.get(n)?.authored_route != null), [], `D${tier}: faste ruter byttes aldrig`);
    for (const name of incoming(tier)) {
      const type = byName.get(name).race_identity_type;
      if (type == null) continue; // ikke alle løb har en type i tabel A
      const count = namesOf(r.plan, tier).filter((/** @type {string} */ n) => byName.get(n).race_identity_type === type).length;
      assert.ok(count <= /** @type {any} */ (TIER_IDENTITY_DISTRIBUTION)[tier][type], `D${tier}: for mange løb af typen ${type}`);
    }
  }
});

test("#9431 S7: 100 andre sæson-id'er giver også grønne mål gennem hele kæden", { timeout: 600000 }, async () => {
  const red = [];
  for (let n = 8; n < 108; n++) {
    const r = await runOfflineSeasonGates({ ...S7, seasonId: seasonUuidFor(n), baseSeed: FIXED_CALENDAR_SEED, buildPlan });
    for (const line of [...r.hard, ...r.overridable]) red.push(`id ${n}: ${line}`);
    for (const t of r.plan.tiers) {
      if (t.realismDraw.exhausted || t.realismDraw.attempt >= S7_MAX_DRAW_ATTEMPTS) red.push(`id ${n}: D${t.tier} fandt intet træk`);
    }
  }
  assert.deepEqual(red.slice(0, 20), [], `${red.length} brud`);
});

test("#9431 S7: terræntrinnet virker også ved andre frø", { timeout: 300000 }, async () => {
  for (const baseSeed of [2, 6]) {
    const r = await runOfflineSeasonGates({ ...S7, seasonId: S7_ID, baseSeed });
    assert.deepEqual([...r.hard, ...r.overridable], [], `frø ${baseSeed}`);
  }
});

test("#9431 S7: kan målene ikke nås, siger kalenderen det klart og bliver ikke skrevet", { timeout: 300000 }, async () => {
  // Uden et eneste løb, der kan give Division 3 mere højbjerg, er der intet bytte at lave.
  const { describe } = makeTierTerrainPlanner({ tier: 3, seasonNumber: 7 });
  const catalog = FIXTURE.catalog.filter((/** @type {any} */ c) => c.race_class !== "ProSeries" || describe(c).highMountainMax === 0);
  const supabase = makeFixtureSupabase(fixtureTables({ ...FIXTURE, catalog }));
  const plan = await materializeTierCalendars({
    supabase, seasonId: S7_ID, seasonNumber: 7, seasonStartDate: "2026-12-27", from: new Date("2026-12-27T00:00:00Z"),
    dryRun: true, realDays: 27, raceDayTarget: 135, seasonTransitionAt: null, tiers: [3],
  });
  const violations = plan.tiers[0].calendarViolations;
  assert.ok(violations.some((/** @type {string} */ v) => /terrain targets cannot be met with this race catalogue/.test(v)), violations.join("\n"));
  assert.ok(gatePlan(plan).blocking.some((v) => /terrain targets cannot be met/.test(v)), "bruddet skal blokere porten");
});

test("#9431 et brud i den sidste division stopper skrivningen, før den første række skrives", { timeout: 300000 }, async () => {
  const breach = "tier 4: testbrud";
  const withBreach = (/** @type {any} */ args) => {
    const plan = buildPlan(args);
    plan.tierPlans.find((/** @type {any} */ t) => t.tier === 4).calendarViolations.push(breach);
    return plan;
  };
  // Fixture-databasen kaster ved enhver skrivning, så en anden fejl end bruddet betyder, at der blev skrevet.
  const supabase = makeFixtureSupabase(fixtureTables(FIXTURE));
  const args = {
    supabase, seasonId: S7_ID, seasonNumber: 7, seasonStartDate: "2026-12-27", from: new Date("2026-12-27T00:00:00Z"), dryRun: false,
    realDays: 27, quotas: quotasForRaceDays(27), raceDayTarget: 135, seasonTransitionAt: null, seasonLastRaceDay: "2027-01-23",
  };
  await assert.rejects(materializeTierCalendars({ ...args, buildPlan: withBreach }), (/** @type {Error} */ e) => e.message === `calendar invariant violated (apply refused): ${breach}`);
  await assert.rejects(materializeTierCalendars({ ...args, buildPlan }), /read-only/, "uden bruddet når den frem til skrivningen");
});

test("#9431 porten dømmer de ruter der skrives, og fejler lukket uden dem", { timeout: 300000 }, async () => {
  const { plan } = await runOfflineSeasonGates({ ...S7, seasonId: S7_ID, buildPlan });
  const { entries, violations } = writtenRouteEntries(plan);
  assert.deepEqual(violations, []);
  assert.equal(entries.length, 4);
  for (const entry of entries) {
    const tierPlan = plan.planTiers.find((/** @type {any} */ t) => t.tier === entry.tier);
    const rows = tierPlan.pools[0].raceRows;
    assert.equal(entry.races.length, rows.length);
    // Samme objekter som insert'et bruger, ikke et nyt træk.
    entry.races.forEach((race, i) => assert.equal(race.stages, tierPlan.profilesByPoolRaceId.get(rows[i].pool_race_id)));
  }
  assert.deepEqual(scoreSeason(entries).failures, []);

  const withRoutes = (/** @type {(t: any) => Map<string, any[]>} */ change) => ({
    ...plan, planTiers: plan.planTiers.map((/** @type {any} */ t) => (t.tier === 1 ? { ...t, profilesByPoolRaceId: change(t) } : t)),
  });
  const realism = (/** @type {any} */ p) => gatePlan(p, { raceDayEqualityBlocking: false }).blocking.filter((b) => b.startsWith("realisme-bånd"));
  assert.deepEqual(realism(plan), []);

  // Skrives der andre ruter end de målte, skal porten se det.
  const allFlat = withRoutes((t) => new Map([...t.profilesByPoolRaceId].map(([id, stages]) => [id, stages.map((/** @type {any} */ s) => ({ ...s, profile_type: "flat", finale_type: "flat_sprint" }))])));
  assert.ok(realism(allFlat).length > 0, "ændrede ruter skal give brud");

  const [firstId] = plan.planTiers[0].profilesByPoolRaceId.keys();
  const oneMissing = withRoutes((t) => new Map([...t.profilesByPoolRaceId].filter(([id]) => id !== firstId)));
  assert.match(realism(oneMissing).join("\n"), /planen mangler ruterne for 1 af/);
  assert.match(realism({ ...plan, planTiers: null }).join("\n"), /planen mangler ruterne for alle løb/);
});

test("#9431 en D4-pulje der vågner midt i S7, får samme løb og samme etaper som søsterpuljerne", { timeout: 300000 }, async () => {
  const { plan } = await runOfflineSeasonGates({ ...S7, seasonId: S7_ID, buildPlan });
  const sister = plan.planTiers.find((/** @type {any} */ t) => t.tier === 4);
  const sisterIds = new Set(sister.pools[0].raceRows.map((/** @type {any} */ r) => r.pool_race_id));
  const tables = fixtureTables(FIXTURE);
  // De andre divisioners løb er allerede skrevet, ligesom i en sæson der kører.
  const written = plan.planTiers.filter((/** @type {any} */ t) => t.tier !== 4).flatMap((/** @type {any} */ t) => t.pools.flatMap((/** @type {any} */ p) =>
    p.raceRows.map((/** @type {any} */ r) => ({ season_id: S7_ID, league_division_id: p.leagueDivisionId, pool_race_id: r.pool_race_id, name: r.name, squad: null }))));
  const midway = await materializeTierCalendars({
    supabase: makeFixtureSupabase({ ...tables, races: written }), seasonId: S7_ID, seasonNumber: 7, seasonStartDate: "2026-12-27",
    from: new Date("2027-01-06T12:00:00Z"), realDays: 17, tiers: [4], remainingPoolCalendar: true, dryRun: true, seasonTransitionAt: null,
  });
  const [tier] = midway.planTiers;
  const rows = tier.pools[0].raceRows;
  assert.ok(rows.length > 0);
  assert.ok(rows.length < sisterIds.size, "puljen kører kun resten af sæsonen");
  const same = rows.filter((/** @type {any} */ r) => sisterIds.has(r.pool_race_id));
  // Kvoten er hård: går søsterpuljernes løb ikke præcist op i den, fyldes resten fra kataloget.
  assert.ok(same.length >= rows.length - 2, `${rows.length - same.length} løb findes ikke i søsterpuljerne`);
  for (const r of same) {
    assert.deepEqual(tier.profilesByPoolRaceId.get(r.pool_race_id), sister.profilesByPoolRaceId.get(r.pool_race_id), `${r.name}: samme etaper som i søsterpuljerne`);
  }
});

test("#9431 Grand Tours fra S7: antallet af afslutninger pr. terræn er fast, placeringen er ikke", () => {
  const tours = FIXTURE.catalog.filter((/** @type {any} */ c) => isGrandTourRace(c));
  assert.equal(tours.length, 3);
  for (const race of tours) {
    const gtType = grandTourTypeFor(race);
    const fixedParts = new Set();
    const orders = new Set();
    for (let n = 1; n <= 40; n++) {
      const stages = generateRaceStageProfiles({ ...race, season_id: seasonUuidFor(n), season_number: 7 }, { profileModel: "s5" })
        .filter((/** @type {any} */ s) => !["itt", "ttt", "itt_hilly"].includes(s.profile_type));
      const nonSummit = stages.filter((/** @type {any} */ s) => s.finale_type !== "long_climb");
      for (const terrain of new Set(nonSummit.map((/** @type {any} */ s) => s.profile_type))) {
        const actual = nonSummit.filter((/** @type {any} */ s) => s.profile_type === terrain).map((/** @type {any} */ s) => s.finale_type);
        assert.deepEqual(sorted(actual), sorted(gtFinishQuotaFor(gtType, terrain, actual.length)), `${race.name} ${terrain} id ${n}`);
      }
      const lowland = stages.filter((/** @type {any} */ s) => ["flat", "rolling", "hilly"].includes(s.profile_type)).map((/** @type {any} */ s) => `${s.profile_type}:${s.finale_type}`);
      fixedParts.add([stages.length - nonSummit.length, ...sorted(lowland)].join());
      orders.add(stages.map((/** @type {any} */ s) => `${s.profile_type}:${s.finale_type}`).join());
    }
    // Hvilken bjergetape der får en bjergtop, er stadig et træk. Antallet af bjergtoppe og alle
    // afslutninger på fladt, rullende og kuperet terræn er det ikke.
    assert.equal(fixedParts.size, 1, `${race.name}: ${[...fixedParts].join(" | ")}`);
    assert.ok(orders.size > 20, `${race.name}: rækkefølgen skal stadig variere`);
  }
});

// Reglen (§7g): nedkørsel har sidste top højst 12 km før mål; kun bjerg- og højbjergetaper må have 25.
// Skrevet ud her, så testen ikke måler koden med kodens egen funktion.
const DESCENT_MAX_KM = (/** @type {string} */ profileType) => (["mountain", "high_mountain"].includes(profileType) ? 25 : 12);
const lastTopKm = (/** @type {any} */ s) => s.distance_km - Math.max(...s.climbs.map((/** @type {any} */ c) => c.crest_km));

test("#9431 nedkørsel fra S7: en klassiker med en hård stigning er ikke en bjergetape", () => {
  // Endagsløbet fra S7-planen 17/12: klassiker, sidste top er kat. 1 og lå 21 km før mål.
  const singles = FIXTURE.catalog.filter((/** @type {any} */ c) => c.race_type === "single");
  let classicsOverHardClimb = 0;
  for (const race of singles) {
    for (let n = 1; n <= 60; n++) {
      for (const s of generateRaceStageProfiles({ ...race, season_id: seasonUuidFor(n), season_number: 7 }, { profileModel: "s5" })) {
        if (s.finale_type !== "descent") continue;
        assert.ok(lastTopKm(s) <= DESCENT_MAX_KM(s.profile_type), `${race.name} id ${n}: ${s.profile_type}, sidste top ${lastTopKm(s)} km før mål`);
        if (s.profile_type === "classic" && s.climbs.some((/** @type {any} */ c) => c.category === "1")) classicsOverHardClimb += 1;
      }
    }
  }
  assert.ok(classicsOverHardClimb > 0, "testen skal ramme den ramte slags etape");
});

test("#9431 porten afviser en klassiker med sidste top for langt fra mål, i hver division og fra S7", () => {
  const stageWith = (/** @type {string} */ profileType, /** @type {number} */ toGo) => ({
    stage_number: 1, profile_type: profileType, finale_type: "descent", distance_km: 255, sprints: [{ kind: "finish", km: 255 }],
    climbs: [{ category: "1", length_km: 10, avg_gradient: 7, crest_km: 255 - toGo, summit_finish: false }],
  });
  const stageBreaches = (/** @type {string} */ profileType, /** @type {number} */ toGo, /** @type {number} */ seasonNumber) => evaluateS5BenchmarkGate({
    races: [{ name: "Prøve", race_type: "single", stages: [stageWith(profileType, toGo)] }], seasonNumber, benchmark: loadS5Benchmark(),
  }).blocking.filter((b) => b.startsWith("S5 (1)"));
  for (const type of ["classic", "cobbles", "gravel"]) {
    assert.match(stageBreaches(type, 21, 7).join(), /5-12 km før mål \(er 21 km\)/, type);
    assert.deepEqual(stageBreaches(type, 12, 7), [], type);
    assert.deepEqual(stageBreaches(type, 21, 6), [], `${type}: S6 er skrevet og dømmes som før`);
  }
  assert.deepEqual(stageBreaches("mountain", 21, 7), [], "en bjergetape må have en lang nedkørsel");
});

test("#9431 S7-kalenderen: ingen nedkørsel i nogen division bryder afstanden til sidste top", { timeout: 300000 }, async () => {
  for (const n of [7, 8, 9, 10, 11, 12]) {
    const { plan } = await runOfflineSeasonGates({ ...S7, seasonId: seasonUuidFor(n), baseSeed: FIXED_CALENDAR_SEED, buildPlan });
    for (const t of plan.planTiers) {
      for (const stages of t.profilesByPoolRaceId.values()) {
        for (const s of stages) {
          if (s.finale_type === "descent") assert.ok(lastTopKm(s) <= DESCENT_MAX_KM(s.profile_type), `id ${n} D${t.tier}: ${s.profile_type}, ${lastTopKm(s)} km`);
        }
      }
    }
  }
});

// S6 er skrevet og spilles. Aftrykket er taget med koden FØR #9431 og må aldrig opdateres for at
// gøre testen grøn: en forskel betyder, at en S7-regel er sivet ind i en ældre sæson.
test("#9431 S3-S6 er uændrede: hvert løb i kataloget giver samme etaper som før", () => {
  const hash = createHash("sha256");
  for (const season of [null, 3, 4, 5, 6]) {
    for (const c of FIXTURE.catalog) {
      for (const squad of [null, "u23", "junior"]) {
        const race = { ...c, season_id: seasonUuidFor(6), ...(season ? { season_number: season } : {}), ...(squad ? { squad } : {}) };
        hash.update(JSON.stringify(generateRaceStageProfiles(race, { profileModel: "s5" })));
      }
    }
  }
  assert.equal(hash.digest("hex"), "7729784629073c51e4f6599b6a1867dd2c65e3fcffa9ba7e14eaa12e34fd67a7");
});

test("#9431 S6 er uændret: samme løb, samme dage og samme etaper som før", { timeout: 300000 }, async () => {
  const { plan } = await runOfflineSeasonGates({ seasonNumber: 6, firstDay: "2026-11-30", lastDay: "2026-12-26", raceDayTarget: 140, fixture: FIXTURE });
  const hash = createHash("sha256");
  for (const t of plan.planTiers) {
    assert.equal(t.terrainSwaps, undefined, "terræntrinnet må ikke køre før S7");
    for (const r of t.pools[0].raceRows) hash.update(JSON.stringify([t.tier, r.pool_race_id, r.game_day_start, t.profilesByPoolRaceId.get(r.pool_race_id)]));
  }
  assert.equal(hash.digest("hex"), "ec135029e5b6b63031cb028bd1c0967636b4bfc1c52f362325b242dcebc0535f");
});
