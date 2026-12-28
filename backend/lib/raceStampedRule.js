// Én regel i loebsmotoren bag en kontakt med startstempel (raceStartStamp.js): kontakten, svaret til
// taktiksiden, bindingen ved foerste etape og motorens argument samlet ét sted, saa nye regler ikke
// skriver samme kontrakt igen. Foerst brugt af #9895 og #5574.
//
//  - Kun s5_profiles_v3 (og senere), og kun app_config-vaerdien "on" (raekken mangler, "off", "beta",
//    boolean true og opslagsfejl er slukket).
//  - Kun loeb, der ikke er startet: `races.<key>` stemples ved foerste etape-claim, og et stemplet loeb
//    koerer faerdigt med reglen. "stop" er ejerens noedstop for stemplede loeb.
//  - Vaerdien staar i run-identiteten (input_checksum) og i motor-argumenterne, saa genafspilningen
//    (#1857) genskaber den. Slukket = samme motor-objekt og uaendret checksum.

import { readFlagStage } from "./featureStage.js";
import { isS5ProfilesV3OrLater, raceHasStarted } from "./raceEngineRulesRevision.ts";
import { RACE_STAMP_EMERGENCY_STOP, isRaceStampEmergencyStop, readRaceStamp, stampRaceAtFirstClaim } from "./raceStartStamp.js";

/**
 * @param {{ key: string, marker: string, appliesTo?: (race: object) => boolean }} args
 *   key: raekken i app_config og kolonnen paa races. marker: feltet paa motoren og i dens argumenter.
 *   appliesTo: loeb, reglen kan betyde noget for (andre stemples aldrig).
 */
export function raceStampedRule({ key, marker, appliesTo = () => true }) {
  const evaluate = (value) => value === "on";
  const without = (v4Engine) => {
    const { [marker]: _dropped, ...rest } = v4Engine;
    return rest;
  };

  return Object.freeze({
    key,
    marker,
    evaluate,

    /** Er kontakten taendt for nye loeb? */
    isEnabled: async (supabase) => evaluate(await readFlagStage(supabase, key)),

    /**
     * Koerer loebet med reglen? Samme svar, som `bind` giver motoren ved naeste etape, saa siden aldrig
     * lover noget, loebet ikke goer. Kalderen tjekker revisionen. Skriver aldrig; ved tvivl nej.
     * `strict` (naar der gemmes): en opslagsfejl kaster, saa en databasefejl aldrig ligner en lukket regel.
     */
    async openForRace({ supabase, race, readStage = readFlagStage, strict = false }) {
      if (!appliesTo(race)) return false;
      const [value, stamp] = await Promise.all([
        Promise.resolve().then(() => (strict ? readStage(supabase, key, { strict: true }) : readStage(supabase, key))).catch((error) => { if (strict) throw error; return null; }), // catch-ok: som motoren, et stemplet loeb beholder reglen
        readRaceStamp({ supabase, race, column: key }).catch((error) => { if (strict) throw error; return null; }), // catch-ok: fail closed, dagens side
      ]);
      if (!stamp || stamp.missingColumn) return false;
      if (stamp.stamped) return value !== RACE_STAMP_EMERGENCY_STOP;
      return evaluate(value) && !raceHasStarted({ id: race.id, stages_completed: stamp.stagesCompleted });
    },

    /** Markeringen paa motoren er kun et forslag; stemplet paa loebet afgoer. */
    async bind({ supabase, race, v4Engine, rulesRevision, firstStageClaim, dryRun = false, readStage = readFlagStage }) {
      if (!v4Engine) return v4Engine;
      const proposed = v4Engine[marker] === true;
      const off = () => (proposed ? without(v4Engine) : v4Engine);
      if (!isS5ProfilesV3OrLater(rulesRevision) || !appliesTo(race)) return off();
      const { stamped, missingColumn, stagesCompleted } = await readRaceStamp({ supabase, race, column: key });
      if (missingColumn) return off();
      if (stamped) {
        if (proposed) return v4Engine;
        return await isRaceStampEmergencyStop({ supabase, flagKey: key, readStage }) ? v4Engine : { ...v4Engine, [marker]: true };
      }
      if (!proposed) return v4Engine;
      return await stampRaceAtFirstClaim({ supabase, race, column: key, stagesCompleted, firstStageClaim, dryRun }) ? v4Engine : off();
    },

    /** Motorens argument og run-identiteten: tomt, naar loebet koerer uden reglen. */
    engineArg: (v4Engine, rulesRevision) => (v4Engine?.[marker] === true && isS5ProfilesV3OrLater(rulesRevision) ? { [marker]: true } : {}),
  });
}
