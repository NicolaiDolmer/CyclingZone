// #9545 · Bestyrelsens holdprofil læser evnerne 1-99 i stedet for de gamle stat_*.
//
// Fejlen: boardIdentity.normalizeBoardRider og calculateTeamSpecializationScores læste
// stat_* med NULL → 0. Ryttere født med de nye evner har ingen stat_*, så bestyrelsen
// så helt eller delvist et hold af nuller, og sæsonskiftet satte mål ud fra den profil.
//
// Rettelsen (bag kontakten board_profile_abilities_9545, kun "on" tænder):
//  1. Rytterforespørgslerne joiner rider_derived_abilities under aliaset `board_abilities`.
//     Aliaset findes KUN når kontakten er tændt, så de rene funktioner kan afgøre kilden ud
//     fra data alene. Slukket = samme select-streng som før, og intet nyt felt på rækkerne.
//  2. normalizeBoardRider oversætter evnerne til den gamle skala, felt for felt, med den
//     samme kobling som evnerne blev afledt med (abilityDerivation.js fallback-stien).
//     Grupperingen i calculateTeamSpecializationScores er derfor uændret.
//  3. computeU25StatSum (U25-målet) læser også aliaset, så U25-målet ikke falder tilbage
//     til stat_* (→ 0) for ryttere uden gamle tal.
//
// Kalibrering (hvorfor tilbage til den gamle skala og ikke 1-99 direkte):
//   Profilen er argmax over seks tal. Fire af dem er rene gennemsnit og er skala-frie, men
//   `youth` = U25-andel·100 + 0,15·score og `balanced` = 0,92·score blander en fast andel
//   ind. På 1-99-skalaen (median langt under PCM's ~65-75) ville U25-andelen veje relativt
//   tungere, og mange hold ville springe til "ungdom" uden at holdet havde ændret sig.
//   Evnerne er afledt lineært af PCM: pcmFrac = (stat − 50) / 35, evne = 1 + 98·pcmFrac
//   (CALIBRATION.pcmFloor/pcmCeil). Den omvendte funktion giver en rytter med gamle tal
//   præcis hans gamle tal tilbage (± afrunding, ± den udvikling han har fået siden), så
//   tærsklerne beholder deres betydning. Grænser: stat under 50 og over 85 er clampet i
//   afledningen og kommer tilbage som 50 og 85. Ryttere med fysiologi-afledte evner (v3)
//   lander på samme skala som alle andre.

import { readFlagStage } from "./featureStage.js";
import { CALIBRATION } from "./abilityDerivation.js";
import { BOARD_IDENTITY_RIDER_SELECT } from "./boardConstants.js";

export const BOARD_PROFILE_ABILITIES_FLAG_KEY = "board_profile_abilities_9545";

/** Kun den eksakte streng "on" tænder. "beta", boolean true og alt andet = slukket. */
export function evaluateBoardProfileAbilitiesFlag(value) {
  return value === "on";
}

/** Fejl i opslaget = slukket (readFlagStage giver null ved fejl). */
export async function isBoardProfileAbilitiesEnabled(supabase) {
  return evaluateBoardProfileAbilitiesFlag(await readFlagStage(supabase, BOARD_PROFILE_ABILITIES_FLAG_KEY));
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

// Gammelt felt → evne. Samme kobling som abilityDerivation.deriveAbilities' PCM-sti:
//   stat_sp→sprint, stat_acc→acceleration, stat_bk→punch, stat_kb→tempo, stat_bj→climbing,
//   stat_tt→time_trial, stat_fl→flat, stat_udh→endurance, stat_res→recovery,
//   stat_mod→durability, stat_bro→cobblestone (0,85·bro + 0,15·durability),
//   stat_ftr→aggression (0,85·ftr + egen støj).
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
 */
export async function resolveBoardIdentityRiderSelect(supabase, { prefix = "" } = {}) {
  const enabled = await isBoardProfileAbilitiesEnabled(supabase);
  return boardIdentityRiderSelectFor(enabled, { prefix });
}

/** Ren variant til kald, der allerede har læst kontakten. */
export function boardIdentityRiderSelectFor(enabled, { prefix = "" } = {}) {
  const base = prefix ? `${prefix}, ${BOARD_IDENTITY_RIDER_SELECT}` : BOARD_IDENTITY_RIDER_SELECT;
  return enabled ? withBoardAbilitiesEmbed(base) : base;
}

/** Den joinede evne-række (PostgREST giver objekt ved 1:1, array ellers). Null hvis ingen. */
export function readBoardAbilities(rider) {
  const value = rider?.[BOARD_ABILITIES_ALIAS];
  if (Array.isArray(value)) return value[0] ?? null;
  return value && typeof value === "object" ? value : null;
}

/** Evne 1-99 → den gamle skala (omvendt af afledningen). Ikke-tal → null. */
export function abilityToLegacyScale(value) {
  if (value == null || value === "") return null;
  const v = Number(value);
  if (!Number.isFinite(v)) return null;
  const frac = (Math.min(Math.max(v, 1), 99) - 1) / 98;
  const legacy = CALIBRATION.pcmFloor + frac * (CALIBRATION.pcmCeil - CALIBRATION.pcmFloor);
  return Math.round(legacy * 10) / 10;
}

/**
 * De gamle felter udfyldt fra evnerne, eller null hvis rytteren ingen evne-række har.
 * Et felt hvis evne mangler (null) får det gamle tal, hvis det findes, ellers 0 som før.
 */
export function legacyStatsFromAbilities(rider) {
  const abilities = readBoardAbilities(rider);
  if (!abilities) return null;
  const out = {};
  for (const [statKey, abilityKey] of Object.entries(LEGACY_STAT_TO_ABILITY)) {
    const mapped = abilityToLegacyScale(abilities[abilityKey]);
    out[statKey] = mapped ?? Number(rider?.[statKey] || 0);
  }
  return out;
}
