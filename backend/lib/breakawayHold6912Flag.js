// #6912: de nye udbrudsregler. Etapeloeb, alle linjeetaper: feltet holder udbruddet paa afstand og henter det sent
// (ejer 28/12, engine/v4/mechanics/lateCatch6912.ts). Paa bjergetaper ogsaa (ejer 22/12): ét hold holder afstanden til et
// ufarligt udbrud, kaptajnens sidste hjaelper spares, og et hold uden ordre vurderer jagten i
// stedet for at jage af sig selv. Reglerne selv: engine/v4/mechanics/breakawayHold6912.ts.
//
// Virker KUN under s5_profiles_v3 (og senere) og KUN naar app_config-raekken breakaway_hold_6912
// har vaerdien "on". Alt andet (raekken mangler, "off", "beta", boolean true, opslagsfejl) =
// slukket. Kontakten aendrer loebsresultater, saa der findes ingen beta-tilstand.
//
// Kontakten rammer KUN loeb der ikke er startet: raceRunner stempler races.breakaway_hold_6912 ved
// foerste etape-claim (raceStartStamp.js), og et stemplet loeb koerer faerdigt med reglerne. Et
// loeb uden stempel koerer videre uden. "stop" er ejerens noedstop for stemplede loeb.
//
// Vaerdien indgaar i run-identiteten (input_checksum) og i motor-argumenterne, saa
// genafspilningen (#1857 engine_input_snapshots) genskaber den.

import { readFlagStage } from "./featureStage.js";
import { isS5ProfilesV3OrLater, raceHasStarted } from "./raceEngineRulesRevision.ts";
import { RACE_STAMP_EMERGENCY_STOP, isRaceStampEmergencyStop, readRaceStamp, stampRaceAtFirstClaim } from "./raceStartStamp.js";

export const BREAKAWAY_HOLD_6912_FLAG_KEY = "breakaway_hold_6912";

/** Kun den eksakte streng "on" taender. */
export function evaluateBreakawayHold6912Flag(value) {
  return value === "on";
}

export async function isBreakawayHold6912Enabled(supabase) {
  return evaluateBreakawayHold6912Flag(await readFlagStage(supabase, BREAKAWAY_HOLD_6912_FLAG_KEY));
}

/**
 * Koerer loebet med udbrudsreglerne? Taktiksiden viser kun deres tekster, naar svaret er ja, saa den aldrig
 * lover noget, loebet ikke goer (ejer 23/12). Samme svar, som bindBreakawayHold6912 giver motoren ved naeste
 * etape: stemplet og ikke "stop", eller kontakten "on" og loebet ikke startet. Kalderen tjekker revisionen.
 * Skriver aldrig. Kan stemplet ikke laeses, er svaret nej: dagens tekster.
 */
export async function breakawayHold6912OpenForRace({ supabase, race, readStage = readFlagStage }) {
  const [value, stamp] = await Promise.all([
    Promise.resolve().then(() => readStage(supabase, BREAKAWAY_HOLD_6912_FLAG_KEY)).catch(() => null), // catch-ok: som motoren, et stemplet loeb beholder reglerne
    readRaceStamp({ supabase, race, column: BREAKAWAY_HOLD_6912_FLAG_KEY }).catch(() => null), // catch-ok: fail closed, dagens tekster
  ]);
  if (!stamp || stamp.missingColumn) return false;
  if (stamp.stamped) return value !== RACE_STAMP_EMERGENCY_STOP;
  return evaluateBreakawayHold6912Flag(value) && !raceHasStarted({ id: race.id, stages_completed: stamp.stagesCompleted });
}

function withoutMarker(v4Engine) {
  const { breakawayHold6912: _dropped, ...rest } = v4Engine;
  return rest;
}

/**
 * Afgoer om loebet koerer med udbrudsreglerne, og returnerer motoren derefter.
 * Markeringen fra resolveRaceEngineV4 er kun et forslag; stemplet paa loebet afgoer.
 */
export async function bindBreakawayHold6912({ supabase, race, v4Engine, rulesRevision, firstStageClaim, dryRun = false, readStage = readFlagStage }) {
  if (!v4Engine) return v4Engine;
  const proposed = v4Engine.breakawayHold6912 === true;
  if (!isS5ProfilesV3OrLater(rulesRevision)) return proposed ? withoutMarker(v4Engine) : v4Engine;
  const column = BREAKAWAY_HOLD_6912_FLAG_KEY;
  const { stamped, missingColumn, stagesCompleted } = await readRaceStamp({ supabase, race, column });
  if (missingColumn) return proposed ? withoutMarker(v4Engine) : v4Engine;
  if (stamped) {
    // Kontakten er "on" (forslaget staar): loebet koerer videre med reglen. Ellers koerer et
    // stemplet loeb videre med reglen, medmindre ejeren har sat noedstoppet.
    if (proposed) return v4Engine;
    const stopped = await isRaceStampEmergencyStop({ supabase, flagKey: column, readStage });
    return stopped ? v4Engine : { ...v4Engine, breakawayHold6912: true };
  }
  if (!proposed) return v4Engine;
  const bound = await stampRaceAtFirstClaim({ supabase, race, column, stagesCompleted, firstStageClaim, dryRun });
  return bound ? v4Engine : withoutMarker(v4Engine);
}
