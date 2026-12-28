// G1/G2-regressionstests for #3458 fase 2 (arketype-prior-generator).
//
// Lille n (300, fast seed) — hurtig+deterministisk i CI, IKKE et erstatning for
// det fulde sim-harness (backend/scripts/simArchetypeGeneration3458.js, kørt
// manuelt med n=2.000 før push, se PR-body-scorecardet). Formålet her er en
// REGRESSIONS-gate: hvis en fremtidig ændring (fx en util-refaktor der rører
// generateYouthStats/signatureProfile) knækker separationen, skal `node --test`
// fange det med det samme — ikke først ved den manuelle n=2.000-kørsel.
//
// Spejler PRÆCIS afled-kæden fra backend/lib/backfillCores.js' deriveForRiderIds
// (physiology → abilities → bootstrap-type → caps → endelig type), DB-frit.

import test from "node:test";
import assert from "node:assert/strict";

import { generateAcademyCandidates } from "./academyGenerator.js";
import {
  makeRng, BIRTH_MODE_PCM, generateFictionalRiders,
  PRIMARY_TYPE_MODE_DISTRIBUTION, PRIMARY_TYPE_MODE_TIER,
} from "./fictionalRiderGenerator.js";
import { ARCHETYPE_TYPES } from "./archetypeDistribution.js";
import { seedPhysiologyFromLegacy } from "./physiologySeeding.js";
import { deriveAbilities, VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { buildCapsForRider, buildYouthCaps } from "./riderProgression.js";
import { computeRiderTypes, NEUTRAL_BASELINE, RIDER_TYPES } from "./riderTypes.js";
import {
  isBornFromPriors, deriveBirthAbilities, physiologySeedInputFromAbilities,
} from "./riderBirthPriors.js";
import { selectTypesBaseline } from "./riderTypesBaselineSelect.js";
import { YOUTH_GEN_CONFIG } from "./academyGenerator.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
// #5269: klassifikator-vægtene som opslagstabel — ungdoms-signaturen i
// riderBirthPriors er proportional med dem, præcis som generateYouthStats var.
const CLASSIFIER_WEIGHTS_BY_TYPE = Object.fromEntries(RIDER_TYPES.map((t) => [t.key, t.weights]));

// #5269: spejler backfillCores.deriveForRiderIds' nye forgrening — en kandidat
// FØDT af spillets egne priors får evnerne reproduceret fra fødsels-seed'en
// (archetype_draw.birth) i stedet for udledt af stat_*, og seeder sin fysiologi
// fra sine egne evner. En kandidat uden markøren rammer den uændrede kodesti.
function deriveForCandidate(riderRow, age) {
  const born = isBornFromPriors(riderRow)
    ? deriveBirthAbilities(riderRow, { age, classifierWeightsByType: CLASSIFIER_WEIGHTS_BY_TYPE })
    : null;
  const physiology = seedPhysiologyFromLegacy(
    born ? physiologySeedInputFromAbilities(riderRow, born) : riderRow,
  );
  return { physiology, abilities: born ?? deriveAbilities(physiology, riderRow) };
}
const typesBaseline = JSON.parse(readFileSync(join(__dirname, "riderTypesBaseline.json"), "utf8"));
// #3570: den ENDELIGE klassifikation for akademi-kandidater (altid < 22 år) skal nu
// gennem selectTypesBaseline ligesom deriveForRiderIds/backfillCores.js — ellers
// tester denne gate en anden kodesti end den produktionen faktisk kører.
const youthTypesBaseline = JSON.parse(readFileSync(join(__dirname, "riderTypesBaselineYouth.json"), "utf8"));

const N = 300;
const SEED = 20260806;
const REFERENCE_YEAR = 2026;

// G1-GULVET SÆNKET 85 → 18 den 2026-08-09 (#3561), HÆVET 18 → 35 den 2026-08-09
// (#3570, klassifikations-fixet er nu landet). Læs dette før du "retter" det op igen:
//
// De 85 % var kun opnåelige fordi #3458 fase 2 mættede signatur-stats ved 99 (boost 15,
// statCeilBoosted 99). Det gav G1 95,6 % — og 374 prod-ryttere med afledt evne 90 og
// markedsværdi op til 42 mio, fordi caps = max(potentiale-loft, current). Kalibrerings-
// sweepet (scripts/simArchetypeCalibration3458.js, 54 kombinationer) viser at G1 og
// ungdomsbåndet er GENSIDIGT UDELUKKENDE med den nuværende klassifikation: G1 ligger på
// 23-30 % ved ENHVER kalibrering der holder potentiale-loftet, og springer først til
// 95,6 % når stats mættes ved 99.
//
// Rod-årsagen lå IKKE i generatoren: ungdoms-caps blev klassificeret mod
// riderTypesBaseline.json, som er fittet over VOKSEN-caps. Der er time_trial strukturelt
// lav (z = −1,92 — kun tt/gc vægter den positivt, alle andre får neutralFactor 0,45), så
// enhver type der STRAFFER time_trial fik en gratis bonus: baroudeur (time_trial: −1)
// åd 68-77 % af kuldet (målt 9/8: 76,7 % af human-ejede 16-21-årige i prod).
//
// #3570 FASE 1-RETTELSEN (landet, PR #3571): en SEPARAT ungdoms-fittet baseline
// (riderTypesBaselineYouth.json) bruges til den ENDELIGE klassifikation for
// < 22-årige (selectTypesBaseline) — MÅLT dengang (bootstrap-drevne caps, denne fils
// population): G1 24,0 % (voksen-baseline) → 44,7 % (ungdoms-baseline).
//
// #3570 FASE 2-RETTELSEN (denne PR, ejer-go 9/8 sent): runCohort ovenfor er opdateret
// til at bruge caps formet af DET TRUKNE ANLÆG (archetypeDraw.primary/secondary)
// direkte, i stedet for et BOOTSTRAP-gæt (klassificeret mod flade, næsten-ens
// 16-21-års-profiler under NEUTRAL_BASELINE — målt 9/8: 0/303 gc-trukne genkendt som
// gc). GC-guarden (riderTypes.js) er samtidig slettet. MÅLT (denne fils population,
// n=300, seed=20260806, EFTER begge ændringer):
//   G1 (produktion: draw-caps + ungdoms-baseline)        72,3 %
//   G1 (draw-caps + VOKSEN-baseline)                     71,3 %  (se negativ-test)
//   G1 (BOOTSTRAP-caps + ungdoms-baseline — fase 1-kæden) 49,3 %
//   G1 (BOOTSTRAP-caps + VOKSEN-baseline — den ORIGINALE, dokumenterede pre-#3570-
//       defekt, 76,7 % baroudeur i prod 9/8)               28,3 %
// Draw-caps former en så adskilt profil at selv voksen-baselinen nu klassificerer
// rimeligt (71,3 % — kun 1pp under produktionens 72,3 %); FASE 1's
// ungdoms-baseline-fix var derfor et NØDVENDIGT men ikke TILSTRÆKKELIGT skridt —
// fase 2's draw-caps er den dominerende driver (49,3 % → 72,3 %, se negativ-testene).
//
// Gulvet er hævet 35 → 60 (≈12pp under det målte 72,3 %, samme
// sikkerhedsmargin-princip som de tidligere gulve havde).
//
// #3632 (11/8) ÆNDREDE BÅDE MÅLET OG METRIKKEN — læs begge dele før du rører tallet:
//
// 1. METRIKKEN. g1Pct talte før et hit som "primær ELLER sekundær" for hybrider.
//    Da ejer-beslutningen gjorde sekundær universel, ville hver eneste rytter få
//    to chancer, og gaten ville være blevet MILDERE af den ændring den skulle
//    bevogte (målt: løs G1 79,2 % → 90,7 %). Det er præcis guard-forfaldet i
//    .claude/learnings/2026-08-11-guard-premise-decay-archetype-draw.md. g1Pct
//    måler derfor nu STRIKS: genfandt klassifikatoren den TRUKNE PRIMÆR?
// 2. MÅLET. Sekundæren giver 0,82 af loftet i sin retning (youthRoleFactor) mod
//    0,45 for en neutral evne. Da kun 15 % havde en sekundær, ramte det 15 %;
//    nu rammer det alle, og profilen er dermed mindre spids. MÅLT (n=300,
//    seed 20260806, produktionskæden):
//      striks G1 FØR #3632 (15 % med sekundær)  67,3 %
//      striks G1 EFTER #3632 (alle)             61,7 %   ← det nye normalniveau
//      løs G1 efter (primær ELLER sekundær)     90,7 %   ← kroppen matcher ét af
//                                                          de to anlæg 9 ud af 10 gange
//    n=3.000 giver 61,0 % striks / 90,4 % løs — altså ikke en seed-tilfældighed.
// Gulvet er sat til 52: ≈10pp under de målte 61,7 %, og bevidst OVER fase-1-kædens
// 50,0 % (se negativ-testen nedenfor) — et gulv der ikke fejler på den kendte
// defekt, bevogter ingenting.
const G1_REGRESSION_FLOOR_PCT = 52;
// Hvor meget draw-caps skal slå bootstrap-caps for stadig at være den dominerende
// driver. 15 → 8 den 2026-08-11: forskellen blev målt på den LØSE metrik (79,2 %
// mod 49,3 %); på den strikse er den 61,7 % mod 50,0 % = 11,7pp. 8 holder en
// margin under det målte, uden at teste mod et tal fra en anden metrik.
const G1_DRAW_CAPS_MIN_ADVANTAGE_PP = 8;
// Rå-evne-gab: SÆNKET 8 → 1 og indsnævret til 16-18-årige den 2026-08-09 (#3561).
// Ungdomsbåndet topper ved afledt evne 12, så et gab på 8 kræver at båndet brydes.
// Værre: statPerYearOver16 (1,4 rå point/år) løfter base-niveauet OVER statCeil=54 ved
// 20-21 år, så HELE profilen mættes ved loftet og gabet går mod 0 uanset boost — målt
// i prod på kuldene før 7/8: gab 1,15 ved 16 år → 0,39 ved 21 år (70 % med nul gab).
// Gaten måler derfor kun de aldre hvor båndet har plads. At ungdomsprofiler fladar ud
// mod graduerings-alderen er en ÆGTE designsvaghed (den #3458 forsøgte at rette) —
// den hører til klassifikations-/bånd-issuet, ikke til denne regressionsgate.
const G2_REGRESSION_MEDIAN_FLOOR = 1;
const G2_MAX_AGE = 18;
// Ungdomsbånd (#2064-ankre): afledt top mætter ~12; loft med luft til seed-varians.
const YOUTH_BAND_MAX_PHYSICAL_ABILITY = 15;
// G7 (ejer-valg 9/8, #3561): hvor stor en andel af de 16-17-årige må fødes på
// GRADUERINGS-niveau (evne 12 = det §2a sætter for 20-21-årige)? Medianerne alene
// fangede ikke dette: koden lå på kerne 1 / bedste 4 mod aftalens 3/6 — altså under —
// mens 7,1 % af kuldet blev født i toppen af hele båndet, to tredjedele af dem med
// potentiale ≤ 2. De sprang fem års udvikling over. Målt efter startLuckSd 1,2 → 0,6: 3,7 %.
const G7_MAX_PCT_BORN_AT_GRADUATION_LEVEL = 5;
const GRADUATION_LEVEL_ABILITY = 12;

// #3570 FASE 2: runCohort spejler nu backfillCores.deriveForRiderIds' PRODUKTIONS-
// kæde PRÆCIST — caps formes af det TRUKNE anlæg (archetypeDraw.primary/secondary),
// ikke bootstrap-gættet. Bootstrap beregnes stadig (samme som produktionen — fallback-
// sti for ryttere UDEN et draw) men bruges kun når useBootstrapCaps=true.
//
//   useAdultBaselineOnly (#3570 fase 1-negativ-test): springer selectTypesBaseline-
//     gaten over og bruger UDELUKKENDE voksen-baselinen — reproducerer FASE 1-
//     defekten (unge klassificeret mod voksen-baseline).
//   useBootstrapCaps (#3570 fase 2-negativ-test): bruger BOOTSTRAP-typen (ikke det
//     trukne anlæg) til caps — reproducerer FASE 1-KÆDENS defekt (0/303 gc-trukne
//     genkendt, målt 9/8) OG er den faktiske "intet draw"-kodesti for eksisterende
//     ryttere (backfillCores.js's fallback-gren).
//   mode (#5269): hvilken FØDSELS-sti kuldet genereres ad. Default er
//     produktionens ("own-priors"); "pcm" reproducerer den historiske
//     stat-baserede fødsel og bruges KUN af den ene negativ-test der måler den
//     dokumenterede pre-#3570-defekt på præcis den kode den blev målt på.
function runCohort(n, seed, { useAdultBaselineOnly = false, useBootstrapCaps = false, mode } = {}) {
  const rng = makeRng(seed);
  const candidates = generateAcademyCandidates({
    rng, referenceYear: REFERENCE_YEAR, existingNames: new Set(), countOverride: n,
    ...(mode ? { mode } : {}),
  });
  return candidates.map((c, i) => {
    const riderRow = { id: `g1-${seed}-${i}`, ...c.rider, archetype_draw: c.archetypeDraw };
    const cohortAge = REFERENCE_YEAR - Number(String(riderRow.birthdate).slice(0, 4));
    const { abilities } = deriveForCandidate(riderRow, cohortAge);
    const bootstrap = computeRiderTypes(abilities, NEUTRAL_BASELINE);
    const baseline = {};
    for (const k of VISIBLE_ABILITIES) if (abilities[k] != null) baseline[k] = Number(abilities[k]);
    // #3570 fase 2: DET TRUKNE anlæg former caps direkte (samme gren som
    // backfillCores.js's deriveForRiderIds tager når rider.archetype_draw findes).
    const capsPrimary = useBootstrapCaps ? bootstrap.primary.key : c.archetypeDraw.primary;
    const capsSecondary = useBootstrapCaps ? bootstrap.secondary.key : (c.archetypeDraw.secondary || null);
    // #3570: akademi-kandidater er ALTID 16-21 år (< 22) — samme alders-gate som
    // deriveForRiderIds/backfillCores.js bruger i produktion.
    const age = cohortAge;
    // #3591: alderen med i kaldformen, som produktionen gør. For denne population
    // (16-21) er taperen per definition inaktiv — den bider først efter peakAge — så
    // gate-tallene er uændrede; kaldformen er nu blot den samme som produktionens.
    const caps = buildCapsForRider(baseline, { potentiale: riderRow.potentiale, age }, capsPrimary, capsSecondary);
    const finalModel = useAdultBaselineOnly
      ? typesBaseline
      : selectTypesBaseline(age, typesBaseline, youthTypesBaseline);
    const final = computeRiderTypes(caps, finalModel);
    const youthCaps = buildYouthCaps(riderRow.potentiale, capsPrimary, capsSecondary);
    return {
      archetypeDraw: c.archetypeDraw,
      finalPrimary: final.primary.key,
      riderRow,
      abilities,
      maxCap: Math.max(...VISIBLE_ABILITIES.map((a) => Number(caps[a]) || 0)),
      maxYouthCap: Math.max(...VISIBLE_ABILITIES.map((a) => Number(youthCaps[a]) || 0)),
    };
  });
}

// STRIKS siden #3632: genfandt klassifikatoren den TRUKNE PRIMÆR? (Se
// G1_REGRESSION_FLOOR_PCT for hvorfor "primær ELLER sekundær" ikke længere kan
// bruges som mål, når alle ryttere har en sekundær.)
function g1Pct(riders) {
  let hits = 0;
  for (const r of riders) if (r.finalPrimary === r.archetypeDraw.primary) hits++;
  return (hits / riders.length) * 100;
}

// Den LØSE variant beholdes som en selvstændig, oplysende måling: matcher kroppen
// ét af rytterens to anlæg? Den er IKKE gate — den ville kun blive mildere af den
// ændring den skulle bevogte — men den skiller "klassifikatoren tog fejl" fra
// "klassifikatoren byttede om på primær og sekundær", og de to er ikke lige slemme.
function g1LoosePct(riders) {
  let hits = 0;
  for (const r of riders) {
    const { primary, secondary } = r.archetypeDraw;
    if (r.finalPrimary === primary || r.finalPrimary === secondary) hits++;
  }
  return (hits / riders.length) * 100;
}

// De fysiske evner ungdomsbåndet gælder for. `aggression` er UNDTAGET med vilje: den
// har et alders-drevet gulv (abilityDerivation: +0,15·youth for alle 16-21-årige) der
// er uafhængigt af stats og ville gøre båndet umåleligt.
const PHYSICAL_ABILITIES = Object.freeze([
  "climbing", "time_trial", "flat", "tempo", "sprint",
  "acceleration", "punch", "endurance", "recovery", "durability",
]);

test(`G1-regression: klassifikatoren genfinder det trukne anlæg ≥${G1_REGRESSION_FLOOR_PCT}% (n=${N}, seed=${SEED})`, () => {
  const riders = runCohort(N, SEED);
  const pct = g1Pct(riders);
  assert.ok(pct >= G1_REGRESSION_FLOOR_PCT, `G1 ${pct.toFixed(1)}% under regressions-gulvet ${G1_REGRESSION_FLOOR_PCT}% (fase-1-niveauet var ~21% — se academyGenerator.js' YOUTH_GEN_CONFIG-historik hvis dette fejler)`);
});

// #3632-INVARIANT: hver ENESTE kandidat fødes med et to-delt anlæg. Ikke en
// procentsats — 100 %, ingen tolerance. Det er selve ejer-beslutningen fra 11/8,
// og et enkelt `secondary: null` er nok til at rytterens secondary_type igen
// hviler på klassifikatorens gæt og drifter ved den natlige genberegning.
test("#3632-invariant: ALLE nye akademi-ryttere fødes med en sekundær ≠ primær", () => {
  const riders = runCohort(N, SEED);
  const uden = riders.filter((r) => !r.archetypeDraw.secondary || r.archetypeDraw.secondary === r.archetypeDraw.primary);
  assert.equal(
    uden.length, 0,
    `${uden.length}/${riders.length} ryttere født uden gyldigt sekundært anlæg ` +
    `(fx ${JSON.stringify(uden[0]?.archetypeDraw)}) — se #3632`
  );
});

// Oplysende sidemåling til G1 (IKKE en gate — se g1LoosePct). Falder DEN her, er
// kroppen holdt op med at ligne rytterens anlæg overhovedet, ikke bare byttet om
// på de to. Målt 11/8: 90,7 % (n=300) / 90,4 % (n=3.000).
test("#3632: kroppen matcher mindst ét af rytterens to anlæg ≥80 %", () => {
  const pct = g1LoosePct(runCohort(N, SEED));
  assert.ok(pct >= 80, `kun ${pct.toFixed(1)} % matcher primær ELLER sekundær (målt 90,7 % 11/8)`);
});

// #3570 FASE 2 NEGATIV-TEST (designprincip: en gate skal fejle på KENDT defekt kode).
// Den ORIGINALE, dokumenterede pre-#3570-defekt (bootstrap-caps OG voksen-baseline —
// 76,7 % baroudeur målt i prod 9/8) skal falde LANGT under det nye gulv.
//
// #5269: testen kører BEVIDST på den gamle PCM-fødselssti (mode "pcm"). Defekten
// den reproducerer er en HISTORISK måling foretaget på præcis den kode, og den
// skal blive ved med at måle netop dét. MÅLT 15/9 på den nye fødselssti er den
// samme defekte kæde 52,0 % (mod 28,3 % historisk): prior-fødte evner er så meget
// mere adskilte at selv bootstrap-gættet rammer anlægget halvdelen af tiden.
// Det er en forbedring, ikke en svækket gate — den LEVENDE sti er stadig
// bevogtet af G1-gulvet og af den relative fase 2-negativ-test nedenfor, som
// begge kører på produktionens fødselssti.
test(`#3570 NEGATIV-TEST (original defekt): bootstrap-caps + voksen-baseline falder under det nye gulv ${G1_REGRESSION_FLOOR_PCT}%`, () => {
  const riders = runCohort(N, SEED, { useAdultBaselineOnly: true, useBootstrapCaps: true, mode: BIRTH_MODE_PCM });
  const pct = g1Pct(riders);
  assert.ok(
    pct < G1_REGRESSION_FLOOR_PCT,
    `bootstrap-caps + voksen-baseline gav G1 ${pct.toFixed(1)}% — forventede den under ${G1_REGRESSION_FLOOR_PCT}% ` +
    `(hvis den IKKE er det, måler gaten ikke længere den originale defekt)`
  );
});

// #3570 FASE 2 NEGATIV-TEST (isolerer draw-caps som driveren): den SAMME population,
// med FASE 1-KÆDEN (bootstrap-caps, ungdoms-baseline — PR #3571's shippede kodesti),
// skal give MARKANT lavere G1 end produktionen (draw-caps). Beviser at fase 2's
// arkitektur-fix (archetype_draw former caps) er det der driver forbedringen — ikke
// blot støj fra GC-guard-sletningen alene (som gælder BEGGE linjer her ens).
//
// #9868: nye talenter fødes nu bedst til deres type, så bootstrap-gættet rammer oftere, og forskellen
// er mindre. Produktionens egen genkendelse er uændret. Kravet er det samme, men forskellen måles på et
// større kuld, for med N ryttere svinger den mere end afstanden til kravet.
const N_COMPARE = 5 * N;
test("#3570 FASE 2 NEGATIV-TEST: bootstrap-caps (fase 1-kæden) giver markant LAVERE G1 end draw-caps (produktion)", () => {
  const production = g1Pct(runCohort(N_COMPARE, SEED));
  const phase1Chain = g1Pct(runCohort(N_COMPARE, SEED, { useBootstrapCaps: true }));
  assert.ok(
    phase1Chain < production - G1_DRAW_CAPS_MIN_ADVANTAGE_PP,
    `fase 1-kæden (bootstrap-caps) gav G1 ${phase1Chain.toFixed(1)}% mod produktionens ${production.toFixed(1)}% — ` +
    `forventede mindst ${G1_DRAW_CAPS_MIN_ADVANTAGE_PP}pp forskel (hvis IKKE, isolerer denne test ikke længere draw-caps' effekt)`
  );
});

// #3570: voksne (>= 22 år) skal ramme PRÆCIS samme kodesti som før fixet —
// selectTypesBaseline skal returnere `typesBaseline` uændret, uanset om
// youthTypesBaseline findes. Bit-identisk klassifikation, ikke bare "samme resultat
// i praksis" — vi tester den FAKTISKE funktion begge produktionsstier kalder.
test("#3570: voksne (≥22 år) er BIT-IDENTISK uændret af ungdoms-baseline-gaten", () => {
  const adultAges = [22, 23, 30, 45, 99];
  for (const age of adultAges) {
    const model = selectTypesBaseline(age, typesBaseline, youthTypesBaseline);
    assert.equal(model, typesBaseline, `alder ${age} skal give den UÆNDREDE voksen-baseline-reference`);
  }
  // Samme caps-sæt, klassificeret via den fulde selectTypesBaseline-sti for en
  // 30-årig, skal give SAMME primary/secondary som et direkte kald mod
  // typesBaseline (den gamle, hidtidige kodesti) — dvs. gaten er et rent no-op for voksne.
  const caps = { climbing: 60, time_trial: 55, flat: 30, tempo: 50, sprint: 20, acceleration: 25, punch: 45, endurance: 55, recovery: 40, durability: 35, descending: 30, cobblestone: 25, aggression: 20 };
  const direct = computeRiderTypes(caps, typesBaseline);
  const gated = computeRiderTypes(caps, selectTypesBaseline(30, typesBaseline, youthTypesBaseline));
  assert.deepEqual(gated, direct, "en 30-årigs klassifikation er uændret af #3570");
});

test(`G1-regression: determinisme (samme seed → samme kuld → samme G1-tal)`, () => {
  const a = runCohort(N, SEED);
  const b = runCohort(N, SEED);
  assert.deepEqual(a.map((r) => r.finalPrimary), b.map((r) => r.finalPrimary));
  assert.deepEqual(a.map((r) => r.archetypeDraw), b.map((r) => r.archetypeDraw));
});

test(`G2-regression: specialiserings-dybde median ≥${G2_REGRESSION_MEDIAN_FLOOR} for 16-${G2_MAX_AGE}-årige`, () => {
  // Let, DB-fri proxy for den fulde G2-percentil-måling (som kræver en hel
  // population at normalisere imod, se sim-harnessen): måler i stedet at hver
  // rytters BEDSTE fysiske evne ligger over dens NÆSTBEDSTE — den rå-evne-analog
  // til "specialiserings-dybde". Kun 16-18-årige, se G2_MAX_AGE-kommentaren.
  const rng = makeRng(SEED + 1);
  const candidates = generateAcademyCandidates({ rng, referenceYear: REFERENCE_YEAR, existingNames: new Set(), countOverride: N });
  const gaps = candidates
    .filter((c) => REFERENCE_YEAR - Number(String(c.rider.birthdate).slice(0, 4)) <= G2_MAX_AGE)
    .map((c) => {
      const riderRow = { id: "g2", ...c.rider, archetype_draw: c.archetypeDraw };
      const age = REFERENCE_YEAR - Number(String(c.rider.birthdate).slice(0, 4));
      const { abilities } = deriveForCandidate(riderRow, age);
      const vals = PHYSICAL_ABILITIES.map((k) => abilities[k]).sort((a, b) => b - a);
      return vals[0] - vals[1];
    }).sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  assert.ok(
    median >= G2_REGRESSION_MEDIAN_FLOOR,
    `median rå-evne-gab ${median} (n=${gaps.length}, 16-${G2_MAX_AGE} år) under regressions-gulvet ${G2_REGRESSION_MEDIAN_FLOOR}`
  );
});

// ── G5/G6: de invarianter der MANGLEDE, og som lod #3561 slippe i produktion ──────
// G1-G4 måler alle RELATIVE forhold (genfinder klassifikatoren anlægget? er
// fordelingen jævn?). Ingen af dem ser på ABSOLUTTE niveauer, så en tuning kunne
// skrue signatur-stats op til 99 og stadig rapportere alle gates grønne. Disse tre
// tests lukker det hul.

test("G5-invariant: current må ALDRIG løfte ability_caps over potentiale-loftet", () => {
  // caps = max(potentiale-loft, current) i buildCapsForRider. Bryder en start-evne
  // igennem toppen, mister `potentiale` sin betydning: i prod 9/8 fik pot-1,0-ryttere
  // (loft 35) caps 99 og en markedsværdi på 38 mio. Dette er den skarpeste invariant
  // i hele ungdoms-systemet — 100 %, ingen tolerance.
  const riders = runCohort(N, SEED);
  const brud = riders.filter((r) => r.maxCap > r.maxYouthCap);
  assert.equal(
    brud.length, 0,
    `${brud.length}/${riders.length} ryttere har et top-loft over hvad potentialet tillader ` +
    `(fx pot ${brud[0]?.riderRow?.potentiale}: caps ${brud[0]?.maxCap} > loft ${brud[0]?.maxYouthCap}). ` +
    `Sænk YOUTH_GEN_CONFIG.statCeilBoosted — se #3561.`
  );
});

test(`G6-invariant: ungdomsbånd — ingen afledt fysisk evne over ${YOUTH_BAND_MAX_PHYSICAL_ABILITY}`, () => {
  // #2064's ejer-godkendte ankre: 16-årig bedste anlæg ~6, graduerings-alder ~12,
  // senior-median 21. En 16-21-årig må ikke starte over senior-medianen ("vinder fra
  // start"-problemet). I prod 9/8 var snittet 90.
  const riders = runCohort(N, SEED);
  let værst = { evne: 0 };
  for (const r of riders) {
    for (const a of PHYSICAL_ABILITIES) {
      const v = Number(r.abilities[a]) || 0;
      if (v > værst.evne) værst = { evne: v, ability: a, pot: r.riderRow.potentiale };
    }
  }
  assert.ok(
    værst.evne <= YOUTH_BAND_MAX_PHYSICAL_ABILITY,
    `højeste afledte fysiske evne ${værst.evne} (${værst.ability}, pot ${værst.pot}) over ungdomsbåndets ${YOUTH_BAND_MAX_PHYSICAL_ABILITY} — se #3561`
  );
});

test(`G7-invariant: højst ${G7_MAX_PCT_BORN_AT_GRADUATION_LEVEL} % af 16-17-årige fødes på graduerings-niveau`, () => {
  // Medianen kan ligge pænt under aftalen mens HALEN er helt gal — det var præcis
  // tilstanden 9/8. Denne gate måler fordelingens top, ikke dens midte.
  const rng = makeRng(SEED + 7);
  const candidates = generateAcademyCandidates({
    rng, referenceYear: REFERENCE_YEAR, existingNames: new Set(), countOverride: 3000,
  });
  const unge = candidates.filter((c) => REFERENCE_YEAR - Number(String(c.rider.birthdate).slice(0, 4)) <= 17);
  let iToppen = 0;
  for (const c of unge) {
    const riderRow = { id: "g7", ...c.rider };
    const abilities = deriveAbilities(seedPhysiologyFromLegacy(riderRow), riderRow);
    if (Math.max(...PHYSICAL_ABILITIES.map((a) => Number(abilities[a]) || 0)) >= GRADUATION_LEVEL_ABILITY) iToppen++;
  }
  const pct = (iToppen / Math.max(1, unge.length)) * 100;
  assert.ok(
    pct <= G7_MAX_PCT_BORN_AT_GRADUATION_LEVEL,
    `${pct.toFixed(1)} % af de 16-17-årige (${iToppen}/${unge.length}) fødes med evne ≥ ${GRADUATION_LEVEL_ABILITY} — ` +
    `de springer fem års udvikling over. Sænk YOUTH_GEN_CONFIG.startLuckSd; se #3561.`
  );
});

test("G6-invariant: det forhøjede signatur-loft må ikke overstige det almindelige ungdomsloft", () => {
  // Den direkte konfigurations-vagt. statCeilBoosted > statCeil betyder pr. konstruktion
  // at signatur-stats forlader ungdomsbåndet; det var præcis 99 vs 54 der brød prod.
  // Skal en fremtidig kalibrering hæve den, SKAL sweepet (scripts/simArchetypeCalibration3458.js)
  // køres først og G5 stå på 100 %.
  assert.ok(
    YOUTH_GEN_CONFIG.statCeilBoosted <= YOUTH_GEN_CONFIG.statCeil,
    `statCeilBoosted ${YOUTH_GEN_CONFIG.statCeilBoosted} > statCeil ${YOUTH_GEN_CONFIG.statCeil} — ` +
    `signatur-stats forlader ungdomsbåndet. Se #3561.`
  );
});

// ── #5327: primær type må ikke være koblet til potentiale ───────────────────────
// Spillerklagen (30/7): for få unge store talenter af visse typer. Undersøgelsen
// 23/9 fandt rod-årsagen i gamle data (absolutte type-gulve pr. generator-kald før
// 10/8 + en efterfølgende reparation), ikke i den nuværende generator — og målte
// distribution-mode neutral: en types andel blandt unge store talenter ligger tæt
// på dens andel blandt alle. Tier-mode er det IKKE: dér er typevalget koblet til
// tieren, og tieren styrer potentialet.
//
// Gaten bevogter den neutralitet i den mode kontakten tænder. For hver type:
//   forhold = andel blandt unge store talenter / andel blandt alle genererede
// og forholdet skal over TALENT_SKEW_FLOOR — for hver af de tre kald-størrelser
// produktionen faktisk bruger (start-trup 8, AI-trup 24, stor population 1.000),
// fordi gulv-mekanikken opfører sig forskelligt ved små og store kald (det var
// netop små kald der skabte de gamle data). Poolet over mange seeds, så også de
// sjældne typer har et stikprøve-grundlag; fast seed-serie = deterministisk.
//
// "Ung" = født referenceår − TALENT_MAX_AGE eller senere; "stort talent" =
// potentiale ≥ TALENT_MIN_POTENTIALE. Samme definition som undersøgelsen brugte.
const TALENT_MAX_AGE = 21;
const TALENT_MIN_POTENTIALE = 5;
const TALENT_SKEW_FLOOR = 0.6;
// Under dette antal unge store talenter pr. kald-størrelse måler gaten støj.
const TALENT_MIN_SAMPLE = 500;
const TALENT_CALL_SIZES = Object.freeze([
  { count: 8, seeds: 10_000 },
  { count: 24, seeds: 3_500 },
  { count: 1_000, seeds: 80 },
]);

function talentSkewByType(count, seeds, primaryTypeMode) {
  const all = Object.fromEntries(ARCHETYPE_TYPES.map((t) => [t, 0]));
  const talents = Object.fromEntries(ARCHETYPE_TYPES.map((t) => [t, 0]));
  let nAll = 0;
  let nTalents = 0;
  for (let s = 0; s < seeds; s++) {
    const { riders } = generateFictionalRiders({
      seed: SEED + s, count, referenceYear: REFERENCE_YEAR, primaryTypeMode,
    });
    for (const r of riders) {
      const type = r._meta.archetype;
      all[type]++;
      nAll++;
      const age = REFERENCE_YEAR - Number(String(r.birthdate).slice(0, 4));
      if (age <= TALENT_MAX_AGE && r.potentiale >= TALENT_MIN_POTENTIALE) {
        talents[type]++;
        nTalents++;
      }
    }
  }
  const ratio = {};
  for (const t of ARCHETYPE_TYPES) {
    ratio[t] = all[t] > 0 ? (talents[t] / Math.max(1, nTalents)) / (all[t] / nAll) : null;
  }
  return { ratio, nTalents };
}

for (const { count, seeds } of TALENT_CALL_SIZES) {
  test(`#5327 talent-gate (distribution, kald på ${count}): ingen type skævt fordelt blandt unge store talenter`, () => {
    const { ratio, nTalents } = talentSkewByType(count, seeds, PRIMARY_TYPE_MODE_DISTRIBUTION);
    assert.ok(nTalents >= TALENT_MIN_SAMPLE, `kun ${nTalents} unge store talenter — for lille stikprøve`);
    const under = ARCHETYPE_TYPES.filter((t) => ratio[t] == null || ratio[t] < TALENT_SKEW_FLOOR);
    assert.deepEqual(
      under, [],
      `typer under gulvet ${TALENT_SKEW_FLOOR}: ${under.map((t) => `${t} ${ratio[t]?.toFixed(2)}`).join(", ")} ` +
      "(distribution-mode skal være neutral på potentiale pr. type — se #5327)",
    );
  });
}

// NEGATIV-TEST (en gate skal fejle på KENDT skæv kode): tier-mode kobler typen til
// tieren og dermed til potentialet. Består tier-mode gaten, måler den ikke længere
// det den skal.
test("#5327 talent-gate NEGATIV-TEST: tier-mode har mindst én type under gulvet", () => {
  const { ratio } = talentSkewByType(1_000, 40, PRIMARY_TYPE_MODE_TIER);
  const under = ARCHETYPE_TYPES.filter((t) => ratio[t] != null && ratio[t] < TALENT_SKEW_FLOOR);
  assert.ok(under.length > 0, "tier-mode bestod talent-gaten — gaten fanger ikke længere koblingen type↔potentiale");
});
