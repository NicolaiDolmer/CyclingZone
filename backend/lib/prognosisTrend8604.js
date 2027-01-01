// #8604 Trend-prognosen: "hvis du fortsætter med at træne i den fart, du har trænet i i
// løbet af din karriere, så ender du her, når du peaker" (ejer 27/11, spec v1-v3 på #8604).
//
// ═══ HVAD TALLET ER ══════════════════════════════════════════════════════════
//   - Farten måles i XP, ikke i rating: rytterens afregnede XP pr. dato
//     (training_rider_ticks.report.xp, kun afregnede felter), løbsdage med, fordi løb
//     tæller som træning. Hele karrieren på XP-systemet tæller, de seneste dage mest.
//     Datoer, hvor han var skadet eller syg, tæller ikke.
//   - Gamle holds datoer tæller i farten (ejer 27/11). Trænere og faciliteter ligger i den
//     målte XP og korrigeres ikke.
//   - Få datoer (ejer 17/12, #9230): farten blandes med normal træning for det synlige
//     potentiale-skøn. Hvor hurtigt rytterens egen fart overtager, måles på ryttere omkring
//     hans alder: de yngstes første datoer siger mindre om resten end en ældre rytters.
//     Historik fra før XP-systemet bruges ikke: den måler et andet system.
//   - En usædvanlig høj eller lav fart glider delvist tilbage mod normal træning, jo længere
//     frem der regnes. Hvor hurtigt måles på alle ryttere ved hver fuld kørsel.
//   - Fremtiden simuleres dato for dato med motorens egen pris pr. næste evnetrin
//     (developmentXp.ts buyPoints). Prisen stiger med evnetrinnet, ikke med alderen.
//     Alderens andel af XP følger motorens kurve.
//   - Aldringen regnes løbende: sæsonskiftets forventede fald fordeles over sæsonens
//     datoer, også den del af den igangværende sæson, der allerede er gået. Spillets år er
//     en sæson, og alderen tælles i sæsonens fremdrift, aldrig i hele års-trin. Derfor
//     intet hop på en fødselsdag eller ved skiftet.
//   - Gradvis aldring (#8531, #8810): sæsonens eget fald sker gennem sæsonen. De gåede dages del
//     står allerede i evnerne, så kun resten trækkes, og intet trækkes på forhånd.
//   - ÉN beregning giver alle otte typer og det store tal (ejer 17/12, #9230). Det store tal
//     er altid den højeste type; det regnes aldrig for sig.
//   - Prognosen er toppen, før faldet: hver types bedste rating i simuleringen. Aldringen trækker
//     den ikke ned før toppen; den afgør kun, hvornår toppen nås.
//   - Efter toppen: forventet rating om et år med det løbende fald. Fra den dag, aldringen
//     begynder, vokser horisonten glidende fra toppen til et helt år, så overgangen aldrig
//     er et spring. Efter toppen aflæses alle typer på samme dato.
//   - Ingen bånd. Mens prognosen læres (for få datoer på eget hold), sendes kun et
//     `learning`-mærke, og fladen viser en kort tekst om, at tallet er usikkert.
//   - Aldrig under ratingen nu, før toppen.
//
// ═══ HVEM SER DET ════════════════════════════════════════════════════════════
// Kun holdets egne ryttere (nøglen er (rytter, hold)). Modstandere får ingen prognose.
// Batchen kører uden for anmodningen; kun det afrundede tal og to mærker forlader serveren.
//
// Bag kontakten prognosis_trend_8604 (seedet "off"). Slukket læses tabellen aldrig, og
// prognosen er bit for bit den nuværende (frossen golden i prognosisTrend8604.test.js).
//
// Hard rule 17: konstanterne her er runtime-værdier; begrundelser og målinger ligger i
// balance-internals/ (8604-trend-prognose.md).

import { buyPoints, xpAgeShare, xpPerDate } from "./developmentXp.ts";
import { STANDARD_CAREER, expectedPotentialTopRating, lowestPotentialTopRating, standardCareerRotation, standardCareerShares } from "./developmentXpExpectedTop.ts";
import {
  AGING_V2_CONFIG, AGING_V2_DECLINING_ABILITIES, agingBrake, agingV2BaseDrop, signatureFactor, xpAgingConfig,
} from "./riderProgression.js";
import { agingRateAt } from "./riderWear6110.js";
import { abilityMeta } from "./abilityRegistry.js";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { RACE_DATES_WITH_SUNDAY_TRANSITION } from "./calendarStartDate.js";
import { DISPLAY_RECIPE_KEYS, abilityValue, roleOutputRaw } from "./weights/displayRecipes.js";
import { GC_RATING_WITHOUT_DESCENDING } from "./weights/gcRatingSwitch9006.ts";
import { ageForSeason } from "./riderSeasonAge.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { fetchAllRowsChunkedIn } from "./supabasePagination.js";
import { PROGNOSIS_TREND_FLAG_KEY, isPrognosisTrendEnabled } from "./prognosisTrendFlag.js";

export { PROGNOSIS_TREND_FLAG_KEY, isPrognosisTrendEnabled };
export const PROGNOSIS_TREND_TABLE = "rider_prognosis_trend";
// Hæves ved enhver ændring af beregningen: hashen ændrer sig, og alle rækker skrives om.
// #9006: the switch changes the calculation, so each side has its own version.
export const PROGNOSIS_TREND_VERSION = GC_RATING_WITHOUT_DESCENDING ? "9006-types-v4" : "9230-types-v3";

// Vinduet for "de seneste dage" og hvor meget en dato i det vejer mod en ældre dato.
export const TREND_RECENT_DAYS = 30;
export const TREND_RECENT_WEIGHT = 3;
// Karrierens datoer pr. sæson i prognosen: kalenderens løbsdatoer og overgangssøndagen, der
// også trænes på. Skønnet af potentialet bruger fortsat STANDARD_CAREER uændret.
export const TREND_CAREER = Object.freeze({ ...STANDARD_CAREER, datesPerSeason: RACE_DATES_WITH_SUNDAY_TRANSITION + 1 });
// Målingen af, hvor meget rytterens egen fart kan bære (measurePersistence): priorDates er
// datoerne, normal træning vejer mod hans egne; carryPerDate er, hvor meget af den del af
// afvigelsen, der glider tilbage, der er tilbage efter én dato. Standarden gælder kun, indtil
// første fulde kørsel har målt; målingen holdes inden for spændene.
export const DEFAULT_PERSISTENCE = Object.freeze({ priorDates: 2, carryPerDate: 0.98 });
export const PRIOR_DATES_RANGE = Object.freeze([0.5, 10]);
export const CARRY_RANGE = Object.freeze([0.9, 1]);
// Den del af afvigelsen, der bliver hængende på lang sigt.
export const CARRY_FLOOR = 0.5;
// Aldersgrupperne, priorDates måles i (sæson-alder, til og med). Målt på tværs af alle aldre
// fylder de ældstes store og faste forskelle hele målingen, og de unges tal bliver for lavt.
export const PERSISTENCE_AGE_GROUPS = Object.freeze([18, 21, 24, 28, Infinity]);
export const PERSISTENCE_BLOCK_DATES = 4;
export const PERSISTENCE_MIN_RIDERS = 200;
export const PERSISTENCE_RATIO_CAP = 4;
// Så mange blokke frem skal kunne måles, før carryPerDate bruger målingen; færre er støj.
export const PERSISTENCE_MIN_LAGS = 5;
// Datoer på eget hold, før prognosen regnes som lært.
export const TREND_LEARNED_DATES = 30;
// "Normal træning målt på alle ryttere": ryttere med mindst så mange datoer i vinduet
// indgår i målingen, og målingens faktor holdes inden for et rimeligt spænd.
export const PRIOR_FACTOR_MIN_DATES = 5;
export const PRIOR_FACTOR_MIN = 0.5;
export const PRIOR_FACTOR_MAX = 1.5;
// Halveringer, når det synlige skøn omregnes til potentiale (2^-14 af skalaen er langt under ét ratingpoint).
export const PRIOR_BISECT_STEPS = 14;

const MENTAL = new Set(VISIBLE_ABILITIES.filter((ability) => abilityMeta(ability)?.category === "mental"));
const DECLINING = new Set(AGING_V2_DECLINING_ABILITIES);
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const DAY_MS = 24 * 60 * 60 * 1000;
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
export const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// ── Rating ───────────────────────────────────────────────────────────────────────

/** Ratingen i hver ryttertype, urundet, så små skridt i simuleringen ikke rundes væk. */
export function typeRatingsRaw(abilities) {
  const out = {};
  for (const role of DISPLAY_RECIPE_KEYS) {
    const raw = roleOutputRaw(abilities, role);
    if (isNum(raw)) out[role] = raw;
  }
  return out;
}

const highest = (byType) => {
  const values = Object.values(byType ?? {});
  return values.length ? Math.max(...values) : null;
};

const shareFor = (ability, seasonAge, params) => xpAgeShare(seasonAge, params, { mental: MENTAL.has(ability) });

// ── Farten ───────────────────────────────────────────────────────────────────────

/**
 * Afregnede felter → én post pr. dato: XP pr. evne summeret over datoens felter, de hold
 * datoen blev trænet på og sæson-alderen. Felter uden XP (før XP-systemet) tæller ikke; en
 * dato med skade eller sygdom tæller ikke i farten.
 */
export function settledXpDates(ticks, { seasonNumberById, birthdate }) {
  const byDate = new Map();
  for (const tick of ticks ?? []) {
    if (!tick?.tick_date) continue;
    const entry = byDate.get(tick.tick_date) ?? { date: tick.tick_date, xp: {}, teams: new Set(), sick: false, seasonId: tick.season_id, hasXp: false };
    byDate.set(tick.tick_date, entry);
    if (tick.injured === true || tick.injured === "true" || Number(tick.illness) > 0) entry.sick = true;
    const xp = typeof tick.xp === "string" ? safeJson(tick.xp) : tick.xp;
    if (!xp || typeof xp !== "object") continue;
    entry.hasXp = true;
    if (tick.team_id) entry.teams.add(tick.team_id);
    for (const [ability, value] of Object.entries(xp)) {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0 && VISIBLE_ABILITIES.includes(ability)) entry.xp[ability] = (entry.xp[ability] ?? 0) + n;
    }
  }
  const out = [];
  for (const entry of byDate.values()) {
    if (!entry.hasXp || entry.sick) continue;
    const seasonAge = ageForSeason(birthdate, Number(seasonNumberById?.get?.(entry.seasonId)));
    out.push({ date: entry.date, xp: entry.xp, teams: [...entry.teams].sort(), seasonAge });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    // best-effort: en ulæselig rapport er en dato uden XP, ikke en fejl i kørslen.
    return null;
  }
}

/**
 * Trend-farten: vægtet gennemsnit af datoernes XP pr. evne, renset for alderens andel, så et
 * sæsonskifte ikke flytter farten. De seneste dage vejer mest. null uden datoer.
 */
export function trendPace(dates, { today, params }) {
  let weights = 0;
  const sum = {};
  for (const entry of dates ?? []) {
    const age = daysBetween(entry.date, today);
    const weight = age < TREND_RECENT_DAYS ? TREND_RECENT_WEIGHT : 1;
    weights += weight;
    for (const [ability, xp] of Object.entries(entry.xp)) {
      const share = shareFor(ability, entry.seasonAge, params);
      if (share > 0) sum[ability] = (sum[ability] ?? 0) + (weight * xp) / share;
    }
  }
  if (!(weights > 0)) return null;
  return Object.fromEntries(Object.entries(sum).map(([ability, xp]) => [ability, xp / weights]));
}

const paceTotal = (pace) => Object.values(pace ?? {}).reduce((s, v) => s + (isNum(v) ? v : 0), 0);

/**
 * Ejer 28/11: startfarten (A) bygger på holdets gemte potentialeskøn uden visningens ratinggulv.
 * Skønnet er rytterens forventede top målt på potentialets faste målestok.
 * Her findes det talent på motorens skala,
 * der giver netop den top, ved halvering: toppen stiger med potentialet. Deterministisk.
 * null uden skøn eller uden evner: så bruges laveste potentiale (aldrig det skjulte).
 *   rider  { id, abilities, seasonAge, primaryType, secondaryType, seasonProgress, gradualAging },
 *          de to sidste som i skønnet (seasonCourse8810.ts)
 */
export function priorPotentialFromEstimate(rider, estimate, params) {
  if (!params || !isNum(estimate) || !rider?.abilities || !isNum(rider.seasonAge)) return null;
  const curve = params.potentialXp;
  let lo = curve[0].at;
  let hi = curve[curve.length - 1].at;
  const input = {
    id: rider.id, abilities: rider.abilities, age: rider.seasonAge,
    primaryType: rider.primaryType ?? null, secondaryType: rider.secondaryType ?? null,
    seasonProgress: rider.seasonProgress ?? 0, gradualAging: rider.gradualAging === true,
  };
  const topAt = (potentiale) => expectedPotentialTopRating({ ...input, potentiale }, params);
  // Samme bund som det gemte skøn (potentialEstimateWriter.js).
  const low = lowestPotentialTopRating(input, params);
  if (low == null) return null;
  if (estimate <= low) return lo;
  if (estimate >= (topAt(hi) ?? -Infinity)) return hi;
  // Toppen er et heltal, så et helt spænd af potentialer giver samme skøn. Fable 28/11: brug
  // midten af spændet (første P, der når skønnet, og første P, der når skønnet + 1), ikke
  // den nedre kant, som systematisk gav for lavt P.
  const firstReaching = (target) => {
    let a = lo;
    let b = hi;
    for (let i = 0; i < PRIOR_BISECT_STEPS; i++) {
      const mid = (a + b) / 2;
      if ((topAt(mid) ?? -Infinity) < target) a = mid; else b = mid;
    }
    return b;
  };
  return (firstReaching(estimate) + firstReaching(estimate + 1)) / 2;
}

/** Normal træning for potentialet (A): standardkarrierens fordeling, renset for alder. */
export function standardPriorPace({ potentiale, primaryType = null, secondaryType = null }, params, factor = 1) {
  if (!params) return null;
  const top = xpPerDate({ potentiale, age: null }, params);
  const rotation = standardCareerRotation(primaryType);
  if (!rotation.length || !(top > 0)) return null;
  const out = {};
  for (const program of rotation) {
    for (const [ability, share] of Object.entries(standardCareerShares(primaryType, secondaryType, params, program))) {
      out[ability] = (out[ability] ?? 0) + (share * top * factor) / rotation.length;
    }
  }
  return out;
}

/** Egen fart mod normal fart: normal træning vejer som `priorDates` datoer. */
export function blendPace(own, normal, careerDates, priorDates = DEFAULT_PERSISTENCE.priorDates) {
  if (!own && !normal) return null;
  const n = Math.max(0, Number(careerDates) || 0);
  const w = own ? (normal ? n / (n + priorDates) : 1) : 0;
  const out = {};
  for (const ability of new Set([...Object.keys(own ?? {}), ...Object.keys(normal ?? {})])) {
    out[ability] = w * (own?.[ability] ?? 0) + (1 - w) * (normal?.[ability] ?? 0);
  }
  return out;
}

/**
 * "Normal træning målt på alle ryttere": medianen af forholdet mellem rytternes målte fart og
 * standardkarrierens, for ryttere med nok datoer i vinduet. 1 uden målinger.
 *   samples  [{ trend, standard, recentDates }]
 */
export function priorFactorFromSamples(samples) {
  const ratios = (samples ?? [])
    .filter((s) => s && s.recentDates >= PRIOR_FACTOR_MIN_DATES && paceTotal(s.standard) > 0)
    .map((s) => paceTotal(s.trend) / paceTotal(s.standard))
    .filter(isNum)
    .sort((a, b) => a - b);
  if (!ratios.length) return 1;
  const mid = Math.floor(ratios.length / 2);
  const median = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
  return clamp(median, PRIOR_FACTOR_MIN, PRIOR_FACTOR_MAX);
}

/** Datoernes samlede XP i forhold til normal træning, renset for alder, ældste først. */
export function dateRatios(dates, standard, params) {
  const total = paceTotal(standard);
  if (!(total > 0)) return [];
  return (dates ?? []).map((entry) => {
    let xp = 0;
    for (const [ability, value] of Object.entries(entry.xp)) {
      const share = shareFor(ability, entry.seasonAge, params);
      if (share > 0) xp += value / share;
    }
    return Math.min(PERSISTENCE_RATIO_CAP, xp / total);
  });
}

/**
 * Hvor godt forudsiger rytterens egen fart hans senere fart? Datoerne deles i blokke, og
 * blokkenes samvariation på tværs af ryttere skiller den ægte forskel fra dagens tilfældige
 * udsving (priorDates) og viser, hvor hurtigt forskellen skrumper (carryPerDate). Måles igen
 * ved hver fuld kørsel, så prognosen selv følger med, når der kommer mere data.
 *   series  [[forhold pr. dato, ældste først], ...] én pr. rytter
 */
export function measurePersistence(series) {
  return withFallback(tryMeasurePersistence(series), DEFAULT_PERSISTENCE);
}

// Det, der ikke kunne måles, tages fra `fallback`.
const withFallback = (measured, fallback) => ({
  priorDates: measured?.priorDates ?? fallback.priorDates,
  carryPerDate: measured?.carryPerDate ?? fallback.carryPerDate,
});

// Som measurePersistence, men null når der er for lidt data til en måling eller ingen varig
// forskel at måle. carryPerDate kræver længere historik og kan være null alene.
function tryMeasurePersistence(series) {
  const size = PERSISTENCE_BLOCK_DATES;
  const blocks = (series ?? []).map((ratios) => {
    const count = Math.floor(ratios.length / size);
    // Nyeste blok først, så blok i er samme periode for alle.
    return Array.from({ length: count }, (_, i) => {
      const end = ratios.length - i * size;
      return ratios.slice(end - size, end).reduce((s, v) => s + v, 0) / size;
    });
  }).filter((b) => b.length >= 3);
  if (blocks.length < PERSISTENCE_MIN_RIDERS) return null;
  const covariance = (i, j) => {
    const both = blocks.filter((b) => b.length > Math.max(i, j));
    if (both.length < PERSISTENCE_MIN_RIDERS) return null;
    const mean = (k) => both.reduce((s, b) => s + b[k], 0) / both.length;
    const mi = mean(i);
    const mj = mean(j);
    return both.reduce((s, b) => s + (b[i] - mi) * (b[j] - mj), 0) / both.length;
  };
  const byLag = [];
  for (let lag = 0; ; lag++) {
    const values = [];
    for (let i = 0; ; i++) {
      const c = covariance(i, i + lag);
      if (c === null) break;
      values.push(c);
    }
    if (!values.length) break;
    byLag.push(values.reduce((s, v) => s + v, 0) / values.length);
  }
  const signal = byLag[1];
  if (!(signal > 0)) return null;
  const priorDates = clamp((size * (byLag[0] - signal)) / signal, ...PRIOR_DATES_RANGE);
  let best = null;
  for (let step = 0; step <= 100; step++) {
    const carry = CARRY_RANGE[0] + ((CARRY_RANGE[1] - CARRY_RANGE[0]) * step) / 100;
    let error = 0;
    for (let lag = 2; lag < byLag.length; lag++) {
      error += (byLag[lag] / signal - carriedShare(carry, (lag - 1) * size)) ** 2;
    }
    if (!best || error < best.error) best = { carry, error };
  }
  return {
    priorDates: Math.round(priorDates * 10) / 10,
    carryPerDate: byLag.length > PERSISTENCE_MIN_LAGS ? Math.round(best.carry * 1000) / 1000 : null,
  };
}

/**
 * En gemt måling, som den må bruges: null uden gyldige tal for alle ryttere, og uden de
 * aldersgrupper, hvis tal ikke er gyldige.
 */
export function validPersistence(saved) {
  const within = (value, [min, max]) => isNum(value) && value >= min && value <= max;
  if (!within(saved?.priorDates, PRIOR_DATES_RANGE) || !within(saved?.carryPerDate, CARRY_RANGE)) return null;
  const byAge = (Array.isArray(saved.byAge) ? saved.byAge : [])
    .filter((point) => isNum(point?.from) && isNum(point.age) && within(point.priorDates, PRIOR_DATES_RANGE))
    .sort((a, b) => a.age - b.age);
  return { priorDates: saved.priorDates, carryPerDate: saved.carryPerDate, byAge };
}

/**
 * Målingen til prognosen: carryPerDate på alle ryttere og priorDates pr. aldersgruppe. En
 * gruppe med for få ryttere beholder sin sidst gemte måling: ved sæsonskiftet bliver alle et
 * år ældre på én dag, og så kan en gruppe blive for lille fra den ene kørsel til den næste.
 * Det samme gælder, når målingen ikke finder en varig forskel, og for tallene for alle.
 * Er gruppen aldrig målt, udelades den, og priorDatesAt bruger de nærmeste grupper.
 *   samples   [{ age, ratios }] én pr. rytter, ratios som dateRatios
 *   previous  den sidst gemte måling (samme form som svaret) eller null
 * Returnerer { priorDates, carryPerDate, byAge: [{ from, age, priorDates }] }: gruppens
 * nedre grænse (nøglen) og gennemsnitsalder, yngste først.
 */
export function measurePersistenceByAge(samples, previous = null) {
  const usable = (samples ?? []).filter((s) => isNum(s?.age) && s.ratios?.length >= PERSISTENCE_BLOCK_DATES * 3);
  const all = withFallback(tryMeasurePersistence(usable.map((s) => s.ratios)), previous ?? DEFAULT_PERSISTENCE);
  const byAge = [];
  PERSISTENCE_AGE_GROUPS.forEach((to, i) => {
    const from = i ? PERSISTENCE_AGE_GROUPS[i - 1] : 0;
    const group = usable.filter((s) => s.age > from && s.age <= to);
    const measured = tryMeasurePersistence(group.map((s) => s.ratios));
    const saved = previous?.byAge?.find((point) => point.from === from);
    if (measured) {
      const age = Math.round((group.reduce((sum, s) => sum + s.age, 0) / group.length) * 10) / 10;
      byAge.push({ from, age, priorDates: measured.priorDates });
    } else if (saved) byAge.push({ ...saved });
  });
  return { ...all, byAge };
}

/**
 * priorDates for alderen: glidende mellem gruppernes alder, så en fødselsdag aldrig er et
 * spring. Uden for grupperne gælder den nærmeste; mellem to grupper begge, vægtet efter afstand.
 */
export function priorDatesAt(persistence, age) {
  const points = persistence?.byAge ?? [];
  if (!points.length || !isNum(age)) return persistence?.priorDates ?? DEFAULT_PERSISTENCE.priorDates;
  const next = points.findIndex((point) => point.age >= age);
  if (next === 0) return points[0].priorDates;
  if (next < 0) return points.at(-1).priorDates;
  const [a, b] = [points[next - 1], points[next]];
  return a.priorDates + ((b.priorDates - a.priorDates) * (age - a.age)) / (b.age - a.age);
}

/** Andelen af rytterens afvigelse fra normal træning, der er tilbage efter `dates` datoer. */
export function carriedShare(carryPerDate, dates) {
  return CARRY_FLOOR + (1 - CARRY_FLOOR) * carryPerDate ** dates;
}

// ── Aldringen ────────────────────────────────────────────────────────────────────

const agingCfgOf = (params) => (params ? xpAgingConfig(params) : null) ?? AGING_V2_CONFIG;

/**
 * Sæsonskiftets forventede fald pr. evne ved sæson-alderen `newAge` (alderen i den NYE
 * sæson, som motoren): den rå brøk, motorens afrunding har som forventning
 * (developRiderSeasonV2). Begge aldrings-former og det sene fald.
 */
export function expectedSeasonDrops(state, primaryType, newAge, cfg = AGING_V2_CONFIG, load = STANDARD_CAREER.declineLoad) {
  const brake = agingBrake(load, cfg);
  const out = {};
  if (!(brake > 0)) return out;
  if (cfg.percent) {
    const physical = agingRateAt(cfg.percent.physical, newAge);
    const mental = agingRateAt(cfg.percent.mental, newAge);
    for (const [ability, value] of Object.entries(state)) {
      const rate = DECLINING.has(ability) ? physical : mental;
      if (rate > 0 && value > 0) out[ability] = value * rate * brake;
    }
    return out;
  }
  const base = agingV2BaseDrop(newAge, cfg);
  for (const ability of Object.keys(state)) {
    if (DECLINING.has(ability)) {
      if (base > 0) out[ability] = base * (signatureFactor(primaryType, ability) >= 1 ? 1 : cfg.offTypeDeclineFactor) * brake;
    } else if (cfg.late && newAge >= cfg.late.fromAge) {
      out[ability] = cfg.late.drop * brake;
    }
  }
  return out;
}

const REFERENCE_STATE = Object.freeze(Object.fromEntries(VISIBLE_ABILITIES.map((ability) => [ability, 50])));

/** Den første sæson-alder (i den nye sæson), hvor skiftet trækker ned. */
export function declineStartNewAge(primaryType, cfg) {
  for (let age = 15; age <= 60; age++) {
    const drops = expectedSeasonDrops(REFERENCE_STATE, primaryType, age, cfg);
    if (Object.values(drops).some((d) => d > 0)) return age;
  }
  return Infinity;
}

// ── Simuleringen ─────────────────────────────────────────────────────────────────

/**
 * Rytterens fremtid dato for dato med farten `pace` (XP pr. dato, renset for alder).
 *   rider  { abilities, bars, primaryType, secondaryType, seasonAge, seasonProgress, gradualAging }
 *   drift  { normal, carryPerDate }: farten glider mod `normal`; null = uændret fart
 * `seasonProgress` (0-1) er, hvor langt den igangværende sæson er: den del af skiftets fald,
 * der hører til de gåede dage, er allerede trukket fra, så tallet ikke hopper ved skiftet.
 * Med `gradualAging` er det sæsonens eget fald, der er i gang, og de gåede dages del er sket.
 * Returnerer hver types serie og toppen (byType), den højeste types serie (ratings) og
 * horisonten, eller null. Deterministisk.
 */
export function simulateTrend(rider, pace, params, career = TREND_CAREER, drift = null) {
  if (!rider?.abilities || !isNum(rider.seasonAge) || !params) return null;
  const primaryType = rider.primaryType ?? null;
  const state = {};
  for (const ability of VISIBLE_ABILITIES) {
    const value = abilityValue(rider.abilities[ability]);
    if (value !== null) state[ability] = value;
  }
  if (!Object.keys(state).length) return null;
  const now = typeRatingsRaw(state);
  const ratingNow = highest(now);
  if (ratingNow == null) return null;
  const bars = {};
  for (const [ability, bar] of Object.entries(rider.bars ?? {})) {
    const n = Number(bar);
    if (Number.isFinite(n) && n > 0 && ability in state) bars[ability] = n;
  }
  const cfg = agingCfgOf(params);
  const perSeason = career.datesPerSeason;
  const progress = clamp(Number(rider.seasonProgress) || 0, 0, 1);
  const age0 = Math.round(rider.seasonAge);
  const declineSeasonAge = declineStartNewAge(primaryType, cfg) - 1;
  const declineDays = age0 >= declineSeasonAge ? (age0 - declineSeasonAge + progress) * perSeason : -Infinity;
  // Forbi toppen (#9511, ejer 18/12): prognosen er niveauet næste sæson, altid præcis én sæson
  // frem. Tallet falder én gang, ved det sæsonskifte hvor faldet begynder, og aldrig glidende,
  // for en kortere horisont ville ikke være næste sæson.
  const horizonIndex = age0 >= declineSeasonAge ? perSeason : 0;

  // Skiftets fald regnes ÉN gang pr. sæson og fordeles over sæsonens datoer. Regnet dato for
  // dato fra de allerede sænkede evner ville procent-aldring forrente sig, og faldet blev for
  // lille (Codex #8876 P2). Kendt tilnærmelse: motoren regner procent-faldet fra værdien VED
  // skiftet (inkl. sæsonens træning); her regnes det fra værdien ved sæsonstart, så faldet er
  // lidt for lille (ca. sats x sæsonens gevinst, under et halvt point). Trin-aldring er eksakt.
  const seasonDrops = (newAge) => (newAge - 1 < declineSeasonAge
    ? null
    : expectedSeasonDrops(state, primaryType, newAge, cfg, career.declineLoad));
  const applyDrops = (drops, share) => {
    if (!drops || !(share > 0)) return;
    for (const [ability, drop] of Object.entries(drops)) {
      state[ability] = Math.max(0, state[ability] - drop * share);
    }
  };
  // Faldet, der fordeles over sæsonen ved alderen `age`: sæsonens eget med gradvis aldring, ellers
  // det kommende skiftes.
  // Kun fra den alder, hvor tallet er niveauet næste sæson (#8810, ejer 22/12): prognosen for de
  // yngre må ikke flytte sig af rettelsen. Prisen er et løft ved det skifte, hvor han når alderen.
  const gradual = rider.gradualAging === true && age0 >= declineSeasonAge;
  const dropsDuring = (age) => seasonDrops(gradual ? age : age + 1);
  // Den del af sæsonens fald, der hører til de dage, der allerede er gået.
  const firstSeasonDrops = dropsDuring(age0);
  if (!gradual) applyDrops(firstSeasonDrops, progress);

  const normal = drift?.normal ?? null;
  const entries = [...new Set([...Object.keys(pace ?? {}), ...Object.keys(normal ?? {})])]
    .filter((ability) => ability in state)
    .map((ability) => {
      const start = pace?.[ability] ?? 0;
      const base = normal ? normal[ability] ?? 0 : start;
      return { ability, base, extra: start - base };
    })
    .filter(({ base, extra }) => base > 0 || base + extra > 0);

  const byType = {};
  const ratings = [];
  let topIndex = 0;
  const record = () => {
    const current = typeRatingsRaw(state);
    const index = ratings.length;
    for (const [type, rating] of Object.entries(current)) {
      byType[type] ??= { series: [], topIndex: 0, now: now[type] };
      const entry = byType[type];
      entry.series.push(rating);
      if (rating > entry.series[entry.topIndex]) entry.topIndex = index;
    }
    ratings.push(highest(current));
    if (ratings[index] > ratings[topIndex]) topIndex = index;
  };
  record();
  // Mindst et år frem, også for en rytter forbi karrierens sidste sæson, så "om et år" altid kan regnes.
  const lastAge = Math.max(career.endAge, age0 + 1);
  for (let age = age0; age <= lastAge; age++) {
    const dates = age === age0 ? Math.round((1 - progress) * perSeason) : perSeason;
    const shares = entries.map((entry) => ({ ...entry, share: shareFor(entry.ability, age, params) }));
    const drops = age === age0 ? firstSeasonDrops : dropsDuring(age);
    for (let d = 0; d < dates; d++) {
      const carried = normal ? carriedShare(drift.carryPerDate, ratings.length - 1) : 1;
      for (const { ability, base, extra, share } of shares) {
        const xp = (base + extra * carried) * share;
        if (!(xp > 0)) continue;
        const out = buyPoints({ level: state[ability], bar: bars[ability] ?? 0, xp }, params);
        bars[ability] = out.bar;
        state[ability] = out.level;
      }
      applyDrops(drops, 1 / perSeason);
      record();
    }
    // Forbi faldets start, et år forbi ALLE typers top og horisonten kommer ingen ny top:
    // farten falder med alderen, mens faldet vokser.
    const lastTop = Math.max(topIndex, ...Object.values(byType).map((entry) => entry.topIndex));
    if (age >= declineSeasonAge && ratings.length - 1 > lastTop + perSeason && ratings.length - 1 > horizonIndex) break;
  }
  return { byType, ratings, ratingNow, topIndex, declineDays, horizonIndex };
}

/**
 * De viste punkter på simuleringen, ét pr. type. Før faldet: hver types egen top. Når faldet er
 * begyndt: alle typer på samme dato, toppen for den bedste type eller niveauet næste sæson
 * (præcis én sæson frem).
 * Returnerer { types: { type: urundet rating }, horizon } eller null.
 */
export function prognosisPoints(sim) {
  if (!sim?.ratings?.length) return null;
  const shared = sim.horizonIndex > 0
    ? Math.min(sim.ratings.length - 1, Math.max(sim.topIndex, sim.horizonIndex))
    : null;
  const types = Object.fromEntries(Object.entries(sim.byType)
    .map(([type, entry]) => [type, entry.series[shared ?? entry.topIndex]]));
  return { types, horizon: shared === null || shared === sim.topIndex ? "top" : "year" };
}

/**
 * Trend-prognosen for én rytter: alle typer og det store tal fra samme beregning. Ren funktion.
 *   rider        { id, abilities, bars, potentiale, primaryType, secondaryType, birthdate }
 *   dates        settledXpDates(...) for hele karrieren
 *   teamId       holdet, prognosen er til ("lært" kræver datoer på eget hold)
 *   persistence  measurePersistenceByAge(...)
 * Returnerer { value, types, horizon, learning, careerDates, ownDates } eller null.
 */
export function computeTrendPrognosis({
  rider, dates = [], teamId, factor = 1, persistence = DEFAULT_PERSISTENCE, today, seasonAge, seasonProgress, gradualAging = false,
}, params, career = TREND_CAREER) {
  if (!rider || !params || !isNum(seasonAge)) return null;
  const own = dates.length ? trendPace(dates, { today, params }) : null;
  const normal = standardPriorPace(rider, params, factor);
  const pace = blendPace(own, normal, dates.length, priorDatesAt(persistence, seasonAge));
  const drift = normal ? { normal, carryPerDate: persistence.carryPerDate } : null;
  const sim = simulateTrend({ ...rider, seasonAge, seasonProgress, gradualAging }, pace ?? {}, params, career, drift);
  const points = prognosisPoints(sim);
  if (!points) return null;
  const types = {};
  for (const [type, raw] of Object.entries(points.types)) {
    const floor = points.horizon === "top" ? Math.round(sim.byType[type].now) : 1;
    types[type] = clamp(Math.max(Math.round(raw), floor), 1, 99);
  }
  const ownDates = dates.filter((entry) => entry.teams.includes(teamId)).length;
  return {
    value: highest(types), types, horizon: points.horizon,
    learning: ownDates < TREND_LEARNED_DATES, careerDates: dates.length, ownDates,
  };
}

/**
 * Vagten (#9230): modsiger en gemt række sig selv? Det store tal skal være lig den højeste
 * type, og alle typer skal være med. Bruges på data efter hver fuld kørsel.
 */
export function trendRowContradicts(row) {
  const types = row?.types;
  if (!types || typeof types !== "object") return true;
  if (DISPLAY_RECIPE_KEYS.some((type) => !Number.isInteger(types[type]))) return true;
  return Number(row.value) !== Math.max(...DISPLAY_RECIPE_KEYS.map((type) => types[type]));
}

// ── Læsning ──────────────────────────────────────────────────────────────────────

/** Ren funktion: den viste trend-prognose for én række og ratingen nu. */
export function trendView(row, { currentRating = null } = {}) {
  if (!row || !isNum(Number(row.value))) return null;
  const top = row.horizon !== "year";
  const floor = top && isNum(currentRating) ? Math.round(currentRating) : 1;
  const value = clamp(Math.max(Math.round(Number(row.value)), floor), 1, 99);
  return {
    hidden: false,
    value,
    basis: "trend",
    ...(row.learning === true ? { learning: true } : {}),
    // Ingen træningsdage på noget hold: tallet bygger alene på normal træning, og det siger teksten.
    ...(row.career_dates === 0 ? { untrained: true } : {}),
    ...(top ? {} : { horizon: "year" }),
  };
}

/**
 * Prognosen pr. type til visning: [{ key, now, prog }] eller null. null for en række fra en
 * ældre beregning (uden typer), så typerne aldrig vises fra en anden beregning end det store
 * tal. Gulvet er det samme som trendView's, så den højeste type altid er det store tal.
 *   nowByType  Map/objekt { type: rating nu } fra de levende evner
 */
export function trendTypes(row, nowByType) {
  if (row?.model_version !== PROGNOSIS_TREND_VERSION || trendRowContradicts(row)) return null;
  const top = row.horizon !== "year";
  return DISPLAY_RECIPE_KEYS.filter((type) => isNum(nowByType?.[type])).map((type) => {
    const now = Math.round(nowByType[type]);
    return { key: type, now, prog: clamp(Math.max(row.types[type], top ? now : 1), 1, 99) };
  });
}

export const PROGNOSIS_TREND_STATE_TABLE = "prognosis_trend_state";

/**
 * Er kørslen i gang? Den fulde kørsel blev færdig i dag eller i går. Uden aktiv sæson, kalibrering
 * eller kolonner springer kørslen over uden at huske en dato, og så må skærmen intet love.
 */
export function trendRunsNow(state, now) {
  return Boolean(state?.full_run_date) && daysBetween(state.full_run_date, copenhagenDateString(now)) <= 1;
}

/**
 * Kommer typelisten snart? Kun sandt i overgangen til en ny beregning: den fulde kørsel med den
 * er ikke færdig endnu, og kørslen var i gang i dag eller i går. Har den fulde kørsel været der,
 * eller står den stille, kommer rækken ikke af sig selv (fx uden evner eller fødselsdato), og
 * så loves intet. Ren funktion; `state` er rækken i prognosis_trend_state.
 */
export function trendTypesArriving(state, now) {
  return trendRunsNow(state, now) && state.model_version !== PROGNOSIS_TREND_VERSION;
}

/** Læser kørslens hukommelse. Teksterne er kun en hjælp: en fejl giver null og viser ingenting. */
async function loadTrendState(supabase) {
  const read = (columns) => supabase.from(PROGNOSIS_TREND_STATE_TABLE).select(columns).eq("id", 1).maybeSingle();
  // schema-columns-ok: model_version kommer fra 2026-12-17-9230-prognosis-types.sql
  let { data, error } = await read("full_run_date, model_version");
  if (["42703", "PGRST204"].includes(error?.code)) ({ data, error } = await read("full_run_date"));
  if (error) {
    console.error(`prognosis trend state: ${error.message}`);
    return null;
  }
  return data;
}

export const loadTrendTypesArriving = async (supabase, now) => trendTypesArriving(await loadTrendState(supabase), now);
export const loadTrendRunsNow = async (supabase, now) => trendRunsNow(await loadTrendState(supabase), now);

const TREND_COLUMNS = "rider_id, value, learning, horizon, model_version";
// Kolonnen kommer fra 2026-12-17-9230-prognosis-types.sql, der køres før koden
// udgives (#9524). Mangler den alligevel, vises det store tal uden typelisten.
const isMissingTypesColumn = (error) => ["42703", "PGRST204"].includes(error?.code) && /\b(types|career_dates)\b/.test(error?.message ?? "");

/**
 * Trend-prognoserne for holdets egne ryttere. Kontakten læses først; slukket (også "beta",
 * manglende og fejl) er `enabled` false, og tabellen læses ikke. Tændt er det den eneste
 * prognose: en rytter uden række har ingen, indtil timekørslen har regnet den.
 * Returnerer { enabled, views: Map(rytter → visning), rows: Map(rytter → række) }.
 */
export async function loadTrendPrognoses(supabase, { teamId, riderIds, ratings = new Map() }) {
  const ids = [...new Set((riderIds ?? []).filter(Boolean))];
  const out = { enabled: false, views: new Map(), rows: new Map() };
  if (!ids.length || !(await isPrognosisTrendEnabled(supabase))) return out;
  out.enabled = true;
  const read = (columns) => fetchAllRowsChunkedIn(ids, (chunk) => supabase.from(PROGNOSIS_TREND_TABLE)
    .select(columns).eq("team_id", teamId).in("rider_id", chunk).order("rider_id"));
  let rows;
  try {
    rows = await read(`${TREND_COLUMNS}, types, career_dates`);
  } catch (err) {
    if (!isMissingTypesColumn(err)) throw err;
    rows = await read(TREND_COLUMNS);
  }
  for (const row of rows) {
    const view = trendView(row, { currentRating: ratings.get(row.rider_id) ?? null });
    if (!view) continue;
    out.rows.set(row.rider_id, row);
    out.views.set(row.rider_id, view);
  }
  return out;
}
