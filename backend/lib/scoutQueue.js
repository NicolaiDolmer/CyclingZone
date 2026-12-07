// #9160 · Kø til talentspejdere (ejer 4/12: "Så tager den næste ledige spejder
// den opgave man har lavet"; 6/12: "Kø systemet til talentspejderen skal laves
// færdigt").
//
// Regler (ejer-svar 7/12 via dirigenten):
//   - Rejsepengene trækkes, når opgaven STARTER. At lægge i kø og fjerne er gratis.
//   - Køen rummer 5 opgaver, 25 med Pro (entitlement.isPro). Mister holdet Pro,
//     bliver opgaverne stående; der kan bare ikke lægges nye i, før der er plads.
//   - Mangler holdet penge til en opgave, bliver den stående ("funds", vises som
//     "Waiting for money"), og den næste opgave, holdet HAR penge til, starter i
//     stedet. Køen blokerer ikke.
//
// Start går ALTID gennem startMission/startTargetAssignment, så kapacitet pr.
// spejder (#3854), den låste guard, disponibel saldo (#6237) og betaling er
// præcis de samme som når spilleren klikker selv.
//
// Kontakten scout_queue_9160 (off|on). Slukket: ingen kø; "capacity" afvises som i dag.

import { readFlagStage, evaluateFlagStage } from "./featureStage.js";
import { startMission, startTargetAssignment, VALID_MISSION_TARGET_POOLS } from "./scoutAssignmentService.js";
import { isPro } from "./entitlement.js";

export const SCOUT_QUEUE_FLAG_KEY = "scout_queue_9160";
export const QUEUE_MAX_FREE = 5;
export const QUEUE_MAX_PRO = 25;

export async function queueMaxFor(teamId, supabase, { isProFn = isPro } = {}) {
  return (await isProFn(supabase, teamId)) ? QUEUE_MAX_PRO : QUEUE_MAX_FREE;
}

const DEFAULT_STARTERS = { startTargetAssignment, startMission };

// Fejl der betyder "kan ikke starte NU, men måske senere": køen venter.
const WAIT_ERRORS = new Set(["insufficient_funds", "insufficient_available_balance"]);

export async function isScoutQueueEnabled(supabase) {
  return evaluateFlagStage(await readFlagStage(supabase, SCOUT_QUEUE_FLAG_KEY));
}

export async function loadQueue(teamId, supabase) {
  const { data, error } = await supabase
    .from("scout_queue") // pagination-safe: højst QUEUE_MAX_PRO (25) rækker pr. hold, håndhævet i enqueueScoutJob
    .select("id, kind, rider_id, mission_criteria, position, waiting_reason, created_at")
    .eq("team_id", teamId)
    .order("position", { ascending: true });
  if (error) throw new Error(`scoutQueue: could not load queue for ${teamId}: ${error.message}`);
  return data ?? [];
}

// Læg en opgave bagerst i køen. Returnerer { ok, item } eller { ok:false, error }.
export async function enqueueScoutJob({ teamId, kind, riderId = null, criteria = null, queueMax = QUEUE_MAX_FREE }, supabase) {
  if (kind !== "target" && kind !== "mission") return { ok: false, error: "invalid_kind" };
  if (kind === "target" && !riderId) return { ok: false, error: "invalid_kind" };
  let missionCriteria = null;
  if (kind === "mission") {
    const targetPool = criteria?.targetPool ?? "free_agents";
    if (!criteria?.scope || !VALID_MISSION_TARGET_POOLS.includes(targetPool)) return { ok: false, error: "invalid_target_pool" };
    missionCriteria = { ...criteria, targetPool };
  }
  const queue = await loadQueue(teamId, supabase);
  if (queue.length >= queueMax) return { ok: false, error: "queue_full", queueMax };
  if (kind === "target" && queue.some((q) => q.kind === "target" && q.rider_id === riderId)) {
    return { ok: false, error: "already_queued" };
  }
  const position = queue.reduce((max, q) => Math.max(max, q.position ?? 0), 0) + 1;
  const { data, error } = await supabase
    .from("scout_queue")
    .insert({ team_id: teamId, kind, rider_id: kind === "target" ? riderId : null, mission_criteria: missionCriteria, position })
    .select("id, kind, rider_id, mission_criteria, position, waiting_reason, created_at")
    .single();
  if (error) throw new Error(`scoutQueue: enqueue failed for ${teamId}: ${error.message}`);
  return { ok: true, item: data };
}

export async function removeQueued({ teamId, id }, supabase) {
  const { data, error } = await supabase
    .from("scout_queue")
    .delete()
    .eq("id", id)
    .eq("team_id", teamId)
    .select("id");
  if (error) throw new Error(`scoutQueue: remove failed for ${id}: ${error.message}`);
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "not_found" };
}

// Byt plads med naboen ("up" = tættere på forrest).
export async function moveQueued({ teamId, id, dir }, supabase) {
  if (dir !== "up" && dir !== "down") return { ok: false, error: "invalid_direction" };
  const queue = await loadQueue(teamId, supabase);
  const idx = queue.findIndex((q) => q.id === id);
  if (idx === -1) return { ok: false, error: "not_found" };
  const otherIdx = dir === "up" ? idx - 1 : idx + 1;
  if (otherIdx < 0 || otherIdx >= queue.length) return { ok: true, unchanged: true };
  const a = queue[idx];
  const b = queue[otherIdx];
  for (const [row, position] of [[a, b.position], [b, a.position]]) {
    const { error } = await supabase.from("scout_queue").update({ position, waiting_reason: null }).eq("id", row.id).eq("team_id", teamId);
    if (error) throw new Error(`scoutQueue: move failed for ${row.id}: ${error.message}`);
  }
  return { ok: true };
}

async function resolveActiveSeasonId(supabase) {
  const { data, error } = await supabase.from("seasons").select("id").eq("status", "active").maybeSingle();
  if (error) throw new Error(`scoutQueue: could not load active season: ${error.message}`);
  return data?.id ?? null;
}

// Start opgaver i køens rækkefølge, så længe en spejder er ledig. En opgave,
// holdet mangler penge til, bliver stående (markeret "funds"), og de næste
// prøves. Returnerer antal startede.
// Kaldes ved visning af /scouting og af scout-sweepet (hvert 5. minut).
export async function promoteScoutQueue({ teamId, supabase, now = new Date(), seasonId: givenSeasonId, starters = DEFAULT_STARTERS } = {}) {
  const queue = await loadQueue(teamId, supabase);
  if (queue.length === 0) return { started: 0 };
  const seasonId = givenSeasonId ?? await resolveActiveSeasonId(supabase);
  if (!seasonId) return { started: 0 };
  let started = 0;
  // Hver opgave prøves højst én gang pr. kørsel.
  for (const item of queue) {
    const result = item.kind === "target"
      ? await starters.startTargetAssignment({ teamId, riderId: item.rider_id, seasonId }, supabase, now)
      : await starters.startMission({ teamId, criteria: item.mission_criteria, seasonId }, supabase, now);
    if (result.ok) {
      await removeQueued({ teamId, id: item.id }, supabase);
      started += 1;
    } else if (result.error === "capacity") {
      break; // ingen ledig spejder: resten venter
    } else if (WAIT_ERRORS.has(result.error)) {
      if (item.waiting_reason !== "funds") {
        const { error } = await supabase.from("scout_queue").update({ waiting_reason: "funds" }).eq("id", item.id).eq("team_id", teamId);
        if (error) throw new Error(`scoutQueue: could not mark ${item.id} waiting: ${error.message}`);
      }
      // Bliver stående; den næste opgave prøves.
    } else {
      // Opgaven kan aldrig starte (fx rytteren er allerede fuldt scoutet): fjern den.
      await removeQueued({ teamId, id: item.id }, supabase);
    }
  }
  return { started };
}

// Sweep-stien: alle hold med noget i køen.
export async function promoteAllScoutQueues({ supabase, now = new Date(), starters = DEFAULT_STARTERS } = {}) {
  if (!(await isScoutQueueEnabled(supabase))) return { teams: 0, started: 0 };
  // Siderne hentes i bidder af 1000 (PostgREST' loft), så ingen hold glemmes.
  const teamIdSet = new Set();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("scout_queue")
      .select("id, team_id")
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`scoutQueue: could not list queued teams: ${error.message}`);
    for (const r of data ?? []) teamIdSet.add(r.team_id);
    if ((data ?? []).length < 1000) break;
  }
  const teamIds = [...teamIdSet];
  if (teamIds.length === 0) return { teams: 0, started: 0 };
  const seasonId = await resolveActiveSeasonId(supabase);
  let started = 0;
  for (const teamId of teamIds) {
    const r = await promoteScoutQueue({ teamId, supabase, now, seasonId, starters });
    started += r.started;
  }
  return { teams: teamIds.length, started };
}
