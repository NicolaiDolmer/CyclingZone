#!/usr/bin/env node
// #8931 (ejer 30/11): fulde ungdomsfelter i S6 - engangsoprydning af ungdomspladserne.
//
// Hvad scriptet gør (regler: backend/lib/youthSeatPlan.js + docs/YOUTH_RULES.md):
//   1. Parkerede holds U23- og juniorpladser frigives.
//   2. AI-hold i juniorgrupperne får ledige juniorer via akademiets erhvervelses-RPC
//      (finalize_academy_acquisition, pris 0, samme kontrakt som en ungdomsauktion).
//   3. Pladserne fyldes plads for plads i samme gruppe med startbare AI-hold.
//   4. Parkerede holds auto-udfyldte rækker i ikke-startede ungdomsløb slettes.
//   5. Alt læses igen; en ny plan skal give 0 skrivninger.
// Ingen aktive managerhold flyttes. Ingen nye ryttere genereres.
//
// Brug (fra repo-roden):
//   infisical run --env=prod --silent -- node backend/scripts/repairYouthSeats8931.mjs
//       → prøvekørsel (read-only): kun antal på skærmen, fuld plan til balance-internals/8931/
//   ... --apply --owner-go
//       → restore-fil FØRST (balance-internals/8931/), derefter trin 1-5
//   ... --restore=<restore-fil>                (prøvekørsel af tilbagerulningen)
//   ... --restore=<restore-fil> --apply --owner-go
//
// Ejer-gated: apply og restore kræver ejerens ordrette go. Ingen tal eller id'er
// fra prod committes; alt med id'er ligger i den gitignorerede balance-internals/.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_KEY.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchAllRows, fetchAllRowsChunkedIn } from "../lib/supabasePagination.js";
import { copenhagenDateString } from "../lib/copenhagenTime.js";
import { seasonReferenceYear } from "../lib/riderSeasonAge.js";
import { SQUAD_MAX_AGE, squadCapRpcArgs } from "../lib/squads.js";
import { computeFrozenSalary, cappedContractTerm } from "../lib/contractSeed.js";
import { ACADEMY } from "../lib/academyFlag.js";
import { recordRiderOwnershipEvent, RIDER_OWNERSHIP_REASON } from "../lib/riderOwnershipAudit.ts";
import { groupLetter } from "../lib/youthPoolAssignment.js";
import {
  YOUTH_SEAT_SQUADS, countStartableBySquad, planYouthSeatRepair, selectFreeJuniorCandidates,
  selectStaleYouthEntries, youthSeatColumn, isReleasableSeatHolder, isStartableCount,
} from "../lib/youthSeatPlan.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..", "..");
export const OUT_DIR = join(REPO_ROOT, "balance-internals", "8931");
export const RESTORE_KIND = "repair-youth-seats-8931";
const TEAM_COLUMNS = "id, is_ai, is_bank, is_frozen, is_test_account, parked_at, retired_at, pending_removal_at, user_id, u23_league_division_id, junior_league_division_id";
const RIDER_RESTORE_COLUMNS = ["team_id", "squad", "is_academy", "salary", "contract_length", "contract_end_season", "acquired_at", "pending_team_id", "pending_academy_signing"];
const ACTIVE_AUCTION_STATUSES = ["active", "extended"];

export function parseArgs(argv) {
  const opts = { apply: false, ownerGo: false, restore: null };
  for (const arg of argv) {
    if (arg === "--apply") opts.apply = true;
    else if (arg === "--owner-go") opts.ownerGo = true;
    else if (arg.startsWith("--restore=")) opts.restore = arg.slice("--restore=".length);
    else throw new Error(`Ukendt argument: ${arg}`);
  }
  if (opts.apply && !opts.ownerGo) throw new Error("--apply kræver --owner-go (ejerens ordrette go)");
  if (opts.ownerGo && !opts.apply) throw new Error("--owner-go bruges kun sammen med --apply");
  if (opts.restore === "") throw new Error("--restore kræver en fil");
  return opts;
}

const isNotRetired = (r) => r.is_retired !== true;

async function loadActiveSeason(supabase) {
  const { data, error } = await supabase.from("seasons").select("id, number, status").eq("status", "active");
  if (error) throw new Error(`seasons: ${error.message}`);
  const rows = Array.isArray(data) ? data : (data ? [data] : []);
  if (rows.length !== 1) throw new Error(`Forventede præcis én aktiv sæson, fandt ${rows.length}`);
  return rows[0];
}

/** Al læsning til planen. Ingen skrivning. */
export async function loadRepairState({ supabase, now = new Date() }) {
  const today = copenhagenDateString(now);
  const season = await loadActiveSeason(supabase);
  const seasonNumber = Number(season.number);

  const pools = await fetchAllRows(() => supabase.from("league_divisions")
    .select("id, squad, tier, pool_index, retired_at").in("squad", YOUTH_SEAT_SQUADS).order("id"));
  const teams = await fetchAllRows(() => supabase.from("teams").select(TEAM_COLUMNS).order("id"));
  const teamIds = teams.map((t) => t.id);

  const ownedRiders = (await fetchAllRowsChunkedIn(teamIds, (chunk) => supabase.from("riders")
    .select("id, team_id, squad, is_academy, is_retired, birthdate, pending_team_id")
    .in("team_id", chunk).order("id"))).filter(isNotRetired);
  const injuredRows = await fetchAllRows(() => supabase.from("rider_condition")
    .select("rider_id, injured_until").gte("injured_until", today).order("rider_id"));
  const injuredUntilByRider = new Map(injuredRows.map((c) => [c.rider_id, c.injured_until]));

  const startable = countStartableBySquad(ownedRiders, { seasonNumber, todayStr: today, injuredUntilByRider });
  const rosterCounts = new Map();
  for (const r of ownedRiders) {
    if (!rosterCounts.has(r.team_id)) rosterCounts.set(r.team_id, { total: 0, junior: 0 });
    const rc = rosterCounts.get(r.team_id);
    rc.total += 1;
    if (r.squad === "junior") rc.junior += 1;
  }

  const optOuts = await fetchAllRows(() => supabase.from("team_youth_race_opt_outs").select("team_id, squad").order("team_id"));
  const trainOnly = new Set(optOuts.map((o) => `${o.team_id}|${o.squad}`));

  const races = await fetchAllRows(() => supabase.from("races")
    .select("id, squad, status, stages_completed, season_id")
    .eq("season_id", season.id).in("squad", YOUTH_SEAT_SQUADS).order("id"));
  const startedUnfinished = races.filter((r) => Number(r.stages_completed ?? 0) > 0 && r.status !== "completed").map((r) => r.id);
  const boundEntries = await fetchAllRowsChunkedIn(startedUnfinished, (chunk) => supabase.from("race_entries")
    .select("race_id, rider_id, team_id").in("race_id", chunk).order("race_id").order("rider_id"));
  const aiIds = new Set(teams.filter((t) => t.is_ai === true).map((t) => t.id));
  const raceBoundTeamIds = new Set(boundEntries.map((e) => e.team_id).filter((id) => aiIds.has(id)));

  // Ledige ryttere på juniorernes aldersloft: fødselsår = referenceår − loft.
  const birthYear = seasonReferenceYear(seasonNumber) - SQUAD_MAX_AGE.junior;
  const freeRiders = (await fetchAllRows(() => supabase.from("riders")
    .select("id, team_id, is_retired, pending_team_id, birthdate, market_value")
    .is("team_id", null).gte("birthdate", `${birthYear}-01-01`).lt("birthdate", `${birthYear + 1}-01-01`).order("id")))
    .filter(isNotRetired);
  const freeIds = freeRiders.map((r) => r.id);
  const inAuction = await fetchAllRowsChunkedIn(freeIds, (chunk) => supabase.from("auctions")
    .select("id, rider_id").in("rider_id", chunk).in("status", ACTIVE_AUCTION_STATUSES).order("id"));
  const offered = await fetchAllRowsChunkedIn(freeIds, (chunk) => supabase.from("academy_intake")
    .select("id, rider_id").in("rider_id", chunk).eq("status", "offered").order("id"));
  const blockedRiderIds = new Set([...inAuction, ...offered].map((r) => r.rider_id));

  return {
    now, today, season, seasonNumber, pools, teams, startable, rosterCounts, trainOnly, races,
    raceBoundTeamIds, freeRiders, blockedRiderIds, injuredUntilByRider,
  };
}

/** Ren: plan + rækker der skal slettes, ud fra den læste tilstand. */
export async function buildRepairPlan({ supabase, state }) {
  const free = selectFreeJuniorCandidates({
    riders: state.freeRiders, seasonNumber: state.seasonNumber, todayStr: state.today,
    injuredUntilByRider: state.injuredUntilByRider, blockedRiderIds: state.blockedRiderIds,
  });
  const plan = planYouthSeatRepair({
    pools: state.pools, teams: state.teams, startable: state.startable,
    isTrainOnly: (teamId, squad) => state.trainOnly.has(`${teamId}|${squad}`),
    raceBoundTeamIds: state.raceBoundTeamIds, rosterCounts: state.rosterCounts,
    freeJuniorCandidates: free.candidates,
  });
  // Også parkerede hold der allerede er frigivet kan have gamle auto-rækker.
  const releasedTeamIds = new Set([
    ...plan.releases.map((r) => r.teamId),
    ...state.teams.filter(isReleasableSeatHolder).map((t) => t.id),
  ]);
  const raceIds = new Set(state.races.map((r) => r.id));
  const entries = (await fetchAllRowsChunkedIn([...releasedTeamIds], (chunk) => supabase.from("race_entries")
    .select("*").in("team_id", chunk).order("race_id").order("rider_id"))).filter((e) => raceIds.has(e.race_id));
  const stale = selectStaleYouthEntries({ entries, races: state.races, releasedTeamIds });
  return { plan, free, stale, writes: plan.writeCount + stale.toDelete.length };
}

/** Kun antal: sikkert at vise på skærmen. Ingen id'er, ingen holdnavne. */
export function summarize({ plan, free, stale, writes }) {
  const bySquad = {};
  for (const squad of YOUTH_SEAT_SQUADS) {
    const groups = plan.groups.filter((g) => g.squad === squad);
    bySquad[squad] = {
      groups: groups.map((g) => ({
        group: groupLetter(g.poolIndex), sizeBefore: g.sizeBefore, sizeAfter: g.sizeAfter,
        startersBefore: g.startersBefore, startersAfter: g.startersAfter, released: g.released, filled: g.filled,
      })),
      releases: plan.releases.filter((r) => r.squad === squad).length,
      fills: plan.fills.filter((r) => r.squad === squad).length,
      seatsOpenAfter: plan.shortfalls.seatsOpen[squad],
    };
  }
  return {
    writes,
    bySquad,
    juniors: {
      freePool: free.poolSize, keptOnMarket: free.keptOnMarket, injured: free.injured,
      candidates: free.candidates.length, assigned: plan.riderAssignments.length,
      aiTeamsInJuniorGroups: plan.juniorAi.length,
      aiBelowMinAfter: plan.shortfalls.juniorAiBelowMin.length,
      aiBelowTargetAfter: plan.shortfalls.juniorAiBelowTarget.length,
    },
    entries: { autoToDelete: stale.toDelete.length, manualKept: stale.manualKept.length },
    otherInvalidHolders: plan.otherInvalidHolders.length,
  };
}

function writeJson(file, payload) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(payload, null, 2));
  return file;
}

async function updateSeat(supabase, { teamId, squad, from, to }) {
  const col = youthSeatColumn(squad);
  let q = supabase.from("teams").update({ [col]: to }).eq("id", teamId);
  q = from == null ? q.is(col, null) : q.eq(col, from);
  const { data, error } = await q.select("id");
  if (error) throw new Error(`teams.${col} (${squad}): ${error.message}`);
  if (!Array.isArray(data) || data.length !== 1) {
    throw new Error(`Konflikt: holdets ${squad}-plads ændrede sig siden planen (stop, kør prøvekørslen igen)`);
  }
}

export async function assignJunior(supabase, { rider, teamId, seasonNumber, acquiredAt, source = "repairYouthSeats8931", keyPrefix = "repair_8931" }) {
  const term = cappedContractTerm(seasonNumber, ACADEMY.CONTRACT_LENGTH);
  const { data, error } = await supabase.rpc("finalize_academy_acquisition", {
    p_team_id: teamId,
    p_rider_id: rider.id,
    p_price: 0,
    p_salary: computeFrozenSalary({ current_production_value: rider.current_production_value }),
    p_contract_length: term.contract_length,
    p_contract_end_season: term.contract_end_season,
    p_acquired_at: acquiredAt,
    p_finance_payload: { source_path: source },
    ...squadCapRpcArgs("junior"),
  });
  if (error) throw new Error(`finalize_academy_acquisition: ${error.message}`);
  if (data?.ok !== true) throw new Error(`finalize_academy_acquisition afviste: ${data?.code ?? "ukendt"}`);
  return logJuniorAssignment(supabase, { rider, teamId, acquiredAt, keyPrefix });
}

/** Tildelingen i ejerskabsloggen. Kan gentages: nøglen gør en dublet til ingenting. */
export function logJuniorAssignment(supabase, { rider, teamId, acquiredAt, keyPrefix }) {
  return recordRiderOwnershipEvent(supabase, {
    riderId: rider.id, riderFirstname: rider.firstname ?? null, riderLastname: rider.lastname ?? null,
    fromTeamId: null, toTeamId: teamId, reason: RIDER_OWNERSHIP_REASON.FREE_AGENT_SIGNING,
    relatedEntityType: "manual", actorType: "migration", occurredAt: acquiredAt,
    idempotencyKey: `${keyPrefix}:${rider.id}`,
  });
}

async function deleteEntry(supabase, e) {
  const { data, error } = await supabase.from("race_entries").delete()
    .eq("race_id", e.race_id).eq("rider_id", e.rider_id).eq("team_id", e.team_id).eq("is_auto_filled", true)
    .select("race_id");
  if (error) throw new Error(`race_entries delete: ${error.message}`);
  if (!Array.isArray(data) || data.length !== 1) throw new Error("Konflikt: en tilmelding ændrede sig siden planen (stop, kør prøvekørslen igen)");
}

/**
 * #8931 (uafhængigt review af #8935): den beskyttede top af puljen regnes af de
 * ryttere, der er ledige NU. Efter en apply er puljen mindre, så en ny apply
 * ville kunne udlevere ryttere, der var beskyttet første gang. Rytter-tildeling
 * køres derfor kun én gang: findes der allerede tildelinger fra reparationen,
 * afvises en ny tildeling.
 */
export function assertNoPriorRiderRepair({ priorAssignments, plannedAssignments }) {
  if (Number(priorAssignments) > 0 && plannedAssignments > 0) {
    throw new Error("Rytter-tildelingen fra #8931 er allerede kørt én gang; en ny tildeling afvises (top-beskyttelsen gælder kun første kørsel).");
  }
}

/** Ejer 30/11: ingen apply, hvis et AI-hold i en juniorgruppe ender under gulvet. */
export function assertFloorReached(plan) {
  const below = plan?.shortfalls?.juniorAiBelowMin?.length ?? 0;
  if (below > 0) throw new Error(`${below} AI-hold i juniorgrupperne ville ende under gulvet; apply afvises.`);
}

/**
 * Apply. Skriver restore-filen FØR første skrivning (writeRestore), og læser
 * alt igen bagefter. Genkørsel efter en fuld apply giver 0 skrivninger.
 */
export async function applyRepair({ supabase, now = new Date(), writeRestore }) {
  const state = await loadRepairState({ supabase, now });
  const built = await buildRepairPlan({ supabase, state });
  const { plan, stale } = built;
  if (built.writes === 0) return { writes: 0, restoreFile: null, summary: summarize(built), verify: null };
  const { count: priorAssignments, error: priorError } = await supabase.from("rider_ownership_events")
    .select("id", { count: "exact", head: true }).like("idempotency_key", "repair_8931:%");
  if (priorError) throw new Error(`rider_ownership_events: ${priorError.message}`);
  assertNoPriorRiderRepair({ priorAssignments, plannedAssignments: plan.riderAssignments.length });
  assertFloorReached(plan);

  const teamById = new Map(state.teams.map((t) => [t.id, t]));
  const riderIds = plan.riderAssignments.map((a) => a.riderId);
  const ridersBefore = await fetchAllRowsChunkedIn(riderIds, (chunk) => supabase.from("riders").select("*").in("id", chunk).order("id"));
  const riderById = new Map(ridersBefore.map((r) => [r.id, r]));
  if (ridersBefore.length !== riderIds.length) throw new Error("Konflikt: en ledig rytter forsvandt siden planen");

  const teamSeats = [
    ...plan.releases.map((r) => ({ teamId: r.teamId, squad: r.squad, before: r.poolId, after: null })),
    ...plan.fills.map((f) => ({ teamId: f.teamId, squad: f.squad, before: teamById.get(f.teamId)?.[youthSeatColumn(f.squad)] ?? null, after: f.poolId })),
  ];
  const record = {
    kind: RESTORE_KIND,
    createdAt: now.toISOString(),
    seasonId: state.season.id,
    seasonNumber: state.seasonNumber,
    teamSeats,
    riders: ridersBefore,
    assignments: plan.riderAssignments,
    entries: stale.toDelete,
  };
  const restoreFile = await writeRestore(record);

  const acquiredAt = now.toISOString();
  for (const s of teamSeats.filter((x) => x.after === null)) await updateSeat(supabase, { teamId: s.teamId, squad: s.squad, from: s.before, to: null });
  for (const a of plan.riderAssignments) {
    await assignJunior(supabase, { rider: riderById.get(a.riderId), teamId: a.teamId, seasonNumber: state.seasonNumber, acquiredAt });
  }
  for (const s of teamSeats.filter((x) => x.after !== null)) await updateSeat(supabase, { teamId: s.teamId, squad: s.squad, from: s.before, to: s.after });
  for (const e of stale.toDelete) await deleteEntry(supabase, e);

  const verify = await verifyAfterApply({ supabase, now });
  return { writes: built.writes, restoreFile, summary: summarize(built), verify };
}

/** Læs igen og planlæg igen: en ren tilstand giver 0 skrivninger. */
export async function verifyAfterApply({ supabase, now = new Date() }) {
  const state = await loadRepairState({ supabase, now });
  const built = await buildRepairPlan({ supabase, state });
  const parkedWithSeat = state.teams.filter((t) => isReleasableSeatHolder(t)
    && YOUTH_SEAT_SQUADS.some((s) => t[youthSeatColumn(s)] != null)).length;
  return {
    replanWrites: built.writes,
    parkedWithSeat,
    groupSizes: built.plan.groups.map((g) => ({ squad: g.squad, group: groupLetter(g.poolIndex), size: g.sizeBefore })),
    juniorAiBelowMin: built.plan.juniorAi.filter((r) => !isStartableCount(r.before)).length,
  };
}

// #8931 (Codex P2 på #8935): kun løb rytteren har kørt for det hold, reparationen
// gav ham, i reparationens sæson. Ældre løb for en tidligere klub eller sæson
// tæller ikke, ellers springer tilbagerulningen ham fejlagtigt over.
export async function startedRaceRiderIds(supabase, { assignedTeam, seasonId }) {
  const riderIds = [...assignedTeam.keys()];
  const entries = await fetchAllRowsChunkedIn(riderIds, (chunk) => supabase.from("race_entries")
    .select("race_id, rider_id, team_id").in("rider_id", chunk).order("race_id").order("rider_id"));
  const sinceRepair = entries.filter((e) => e.team_id === assignedTeam.get(e.rider_id));
  const raceIds = [...new Set(sinceRepair.map((e) => e.race_id))];
  const races = await fetchAllRowsChunkedIn(raceIds, (chunk) => supabase.from("races")
    .select("id, season_id, status, stages_completed").in("id", chunk).order("id"));
  const started = new Set(races
    .filter((r) => (seasonId == null || r.season_id === seasonId)
      && (r.status !== "scheduled" || Number(r.stages_completed ?? 0) > 0))
    .map((r) => r.id));
  return new Set(sinceRepair.filter((e) => started.has(e.race_id)).map((e) => e.rider_id));
}

/**
 * Rul en apply tilbage fra restore-filen. Kun det der stadig står som apply
 * efterlod det: en plads der siden er ændret, eller en rytter der har skiftet
 * hold eller kørt løb, røres ikke (tælles som sprunget over).
 */
export async function restoreRepair({ supabase, record, apply = false }) {
  if (record?.kind !== RESTORE_KIND) throw new Error("Ikke en #8931-restore-fil");
  const result = { seats: 0, seatsSkipped: 0, riders: 0, ridersSkipped: 0, entries: 0, entriesSkipped: 0 };

  const teamIds = [...new Set(record.teamSeats.map((s) => s.teamId))];
  const teams = await fetchAllRowsChunkedIn(teamIds, (chunk) => supabase.from("teams").select(TEAM_COLUMNS).in("id", chunk).order("id"));
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const seatsToRestore = record.teamSeats.filter((s) => (teamById.get(s.teamId)?.[youthSeatColumn(s.squad)] ?? null) === s.after);
  result.seats = seatsToRestore.length;
  result.seatsSkipped = record.teamSeats.length - seatsToRestore.length;

  const assignedTeam = new Map(record.assignments.map((a) => [a.riderId, a.teamId]));
  const riderIds = record.riders.map((r) => r.id);
  const current = await fetchAllRowsChunkedIn(riderIds, (chunk) => supabase.from("riders").select("id, team_id").in("id", chunk).order("id"));
  const currentTeam = new Map(current.map((r) => [r.id, r.team_id]));
  const raced = await startedRaceRiderIds(supabase, { assignedTeam, seasonId: record.seasonId });
  const ridersToRestore = record.riders.filter((r) => currentTeam.get(r.id) === assignedTeam.get(r.id) && !raced.has(r.id));
  result.riders = ridersToRestore.length;
  result.ridersSkipped = record.riders.length - ridersToRestore.length;

  const raceIds = [...new Set(record.entries.map((e) => e.race_id))];
  const races = await fetchAllRowsChunkedIn(raceIds, (chunk) => supabase.from("races").select("id, status, stages_completed").in("id", chunk).order("id"));
  const notStarted = new Set(races.filter((r) => r.status === "scheduled" && Number(r.stages_completed ?? 0) === 0).map((r) => r.id));
  const entriesToRestore = record.entries.filter((e) => notStarted.has(e.race_id));
  result.entries = entriesToRestore.length;
  result.entriesSkipped = record.entries.length - entriesToRestore.length;

  if (!apply) return result;

  for (const s of [...seatsToRestore].reverse()) {
    await updateSeat(supabase, { teamId: s.teamId, squad: s.squad, from: s.after, to: s.before });
  }
  for (const r of ridersToRestore) {
    const patch = Object.fromEntries(RIDER_RESTORE_COLUMNS.filter((c) => c in r).map((c) => [c, r[c]]));
    const { data, error } = await supabase.from("riders").update(patch)
      .eq("id", r.id).eq("team_id", assignedTeam.get(r.id)).select("id");
    if (error) throw new Error(`riders restore: ${error.message}`);
    if (!Array.isArray(data) || data.length !== 1) throw new Error("Konflikt: en rytter skiftede hold under tilbagerulningen");
  }
  if (entriesToRestore.length) {
    const { error } = await supabase.from("race_entries")
      .upsert(entriesToRestore, { onConflict: "race_id,rider_id", ignoreDuplicates: true });
    if (error) throw new Error(`race_entries restore: ${error.message}`);
  }
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    throw new Error("SUPABASE_URL og SUPABASE_SERVICE_KEY skal være sat");
  }
  const { createClient } = await import("@supabase/supabase-js");
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");

  if (opts.restore) {
    const record = JSON.parse(readFileSync(resolve(opts.restore), "utf8"));
    const res = await restoreRepair({ supabase, record, apply: opts.apply });
    console.log(JSON.stringify({ mode: opts.apply ? "restore-apply" : "restore-dry-run", ...res }, null, 2));
    return;
  }

  if (!opts.apply) {
    const state = await loadRepairState({ supabase });
    const built = await buildRepairPlan({ supabase, state });
    const file = writeJson(join(OUT_DIR, `dry-run-${stamp}.json`), {
      createdAt: new Date().toISOString(), seasonNumber: state.seasonNumber,
      plan: built.plan, free: built.free, stale: built.stale,
    });
    console.log(JSON.stringify({ mode: "dry-run", ...summarize(built) }, null, 2));
    console.log(`Fuld plan (privat): ${file}`);
    return;
  }

  const res = await applyRepair({
    supabase,
    writeRestore: async (record) => writeJson(join(OUT_DIR, `restore-${stamp}.json`), record),
  });
  console.log(JSON.stringify({ mode: "apply", writes: res.writes, summary: res.summary, verify: res.verify }, null, 2));
  if (res.restoreFile) console.log(`Restore: --restore=${res.restoreFile} --apply --owner-go`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`[repairYouthSeats8931] ${err?.message || err}`);
    process.exitCode = 1;
  });
}
