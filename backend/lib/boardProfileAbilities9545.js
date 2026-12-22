// #9545 · Bestyrelsens holdprofil tæller også ryttere uden de gamle stat_*.
//
// Fejlen: boardIdentity.normalizeBoardRider og calculateTeamSpecializationScores læste
// stat_* med NULL → 0. Ryttere født med de nye evner har ingen stat_*, så bestyrelsen
// så helt eller delvist et hold af nuller, og sæsonskiftet satte mål ud fra den profil.
//
// Rettelsen (bag kontakten board_profile_abilities_9545, kun "on" tænder):
//  1. Rytterforespørgslerne joiner rider_derived_abilities under aliaset `board_abilities`.
//     Aliaset findes KUN når kontakten er tændt, så de rene funktioner kan afgøre kilden ud
//     fra data alene. Slukket = samme select-streng som før, og intet nyt felt på rækkerne.
//  2. normalizeBoardRider udfylder KUN de gamle felter, der mangler (NULL), ud fra evnerne.
//     Et felt med et gammelt tal beholder det uændret. Et hold med gamle tal får derfor
//     præcis samme profil som i dag; kun ryttere uden gamle tal skifter fra 0 til et tal.
//  3. Hvert manglende felt regnes baglæns gennem selve afledningen (deriveAbilities): det
//     gamle tal, der ville have givet den observerede evne. Felter, hvor afledningen blander
//     andet ind (brosten, aggression), løses hver for sig med samme input som afledningen
//     bruger. Ingen afledningskonstanter kopieres hertil.
//  4. computeU25StatSum (U25-målet) læser også aliaset, så U25-målet ikke falder tilbage
//     til stat_* (→ 0) for ryttere uden gamle tal.
//
// Hvorfor den gamle skala og ikke 1-99 direkte: profilens tærskler er sat på den gamle
// skala og blander en fast andel ind, så en anden skala ville flytte hold uden grund.
// Målinger og kalibrering ligger i den private før/efter-rapport (#9545), ikke her.

import { readFlagStage } from "./featureStage.js";
import { CALIBRATION, deriveAbilities } from "./abilityDerivation.js";
import { BOARD_IDENTITY_RIDER_SELECT } from "./boardConstants.js";

export const BOARD_PROFILE_ABILITIES_FLAG_KEY = "board_profile_abilities_9545";

/** Kun den eksakte streng "on" tænder. "beta", boolean true og alt andet = slukket. */
export function evaluateBoardProfileAbilitiesFlag(value) {
  return value === "on";
}

/**
 * Fejl i opslaget = slukket (readFlagStage giver null ved fejl).
 * `now` sendes videre til flagcachen (AGENTS regel 16: prøver bruger et fast ur).
 * @param {any} supabase
 * @param {{ now?: () => number }} [options]
 */
export async function isBoardProfileAbilitiesEnabled(supabase, { now } = {}) {
  const opts = now ? { now } : undefined;
  return evaluateBoardProfileAbilitiesFlag(await readFlagStage(supabase, BOARD_PROFILE_ABILITIES_FLAG_KEY, opts));
}

/** Aliaset på den joinede evne-række. Kun til stede når kontakten er tændt. */
export const BOARD_ABILITIES_ALIAS = "board_abilities";

// De evner bestyrelsen bruger: profilen (12 gamle felter) + U25-målets 14 evner.
// Samme liste som boardGoals.U25_ABILITY_KEYS (importeres ikke herfra: boardGoals
// importerer boardIdentity, som importerer dette modul).
export const BOARD_ABILITY_KEYS = Object.freeze([
  "climbing", "time_trial", "flat", "tempo", "sprint", "acceleration",
  "punch", "endurance", "recovery", "durability", "descending", "cobblestone", "positioning", "aggression",
]);

// Gammelt felt → den evne, afledningen (abilityDerivation.deriveAbilities, PCM-stien)
// bygger af det. Tre felter er ikke en ren omskalering og løses særskilt nedenfor:
//   stat_tt  → time_trial: afledningen tager det bedste af enkeltstart og prolog. En rytter
//              uden gamle tal har ingen prolog, så evnen svarer til enkeltstarten alene.
//   stat_bro → cobblestone: afledningen blander holdbarhed ind; løses med rytterens egen
//              (udfyldte) stat_mod som input.
//   stat_ftr → aggression: afledningen lægger rytter-bestemt støj oveni; løses med
//              rytterens id som input, så støjen trækkes præcis fra.
export const LEGACY_STAT_TO_ABILITY = Object.freeze({
  stat_fl: "flat",
  stat_bj: "climbing",
  stat_kb: "tempo",
  stat_bk: "punch",
  stat_tt: "time_trial",
  stat_bro: "cobblestone",
  stat_sp: "sprint",
  stat_acc: "acceleration",
  stat_udh: "endurance",
  stat_mod: "durability",
  stat_res: "recovery",
  stat_ftr: "aggression",
});

/** Select-strengen med evne-join (aliaset). Byg den af basis-selecten, så de aldrig driver. */
export function withBoardAbilitiesEmbed(baseSelect) {
  return `${baseSelect}, ${BOARD_ABILITIES_ALIAS}:rider_derived_abilities(${BOARD_ABILITY_KEYS.join(", ")})`;
}

/**
 * Bestyrelsens rytter-select efter kontakten. Slukket (eller opslagsfejl) = præcis
 * BOARD_IDENTITY_RIDER_SELECT. `prefix` (fx "team_id") sættes foran i begge tilfælde.
 * @param {any} supabase
 * @param {{ prefix?: string, now?: () => number }} [options]
 */
export async function resolveBoardIdentityRiderSelect(supabase, { prefix = "", now } = {}) {
  const enabled = await isBoardProfileAbilitiesEnabled(supabase, { now });
  return boardIdentityRiderSelectFor(enabled, { prefix });
}

/** Ren variant til kald, der allerede har læst kontakten. */
export function boardIdentityRiderSelectFor(enabled, { prefix = "" } = {}) {
  const base = prefix ? `${prefix}, ${BOARD_IDENTITY_RIDER_SELECT}` : BOARD_IDENTITY_RIDER_SELECT;
  return enabled ? withBoardAbilitiesEmbed(base) : base;
}

/**
 * Til bestyrelsesveje, der henter hele rytterrækken (årsmødet og holddannelsen).
 * Slukket (eller opslagsfejl) = præcis "*" som før; tændt = "*" plus evnerne.
 * @param {any} supabase
 * @param {{ now?: () => number }} [options]
 * @returns {Promise<string>}
 */
export async function resolveBoardFullRiderSelect(supabase, { now } = {}) {
  return boardFullRiderSelectFor(await isBoardProfileAbilitiesEnabled(supabase, { now }));
}

/**
 * Ren variant til kald, der allerede har læst kontakten.
 * @param {boolean} enabled
 */
export function boardFullRiderSelectFor(enabled) {
  return enabled ? withBoardAbilitiesEmbed("*") : "*";
}

/** Den joinede evne-række (PostgREST giver objekt ved 1:1, array ellers). Null hvis ingen. */
export function readBoardAbilities(rider) {
  const value = rider?.[BOARD_ABILITIES_ALIAS];
  if (Array.isArray(value)) return value[0] ?? null;
  return value && typeof value === "object" ? value : null;
}

function finiteOrNull(value) {
  if (value == null || value === "") return null;
  const v = Number(value);
  return Number.isFinite(v) ? v : null;
}

/**
 * Det gamle tal, der gennem afledningen giver evnen `target`. Afledningen er ikke-faldende
 * i det gamle tal; afrundingen gør den trappeformet, så svaret er midten af det interval,
 * der giver præcis `target`. Udenfor afledningens spænd clampes til gulv/loft.
 */
function invertThroughDerivation(abilityKey, target, rowFor) {
  const lo = CALIBRATION.pcmFloor;
  const hi = CALIBRATION.pcmCeil;
  const abilityAt = (stat) => Number(deriveAbilities({}, rowFor(stat))[abilityKey]);
  if (target <= abilityAt(lo)) return lo;
  if (target >= abilityAt(hi)) return hi;
  // Mindste stat med evne >= t.
  const firstAtLeast = (t) => {
    /** @type {number} */
    let a = lo;
    /** @type {number} */
    let b = hi;
    for (let i = 0; i < 20; i += 1) {
      const mid = (a + b) / 2;
      if (abilityAt(mid) >= t) b = mid; else a = mid;
    }
    return b;
  };
  const start = firstAtLeast(target);
  const end = target + 1 > abilityAt(hi) ? hi : firstAtLeast(target + 1);
  return Math.round(((start + end) / 2) * 10) / 10;
}

// Svar for felter, der ikke afhænger af rytteren, huskes (afledningen er deterministisk).
const inverseMemo = new Map();
function memoInverse(key, compute) {
  if (inverseMemo.has(key)) return inverseMemo.get(key);
  const value = compute();
  if (inverseMemo.size > 50_000) inverseMemo.clear();
  inverseMemo.set(key, value);
  return value;
}

/** Evne 1-99 → det gamle tal for et felt uden blanding (ren omskalering i afledningen). */
export function abilityToLegacyScale(value, statKey = "stat_fl") {
  const v = finiteOrNull(value);
  if (v == null) return null;
  const abilityKey = LEGACY_STAT_TO_ABILITY[statKey];
  return memoInverse(`${statKey}:${v}`, () => invertThroughDerivation(abilityKey, v, (stat) => ({ [statKey]: stat })));
}

/**
 * De gamle felter for en rytter med evne-række: et felt med et gammelt tal beholder det;
 * et manglende felt udfyldes baglæns fra evnen. Null hvis rytteren ingen evne-række har.
 * Et felt hvis evne også mangler forbliver 0 som før.
 */
export function legacyStatsFromAbilities(rider) {
  const abilities = readBoardAbilities(rider);
  if (!abilities) return null;
  const out = {};
  const resolved = (statKey) => finiteOrNull(rider?.[statKey]);

  for (const [statKey, abilityKey] of Object.entries(LEGACY_STAT_TO_ABILITY)) {
    if (statKey === "stat_bro" || statKey === "stat_ftr") continue;
    const own = resolved(statKey);
    out[statKey] = own ?? abilityToLegacyScale(abilities[abilityKey], statKey) ?? 0;
  }

  // Brosten: afledningen blander holdbarhed ind. Holdbarheden tages fra samme evne-række
  // som brostenen, så samme evner altid giver samme brostenstal, uanset om rytteren har
  // et gammelt stat_mod. Kun uden holdbarhedsevne bruges det (udfyldte) gamle felt.
  const ownBro = resolved("stat_bro");
  const cobble = finiteOrNull(abilities.cobblestone);
  const modInput = abilityToLegacyScale(abilities.durability, "stat_mod") ?? out.stat_mod;
  out.stat_bro = ownBro ?? (cobble == null ? 0 : memoInverse(`stat_bro:${cobble}:${modInput}`, () => invertThroughDerivation(
    "cobblestone", cobble, (stat) => ({ stat_bro: stat, stat_mod: modInput }),
  )));

  // Aggression: afledningen lægger rytter-bestemt støj oveni, så den løses med rytterens id.
  const ownFtr = resolved("stat_ftr");
  const aggression = finiteOrNull(abilities.aggression);
  out.stat_ftr = ownFtr ?? (aggression == null ? 0 : invertThroughDerivation(
    "aggression", aggression, (stat) => ({ id: rider?.id ?? null, stat_ftr: stat }),
  ));

  return out;
}

/**
 * Sand når rytteren har evne-rækken (kontakten tændt) og mindst ét gammelt felt mangler,
 * dvs. profilen bruger mindst ét tal udfyldt fra evnerne.
 */
export function riderUsesFilledStats(rider) {
  if (!readBoardAbilities(rider)) return false;
  return Object.keys(LEGACY_STAT_TO_ABILITY).some((k) => finiteOrNull(rider?.[k]) == null);
}

// Ejer 18/12 (1A): ligger holdets to bedste grupper så tæt, at profilen ellers afgøres af
// små forskelle, kaldes holdet balanceret. Gælder kun hold, hvor kontakten faktisk ændrer
// tallene (mindst én rytter med udfyldte felter); hold med kun gamle tal er uændrede.
// Grænsen bor i CALIBRATION (runtime-kilden); her kun et alias.
export const BOARD_PROFILE_NEAR_TIE_MARGIN = CALIBRATION.boardProfileNearTieMargin;
// Scorerne er afrundede decimaltal; en lille tolerance gør, at en forskel på præcis
// grænsen tæller som inden for, uanset flydende komma.
const NEAR_TIE_EPSILON = 1e-6;

/** Sand når forskellen mellem to scorer er inden for grænsen (inklusive grænsen). */
export function isNearTie(topScore, nextScore) {
  return Number(topScore) - Number(nextScore) <= BOARD_PROFILE_NEAR_TIE_MARGIN + NEAR_TIE_EPSILON;
}

/**
 * Primær/sekundær efter 1A. `ranked` er [[gruppe, score], ...] sorteret faldende.
 * Uændret, medmindre holdet bruger udfyldte tal og de to bedste ligger inden for margenen;
 * da bliver primær "balanced" og den hidtil bedste gruppe sekundær.
 */
export function applyNearTieBalanced(ranked, riders = []) {
  const [first, second] = ranked;
  const primary = first?.[0];
  const secondary = second?.[0];
  if (!first || !second || primary === "balanced") return { primary, secondary };
  if (!riders.some(riderUsesFilledStats)) return { primary, secondary };
  if (!isNearTie(first[1], second[1])) return { primary, secondary };
  return { primary: "balanced", secondary: primary };
}
