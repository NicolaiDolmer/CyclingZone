// #9357: kontakten for det samlede holdklassement i etapeloeb efter UCI 2.6.016 (de tre bedste
// tider paa hver etape, lagt sammen). Reglen selv bor i raceClassifications.js
// (teamGeneralClassification); denne fil afgoer kun, hvilke loeb der koerer paa den.
//
// Virker KUN naar app_config-raekken team_class_per_stage_9357 har vaerdien "on". Alt andet
// (raekken mangler, "off", "beta", boolean true fra gammelt skema, opslagsfejl) = slukket.
// Kontakten aendrer loebsresultater, point og praemier, saa der findes ingen beta-tilstand, og en
// fejl maa aldrig taende den.
//
// Kontakten rammer KUN etapeloeb der ikke er startet (raceStartStamp.js, samme kontrakt som
// #7733/#8828): foerste etape-claim stempler races.team_class_per_stage_9357, naar kontakten er
// taendt, og alle senere etaper laeser stemplet. Stemplet laeses FOER kontakten:
//  - Et stemplet loeb koerer faerdigt paa den nye regel, ogsaa hvis kontakten slukkes.
//  - Et loeb der allerede var startet, faar aldrig stemplet og koerer faerdigt paa den gamle regel.
//  - Vaerdien "stop" er ejerens noedstop for stemplede loeb (fra naeste etape).
//  - Mangler kolonnen (migrationen er ikke koert), er loebet ikke stemplet, og intet skrives.
//  - Andre DB-fejl kaster: etapen maa hellere vente end koere paa den forkerte regel.
//
// Uafhaengig af motorversion og engine_rules_revision: reglen regner kun paa de gemte etaperaekker.
// Endagsloeb har intet samlet holdklassement over etaper og laeser derfor intet.

import { readFlagStage } from "./featureStage.js";
import { isRaceStampEmergencyStop, readRaceStamp, stampRaceAtFirstClaim } from "./raceStartStamp.js";

export const TEAM_CLASS_PER_STAGE_9357_FLAG_KEY = "team_class_per_stage_9357";

/** Kun den eksakte streng "on" taender. */
export function evaluateTeamClassPerStage9357Flag(value) {
  return value === "on";
}

export async function isTeamClassPerStage9357Enabled(supabase) {
  return evaluateTeamClassPerStage9357Flag(await readFlagStage(supabase, TEAM_CLASS_PER_STAGE_9357_FLAG_KEY));
}

/**
 * Koerer dette loeb paa den nye regel? Kaldes ved hver etape (og ved helt-loeb-afviklingen).
 * Ved foerste etape-claim stemples et ikke-startet loeb, hvis kontakten er taendt.
 *
 * @returns {Promise<boolean>} true = teamGeneralClassification, false = den hidtidige regel
 */
export async function resolveTeamClassPerStage9357({
  supabase, race, firstStageClaim, dryRun = false,
  checkEnabled = isTeamClassPerStage9357Enabled, readStage = readFlagStage,
}) {
  if (race?.race_type !== "stage_race") return false;
  const column = TEAM_CLASS_PER_STAGE_9357_FLAG_KEY;
  const { stamped, missingColumn, stagesCompleted } = await readRaceStamp({ supabase, race, column });
  if (missingColumn) return false;
  if (stamped) return !(await isRaceStampEmergencyStop({ supabase, flagKey: column, readStage }));
  if (firstStageClaim !== true) return false;
  const enabled = await Promise.resolve().then(() => checkEnabled(supabase)).catch(() => false);
  if (enabled !== true) return false;
  return stampRaceAtFirstClaim({ supabase, race, column, stagesCompleted, firstStageClaim, dryRun });
}
