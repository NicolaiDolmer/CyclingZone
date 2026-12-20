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
// Samtidighed (Opus-dom 7/12): én kørsel pr. hold (lease), opgaven fjernes fra
// køen FØR start, og loft/dublet/plads afgøres under holdets lås i SQL
// (database/2026-12-07-9160-scout-queue.sql).
//
// Start går ALTID gennem startMission/startTargetAssignment, så kapacitet pr.
// spejder (#3854), den låste guard, disponibel saldo (#6237) og betaling er
// præcis de samme som når spilleren klikker selv.
//
// Kontakten scout_queue_9160 (off|on). Slukket: ingen kø; "capacity" afvises som i dag.

import { readFlagStage, evaluateFlagStage } from "./featureStage.js";
import { startMission, startTargetAssignment, VALID_MISSION_TARGET_POOLS } from "./scoutAssignmentService.js";
import { isPro } from "./entitlement.js";
import { captureException } from "./sentry.js";
import { lazyCompleteDueTargetAssignments } from "./scoutTargetMaturation.js";
import { refuseOwnRiderScout } from "./boughtRiderKnowledge8024.js";
import { randomUUID } from "node:crypto";

export const SCOUT_QUEUE_FLAG_KEY = "scout_queue_9160";
export const QUEUE_MAX_FREE = 5;
export const QUEUE_MAX_PRO = 25;

export async function queueMaxFor(teamId, supabase, { isProFn = isPro } = {}) {
  return (await isProFn(supabase, teamId)) ? QUEUE_MAX_PRO : QUEUE_MAX_FREE;
}

// #8024: refuseOwn afviser en egen rytter (kun med bought_keeps_knowledge_8024 tændt).
const DEFAULT_STARTERS = { startTargetAssignment, startMission, completeDueTargets: lazyCompleteDueTargetAssignments, refuseOwn: refuseOwnRiderScout };

// Fejl der betyder "kan ikke starte NU, men måske senere": køen venter.
const WAIT_ERRORS = new Set(["insufficient_funds", "insufficient_available_balance"]);

export async function isScoutQueueEnabled(supabase) {
  return evaluateFlagStage(await readFlagStage(supabase, SCOUT_QUEUE_FLAG_KEY));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === "string" && UUID_RE.test(v);

// Opus-dom 7/12 (fund 5): kun kendte felter gemmes i mission_criteria.
const CRITERIA_TEXT_MAX = 64;
export function sanitizeMissionCriteria(criteria) {
  if (!criteria || typeof criteria !== "object" || Array.isArray(criteria)) return null;
  const { scope, value, targetPool = "free_agents" } = criteria;
  if (typeof scope !== "string" || scope.length === 0 || scope.length > CRITERIA_TEXT_MAX) return null;
  if (!VALID_MISSION_TARGET_POOLS.includes(targetPool)) return null;
  if (value != null && (typeof value !== "string" || value.length > CRITERIA_TEXT_MAX)) return null;
  return value != null ? { scope, value, targetPool } : { scope, targetPool };
}

export async function loadQueue(teamId, supabase) {
  const { data, error } = await supabase
    .from("scout_queue") // pagination-safe: højst QUEUE_MAX_PRO (25) rækker pr. hold, håndhævet i scout_queue_enqueue
    .select("id, kind, rider_id, mission_criteria, position, waiting_reason, created_at")
    .eq("team_id", teamId)
    .order("position", { ascending: true });
  if (error) throw new Error(`scoutQueue: could not load queue for ${teamId}: ${error.message}`);
  return data ?? [];
}

// Læg en opgave bagerst i køen. Loft, dublet og plads afgøres i én transaktion
// under holdets lås (RPC scout_queue_enqueue, Opus-dom fund 2).
// Returnerer { ok, item } eller { ok:false, error }.
export async function enqueueScoutJob({ teamId, kind, riderId = null, criteria = null, queueMax = QUEUE_MAX_FREE, refuseOwn = refuseOwnRiderScout }, supabase) {
  if (kind !== "target" && kind !== "mission") return { ok: false, error: "invalid_kind" };
  if (kind === "target" && !isUuid(riderId)) return { ok: false, error: "invalid_rider" };
  // #8024 regel 2: en egen rytter kommer aldrig i køen (slukket kontakt: intet opslag).
  if (kind === "target") {
    const refused = await refuseOwn(supabase, { teamId, riderId });
    if (refused) return refused;
  }
  let missionCriteria = null;
  if (kind === "mission") {
    missionCriteria = sanitizeMissionCriteria(criteria);
    if (!missionCriteria) return { ok: false, error: "invalid_criteria" };
  }
  const { data, error } = await supabase.rpc("scout_queue_enqueue", {
    p_team: teamId,
    p_kind: kind,
    p_rider: kind === "target" ? riderId : null,
    p_criteria: missionCriteria,
    p_max: queueMax,
  });
  if (error) {
    // Unik-indekset (samme rytter) er sidste værn, hvis to kald kom samtidig.
    if (error.code === "23505") return { ok: false, error: "already_queued" };
    throw new Error(`scoutQueue: enqueue failed for ${teamId}: ${error.message}`);
  }
  return data;
}

export async function removeQueued({ teamId, id }, supabase) {
  if (!isUuid(id)) return { ok: false, error: "not_found" };
  const { data, error } = await supabase
    .from("scout_queue")
    .delete()
    .eq("id", id)
    .eq("team_id", teamId)
    .select("id, team_id, kind, rider_id, mission_criteria, position, waiting_reason, created_at");
  if (error) throw new Error(`scoutQueue: remove failed for ${id}: ${error.message}`);
  const row = (data ?? [])[0];
  return row ? { ok: true, item: row } : { ok: false, error: "not_found" };
}

// Byt plads med naboen ("up" = tættere på forrest), i én transaktion.
export async function moveQueued({ teamId, id, dir }, supabase) {
  if (dir !== "up" && dir !== "down") return { ok: false, error: "invalid_direction" };
  if (!isUuid(id)) return { ok: false, error: "not_found" };
  const { data, error } = await supabase.rpc("scout_queue_move", { p_team: teamId, p_id: id, p_dir: dir });
  if (error) throw new Error(`scoutQueue: move failed for ${id}: ${error.message}`);
  return data;
}

async function requeue(item, supabase) {
  const { error } = await supabase.rpc("scout_queue_requeue", { p_item: item });
  if (error) throw new Error(`scoutQueue: requeue failed for ${item.id}: ${error.message}`);
}

async function resolveActiveSeasonId(supabase) {
  const { data, error } = await supabase.from("seasons").select("id").eq("status", "active").maybeSingle();
  if (error) throw new Error(`scoutQueue: could not load active season: ${error.message}`);
  return data?.id ?? null;
}

// En kørsel må højst holde holdets lease så længe; dør processen, frigives den af sig selv.
export const QUEUE_LEASE_SECONDS = 120;

// Lease'en bærer kørslens token, så en kørsel kun kan slippe sin egen (Opus-dom runde 2, fund 3).
async function tryLease(teamId, token, supabase) {
  const { data, error } = await supabase.rpc("scout_queue_try_lease", { p_team: teamId, p_seconds: QUEUE_LEASE_SECONDS, p_token: token });
  if (error) throw new Error(`scoutQueue: could not take lease for ${teamId}: ${error.message}`);
  return data === true;
}

async function releaseLease(teamId, token, supabase) {
  const { error } = await supabase.from("scout_queue_lease").delete().eq("team_id", teamId).eq("token", token);
  // Kan den ikke slettes, udløber den af sig selv; køen venter blot lidt.
  if (error) console.error(`[scoutQueue] could not release lease for ${teamId}: ${error.message}`);
}

// Start opgaver i køens rækkefølge, så længe en spejder er ledig. En opgave,
// holdet mangler penge til, bliver stående (markeret "funds"), og de næste
// prøves. Returnerer antal startede.
// Kaldes ved visning af /scouting og af scout-sweepet (hvert 5. minut).
//
// Opus-dom 7/12 (fund 1+3): kun én kørsel pr. hold ad gangen (lease), og hver
// opgave fjernes fra køen, FØR den startes. Kun den kalder, der fik rækken
// tilbage fra DELETE, starter den. Kun en returneret penge- eller
// kapacitetsfejl lægger den tilbage på sin plads. Der er intet at rydde op
// efter en start. Dør processen mellem DELETE og tilbagelægning, er opgaven
// væk, men der er ikke betalt for den.
export async function promoteScoutQueue({ teamId, supabase, now = new Date(), seasonId: givenSeasonId, starters = DEFAULT_STARTERS } = {}) {
  const queue = await loadQueue(teamId, supabase);
  if (queue.length === 0) return { started: 0 };
  const seasonId = givenSeasonId ?? await resolveActiveSeasonId(supabase);
  if (!seasonId) return { started: 0 };
  // Codex P1: en forfalden målundersøgelse fuldføres ellers først af nattesweepet
  // (efter 22:00) og holder spejderens plads optaget, så køen går i stå. Den
  // fuldføres derfor her, før køen prøver at starte noget. Fejler det, venter køen
  // blot til næste kørsel.
  if (starters.completeDueTargets) {
    try {
      await starters.completeDueTargets({ supabase, teamId, now });
    } catch (err) {
      console.error(`[scoutQueue] could not complete due targets for ${teamId}:`, err?.message ?? err);
      captureException(err);
    }
  }
  const token = randomUUID();
  if (!(await tryLease(teamId, token, supabase))) return { started: 0, busy: true };
  let started = 0;
  try {
    // Hver opgave prøves højst én gang pr. kørsel.
    for (const listed of queue) {
      const claim = await removeQueued({ teamId, id: listed.id }, supabase);
      if (!claim.ok) continue; // allerede fjernet af spilleren
      const item = claim.item;
      if (item.kind === "target" && starters.refuseOwn) {
        // #8024: er rytteren købt, mens opgaven stod i kø, startes den ikke og
        // fjernes uden betaling (den er allerede ude af køen). Kan det ikke
        // afgøres, lægges den tilbage uændret; intet er betalt.
        let refused;
        try {
          refused = await starters.refuseOwn(supabase, { teamId, riderId: item.rider_id });
        } catch (err) {
          console.error(`[scoutQueue] own-rider check failed for queue item ${item.id}:`, err?.message ?? err);
          captureException(err);
          await requeue(item, supabase);
          break;
        }
        if (refused) continue;
      }
      let result;
      try {
        result = item.kind === "target"
          ? await starters.startTargetAssignment({ teamId, riderId: item.rider_id, seasonId }, supabase, now)
          : await starters.startMission({ teamId, criteria: item.mission_criteria, seasonId }, supabase, now);
      } catch (err) {
        // Ukendt udfald (Opus-dom runde 2, fund 2): start-RPC'en kan have trukket
        // pengene, før fejlen kom. Opgaven lægges derfor IKKE tilbage (det kunne
        // give dobbelt betaling); fejlen går til Sentry, og kørslen stopper.
        console.error(`[scoutQueue] start threw for queue item ${item.id}:`, err?.message ?? err);
        captureException(err);
        break;
      }
      if (result.ok) {
        started += 1;
      } else if (result.error === "capacity") {
        await requeue(item, supabase);
        break; // ingen ledig spejder: resten venter
      } else if (WAIT_ERRORS.has(result.error)) {
        await requeue({ ...item, waiting_reason: "funds" }, supabase);
        // Bliver stående; den næste opgave prøves.
      }
      // Ellers kan opgaven aldrig starte (fx rytteren er allerede fuldt scoutet): den er allerede fjernet.
    }
  } finally {
    await releaseLease(teamId, token, supabase);
  }
  return { started };
}

// Sweep-stien: alle hold med noget i køen.
export async function promoteAllScoutQueues({ supabase, now = new Date(), starters = DEFAULT_STARTERS } = {}) {
  if (!(await isScoutQueueEnabled(supabase))) return { teams: 0, started: 0, failed: 0 };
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
  if (teamIds.length === 0) return { teams: 0, started: 0, failed: 0 };
  const seasonId = await resolveActiveSeasonId(supabase);
  let started = 0;
  let failed = 0;
  for (const teamId of teamIds) {
    // Én holds fejl (fx lease-RPC'en) må ikke stoppe de andre holds kø (Opus-dom runde 3, P2a).
    try {
      const r = await promoteScoutQueue({ teamId, supabase, now, seasonId, starters });
      started += r.started;
    } catch (err) {
      failed += 1;
      console.error(`[scoutQueue] promote failed for team ${teamId}:`, err?.message ?? err);
      captureException(err);
    }
  }
  return { teams: teamIds.length, started, failed };
}
