// #9935 (ejer 26/12): traening fra loeb afregnes ogsaa paa saesonens sidste dato, foer skiftet.
//
// Serveren afregner selv efter hver etape. 26/12 var alle etaper koert, foer rettelsen kom ud, saa her
// koeres den samme afregning (runRaceSessionSettlement) een gang. Standard er proevekoersel uden skrivning.
//
//   infisical run --env=prod --silent -- node scripts/settleFinalDateRaceSessions9935.mjs            # proevekoersel
//   infisical run --env=prod --silent -- node scripts/settleFinalDateRaceSessions9935.mjs --execute  # skriver, kun med ejerens ja
//
// Skriver kun naar: i dag er den aktive saesons sidste dato, alle saesonens loeb er faerdige, og
// saesonskiftet ikke er begyndt. Kan koeres igen: en session med kvittering springes over.
import { createClient } from "@supabase/supabase-js";
import { pathToFileURL } from "node:url";
import { copenhagenDateString } from "../lib/copenhagenTime.js";
import { loadFinalTrainingDate, assessSeasonEndBlockers } from "../lib/seasonTransitionReadiness.js";
import { loadTrainingCutoverState } from "../lib/trainingCutoverState9704.ts";
import { loadDayCloseSpans } from "../lib/trainingDayCloseTrigger.js";
import { runRaceSessionSettlement } from "../lib/trainingSettleRaceSession7982.js";

export async function settleFinalDateRaceSessions({
  supabase, now = new Date(), execute = false, logger = console,
  loadFinalDate = loadFinalTrainingDate, loadBlockers = assessSeasonEndBlockers,
  loadCutover = loadTrainingCutoverState, settle = runRaceSessionSettlement, loadDaySpans = loadDayCloseSpans,
}) {
  const { data: season, error } = await supabase.from("seasons").select("id,number").eq("status", "active").maybeSingle();
  if (error) throw new Error(`active season: ${error.message}`);
  if (!season) throw new Error("Ingen aktiv saeson");
  const finalDate = await loadFinalDate({ supabase, seasonId: season.id });
  const stop = [];
  if (finalDate !== copenhagenDateString(now)) stop.push(`i dag er ikke saesonens sidste dato (${finalDate})`);
  const races = await loadBlockers({ supabase, seasonId: season.id });
  if (races.blocked) stop.push(races.detail);
  if ((await loadCutover(supabase))?.locked) stop.push("saesonskiftet er i gang");
  if (execute && stop.length) throw new Error(`Skriver ikke: ${stop.join("; ")}`);

  const planned = { riders: 0, teams: new Set() };
  const summary = await settle({
    supabase, now, loadDaySpans, logger,
    ...(execute ? {} : { runDay: async ({ teamId, eligibleRiderIds }) => {
      planned.teams.add(teamId); planned.riders += eligibleRiderIds.length;
      return { alreadyRan: false };
    } }),
  });
  if (execute && !summary.ran) throw new Error(`Afregningen koerte ikke: ${summary.skipped}`);
  if (execute && summary.failed) throw new Error(`${summary.failed} af ${summary.planned} sessioner fejlede; koer igen`);
  return { season: season.number, finalDate, execute, stop,
    ...(execute ? {} : { plannedTeams: planned.teams.size, plannedRiderSessions: planned.riders }), ...summary };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { SUPABASE_URL: url, SUPABASE_SERVICE_KEY: key } = process.env;
  if (!url || !key) throw new Error("SUPABASE_URL/SUPABASE_SERVICE_KEY mangler (koer via infisical)");
  const started = Date.now();
  const out = await settleFinalDateRaceSessions({
    supabase: createClient(url, key, { auth: { persistSession: false } }), execute: process.argv.includes("--execute"),
  });
  console.log(JSON.stringify({ ...out, seconds: Math.round((Date.now() - started) / 1000) }, null, 1));
}
