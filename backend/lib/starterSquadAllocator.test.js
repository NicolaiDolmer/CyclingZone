import test from "node:test";
import assert from "node:assert/strict";

import {
  STARTER_SQUAD,
  STARTER_POOL_STAT_WINDOW,
  STARTER_TAIL_STAT_WINDOW,
  allocateStarterSquads,
  distributeTailRiders,
  allocateStarterSquadForTeam,
  buildWeakStarterPool,
  computeAge,
  deriveTeamSeed,
  generateAiRiderBatchWithCap,
  hashStringToSeed,
  runStarterSquadAllocation,
} from "./starterSquadAllocator.js";
import { MIN_RIDERS_FOR_RACE } from "./marketUtils.js";
import { STAT_KEYS, generateFictionalRiders } from "./fictionalRiderGenerator.js";
import { ageForSeason, seasonReferenceYear } from "./riderSeasonAge.js";
import { PROGRESSION_CONFIG } from "./riderProgression.js";
import { RIDER_TYPE_KEYS } from "./riderTypes.js";
import { deriveAbilities, VISIBLE_ABILITIES, FILL_CAP_MODE_SCALED } from "./abilityDerivation.js";
import { DISPLAY_RECIPE_ABILITIES } from "./weights/displayRecipes.js";
import { ABILITY_REGISTRY } from "./abilityRegistry.js";
import { computeFrozenSalary } from "./contractSeed.js";
import { isBornFromPriors, deriveBirthAbilities, statLevelToAbility } from "./riderBirthPriors.js";
import { PRIMARY_TYPE_MODE_FLAG_KEY } from "./primaryTypeModeFlag.js";

// ── In-memory riders+teams-mock til single-team-allokering (#1560/#1563) ───────
// Riders: select(firstname/lastname).order().range() (navne-fetch),
// select(id).eq(team_id).order().range() (rytter-liste), insert(rows).select("id")
// (respekterer team_id fra payload — #1563 insert-med-team_id), update().eq(),
// delete().eq(). Teams: select(starter_squad_allocated_at,division).eq(id).single()
// (markør+division-læsning, #2894/#2902) + update().eq() (markør-skrivning). Seasons:
// select(number).eq(status).maybeSingle() (#2894/#2902 aktiv-sæson-opslag). Ukendte
// hold auto-vivifies som markør-NULL (et nyt hold) så happy-path-tests ikke behøver
// seede teams.
// #5327: app_config (select(value).eq(key).maybeSingle()) for primær-type-kontakten.
// `appConfig` er nøgle → værdi; en udeladt nøgle = rækken findes ikke. Hver læsning
// logges i `appConfigReads`, så "læses ÉN gang pr. allokering" kan måles.
function createRidersMock({ seedRiders = [], teamMarkers = {}, activeSeasonNumber = 1, appConfig = {}, derivedAbilities = null } = {}) {
  const store = new Map();
  // #7560: rider_derived_abilities, så bedste-rolle-cachen ved fødslen kan
  // læse evnerne. Tom medmindre testen sender en evne-fabrik (derivedAbilities).
  const abilityStore = new Map();
  const appConfigReads = [];
  for (const r of seedRiders) store.set(r.id, { ...r });
  const teams = new Map(Object.entries(teamMarkers));
  const getTeam = (id) => {
    if (!teams.has(id)) teams.set(id, { starter_squad_allocated_at: null, created_at: "2026-06-01T00:00:00Z" });
    return teams.get(id);
  };
  let nextId = 1;

  const fakeDerive = async (_sb, ids) => {
    // Deterministisk base_value → varieret pulje (unge dyrest) OG current_production_
    // value (#2894/#2902-forward-guard: BEVIDST en ANDEN formel end base_value, så en
    // kontrakt-salary-test der ved et tilfælde matcher base_value i stedet for
    // current_production_value ikke skjuler en regression til den forkerte kilde).
    ids.forEach((id, i) => {
      const row = store.get(id);
      if (row) {
        row.base_value = 100_000 - i * 1000;
        row.current_production_value = 80_000 - i * 800;
        if (derivedAbilities) {
          const { primary_type = null, secondary_type = null, ...abilities } = derivedAbilities(row, i);
          row.primary_type = primary_type;
          row.secondary_type = secondary_type;
          abilityStore.set(id, { rider_id: id, ...abilities });
        }
      }
    });
  };

  const supabase = {
    from(table) {
      if (table === "seasons") {
        const api = {
          select() { return api; },
          eq() { return api; },
          maybeSingle() { return Promise.resolve({ data: { number: activeSeasonNumber }, error: null }); },
        };
        return api;
      }
      if (table === "app_config") {
        let key;
        const api = {
          select() { return api; },
          eq(_col, val) { key = val; return api; },
          maybeSingle() {
            appConfigReads.push(key);
            return Promise.resolve({ data: key in appConfig ? { value: appConfig[key] } : null, error: null });
          },
        };
        return api;
      }
      if (table === "teams") {
        let idFilter;
        const tb = {
          select() { return tb; },
          eq(_col, val) { idFilter = val; return tb; },
          single() { return Promise.resolve({ data: { ...getTeam(idFilter) }, error: null }); },
          update(patch) {
            return { eq(_col, val) { Object.assign(getTeam(val), patch); return Promise.resolve({ error: null }); } };
          },
        };
        return tb;
      }
      if (table === "rider_derived_abilities") {
        let inIds = null;
        const ab = {
          select() { return ab; },
          in(_c, ids) { inIds = ids; return ab; },
          order() { return ab; },
          range() {
            const rows = [...abilityStore.values()].filter((r) => !inIds || inIds.includes(r.rider_id));
            return Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null });
          },
        };
        return ab;
      }
      assert.equal(table, "riders", "single-team-allokering rører kun riders + rider_derived_abilities + teams + seasons + app_config");
      let teamFilter = undefined;
      let inIds = null;
      const builder = {
        select() { return builder; },
        eq(col, val) { if (col === "team_id") teamFilter = val; return builder; },
        in(_c, ids) { inIds = ids; return builder; },
        order() { return builder; },
        gte(_col, id) { builder.lowerId = id; return builder; },
        gt(_col, id) { builder.afterId = id; return builder; },
        lt(_col, id) { builder.upperId = id; return builder; },
        async limit(limit) {
          const { data } = await builder.range();
          const withinRange = data.filter(({ id }) =>
            (!builder.lowerId || id >= builder.lowerId)
            && (!builder.afterId || id > builder.afterId)
            && (!builder.upperId || id < builder.upperId));
          return { data: withinRange.slice(0, limit), error: null };
        },
        range() {
          let rows = [...store.values()];
          if (teamFilter !== undefined) rows = rows.filter((r) => r.team_id === teamFilter);
          if (inIds) rows = rows.filter((r) => inIds.includes(r.id));
          // Stabil rækkefølge (mocken .order("id"))
          rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
          return Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null });
        },
        insert(rows) {
          const ids = [];
          for (const row of rows) {
            const id = `r-${nextId++}`;
            // #1563: respektér team_id fra payload (insert-med-team_id, intet orphan-vindue).
            store.set(id, { ...row, id, team_id: row.team_id ?? null });
            ids.push(id);
          }
          return { select() { return Promise.resolve({ data: ids.map((id) => ({ id })), error: null }); } };
        },
        update(patch) {
          return {
            eq(_col, id) {
              const row = store.get(id);
              if (row) Object.assign(row, patch);
              return Promise.resolve({ error: null });
            },
          };
        },
        delete() {
          return { eq(_col, id) { store.delete(id); return Promise.resolve({ error: null }); } };
        },
      };
      return builder;
    },
  };

  return { supabase, store, teams, fakeDerive, appConfigReads };
}

// Fake-generator: stærke stats (80) som SKAL clampes i buildWeakStarterPool, med
// blandet demografi så youth/dom-split fungerer. Navne varierer pr. seed så
// determinisme-/variations-testen kan skelne to hold.
function makeFakeGenerate() {
  return ({ count, seed }) => ({
    riders: Array.from({ length: count }, (_, i) => ({
      pcm_id: null, firstname: `F${seed}_${i}`, lastname: `L${seed}_${i}`,
      birthdate: i % 2 === 0 ? "2006-01-01" : "1999-01-01",
      potentiale: i % 2 === 0 ? 5 : 3,
      ...Object.fromEntries(STAT_KEYS.map((k) => [k, 80])),
      _meta: { age: i % 2 === 0 ? 20 : 27 },
    })),
    coverage: {}, seed: 0,
  });
}

// Pool med tydelig struktur: nogle stjerner (højeste base_value, ikke unge),
// rigeligt unge (18-21, høj potentiale, mid base_value) + domestiques (lav).
function makePool({ stars = 4, young = 18, dom = 18 } = {}) {
  const pool = [];
  for (let i = 0; i < stars; i++) pool.push({ id: `star-${i}`, age: 27, potentiale: 5, base_value: 5_000_000 - i });
  for (let i = 0; i < young; i++) pool.push({ id: `young-${i}`, age: 20, potentiale: 5, base_value: 800_000 - i * 100 });
  for (let i = 0; i < dom; i++) pool.push({ id: `dom-${i}`, age: 27, potentiale: 3, base_value: 300_000 - i * 100 });
  return pool;
}

test("STARTER_SQUAD: kerne = unge + kerne-domestiques = MIN_RIDERS_FOR_RACE; total = kerne + hale", () => {
  assert.equal(STARTER_SQUAD.YOUTH_PER_TEAM + STARTER_SQUAD.DOMESTIQUE_PER_TEAM, STARTER_SQUAD.CORE_SIZE);
  assert.equal(STARTER_SQUAD.CORE_SIZE, MIN_RIDERS_FOR_RACE, "kernen forbliver løbs-minimummet");
  assert.equal(STARTER_SQUAD.TOTAL_SIZE, STARTER_SQUAD.CORE_SIZE + STARTER_SQUAD.TAIL_SIZE);
  assert.equal(STARTER_SQUAD.TOTAL_SIZE, 12);
});

test("computeAge regner alder ud fra birthdate vs referenceår", () => {
  assert.equal(computeAge("2005-03-01", 2026), 21);
  assert.equal(computeAge("2000-12-31", 2026), 26);
});

test("hver manager får præcis CORE_SIZE ryttere, ingen overlap", () => {
  const teamIds = ["t1", "t2", "t3"];
  const pool = makePool({ stars: 6, young: 30, dom: 30 });
  const { assignments, leftToMarket } = allocateStarterSquads(pool, teamIds, { seed: 2026 });
  for (const t of teamIds) assert.equal(assignments[t].length, STARTER_SQUAD.CORE_SIZE);
  const assigned = teamIds.flatMap((t) => assignments[t]);
  assert.equal(new Set(assigned).size, assigned.length, "ingen rytter på to hold");
  assert.equal(assigned.length + leftToMarket.length, pool.length);
});

test("stjerner (top base_value) forhåndstildeles ALDRIG — bliver i markedet", () => {
  const teamIds = ["t1", "t2"];
  const pool = makePool({ stars: 6, young: 30, dom: 30 });
  const starCount = Math.floor(pool.length * STARTER_SQUAD.STAR_CUTOFF_FRACTION);
  const starIds = [...pool].sort((a, b) => b.base_value - a.base_value).slice(0, starCount).map((r) => r.id);
  const { assignments } = allocateStarterSquads(pool, teamIds, { seed: 2026 });
  const assigned = new Set(teamIds.flatMap((t) => assignments[t]));
  for (const id of starIds) assert.ok(!assigned.has(id), `stjerne ${id} må ikke tildeles`);
});

test("komposition: YOUTH_PER_TEAM unge + DOMESTIQUE_PER_TEAM domestiques pr. hold (rigelige pools)", () => {
  const teamIds = ["t1", "t2"];
  const pool = makePool({ stars: 4, young: 20, dom: 20 });
  const { assignments } = allocateStarterSquads(pool, teamIds, { seed: 2026 });
  for (const t of teamIds) {
    const ids = assignments[t];
    const young = ids.filter((id) => id.startsWith("young-")).length;
    const dom = ids.filter((id) => id.startsWith("dom-")).length;
    assert.equal(young, STARTER_SQUAD.YOUTH_PER_TEAM, `${t} unge`);
    assert.equal(dom, STARTER_SQUAD.DOMESTIQUE_PER_TEAM, `${t} domestiques`);
  }
});

test("top-up: skæv pool (få unge) giver stadig CORE_SIZE pr. hold", () => {
  const teamIds = ["t1", "t2"];
  const pool = makePool({ stars: 2, young: 2, dom: 40 }); // kun 2 unge til 8 youth-slots
  const { assignments } = allocateStarterSquads(pool, teamIds, { seed: 2026 });
  for (const t of teamIds) assert.equal(assignments[t].length, STARTER_SQUAD.CORE_SIZE);
});

test("seeded: samme seed → identisk allokering (dry-run = apply)", () => {
  const teamIds = ["t1", "t2", "t3"];
  const pool = makePool({ stars: 6, young: 30, dom: 30 });
  const a = allocateStarterSquads(pool, teamIds, { seed: 2026 });
  const b = allocateStarterSquads(pool, teamIds, { seed: 2026 });
  assert.deepEqual(a.assignments, b.assignments);
});

test("fairness: holdenes samlede base_value-spænd ≤ tolerance", () => {
  const teamIds = ["t1", "t2", "t3"];
  const pool = makePool({ stars: 6, young: 30, dom: 30 });
  const { stats } = allocateStarterSquads(pool, teamIds, { seed: 2026 });
  assert.ok(stats.maxSquadBaseValue - stats.minSquadBaseValue <= stats.fairnessTolerance,
    `spænd ${stats.maxSquadBaseValue - stats.minSquadBaseValue} > tolerance ${stats.fairnessTolerance}`);
});

// ── Race-hub 0c · distributeTailRiders (svag hale, snake-draft) ────────────────

test("distributeTailRiders: hvert hold får perTeam hale-ryttere, balanceret, ingen overlap", () => {
  const teamIds = ["t1", "t2", "t3"];
  const tailPool = Array.from({ length: 30 }, (_, i) => ({ id: `tail-${i}`, base_value: 7000 - i * 10 }));
  const { tailAssignments, leftToMarket } = distributeTailRiders(tailPool, teamIds, 4, { seed: 2026 });
  for (const t of teamIds) assert.equal(tailAssignments[t].length, 4, `${t} hale`);
  const assigned = teamIds.flatMap((t) => tailAssignments[t]);
  assert.equal(new Set(assigned).size, assigned.length, "ingen hale-rytter på to hold");
  assert.equal(assigned.length, 12);
  assert.equal(leftToMarket.length, 30 - 12, "resten falder ud (skal ikke ske ved korrekt pulje-størrelse)");
});

test("distributeTailRiders: deterministisk (samme seed → samme resultat)", () => {
  const teamIds = ["t1", "t2"];
  const tailPool = Array.from({ length: 8 }, (_, i) => ({ id: `tail-${i}`, base_value: 7000 - i }));
  const a = distributeTailRiders(tailPool, teamIds, 4, { seed: 2026 });
  const b = distributeTailRiders(tailPool, teamIds, 4, { seed: 2026 });
  assert.deepEqual(a.tailAssignments, b.tailAssignments);
});

// #1487: svag dedikeret start-pool. Stats clampes ind i [50,57] FØR derivation,
// så afledte styrke-evner lander ~5-21 (dybe domestikker, ingen stjerner).
test("buildWeakStarterPool: alle stats clampet til vinduet, pcm_id null, korrekt antal (#1487)", () => {
  // Fake-generator returnerer stærke ryttere (stats 80) → SKAL clampes ned til hi.
  const fakeGenerate = ({ count }) => ({
    riders: Array.from({ length: count }, (_, i) => ({
      pcm_id: null, firstname: `F${i}`, lastname: `L${i}`,
      birthdate: "2003-01-01", potentiale: 4,
      ...Object.fromEntries(STAT_KEYS.map((k) => [k, 80])),
      _meta: { age: 23 },
    })),
    coverage: {}, seed: 0,
  });
  const pool = buildWeakStarterPool({ count: 40, seed: 2026, referenceYear: 2026, generate: fakeGenerate });
  assert.equal(pool.length, 40);
  for (const r of pool) {
    assert.equal(r.pcm_id, null);
    assert.ok(!("_meta" in r), "_meta må ikke med i insert-payload");
    for (const k of STAT_KEYS) {
      assert.ok(
        r[k] >= STARTER_POOL_STAT_WINDOW.lo && r[k] <= STARTER_POOL_STAT_WINDOW.hi,
        `${k}=${r[k]} udenfor [${STARTER_POOL_STAT_WINDOW.lo},${STARTER_POOL_STAT_WINDOW.hi}]`,
      );
    }
  }
});

// FORWARD-GUARD (#1487): den ÆGTE produktions-kæde (rigtig generator → clamp →
// prod-fallback-derivation, dvs. deriveAbilities med tomt fysiologi-objekt) SKAL
// give svage ryttere. Fanger en fremtidig generator-/kalibrerings-ændring der ved
// et uheld gør start-puljen stærk igen. Tærskel 25 = ejer-målet "ingen over ~25".
test("svag start-pulje: afledte styrke-evner forbliver svage (≤25) (#1487 forward-guard)", () => {
  // De MENTALE evner er undtaget, og det er ikke en bekvemmelighed: de foedes af
  // en egen prior (profil + bred, deterministisk stoej, og for leadership et lille
  // alders-led), ikke af en enkelt stat. Et stat-vindue siger derfor intet om dem,
  // og denne gate maaler netop om STYRKE-evnerne foelger stat-klemmen. Foer #5268
  // stod tactics og aggression navngivet her af samme grund; listen udledes nu af
  // registret, saa en fremtidig mental evne ikke skal huskes ind i haanden.
  const MENTAL = new Set(ABILITY_REGISTRY.filter((a) => a.category === "mental").map((a) => a.key));
  const STAT_DRIVEN = VISIBLE_ABILITIES.filter((k) => !MENTAL.has(k));
  const pool = buildWeakStarterPool({ count: 200, seed: 2026, referenceYear: 2026 });
  let globalMax = 0;
  for (const r of pool) {
    // Prod-fallback-sti (relaunch/akademi): tomt fysiologi-objekt → ingen kontrast.
    const abilities = deriveAbilities({}, r, { asOfYear: 2026 });
    const maxStat = Math.max(...STAT_DRIVEN.map((k) => abilities[k]));
    globalMax = Math.max(globalMax, maxStat);
  }
  assert.ok(globalMax <= 25, `stærkeste styrke-evne ${globalMax} > 25 — start-puljen er ikke længere svag`);
});

// ── #3606: en NY managers start-trup bærer sit anlæg ind i DB'en ──────────────
// Dette er den sti spilleren møder først: 8 kerne + 4 hale = 12 ryttere
// (insertWeakSquadForTeam). Før #3606 blev generatorens træk kastet væk af
// toInsertPayload, så deriveForRiderIds byggede caps + endelig type på et
// bootstrap-GÆT — målt over 400 simulerede trupper fik 72,6 % af rytterne en
// anden synlig type end deres anlæg, og baroudeur alene fyldte 39,7 %.
// Testen fejler UDEN rettelsen: 0 af 12 rækker bar archetype_draw.
test("#3606 start-trup-payload (8 kerne + 4 hale): alle 12 bærer archetype_draw", () => {
  const teamId = "team-3606";
  const existingFoldedNames = new Set(); // delt kerne+hale, som i insertWeakSquadForTeam
  const payload = [
    ...buildWeakStarterPool({
      count: STARTER_SQUAD.CORE_SIZE, seed: deriveTeamSeed(2026 + 1487, teamId),
      referenceYear: 2026, existingFoldedNames, window: STARTER_POOL_STAT_WINDOW,
    }),
    ...buildWeakStarterPool({
      count: STARTER_SQUAD.TAIL_SIZE, seed: deriveTeamSeed(2026 + 1487 + 7, teamId),
      referenceYear: 2026, existingFoldedNames, window: STARTER_TAIL_STAT_WINDOW,
    }),
  ];

  assert.equal(payload.length, STARTER_SQUAD.TOTAL_SIZE);
  for (const [i, r] of payload.entries()) {
    const draw = r.archetype_draw;
    assert.ok(draw, `rytter ${i} af ${payload.length} mangler archetype_draw`);
    assert.ok("primary" in draw && "secondary" in draw, `rytter ${i}: anlægget mangler et felt`);
    assert.ok(RIDER_TYPE_KEYS.includes(draw.primary), `rytter ${i}: ugyldig primary '${draw.primary}'`);
  }
});

// Samme garanti for AI tier 1/2-stien (generateAiRiderBatchWithCap). Værdi-/type-
// gaten dér klassificerer kandidaten LOKALT før accept; læser den ikke det samme
// anlæg som payloaden bærer, vurderer den en anden rytter end den der lander i
// DB'en og AI_TIER_VALUE_CAP holder ikke (#2065-klassen).
test("#3606 AI-batch-payload bærer archetype_draw, og gaten dømmer på samme anlæg", () => {
  const batch = generateAiRiderBatchWithCap({
    count: 24, tierFractions: { superstar: 0, star: 0, solid: 0 }, valueCap: 400_000,
    seed: 3606, referenceYear: 2026,
  });
  assert.equal(batch.length, 24);
  for (const [i, r] of batch.entries()) {
    assert.ok(r.archetype_draw, `AI-rytter ${i} mangler archetype_draw`);
    assert.ok(RIDER_TYPE_KEYS.includes(r.archetype_draw.primary), `AI-rytter ${i}: ugyldig primary`);
  }
  // Gaten (typeShareCap) tæller den type deriveForRiderIds ENDER med. Med et
  // persisteret anlæg ER den typen = draw.primary, så loftet skal holde på DEN.
  const counts = new Map();
  for (const r of batch) counts.set(r.archetype_draw.primary, (counts.get(r.archetype_draw.primary) || 0) + 1);
  const maxPerType = Math.max(1, Math.ceil(24 * 0.4));
  for (const [type, n] of counts) {
    assert.ok(n <= maxPerType, `${type} fylder ${n}/24 — over typeShareCap (${maxPerType})`);
  }
});

test("starCutoffFraction 0: ingen stjerner ekskluderes — også den dyreste allokeres (#1487)", () => {
  const teamIds = ["t1", "t2"]; // 2×8 = 16 slots
  const pool = [
    { id: "rich", age: 27, potentiale: 3, base_value: 9_000_000 },
    ...Array.from({ length: 15 }, (_, i) => ({ id: `d${i}`, age: 27, potentiale: 3, base_value: 1000 + i })),
  ];
  const { assignments, leftToMarket } = allocateStarterSquads(pool, teamIds, { seed: 2026, starCutoffFraction: 0 });
  const assigned = new Set(teamIds.flatMap((t) => assignments[t]));
  assert.ok(assigned.has("rich"), "starCutoffFraction 0 → ingen ekskluderes, heller ikke den dyreste");
  assert.equal(assigned.size, 16);
  assert.equal(leftToMarket.length, 0);
});

test("runStarterSquadAllocation (#1487): generér svag pulje, derive (data-hale), tildel team_id", async () => {
  // 2 hold × TOTAL_SIZE = 24 startryttere (kerne CORE_SIZE + hale TAIL_SIZE pr. hold).
  // Fake-generator: stærke stats (80) som SKAL clampes til vinduets hi før insert.
  const fakeGenerate = ({ count }) => ({
    riders: Array.from({ length: count }, (_, i) => ({
      pcm_id: null, firstname: `F${i}`, lastname: `L${i}`,
      birthdate: i % 2 === 0 ? "2006-01-01" : "1999-01-01",
      potentiale: i % 2 === 0 ? 5 : 3,
      ...Object.fromEntries(STAT_KEYS.map((k) => [k, 80])),
      _meta: { age: 20 },
    })),
    coverage: {}, seed: 0,
  });
  const derived = [];
  const fakeDerive = async (_sb, ids) => { derived.push(...ids); };

  const inserted = [];
  const updates = [];
  // #2894/#2902: to hold i forskellige divisioner + en aktiv sæson ≠ 1, så
  // forward-guard-assertions nedenfor ikke kan passere ved et tilfælde (fx en
  // hardcodet division/sæson-1-antagelse i implementeringen).
  const teamDivisions = { t1: 1, t2: 3 };
  const ACTIVE_SEASON = 4;
  const supabase = {
    from(table) {
      if (table === "seasons") {
        const api = {
          select() { return api; },
          eq() { return api; },
          maybeSingle() { return Promise.resolve({ data: { number: ACTIVE_SEASON }, error: null }); },
        };
        return api;
      }
      if (table === "teams") {
        let ids = [];
        const api = {
          select() { return api; },
          in(_c, i) { ids = i; return api; },
          order() { return api; },
          range() { return Promise.resolve({ data: ids.map((id) => ({ id, division: teamDivisions[id] ?? null })), error: null }); },
          // #1563-markørskrivning (setSquadMarker) — samler i samme `updates`-array
          // som riders-updates, matcher det oprindelige table-agnostiske mock-design.
          update(patch) { return { eq(_c, id) { updates.push({ id, ...patch }); return Promise.resolve({ error: null }); } }; },
        };
        return api;
      }
      let cols = null;
      let inIds = null;
      const api = {
        select(c) { cols = c; return api; },
        is() { return api; },
        eq() { return api; },
        in(_c, ids) { inIds = ids; return api; },
        order() { return api; },
        gte() { return api; },
        lt() { return api; },
        limit() { return Promise.resolve({ data: [], error: null }); },
        range() {
          if (cols && cols.includes("firstname")) return Promise.resolve({ data: [], error: null }); // navne-fetch
          if (inIds) {
            return Promise.resolve({
              data: inIds.map((id) => ({ id, birthdate: "2000-01-01", potentiale: 3, base_value: 5000, current_production_value: 40000 })),
              error: null,
            });
          }
          return Promise.resolve({ data: [], error: null });
        },
        insert(rows) {
          const start = inserted.length;
          inserted.push(...rows);
          return { select() { return Promise.resolve({ data: rows.map((_, i) => ({ id: `weak-${start + i}` })), error: null }); } };
        },
        update(patch) { return { eq(_c, id) { updates.push({ id, ...patch }); return Promise.resolve({ error: null }); } }; },
      };
      return api;
    },
  };
  const getManagerTeams = async () => [{ id: "t1" }, { id: "t2" }];
  const deps = { generate: fakeGenerate, derive: fakeDerive };

  const dry = await runStarterSquadAllocation(supabase, { dryRun: true, seed: 2026, getManagerTeams, deps });
  assert.equal(dry.teams, 2);
  assert.equal(dry.assigned, 0);
  assert.equal(inserted.length, 0, "dry-run indsætter intet");
  assert.equal(updates.length, 0, "dry-run skriver intet");

  const applied = await runStarterSquadAllocation(supabase, { dryRun: false, seed: 2026, getManagerTeams, deps });
  assert.equal(inserted.length, 2 * STARTER_SQUAD.TOTAL_SIZE, "24 svage ryttere indsat (12/hold)");
  for (const r of inserted) {
    for (const k of STAT_KEYS) assert.ok(r[k] <= STARTER_POOL_STAT_WINDOW.hi, `${k} ikke clampet`);
  }
  assert.equal(derived.length, 2 * STARTER_SQUAD.TOTAL_SIZE, "alle nye ryttere derivet (data-hale)");
  assert.equal(applied.assigned, 2 * STARTER_SQUAD.TOTAL_SIZE);
  // updates rummer nu både team_id-tildelinger (24) og #1563-markør-skrivninger (2).
  const teamIdUpdates = updates.filter((u) => "team_id" in u);
  const markerUpdates = updates.filter((u) => "starter_squad_allocated_at" in u);
  assert.equal(teamIdUpdates.length, 2 * STARTER_SQUAD.TOTAL_SIZE, "24 team_id-tildelinger");
  assert.ok(teamIdUpdates.every((u) => u.team_id === "t1" || u.team_id === "t2"));
  assert.equal(markerUpdates.length, 2, "#1563: begge hold markeret som start-trup-allokeret");

  // #2894/#2902 root-cause forward-guard: HVER team_id-tildeling bærer OGSÅ
  // salary + contract_length + contract_end_season — allokeringen må aldrig igen
  // regne ud i team_id-only og efterlade kontrakt-felterne NULL.
  for (const u of teamIdUpdates) {
    // #3037: start-kontrakter må ALDRIG have length 1 — de skal overleve den
    // sæson holdet allokeres i, ellers frigives rytterne ved næste sæsonovergang.
    assert.ok(u.contract_length >= 2 && u.contract_length <= 3, `contract_length ${u.contract_length} ude af 2-3 (#3037: min. 2)`);
    assert.equal(u.contract_end_season, ACTIVE_SEASON + u.contract_length - 1, "end = aktiv sæson + length - 1 (aldrig hardcodet sæson 1)");
    assert.ok(u.contract_end_season > ACTIVE_SEASON, "#3037: contract_end_season > aktiv sæson (overlever allokerings-sæsonens slut)");
    const expectedSalary = computeFrozenSalary({ current_production_value: 40000 });
    assert.equal(u.salary, expectedSalary, `salary matcher computeFrozenSalary for hold ${u.team_id}`);
    assert.ok(u.salary > 0, "salary aldrig 0/NULL");
  }
  // #3989: holdene ligger i division 1 og 3, og netop DERFOR skal lønnen være ens.
  // Samme rytter koster det samme uanset hvilket hold han lander på.
  const t1Salary = teamIdUpdates.find((u) => u.team_id === "t1").salary;
  const t2Salary = teamIdUpdates.find((u) => u.team_id === "t2").salary;
  assert.equal(t1Salary, t2Salary, "løn må IKKE skalere med division (division 1 vs 3)");
});

// ── #1560 · allocateStarterSquadForTeam (single-team-bootstrap) ────────────────

test("#1560 hash/seed: deriveTeamSeed er deterministisk + hold-unik", () => {
  assert.equal(hashStringToSeed("abc"), hashStringToSeed("abc"), "samme streng → samme hash");
  assert.notEqual(hashStringToSeed("team-a"), hashStringToSeed("team-b"), "to hold → forskellige hash");
  assert.equal(deriveTeamSeed(2026, "team-a"), deriveTeamSeed(2026, "team-a"), "samme baseSeed+teamId → samme seed");
  assert.notEqual(deriveTeamSeed(2026, "team-a"), deriveTeamSeed(2026, "team-b"), "forskellige hold → forskellige seed");
  assert.ok(Number.isInteger(deriveTeamSeed(2026, "team-a")) && deriveTeamSeed(2026, "team-a") >= 0, "32-bit uint");
});

test("#1560 single-team happy path: præcis TOTAL_SIZE ryttere med korrekt team_id", async () => {
  const { supabase, store, teams, fakeDerive } = createRidersMock();
  const res = await allocateStarterSquadForTeam(supabase, "new-team-1", {
    seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive,
  });

  assert.equal(res.assigned, STARTER_SQUAD.TOTAL_SIZE, "12 ryttere tildelt (8 kerne + 4 hale)");
  const onTeam = [...store.values()].filter((r) => r.team_id === "new-team-1");
  assert.equal(onTeam.length, STARTER_SQUAD.TOTAL_SIZE, "12 ryttere har team_id på holdet");
  assert.equal(store.size, STARTER_SQUAD.TOTAL_SIZE, "kun de 12 nye ryttere blev oprettet");
  assert.ok(teams.get("new-team-1").starter_squad_allocated_at, "markør sat efter allokering (#1563)");
  assert.equal([...store.values()].filter((r) => r.team_id == null).length, 0,
    "ingen orphan-ryttere — insert sætter team_id direkte (#1563)");
  // Alle insertede stats clampet til vinduet (svag pulje).
  for (const r of store.values()) {
    for (const k of STAT_KEYS) {
      assert.ok(r[k] >= STARTER_POOL_STAT_WINDOW.lo && r[k] <= STARTER_POOL_STAT_WINDOW.hi, `${k}=${r[k]} udenfor vindue`);
    }
  }
});

// #2894/#2902 root-cause forward-guard: single-team-bootstrap-stien (signup) må
// ALDRIG igen efterlade salary/contract_length/contract_end_season NULL — det var
// netop denne sti der producerede de 1.326 rører-ryttere/138 hold (25/7). Aktiv
// sæson + division kommer fra mock'ens seasons/teams-tabeller (#2894/#2902).
test("#2894/#2902 single-team: allokering sætter salary + contract_length + contract_end_season", async () => {
  const ACTIVE_SEASON = 3;
  const { supabase, store, fakeDerive } = createRidersMock({
    teamMarkers: { "contract-team": { starter_squad_allocated_at: null, division: 2 } },
    activeSeasonNumber: ACTIVE_SEASON,
  });
  const res = await allocateStarterSquadForTeam(supabase, "contract-team", {
    seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive,
  });

  assert.equal(res.assigned, STARTER_SQUAD.TOTAL_SIZE);
  const riders = [...store.values()].filter((r) => r.team_id === "contract-team");
  assert.equal(riders.length, STARTER_SQUAD.TOTAL_SIZE);
  for (const r of riders) {
    assert.ok(r.salary != null && r.salary > 0, `rytter ${r.id} mangler salary`);
    // #3037: start-kontrakter må ALDRIG have length 1 — signup sent i sæsonen må
    // ikke give en kontrakt der udløber ved den næste sæsonovergang.
    assert.ok(r.contract_length >= 2 && r.contract_length <= 3, `rytter ${r.id} contract_length ${r.contract_length} ude af 2-3 (#3037: min. 2)`);
    assert.equal(r.contract_end_season, ACTIVE_SEASON + r.contract_length - 1,
      `rytter ${r.id} contract_end_season skal følge den AKTIVE sæson (${ACTIVE_SEASON}), ikke en hardcodet sæson 1`);
    assert.ok(r.contract_end_season > ACTIVE_SEASON, `rytter ${r.id} #3037: contract_end_season skal være > aktiv sæson (${ACTIVE_SEASON})`);
    const expectedSalary = computeFrozenSalary({ current_production_value: r.current_production_value, division: 2 });
    assert.equal(r.salary, expectedSalary, `rytter ${r.id} salary matcher computeFrozenSalary (division 2)`);
  }
});

// #2894/#2902: "re-derived"-heal-grenen (insert lykkedes, derive/markør fejlede
// sidst) skal OGSÅ heale kontrakt-felterne — ikke kun re-køre derive-kæden. Uden
// dette ville en rytter der allerede havde team_id, men intet salary (fra FØR
// fixet), forblive kontraktløs efter en heal.
test("#2894/#2902 single-team heal (re-derived): eksisterende TOTAL_SIZE-trup uden kontrakt-felter får dem sat", async () => {
  const seedRiders = Array.from({ length: STARTER_SQUAD.TOTAL_SIZE }, (_, i) => ({
    id: `pre-${i}`, team_id: "heal-contract-team", firstname: `F${i}`, lastname: `L${i}`,
    // Ingen salary/contract_length/contract_end_season — spejler prod-tilstanden
    // FØR #2894/#2902-fixet.
  }));
  const { supabase, store, fakeDerive } = createRidersMock({
    seedRiders,
    teamMarkers: { "heal-contract-team": { starter_squad_allocated_at: null, division: 1 } },
    activeSeasonNumber: 2,
  });
  const res = await allocateStarterSquadForTeam(supabase, "heal-contract-team", {
    seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive,
  });

  assert.equal(res.recovered, "re-derived");
  assert.equal(res.assigned, STARTER_SQUAD.TOTAL_SIZE);
  for (const r of store.values()) {
    assert.ok(r.salary != null && r.salary > 0, `rytter ${r.id} skal have fået salary af heal-grenen`);
    assert.ok(r.contract_end_season != null, `rytter ${r.id} skal have fået contract_end_season af heal-grenen`);
  }
});

// FORWARD-GUARD (#1560/#1487): den ÆGTE gen-kæde for ÉT hold (8 ryttere) skal give
// svage afledte evner (top ≤25) + trup-styrke i [50,57]. Spejler den eksisterende
// multi-team forward-guard, men for single-team-seedet (deriveTeamSeed).
test("#1560 forward-guard: single-team gen-kæde → top-evne ≤25 + stats i [50,57]", () => {
  // De MENTALE evner er undtaget, og det er ikke en bekvemmelighed: de foedes af
  // en egen prior (profil + bred, deterministisk stoej, og for leadership et lille
  // alders-led), ikke af en enkelt stat. Et stat-vindue siger derfor intet om dem,
  // og denne gate maaler netop om STYRKE-evnerne foelger stat-klemmen. Foer #5268
  // stod tactics og aggression navngivet her af samme grund; listen udledes nu af
  // registret, saa en fremtidig mental evne ikke skal huskes ind i haanden.
  const MENTAL = new Set(ABILITY_REGISTRY.filter((a) => a.category === "mental").map((a) => a.key));
  const STAT_DRIVEN = VISIBLE_ABILITIES.filter((k) => !MENTAL.has(k));
  const teamSeed = deriveTeamSeed((2026 + 1487) >>> 0, "fwd-guard-team");
  const pool = buildWeakStarterPool({ count: STARTER_SQUAD.CORE_SIZE, seed: teamSeed, referenceYear: 2026 });
  assert.equal(pool.length, STARTER_SQUAD.CORE_SIZE);

  // #5269: vinduet er ikke længere et STAT-vindue — de felter findes ikke for en
  // nyfødt. Det er oversat til et EVNE-loft der PERSISTERES i
  // archetype_draw.birth.cap, så en re-derive ikke kan genoplive en uklemt
  // profil. Oversættelsen er den samme lineære afbildning stats altid har haft.
  const abilitiesOf = (r, i) => {
    const row = { ...r, id: `fwd-${i}` };
    return isBornFromPriors(row) ? deriveBirthAbilities(row, { age: 27 }) : deriveAbilities({}, row, { asOfYear: 2026 });
  };
  const coreCap = Math.round(statLevelToAbility(STARTER_POOL_STAT_WINDOW.hi));
  const tailCap = Math.round(statLevelToAbility(STARTER_TAIL_STAT_WINDOW.hi));

  let globalMax = 0;
  pool.forEach((r, i) => {
    if (isBornFromPriors(r)) {
      assert.equal(r.archetype_draw.birth.cap, coreCap, "kerne-puljen mangler sit persisterede evne-loft");
    } else {
      for (const k of STAT_KEYS) {
        assert.ok(r[k] >= STARTER_POOL_STAT_WINDOW.lo && r[k] <= STARTER_POOL_STAT_WINDOW.hi,
          `${k}=${r[k]} udenfor [${STARTER_POOL_STAT_WINDOW.lo},${STARTER_POOL_STAT_WINDOW.hi}]`);
      }
    }
    const abilities = abilitiesOf(r, i);
    globalMax = Math.max(globalMax, ...STAT_DRIVEN.map((k) => abilities[k]));
  });
  assert.ok(globalMax <= 25, `stærkeste styrke-evne ${globalMax} > 25 — single-team-puljen er ikke svag`);

  // Halen ([50,52] → evne-loft 7) er endnu svagere end kernen.
  const tailSeed = deriveTeamSeed((2026 + 1487 + 7) >>> 0, "fwd-guard-team");
  const tailPool = buildWeakStarterPool({ count: STARTER_SQUAD.TAIL_SIZE, seed: tailSeed, referenceYear: 2026, window: STARTER_TAIL_STAT_WINDOW });
  let tailMax = 0;
  tailPool.forEach((r, i) => {
    if (isBornFromPriors(r)) {
      assert.equal(r.archetype_draw.birth.cap, tailCap, "hale-puljen mangler sit persisterede evne-loft");
    } else {
      for (const k of STAT_KEYS) {
        assert.ok(r[k] >= STARTER_TAIL_STAT_WINDOW.lo && r[k] <= STARTER_TAIL_STAT_WINDOW.hi, `${k}=${r[k]} udenfor hale-vindue`);
      }
    }
    const abilities = abilitiesOf(r, i);
    tailMax = Math.max(tailMax, ...STAT_DRIVEN.map((k) => abilities[k]));
  });
  assert.ok(tailMax <= 12, `hale-top-evne ${tailMax} > 12 — halen er ikke ekstra-svag`);
  assert.ok(tailMax < globalMax, `halen (${tailMax}) skal være svagere end kernen (${globalMax})`);
});

test("#1560 determinisme + variation: forskellige hold → forskellige reproducerbare trupper", async () => {
  const generate = makeFakeGenerate();
  // Samme teamId+seed kaldt to gange (fra rene mocks) → identiske inserterede navne.
  const a1 = createRidersMock();
  const a2 = createRidersMock();
  await allocateStarterSquadForTeam(a1.supabase, "team-A", { seed: 2026, generate, derive: a1.fakeDerive });
  await allocateStarterSquadForTeam(a2.supabase, "team-A", { seed: 2026, generate, derive: a2.fakeDerive });
  const names = (store) => [...store.values()].map((r) => `${r.firstname} ${r.lastname}`).sort();
  assert.deepEqual(names(a1.store), names(a2.store), "samme teamId+seed → reproducerbar trup");

  // Forskellige teamId → forskellige trupper (per-hold seed).
  const b = createRidersMock();
  await allocateStarterSquadForTeam(b.supabase, "team-B", { seed: 2026, generate, derive: b.fakeDerive });
  assert.notDeepEqual(names(a1.store), names(b.store), "forskellige hold → forskellige ryttere");
});

test("#1560/#1563 idempotens: kald to gange for samme hold → markør gør andet kald til no-op", async () => {
  const { supabase, store, fakeDerive } = createRidersMock();
  const generate = makeFakeGenerate();
  const first = await allocateStarterSquadForTeam(supabase, "idem-team", { seed: 2026, generate, derive: fakeDerive });
  assert.equal(first.assigned, STARTER_SQUAD.TOTAL_SIZE);

  const second = await allocateStarterSquadForTeam(supabase, "idem-team", { seed: 2026, generate, derive: fakeDerive });
  assert.equal(second.assigned, 0, "andet kald allokerer intet");
  assert.equal(second.skipped, "already-allocated");
  assert.equal(store.size, STARTER_SQUAD.TOTAL_SIZE, "stadig kun 12 ryttere — ingen dobbelt-allokering");
  assert.equal([...store.values()].filter((r) => r.team_id === "idem-team").length, STARTER_SQUAD.TOTAL_SIZE);
});

test("#1563 idempotens: hold med markør sat (fx backfilled relaunch-trup) røres ikke", async () => {
  const { supabase, store, fakeDerive } = createRidersMock({
    seedRiders: [{ id: "existing-1", team_id: "relaunch-team", firstname: "Old", lastname: "Rider" }],
    teamMarkers: { "relaunch-team": { starter_squad_allocated_at: "2026-06-18T00:00:00Z", created_at: "2026-06-18T00:00:00Z" } },
  });
  const res = await allocateStarterSquadForTeam(supabase, "relaunch-team", {
    seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive,
  });
  assert.equal(res.assigned, 0);
  assert.equal(res.skipped, "already-allocated");
  assert.equal(store.size, 1, "ingen nye ryttere oprettet");
});

// ── #1563 · exploit-sikkerhed + self-heal af delvis/fuld bootstrap-fejl ────────

test("#1563 exploit-sikker: markør sat + 0 ryttere (ejer har solgt ned) → INGEN gratis trup", async () => {
  // Et legitimt hold KAN sælge sig under 8 (ingen sælg-guard). Markøren forhindrer
  // at det får en ny gratis start-trup — sandheden er markøren, ikke rytter-antallet.
  const { supabase, store, fakeDerive } = createRidersMock({
    teamMarkers: { "sold-down": { starter_squad_allocated_at: "2026-06-18T00:00:00Z", created_at: "2026-06-18T00:00:00Z" } },
  });
  const res = await allocateStarterSquadForTeam(supabase, "sold-down", {
    seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive,
  });
  assert.equal(res.skipped, "already-allocated");
  assert.equal(res.assigned, 0);
  assert.equal(store.size, 0, "ingen ryttere oprettet til et hold der selv har solgt ned");
});

test("#1563 heal fuld fejl: markør null + 0 ryttere → allokér 12 + sæt markør", async () => {
  const { supabase, store, teams, fakeDerive } = createRidersMock();
  const res = await allocateStarterSquadForTeam(supabase, "stuck-empty", {
    seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive,
  });
  assert.equal(res.assigned, STARTER_SQUAD.TOTAL_SIZE);
  assert.equal([...store.values()].filter((r) => r.team_id === "stuck-empty").length, STARTER_SQUAD.TOTAL_SIZE);
  assert.ok(teams.get("stuck-empty").starter_squad_allocated_at, "markør sat efter heal");
});

test("#1563 heal delvis (derive/markør fejlede): markør null + 12 ryttere → re-derive, INGEN nye, markør sat", async () => {
  const seedRiders = Array.from({ length: STARTER_SQUAD.TOTAL_SIZE }, (_, i) => ({
    id: `pre-${i}`, team_id: "derive-failed", firstname: `F${i}`, lastname: `L${i}`,
  }));
  const { supabase, store, teams, fakeDerive } = createRidersMock({ seedRiders });
  const res = await allocateStarterSquadForTeam(supabase, "derive-failed", {
    seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive,
  });
  assert.equal(res.recovered, "re-derived");
  assert.equal(res.assigned, STARTER_SQUAD.TOTAL_SIZE);
  assert.equal(store.size, STARTER_SQUAD.TOTAL_SIZE, "ingen NYE ryttere — de 12 eksisterende re-derives");
  assert.ok(store.get("pre-0").base_value > 0, "fakeDerive kørte (base_value sat)");
  assert.ok(teams.get("derive-failed").starter_squad_allocated_at, "markør sat efter heal");
});

test("#1563 heal delvis-insert: markør null + 3 ryttere → ryd det halve + re-allokér til 12", async () => {
  const seedRiders = Array.from({ length: 3 }, (_, i) => ({
    id: `partial-${i}`, team_id: "partial-team", firstname: `F${i}`, lastname: `L${i}`,
  }));
  const { supabase, store, teams, fakeDerive } = createRidersMock({ seedRiders });
  const res = await allocateStarterSquadForTeam(supabase, "partial-team", {
    seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive,
  });
  assert.equal(res.recovered, "cleaned-partial");
  assert.equal(res.assigned, STARTER_SQUAD.TOTAL_SIZE);
  assert.equal([...store.values()].filter((r) => r.team_id === "partial-team").length, STARTER_SQUAD.TOTAL_SIZE);
  assert.equal(store.size, STARTER_SQUAD.TOTAL_SIZE, "de 3 delvise ryttere ryddet, 12 friske indsat");
  assert.ok(!store.has("partial-0"), "den delvise trup blev ryddet");
  assert.ok(teams.get("partial-team").starter_squad_allocated_at, "markør sat efter heal");
});

// CYCLINGZONE-42: den gamle else-gren tog OGSÅ n>SIZE og slettede hele truppen for at
// bygge en 12-mands manager-trup. Et markør-NULL hold med FLERE end SIZE ryttere er per
// definition ikke et halvt signup-forsøg (bootstrappen indsætter præcis SIZE i ét batch)
// — det er et hold fra en anden sti (AI-fyld, AI_SQUAD = op til 24). Kast, slet aldrig.
test("CYCLINGZONE-42: markør null + FLERE end 12 ryttere → kast, ingen ryttere slettet", async () => {
  const oversized = STARTER_SQUAD.TOTAL_SIZE + 8;
  const seedRiders = Array.from({ length: oversized }, (_, i) => ({
    id: `ai-${i}`, team_id: "ai-fill-team", firstname: `F${i}`, lastname: `L${i}`,
  }));
  const { supabase, store, teams, fakeDerive } = createRidersMock({ seedRiders });

  await assert.rejects(
    () => allocateStarterSquadForTeam(supabase, "ai-fill-team", {
      seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive,
    }),
    /nægter at slette truppen/,
    "en for stor trup må aldrig ryddes af manager-bootstrappen"
  );

  assert.equal(store.size, oversized, "ingen ryttere slettet");
  assert.equal([...store.values()].filter((r) => r.team_id === "ai-fill-team").length, oversized);
  assert.equal(teams.get("ai-fill-team").starter_squad_allocated_at, null, "markør IKKE sat ved afvisning");
});

// ── #4876 · ALDERS-AKSEN: start-trupper skal måles mod den AKTIVE sæson ────────
//
// Rod-årsagen bag #4876: referenceYear defaultede til LAUNCH_POPULATION.referenceYear
// (2026 = sæson 1), mens generatoren klamper alderen til [18, 39] MOD netop det år
// (birthYear = referenceYear − age). I sæson 3 betød "39" derfor en SÆSON-alder på
// 41 — over spillets garanterede pensionsalder (40), og over værdimodellens
// karriere-horisont, så rytteren ikke kunne værdisættes og heal-sweepen loopede.
// Målt i prod 6/9: 7 menneskehold havde fået en start-trup-rytter på 40-41.

test("#4876: referenceYear udledes af den AKTIVE sæson, ikke af lanceringsåret", async () => {
  const seenReferenceYears = [];
  const capturingGenerate = (opts) => {
    seenReferenceYears.push(opts.referenceYear);
    return makeFakeGenerate()(opts);
  };
  const { supabase, fakeDerive } = createRidersMock({ activeSeasonNumber: 3 });

  await allocateStarterSquadForTeam(supabase, "season-3-team", {
    seed: 2026, generate: capturingGenerate, derive: fakeDerive,
  });

  assert.ok(seenReferenceYears.length > 0, "generatoren blev aldrig kaldt");
  for (const year of seenReferenceYears) {
    assert.equal(year, seasonReferenceYear(3),
      `sæson 3 skal generere mod ${seasonReferenceYear(3)}, ikke ${year} (lanceringsåret var 2026)`);
  }
});

test("#4876: et EKSPLICIT referenceYear vinder stadig (harnesses/launch-replay)", async () => {
  const seenReferenceYears = [];
  const capturingGenerate = (opts) => {
    seenReferenceYears.push(opts.referenceYear);
    return makeFakeGenerate()(opts);
  };
  const { supabase, fakeDerive } = createRidersMock({ activeSeasonNumber: 3 });

  await allocateStarterSquadForTeam(supabase, "pinned-team", {
    seed: 2026, referenceYear: 2026, generate: capturingGenerate, derive: fakeDerive,
  });

  assert.ok(seenReferenceYears.length > 0, "generatoren blev aldrig kaldt");
  for (const year of seenReferenceYears) {
    assert.equal(year, 2026, "et eksplicit referenceYear må ikke overskrives af den aktive sæson");
  }
});

// DEN TEST DER VILLE HAVE FANGET #4876: kør den ÆGTE generator gennem
// signup-stien i en sen sæson og mål sæson-alderen på det der faktisk indsættes.
// En ny spiller må ALDRIG få en rytter der allerede er på eller over den
// garanterede pensionsalder — han ville forsvinde ved næste sæsonskifte.
//
// Hold-id'erne er IKKE tilfældigt valgt: de seks er målt frem som præcis de hold
// der under det GAMLE default (referenceYear 2026) producerede en rytter på 40-41
// i sæson 3. Vagten fælder derfor beviseligt den gamle kode — kørt mod hele
// stien med 2026-aksen giver den 27 overtrædelser ud af 2.400 ryttere (200 hold,
// ~1 dud pr. 8 nye hold, hvilket matcher de 7 ramte hold målt i prod 6/9), og 0
// ud af 2.400 med den aktive sæsons akse. Hver allokering får sin EGEN mock, så
// navne-unikheden ikke flytter puljen mellem holdene.
test("#4876 forward-guard: ingen start-trup-rytter er på/over pensionsalderen i en sen sæson", async () => {
  const ACTIVE_SEASON = 3;
  const RETIREMENT_AGE = PROGRESSION_CONFIG.retirement.guaranteedAge;
  // Målt: disse hold gav 40-41-årige under den gamle 2026-akse.
  const teamIds = ["age-probe-1", "age-probe-15", "age-probe-16", "age-probe-18", "age-probe-23", "age-probe-27"];

  for (const teamId of teamIds) {
    const { supabase, store, fakeDerive } = createRidersMock({ activeSeasonNumber: ACTIVE_SEASON });
    await allocateStarterSquadForTeam(supabase, teamId, {
      seed: 2026, generate: generateFictionalRiders, derive: fakeDerive,
    });

    const riders = [...store.values()].filter((r) => r.team_id === teamId);
    assert.equal(riders.length, STARTER_SQUAD.TOTAL_SIZE, `${teamId}: 12 ryttere allokeret`);
    for (const r of riders) {
      const age = ageForSeason(r.birthdate, ACTIVE_SEASON);
      assert.ok(age >= STARTER_SQUAD.YOUNG_AGE_MIN,
        `${teamId}/${r.id}: sæson-alder ${age} er under generatorens gulv (${STARTER_SQUAD.YOUNG_AGE_MIN})`);
      assert.ok(age < RETIREMENT_AGE,
        `${teamId}/${r.id}: sæson-alder ${age} er på/over den garanterede pensionsalder (${RETIREMENT_AGE}) — en ny spiller ville miste ham ved sæsonskiftet`);
    }
  }
});

// ── #5327 · primær-type-kontakten når frem til generatoren ─────────────────────
// Kontakten (app_config) læses ÉN gang pr. allokering og sendes til ALLE
// generator-kald (kerne + hale). Slukket = byte-identisk med koden før kontakten.

// Spion omkring en generator: logger primaryTypeMode for hvert kald.
function spyGenerate(inner, seen) {
  return (opts) => {
    seen.push(opts.primaryTypeMode);
    return inner(opts);
  };
}

// Kaldformen FØR #5327: generatoren fik aldrig en primaryTypeMode. Fjerner nøglen,
// så sammenligningen er mod den gamle kaldform, ikke mod en ny default.
function legacyGenerate({ primaryTypeMode: _dropped, ...opts }) {
  return generateFictionalRiders(opts);
}

test("#5327 buildWeakStarterPool: primaryTypeMode sendes til generatoren (default tier)", () => {
  const seen = [];
  buildWeakStarterPool({ count: 8, seed: 11, referenceYear: 2026, generate: spyGenerate(makeFakeGenerate(), seen) });
  buildWeakStarterPool({
    count: 8, seed: 11, referenceYear: 2026, generate: spyGenerate(makeFakeGenerate(), seen),
    primaryTypeMode: "distribution",
  });
  assert.deepEqual(seen, ["tier", "distribution"]);
});

test("#5327 generateAiRiderBatchWithCap: primaryTypeMode sendes til hver runde (default tier)", () => {
  for (const mode of [undefined, "distribution"]) {
    const seen = [];
    generateAiRiderBatchWithCap({
      count: 8, tierFractions: { superstar: 0, star: 0, solid: 0 }, valueCap: null, seed: 5327,
      referenceYear: 2026, generate: spyGenerate(generateFictionalRiders, seen),
      ...(mode ? { primaryTypeMode: mode } : {}),
    });
    assert.ok(seen.length > 0, "generatoren blev aldrig kaldt");
    for (const m of seen) assert.equal(m, mode ?? "tier");
  }
});

test("#5327 allocateStarterSquadForTeam: kontakten on → distribution til kerne OG hale, læst én gang", async () => {
  const seen = [];
  const { supabase, fakeDerive, appConfigReads } = createRidersMock({
    appConfig: { [PRIMARY_TYPE_MODE_FLAG_KEY]: "on" },
  });
  await allocateStarterSquadForTeam(supabase, "flag-on-team", {
    seed: 2026, generate: spyGenerate(makeFakeGenerate(), seen), derive: fakeDerive,
  });
  assert.deepEqual(seen, ["distribution", "distribution"], "kerne- og hale-kaldet");
  assert.equal(appConfigReads.filter((k) => k === PRIMARY_TYPE_MODE_FLAG_KEY).length, 1, "kontakten læses én gang");
});

test("#5327 allocateStarterSquadForTeam: off, beta, ukendt og manglende række → tier", async () => {
  for (const value of ["off", "beta", "maybe", undefined]) {
    const seen = [];
    const { supabase, fakeDerive } = createRidersMock({
      appConfig: value === undefined ? {} : { [PRIMARY_TYPE_MODE_FLAG_KEY]: value },
    });
    await allocateStarterSquadForTeam(supabase, `flag-${value}-team`, {
      seed: 2026, generate: spyGenerate(makeFakeGenerate(), seen), derive: fakeDerive,
    });
    assert.deepEqual(seen, ["tier", "tier"], `app_config = ${value}`);
  }
});

test("#5327 allocateStarterSquadForTeam: kontakten slukket = byte-identisk med kaldformen før kontakten", async () => {
  const runWith = async (appConfig, generate) => {
    const { supabase, store, fakeDerive } = createRidersMock({ appConfig });
    await allocateStarterSquadForTeam(supabase, "byte-identical-team", { seed: 2026, generate, derive: fakeDerive });
    return [...store.values()];
  };
  const legacy = await runWith({}, legacyGenerate);
  assert.equal(legacy.length, STARTER_SQUAD.TOTAL_SIZE);
  assert.deepEqual(await runWith({}, generateFictionalRiders), legacy, "manglende række");
  assert.deepEqual(await runWith({ [PRIMARY_TYPE_MODE_FLAG_KEY]: "off" }, generateFictionalRiders), legacy, "off");

  // Modprøve: tændt skal faktisk flytte den ægte generator, ellers beviser
  // byte-identiteten ovenfor ingenting.
  const on = await runWith({ [PRIMARY_TYPE_MODE_FLAG_KEY]: "on" }, generateFictionalRiders);
  assert.notDeepEqual(
    on.map((r) => r.archetype_draw?.primary),
    legacy.map((r) => r.archetype_draw?.primary),
    "tændt kontakt gav samme primære typer som slukket",
  );
});

test("#5327 runStarterSquadAllocation: kontakten on → distribution til begge puljer, også i dry-run", async () => {
  const seen = [];
  const { supabase, appConfigReads } = createRidersMock({
    appConfig: { [PRIMARY_TYPE_MODE_FLAG_KEY]: "on" },
  });
  const result = await runStarterSquadAllocation(supabase, {
    dryRun: true, seed: 2026,
    getManagerTeams: async () => [{ id: "t1" }, { id: "t2" }],
    deps: { generate: spyGenerate(makeFakeGenerate(), seen) },
  });
  assert.deepEqual(seen, ["distribution", "distribution"], "kerne- og hale-puljen");
  assert.equal(result.primaryTypeMode, "distribution", "tørkørslen viser kilden");
  assert.equal(appConfigReads.filter((k) => k === PRIMARY_TYPE_MODE_FLAG_KEY).length, 1, "kontakten læses én gang");
});

test("#5327 runStarterSquadAllocation: kontakten slukket → tier", async () => {
  const seen = [];
  const { supabase } = createRidersMock();
  const result = await runStarterSquadAllocation(supabase, {
    dryRun: true, seed: 2026,
    getManagerTeams: async () => [{ id: "t1" }],
    deps: { generate: spyGenerate(makeFakeGenerate(), seen) },
  });
  assert.deepEqual(seen, ["tier", "tier"]);
  assert.equal(result.primaryTypeMode, "tier");
});

// ── #7560: new starter squads are born under the scaled cap + carry a cache ──

test("#7560 allocateStarterSquadForTeam: every new starter carries the scaled-cap marker", async () => {
  const { supabase, store, fakeDerive } = createRidersMock();
  await allocateStarterSquadForTeam(supabase, "scaled-team", { seed: 2026, generate: generateFictionalRiders, derive: fakeDerive, now: () => new Date("2026-11-03T12:00:00Z") });
  const rows = [...store.values()];
  assert.equal(rows.length, STARTER_SQUAD.TOTAL_SIZE);
  for (const r of rows) {
    assert.equal(r.archetype_draw?.fill_cap, FILL_CAP_MODE_SCALED, "marker on " + r.id);
    assert.ok(isBornFromPriors(r), "own-priors birth (the default path)");
  }
});

test("#7560 side finding: the best-role cache is written at birth, tie-break by natural role", async () => {
  // Flat abilities tie every role, so the label can only come from the type.
  const flat = Object.fromEntries(DISPLAY_RECIPE_ABILITIES.map((k) => [k, 9]));
  const { supabase, store, fakeDerive } = createRidersMock({
    derivedAbilities: (_row, i) => ({ ...flat, primary_type: i % 2 === 0 ? "climber" : "gc", secondary_type: "tt" }),
  });
  await allocateStarterSquadForTeam(supabase, "cache-team", { seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive, now: () => new Date("2026-11-03T12:00:00Z") });
  const rows = [...store.values()];
  assert.equal(rows.length, STARTER_SQUAD.TOTAL_SIZE);
  for (const r of rows) {
    assert.equal(r.best_role, r.primary_type, "cache follows the natural role on a tie");
    assert.equal(r.best_role_rating, 9);
  }
});

test("#7560 side finding: a recovery run (squad inserted, marker NULL) still writes the cache", async () => {
  const flat = Object.fromEntries(DISPLAY_RECIPE_ABILITIES.map((k) => [k, 9]));
  const seedRiders = Array.from({ length: STARTER_SQUAD.TOTAL_SIZE }, (_, i) => ({ id: "rec-" + String(i).padStart(2, "0"), team_id: "recover-team" }));
  const { supabase, store, fakeDerive } = createRidersMock({
    seedRiders,
    derivedAbilities: () => ({ ...flat, primary_type: "puncheur", secondary_type: "climber" }),
  });
  const res = await allocateStarterSquadForTeam(supabase, "recover-team", {
    seed: 2026, generate: makeFakeGenerate(), derive: fakeDerive, now: () => new Date("2026-11-03T12:00:00Z"),
  });
  assert.equal(res.recovered, "re-derived");
  for (const r of store.values()) assert.equal(r.best_role, "puncheur");
});
