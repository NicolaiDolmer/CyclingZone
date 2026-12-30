#!/usr/bin/env node
// #8931: åbn en lukket ungdomsgruppe midt i sæsonen, når pladserne til managere er ved at slippe op.
//
//   node backend/scripts/openYouthGroup8931.mjs --squad=junior                 prøvekørsel, skriver intet
//   ... --squad=junior --apply --owner-go --approve=<kode fra prøvekørslen>    åbn den godkendte gruppe
//
// Gruppen fyldes med computerhold uden plads, og de får de ryttere, de mangler. Managerne kommer ind
// via "Deltag" som i alle andre grupper. Koden dækker gruppen, holdene og antallet af nye ryttere.
// Afbrydes kørslen, er gruppen urørt: lav en ny prøvekørsel. De ryttere, der blev færdige,
// tæller med, og de påbegyndte gøres færdige, så en afbrydelse aldrig fylder holdene op med ekstra ryttere.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIN_RACE_ENTRIES } from "../lib/raceAutopick.js";
import { readAll, readAllIn } from "../lib/readAll.ts";
import { YOUTH_GROUP_SIZE } from "../lib/youthPoolAssignment.js";
import { selectYouthSeats, youthStrengths } from "../lib/youthSeasonGroups8931.ts";
import { AI_FILL_TARGET, loadYouthSeasonState, YOUTH_PLAN_SQUADS, youthTeamsForSeason } from "../lib/youthSeasonState8931.ts";
import { loadModels, planNewRiders } from "./applyYouthSeason8931.mjs";
import { planUnfinishedRider, writeYouthSeasonRiders } from "./youthSeasonRiders8931.ts";

const INTERNALS = join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "balance-internals");
const SEAT = { u23: "u23_league_division_id", junior: "junior_league_division_id" };

export function parseArgs(argv) {
  const opts = { squad: null, apply: false, approve: null };
  let ownerGo = false;
  for (const arg of argv) {
    const [, name, value] = /^--([a-z-]+)(?:=(.+))?$/.exec(arg) ?? [];
    if (name === "squad" && YOUTH_PLAN_SQUADS.includes(value)) opts.squad = value;
    else if (name === "apply" && value === undefined) opts.apply = true;
    else if (name === "owner-go" && value === undefined) ownerGo = true;
    else if (name === "approve" && /^[0-9a-f]{12}$/.test(value ?? "")) opts.approve = value;
    else throw new Error(`Ukendt argument: ${arg}`);
  }
  if (!opts.squad) throw new Error("Vælg trup: --squad=junior eller --squad=u23");
  if (opts.apply && !ownerGo) throw new Error("--apply kræver ejerens ja (--owner-go)");
  if (opts.apply && !opts.approve) throw new Error("--apply kræver --approve=<kode fra prøvekørslen>");
  return opts;
}

/** Antal løb i en gruppe, der er begyndt efter planen, og antal, der stadig kan køres. `starts` = første etape pr. løb. */
export function countRaces(races, starts, now) {
  const until = now.getTime() + 60_000; // samme minut som databasen
  const begun = new Set(starts.filter((s) => Date.parse(s.scheduled_at) <= until).map((s) => s.race_id));
  const open = races.filter((r) => r.status !== "completed");
  return { missed: open.filter((r) => begun.has(r.id)).length, left: open.filter((r) => !begun.has(r.id)).length };
}

const UNFINISHED_COLUMNS = "id, team_id, squad, birthdate, potentiale, valuation_type, height, weight, generation_tag, archetype_draw, is_retired";

/** Computerholdenes nye ryttere fra en afbrudt kørsel: indsat til sæsonen, men uden kontrakt. */
async function loadUnfinished(supabase, state, squad, targetSeason) {
  const ai = new Set(state.teams.filter((t) => t.is_ai === true).map((t) => t.id));
  const riders = await readAll(() => supabase.from("riders").select(UNFINISHED_COLUMNS).eq("squad", squad).eq("generation_tag", `s${targetSeason}`)
    .eq("is_academy", true).is("contract_end_season", null).is("pending_team_id", null).not("team_id", "is", null));
  return riders.filter((r) => ai.has(r.team_id) && r.is_retired !== true && r.archetype_draw?.birth);
}

/** Hele planen. Kun læsning. */
export async function buildOpening({ supabase, squad, levelPolicy, now = new Date(), runId = randomUUID() }) {
  const { data: season, error } = await supabase.from("seasons").select("id, number").eq("status", "active").maybeSingle();
  if (error) throw new Error(`seasons: ${error.message}`);
  if (!season) throw new Error("Der er ingen aktiv sæson");
  const targetSeason = Number(season.number);
  const [state, pools, races] = await Promise.all([
    loadYouthSeasonState({ supabase, targetSeason, now }),
    readAll(() => supabase.from("league_divisions").select("id, pool_index, retired_at").eq("squad", squad)),
    readAll(() => supabase.from("races").select("id, status, league_division_id").eq("season_id", season.id).eq("squad", squad)),
  ]);
  // Den lukkede gruppe med det laveste nummer, der har en kalender i sæsonen.
  const group = pools.filter((p) => p.retired_at !== null && races.some((r) => r.league_division_id === p.id))
    .sort((a, b) => a.pool_index - b.pool_index)[0];
  if (!group) throw new Error(`Der er ingen lukket ${squad}-gruppe med løb i sæson ${targetSeason}. En helt ny gruppe kan kun laves ved et sæsonskifte`);

  const own = races.filter((r) => r.league_division_id === group.id);
  const starts = await readAllIn(own.map((r) => r.id), "race_id",
    () => supabase.from("race_stage_schedule").select("race_id, scheduled_at").eq("stage_number", 1), { key: "race_id" });
  // De påbegyndte regnes som færdige, for det bliver de, før gruppen åbnes.
  const unfinished = await loadUnfinished(supabase, state, squad, targetSeason), unfinishedIds = new Set(unfinished.map((r) => r.id));
  const expected = { ...state, riders: state.riders.map((r) => (unfinishedIds.has(r.id) ? { ...r, contract_end_season: targetSeason } : r)) };
  const seated = new Set(state.teams.filter((t) => t[SEAT[squad]] !== null).map((t) => t.id));
  const strengths = youthStrengths({ rows: state.standings, seasonNumberById: state.seasonNumberById, squad, latestSeason: targetSeason });
  const seats = selectYouthSeats({
    teams: youthTeamsForSeason(expected, squad).filter((t) => t.isAi && !seated.has(t.id)), strengths,
    seats: YOUTH_GROUP_SIZE, minStarters: MIN_RACE_ENTRIES, aiTarget: AI_FILL_TARGET[squad],
  });
  const needed = [...seats.ridersNeeded].map(([teamId, count]) => ({ teamId, count, squad })).sort((a, b) => (a.teamId < b.teamId ? -1 : 1));
  const teamIds = [...seats.aiSeated].sort();
  const started = unfinished.filter((r) => teamIds.includes(r.team_id)), raceCount = countRaces(own, starts, now);
  const violations = [];
  if (teamIds.length !== YOUTH_GROUP_SIZE) violations.push(`kun ${teamIds.length} af ${YOUTH_GROUP_SIZE} computerhold er ledige`);
  if (raceCount.left === 0) violations.push("gruppen har ingen løb tilbage i sæsonen");
  const code = createHash("sha256").update(JSON.stringify([targetSeason, squad, group.id, teamIds, needed.map((n) => [n.teamId, n.count]), started.map((r) => r.id).sort()])).digest("hex").slice(0, 12);
  const riders = { create: [] };
  if (!violations.length) {
    const fresh = await planNewRiders({ supabase, runId, needed, targetSeason, levelPolicy });
    const models = started.length ? await loadModels(supabase) : null;
    riders.create.push(...started.map((r) => planUnfinishedRider(r, { targetSeason, ...models })), ...fresh.create);
  }
  return { squad, targetSeason, groupId: group.id, groupNumber: group.pool_index + 1, teamIds, needed, newRiders: needed.reduce((n, r) => n + r.count, 0), unfinished: started.length, riders, races: raceCount, violations, code };
}

/** Skriv den godkendte plan: rytterne først, så gruppen i én transaktion. Tiden tages igen, når rytterne er skrevet: et løb kan være startet imens. */
export async function openGroup({ supabase, built, approve, models, derive, clock = () => new Date() }) {
  if (built.violations.length) throw new Error(`Gruppen kan ikke åbnes: ${built.violations.join("; ")}`);
  if (approve !== built.code) throw new Error("Tallene er ændret, siden ejeren så dem. Kør prøvekørslen igen, og få et nyt ja");
  if (built.riders.create.length) {
    await writeYouthSeasonRiders(supabase, built.riders, {
      targetSeason: built.targetSeason, acquiredAt: clock().toISOString(), ...(models ?? await loadModels(supabase)), ...(derive ? { derive } : {}),
    });
  }
  const { data, error } = await supabase.rpc("open_youth_group", {
    p_squad: built.squad, p_group_id: built.groupId, p_team_ids: built.teamIds, p_now: clock().toISOString(),
    p_group_size: YOUTH_GROUP_SIZE, p_min_starters: MIN_RACE_ENTRIES,
  });
  if (error) throw new Error(`open_youth_group: ${error.message}. Gruppen er urørt`);
  return data;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("SUPABASE_URL og SUPABASE_SERVICE_KEY mangler (kør gennem infisical)");
  const { createClient } = await import("@supabase/supabase-js");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  const levelPolicy = JSON.parse(readFileSync(join(INTERNALS, "youth-level-policy.json"), "utf8"));
  const built = await buildOpening({ supabase, squad: opts.squad, levelPolicy });
  console.log(`${built.squad}, sæson ${built.targetSeason}: åbn gruppe nummer ${built.groupNumber}`);
  console.log(`  ${built.teamIds.length} computerhold · ${built.newRiders} nye ryttere (ingen ledige tages fra markedet)`);
  if (built.unfinished) console.log(`  ${built.unfinished} ryttere fra en afbrudt kørsel gøres færdige`);
  console.log(`  ${built.races.left} løb tilbage · ${built.races.missed} forpassede løb tages ud og vises ikke`);
  for (const v of built.violations) console.log(`  STOP: ${v}`);
  if (!opts.apply) {
    if (built.violations.length) process.exitCode = 1;
    else console.log(`Kode til ejerens ja: ${built.code}`);
    return;
  }
  const result = await openGroup({ supabase, built, approve: opts.approve });
  console.log(`Åbnet: ${result.teams} hold · ${result.racesLeft} løb tilbage · ${result.missedRaces} taget ud`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
