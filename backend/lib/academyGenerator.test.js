import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { makeRng, STAT_KEYS, BIRTH_MODE_PCM } from "./fictionalRiderGenerator.js";
import {
  isBornFromPriors, deriveBirthAbilities, birthAbilityKeys, YOUTH_BIRTH_BAND,
} from "./riderBirthPriors.js";
import { RIDER_TYPES } from "./riderTypes.js";
import { generateAcademyCandidates, generateYouthStats, drawPotentiale, POTENTIALE_TIERS, YOUTH_GEN_CONFIG } from "./academyGenerator.js";
import { seedPhysiologyFromLegacy } from "./physiologySeeding.js";
import { deriveAbilities } from "./abilityDerivation.js";

const REF_YEAR = 2026;

test("generateAcademyCandidates: 3-5 kandidater, is_serious afledt (pot>=4.5), alder 16-21", () => {
  // #5269: stat-delen af kontrakten gælder kun den gamle PCM-sti; den nye
  // default-sti har sin egen blok nederst i filen.
  const rng = makeRng(2026);
  const out = generateAcademyCandidates({ rng, referenceYear: REF_YEAR, existingNames: new Set(), mode: BIRTH_MODE_PCM });
  assert.ok(out.length >= 3 && out.length <= 5, `antal ${out.length}`);
  for (const c of out) {
    assert.equal(c.is_serious, c.rider.potentiale >= 4.5, "is_serious afledes af potentiale");
  }
  for (const c of out) {
    const age = REF_YEAR - Number(c.rider.birthdate.slice(0, 4));
    assert.ok(age >= 16 && age <= 21, `alder ${age}`);
    assert.equal(c.rider.pcm_id, null);
    assert.equal(c.rider.is_academy, false, "kandidat er endnu ikke signet");
    assert.equal(c.rider.team_id ?? null, null, "kandidat er ikke ejet endnu");
    assert.ok(c.rider.firstname && c.rider.lastname);
    // #3458 fase 2: stats er IKKE længere universelt lave — den boostede
    // signatur-stat (arketype-prior) kan lovligt nå helt op mod 99 (se
    // "akademi-kandidat har et anlæg"-testen nedenfor for det specifikke krav).
    // Her tjekkes kun den generelle skema-sanitet: alle 14 PCM-stats er heltal i
    // det lovlige 0-99-bånd.
    for (const k of STAT_KEYS) {
      assert.ok(Number.isInteger(c.rider[k]), `${k}=${c.rider[k]} skal være et heltal`);
      assert.ok(c.rider[k] >= 0 && c.rider[k] <= 99, `${k}=${c.rider[k]} uden for [0,99]`);
    }
  }
});

test("determinisme: samme seed → samme kuld", () => {
  const a = generateAcademyCandidates({ rng: makeRng(7), referenceYear: REF_YEAR, existingNames: new Set() });
  const b = generateAcademyCandidates({ rng: makeRng(7), referenceYear: REF_YEAR, existingNames: new Set() });
  assert.deepEqual(a.map((c) => c.rider.firstname), b.map((c) => c.rider.firstname));
});

// ─── #2064 S0: count/serious-overrides (søndags-drip) ──────────────────────────

test("countOverride=2 giver præcis 2 kandidater", () => {
  const out = generateAcademyCandidates({
    rng: makeRng(42),
    referenceYear: REF_YEAR,
    existingNames: new Set(),
    countOverride: 2,
  });
  assert.equal(out.length, 2);
});

test("drawPotentiale: geometrisk fordeling — monotont faldende og topstyret", () => {
  const rng = makeRng(20640719);
  const counts = new Map();
  const N = 200000;
  for (let i = 0; i < N; i++) {
    const p = drawPotentiale(rng);
    counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  // Monotont faldende over tiers
  for (let k = 1; k < POTENTIALE_TIERS.length; k++) {
    const prev = counts.get(POTENTIALE_TIERS[k - 1]) ?? 0;
    const cur = counts.get(POTENTIALE_TIERS[k]) ?? 0;
    assert.ok(cur < prev, `tier ${POTENTIALE_TIERS[k]} (${cur}) skal være sjældnere end ${POTENTIALE_TIERS[k - 1]} (${prev})`);
  }
  // Toppen: P(6.0) ≈ 0.114% — accepter 0.05%-0.2% ved N=200k
  const p6 = (counts.get(6) ?? 0) / N;
  assert.ok(p6 > 0.0005 && p6 < 0.002, `P(6.0)=${(p6 * 100).toFixed(3)}% uden for [0.05%, 0.2%]`);
  // Bunden: P(1.0) ≈ 45%
  const p1 = (counts.get(1) ?? 0) / N;
  assert.ok(p1 > 0.42 && p1 < 0.48, `P(1.0)=${(p1 * 100).toFixed(1)}% uden for [42%, 48%]`);
});

test("generateAcademyCandidates: is_serious afledes af potentiale (>= 4.5)", () => {
  const rng = makeRng(99);
  for (let i = 0; i < 50; i++) {
    const cands = generateAcademyCandidates({ rng, referenceYear: 2026, existingNames: new Set(), countOverride: 2 });
    for (const c of cands) assert.equal(c.is_serious, c.rider.potentiale >= 4.5);
  }
});

test("uden overrides er adfærden uændret (3-5 kandidater)", () => {
  const out = generateAcademyCandidates({
    rng: makeRng(42),
    referenceYear: REF_YEAR,
    existingNames: new Set(),
  });
  assert.ok(out.length >= 3 && out.length <= 5, `antal ${out.length}`);
});

test("nation-bias: identityBasis vægter dominant_nationality højere", () => {
  let dkBiased = 0, dkPlain = 0;
  for (let i = 0; i < 40; i++) {
    dkBiased += generateAcademyCandidates({ rng: makeRng(i), referenceYear: REF_YEAR, existingNames: new Set(),
      identityBasis: { dominant_nationality: "DK" } }).filter((c) => c.rider.nationality_code === "DK").length;
    dkPlain += generateAcademyCandidates({ rng: makeRng(i), referenceYear: REF_YEAR, existingNames: new Set() })
      .filter((c) => c.rider.nationality_code === "DK").length;
  }
  assert.ok(dkBiased > dkPlain, `biased ${dkBiased} skal > plain ${dkPlain}`);
});

// #3458 fase 2 (7/8) krævede her `climbing >= 70` på en 16-ÅRIG — og det var præcis
// den assertion der lod #3561 slippe i produktion: evne 70+ på en teenager er over
// spillets 50 dyreste ryttere (snit 80) og langt over senior-medianen (21). Testen
// hævdede at måle SEPARATION, men målte i virkeligheden absolut STYRKE.
//
// Omskrevet 2026-08-09: separationen skal stadig være der — den er reel og nødvendig —
// men INDEN FOR ungdomsbåndet (afledt top ~12, #2064's ejer-godkendte anker). En
// signatur-evne der topper båndet mens den dæmpede modsat-evne ligger i bunden ER
// separation; at hæve begge til voksen-niveau er ikke.
test("generateYouthStats: 16-årig climber → signatur-evnen (climbing) adskiller sig fra den dæmpede modsat-evne (sprint) INDEN FOR ungdomsbåndet", () => {
  const rng = makeRng(2026);
  const { stats, archetypeType } = generateYouthStats({ rng, age: 16, potentiale: 6, archetypeType: "climber" });
  const rider = { id: "y1", birthdate: "2010-06-15", potentiale: 6, height: 175, weight: 60, ...stats };
  const abil = deriveAbilities(seedPhysiologyFromLegacy(rider), rider);
  // Tallene er kalibreret mod #2064's ejer-godkendte anker ("16-årig bedste anlæg ~6")
  // og mod de faktiske prod-kuld fra før 7/8 (bedste evne 5,2 i snit ved 16 år).
  assert.ok(abil.climbing >= 5, `climbing ${abil.climbing} skal ligge i toppen af ungdomsbåndet (signatur, RIDER_TYPES-vægt 3)`);
  assert.ok(abil.climbing <= 15, `climbing ${abil.climbing} må IKKE forlade ungdomsbåndet — en 16-årig må ikke starte over senior-medianen (#3561)`);
  assert.ok(abil.sprint <= 3, `sprint ${abil.sprint} skal være tydeligt dæmpet (climber's eneste negative vægt)`);
  assert.ok(abil.climbing - abil.sprint >= 4, `separation ${abil.climbing - abil.sprint} skal være tydelig inden for båndet`);
  assert.equal(archetypeType, "climber");
});

test("generateYouthStats: 19-årig fødes stærkere end 16-årig (alders-skalering)", () => {
  const young = generateYouthStats({ rng: makeRng(5), age: 16, potentiale: 5, archetypeType: "sprinter" });
  const older = generateYouthStats({ rng: makeRng(5), age: 19, potentiale: 5, archetypeType: "sprinter" });
  const sum = (s) => Object.values(s.stats).reduce((a, b) => a + b, 0);
  assert.ok(sum(older) > sum(young), `19-årig ${sum(older)} skal > 16-årig ${sum(young)}`);
});

// #3458 fase 2 krævede her `maxStat >= 60`, dvs. at rå stats SKULLE bryde ungdoms-
// loftet (54) — assertionen håndhævede altså aktivt den regression der ramte prod 9/8.
// Omskrevet 2026-08-09 (#3561) til den modsatte, korrekte invariant: INGEN rå stat må
// overstige statCeil, og signaturen viser sig ved at ramme TOPPEN af båndet.
test("akademi-kandidat holder sig i ungdoms-båndet, med signaturen i toppen", () => {
  const out = generateAcademyCandidates({ rng: makeRng(2026), referenceYear: REF_YEAR, existingNames: new Set(), mode: BIRTH_MODE_PCM });
  const allStatKeys = ["stat_fl","stat_bj","stat_kb","stat_bk","stat_tt","stat_sp","stat_acc","stat_udh","stat_mod","stat_res","stat_ftr","stat_bro"];
  for (const c of out) {
    const maxStat = Math.max(...allStatKeys.map((k) => c.rider[k]));
    assert.ok(
      maxStat <= YOUTH_GEN_CONFIG.statCeil,
      `rå stat ${maxStat} over ungdoms-loftet ${YOUTH_GEN_CONFIG.statCeil} — start-evnen ville løfte ability_caps over potentiale-loftet (#3561)`
    );
    // Signaturen skal stadig VÆRE der — men som et RELATIVT løft, ikke et absolut
    // niveau: en 16-årig med potentiale 1 skal have lave stats hele vejen rundt.
    // Et absolut gulv (fx "maxStat >= 52") ville tvinge netop den rytter op i toppen
    // af båndet og genskabe "vinder fra start"-problemet i det små.
    const minStat = Math.min(...allStatKeys.map((k) => c.rider[k]));
    assert.ok(
      maxStat > minStat || maxStat >= YOUTH_GEN_CONFIG.statCeil,
      `ingen spredning i profilen (alle stats = ${maxStat}) og ikke mættet ved loftet — signatur-boostet virker ikke`
    );
  }
});

test("generateYouthStats: høj-potentiale TENDERER mod stærkere start (gns), men overlapper", () => {
  const archetypes = ["climber","sprinter","tt","gc","puncheur","brostensrytter","rouleur","baroudeur"];
  const avgTop = (pot) => {
    let sum = 0, n = 0;
    for (const a of archetypes) for (let s = 0; s < 40; s++) {
      const { stats } = generateYouthStats({ rng: makeRng(s * 97 + 3), age: 16, potentiale: pot, archetypeType: a });
      sum += Math.max(...Object.values(stats)); n++;
    }
    return sum / n;
  };
  assert.ok(avgTop(6) > avgTop(2), "pot6 skal i snit starte stærkere end pot2");
});

// #1791-hul-garden OMDEFINERET 2026-07-19 (ejer-valg "−3", #2064 S0): 16-årige STARTER
// nu bevidst med afledte evner helt ned til ~1 (rå talenter langt under senior-niveau),
// så den gamle "≤3 = hul"-grænse er ikke længere kontrakten. Det testen reelt skal
// beskytte: ingen MANGLENDE/0/ugyldige evner (ægte datahuller), og profilen må ikke
// kollapse totalt (bedste anlæg for et top-talent skal stadig være mærkbart > bund).
test("generateYouthStats: 16-årig kohorte har ingen ÆGTE datahuller (evne mangler/0) og profilen bevarer signal", () => {
  const PHYS = ["climbing","time_trial","flat","tempo","sprint","acceleration","punch","endurance","recovery","durability"];
  const archetypes = ["climber","sprinter","tt","gc","puncheur","brostensrytter","rouleur","baroudeur"];
  let dataHoles = 0;
  let pot6BestSum = 0;
  let pot6N = 0;
  for (const a of archetypes) for (let s = 0; s < 40; s++) {
    const pot = (s % 6) + 1;
    const { stats } = generateYouthStats({ rng: makeRng(s * 13 + 1), age: 16, potentiale: pot, archetypeType: a });
    const rider = { id: `c${s}`, birthdate: "2010-06-15", potentiale: pot, height: 175, weight: 62, ...stats };
    const ab = deriveAbilities(seedPhysiologyFromLegacy(rider), rider);
    dataHoles += PHYS.filter((k) => !Number.isFinite(ab[k]) || ab[k] < 1).length;
    if (pot === 6) {
      pot6BestSum += Math.max(...PHYS.map((k) => ab[k]));
      pot6N += 1;
    }
  }
  assert.equal(dataHoles, 0, `forventede 0 ægte datahuller (mangler/<1), fandt ${dataHoles}`);
  assert.ok(pot6BestSum / pot6N >= 5, `pot-6-talenter skal i snit have bedste anlæg ≥5 (signal bevaret), fik ${(pot6BestSum / pot6N).toFixed(1)}`);
});

// ── #5269: akademi-foedsel uden PCM-stats ────────────────────────────────────

test("#5269: akademi-kandidater foedes uden stat_* og med en foedsels-markoer", () => {
  const out = generateAcademyCandidates({ rng: makeRng(2026), referenceYear: REF_YEAR, existingNames: new Set(), countOverride: 200 });
  for (const c of out) {
    for (const k of STAT_KEYS) assert.ok(!(k in c.rider), `${k} findes stadig paa kandidaten`);
    assert.equal(c.archetypeDraw.birth.v, 1);
    assert.equal(c.archetypeDraw.birth.tier, "youth");
    assert.ok(isBornFromPriors({ archetype_draw: c.archetypeDraw }));
  }
});

test("#5269: akademi-evner reproduceres praecis ved re-derivation", () => {
  const weightsByType = Object.fromEntries(RIDER_TYPES.map((t) => [t.key, t.weights]));
  const out = generateAcademyCandidates({ rng: makeRng(4242), referenceYear: REF_YEAR, existingNames: new Set(), countOverride: 200 });
  out.forEach((c, i) => {
    const age = REF_YEAR - Number(String(c.rider.birthdate).slice(0, 4));
    const again = deriveBirthAbilities(
      { id: `a${i}`, ...c.rider, archetype_draw: c.archetypeDraw },
      { age, classifierWeightsByType: weightsByType },
    );
    for (const key of birthAbilityKeys()) {
      assert.equal(again[key], c.birthAbilities[key], `${key} drev ved re-derivation`);
    }
  });
});

test("#5269: ungdomsbaandets loft holder (afledt evne maetter ~12, G5-invarianten)", () => {
  // #2064 §2a / #3561: en ungdomsrytters NUVAERENDE evne maa ikke loefte
  // ability_caps over potentiale-loftet. Baandet er derfor det samme i
  // evne-rummet som YOUTH_GEN_CONFIG var i stat-rummet.
  const out = generateAcademyCandidates({ rng: makeRng(7), referenceYear: REF_YEAR, existingNames: new Set(), countOverride: 600 });
  const ceil = Math.ceil(YOUTH_BIRTH_BAND.ceil);
  for (const c of out) {
    for (const key of birthAbilityKeys()) {
      assert.ok(c.birthAbilities[key] <= ceil, `${key}=${c.birthAbilities[key]} over ungdoms-loftet ${ceil}`);
      assert.ok(c.birthAbilities[key] >= 1);
    }
  }
});

test("#5269: ukendt mode afvises haardt", () => {
  assert.throws(
    () => generateAcademyCandidates({ rng: makeRng(1), referenceYear: REF_YEAR, existingNames: new Set(), mode: "nope" }),
    /unknown mode/,
  );
});

// ─── #8521: potentiale P (1-99) bag XP-kontakten ─────────────────────────────

// Frossen golden: sha256 af kuldene nedenfor, målt på merge-base-koden (main 77e33c0a5,
// FØR #8521 rørte generatoren). Uden P-params skal generatoren give præcis det samme,
// også rng-trækkenes rækkefølge. Ændres hashen, er slukket ikke længere dagens adfærd.
// #9868 vælger et andet fødselstal, når et talent ikke er bedst til sin type. Alt andet i kuldet er uændret, så
// hashen dækker alt undtagen fødslen: navn, land, alder, potentiale, type, krop og trækkenes rækkefølge.
const withoutBirth = (cohort) => cohort.map(({ birthAbilities: _abilities, archetypeDraw: { birth: _birth, ...draw }, ...rest }) => ({ ...rest, archetypeDraw: draw }));
const GOLDEN_MERGE_BASE_SHA256 = "df34262d439e9a1411b9182dfed8eddc6735854ddf4e43b27d4aec5d67df77b2";
const GOLDEN_CASES = [
  { seed: 1 }, { seed: 7, mode: BIRTH_MODE_PCM }, { seed: 42, countOverride: 40 },
  { seed: 99, countOverride: 12, topTalentIndex: 0, topTalentMin: 4.5, ageBand: { min: 16, max: 18 } },
  { seed: 2026, countOverride: 30, mode: BIRTH_MODE_PCM, topTalentIndex: 3 },
];

// Opdigtede testtal, ikke kalibrering (de rigtige er private, hard rule 17).
const P_FIXTURE = Object.freeze({
  anchors: {
    "1": [5, 14], "1.5": [15, 22], "2": [23, 30], "2.5": [31, 38], "3": [39, 46], "3.5": [47, 54],
    "4": [55, 62], "4.5": [63, 69], "5": [70, 75], "5.5": [76, 80], "6": [81, 84],
  },
  academyDecay: 0.7,
});

test("#8521 golden: uden P-params er kuldet bit-identisk med merge-base, undtagen fødslen (#9868)", () => {
  for (const potentialP of [undefined, null]) {
    const out = GOLDEN_CASES.map(({ seed, ...o }) => generateAcademyCandidates({
      rng: makeRng(seed), referenceYear: REF_YEAR, existingNames: new Set(), ...o, potentialP,
    }));
    assert.equal(createHash("sha256").update(JSON.stringify(out.map(withoutBirth))).digest("hex"), GOLDEN_MERGE_BASE_SHA256);
    for (const kuld of out) for (const c of kuld) {
      assert.equal("base_talent" in c.rider, false);
      assert.equal("talent_ceiling" in c.rider, false);
    }
  }
});

test("#8521: med P-params skrives både stjerner og P, og P ligger i stjernernes ankerinterval", () => {
  const out = generateAcademyCandidates({
    rng: makeRng(8521), referenceYear: REF_YEAR, existingNames: new Set(), countOverride: 400, potentialP: P_FIXTURE,
  });
  assert.equal(out.length, 400);
  for (const c of out) {
    const { potentiale, base_talent, talent_ceiling } = c.rider;
    assert.ok(POTENTIALE_TIERS.includes(potentiale), `stjerner ${potentiale}`);
    const [lo, hi] = P_FIXTURE.anchors[String(potentiale)];
    assert.ok(Number.isInteger(base_talent) && base_talent >= lo && base_talent <= hi, `P ${base_talent} for ${potentiale}`);
    assert.equal(talent_ceiling, base_talent);
    assert.equal(c.is_serious, potentiale >= 4.5);
  }
});

test("#8521: P-params respekterer bestyrelsens garanterede talent og er deterministiske", () => {
  const opts = { referenceYear: REF_YEAR, countOverride: 5, topTalentIndex: 2, topTalentMin: 5, potentialP: P_FIXTURE };
  for (let seed = 1; seed <= 200; seed++) {
    const out = generateAcademyCandidates({ rng: makeRng(seed), existingNames: new Set(), ...opts });
    assert.ok(out[2].rider.potentiale >= 5);
  }
  const a = generateAcademyCandidates({ rng: makeRng(3), existingNames: new Set(), ...opts });
  const b = generateAcademyCandidates({ rng: makeRng(3), existingNames: new Set(), ...opts });
  assert.deepEqual(a, b);
});

test("#8521: ugyldige P-params afvises før et eneste træk", () => {
  let calls = 0;
  const rng = () => { calls++; return 0.5; };
  assert.throws(() => generateAcademyCandidates({ rng, referenceYear: REF_YEAR, existingNames: new Set(), potentialP: { anchors: P_FIXTURE.anchors } }), /academyDecay/);
  assert.throws(() => generateAcademyCandidates({ rng, referenceYear: REF_YEAR, existingNames: new Set(), potentialP: { anchors: {} } }), /anchors/);
  assert.equal(calls, 0);
});
