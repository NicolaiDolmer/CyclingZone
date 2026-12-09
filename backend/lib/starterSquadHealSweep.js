// #1563 — self-heal-sweep for nye-hold start-trupper.
//
// Et hold hvis signup-allokering fejlede sidder med starter_squad_allocated_at =
// NULL (markøren). Holdet kan ikke selv re-trigge en allokering: SetupWizard'en
// viser kun ved manglende manager_name (som ER sat), og login re-bootstrapper ikke.
// Denne sweep finder de markør-NULL hold og kører den robuste, markør-gatede
// allocateStarterSquadForTeam, så de får deres 8 ryttere uden manuel indgriben —
// analogt til trainingSweep / academyGraduationSweep / autoPrizeSweep.
//
// Eksisterende hold er backfilled til markør=sat (migration 2026-06-20-starter-
// squad-marker.sql), så sweep'en rører KUN hold oprettet EFTER migrationen. En
// ALDERS-guard (created_at < cutoff) sikrer at den ikke racer med et signup, der
// er midt i sin synkrone allokering lige nu.
//
// KUN ÆGTE MANAGER-HOLD (2026-07-28, CYCLINGZONE-42): AI-hold oprettes af
// aiTeamGenerator.createAiTeam, som ALDRIG sætter markøren — den er signup-flowets
// kvittering, ikke AI-fyldets. Uden is_ai-gaten blev hvert eneste nye AI-hold derfor
// kandidat 5 minutter efter oprettelsen (prod: 27/27 AI-hold på 14 dage fik markøren
// sat af DENNE sweep, mod 0/33 ægte hold), og allocateStarterSquadForTeam kørte
// MANAGER-stien på dem. AI-truppen har sin egen størrelse (AI_SQUAD, op til 24) og
// matcher ikke STARTER_SQUAD.TOTAL_SIZE, så heal'en landede i "ryd delvist forsøg"-
// grenen og forsøgte at SLETTE hele AI-holdets trup. 27/7 blev 23 sådanne sletninger
// kun stoppet af DB-guarden block_rider_delete_with_inflight_entries (#2074) — dvs.
// af det tilfælde at rytterne allerede var i et løb. Et AI-hold uden entries endnu
// ville være blevet tømt lydløst.

import { allocateStarterSquadForTeam } from "./starterSquadAllocator.js";
import { fetchAllRows } from "./supabasePagination.js";
import { withSmartSignupBootstrap } from "./smartSignupPlacement.js";
import { captureException } from "./sentry.js";
import { getOpsWebhook, sendOpsWebhook } from "./discordNotifier.js";
import { markOwnerAlert } from "./ownerAlertRouting.js";

// Lad et in-flight signup fuldføre sin synkrone allokering selv, før sweep'en rører
// holdet — undgår dobbelt-arbejde og en unødig race mod den normale sti.
export const HEAL_MIN_AGE_MS = 5 * 60 * 1000;

export async function runStarterSquadHealSweep({
  supabase,
  now = new Date(),
  minAgeMs = HEAL_MIN_AGE_MS,
  allocate = allocateStarterSquadForTeam,
  captureExceptionFn = captureException,
  getOpsWebhookFn = getOpsWebhook,
  sendWebhookFn = sendOpsWebhook,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");

  const cutoffIso = new Date(now.getTime() - minAgeMs).toISOString();

  // Watch claimed bootstraps even if the starter squad was marked done before
  // the worker stopped. Older schemas still support the original roster sweep.
  const loadCandidates = (includeBootstrap) => fetchAllRows(() => {
    const query = supabase.from("teams")
      .select("*").eq("is_ai", false)
      .order("created_at").order("id");
    return includeBootstrap
      ? query.or(`and(starter_squad_allocated_at.is.null,created_at.lt.${cutoffIso}),`
          + `and(smart_signup_bootstrap_pending.eq.true,smart_signup_bootstrap_claimed_at.lt.${cutoffIso})`)
      : query.is("starter_squad_allocated_at", null).lt("created_at", cutoffIso);
  });
  let candidates;
  try {
    candidates = await loadCandidates(true);
  } catch (error) {
    if (!["42703", "PGRST204"].includes(error?.code) || !/smart_signup_bootstrap_/.test(error.message)) throw error;
    candidates = await loadCandidates(false);
  }

  let healed = 0;
  let failed = 0;
  let busy = 0;
  const errors = [];

  for (const team of candidates) {
    try {
      const run = () => allocate(supabase, team.id);
      const { state, result } = team.smart_signup_bootstrap_pending
        ? await withSmartSignupBootstrap({
            supabase, teamId: team.id,
            run: () => team.starter_squad_allocated_at ? undefined : run(),
            complete: false,
          })
        : { result: await run() };
      if (state === "busy") {
        if (!(Date.parse(team.smart_signup_bootstrap_claimed_at) < Date.parse(cutoffIso))) continue;
        const { data: alertState, error } = await supabase.rpc("claim_smart_signup_bootstrap_alert", {
          p_team_id: team.id, p_token: team.smart_signup_bootstrap_token, p_cutoff: cutoffIso, p_now: now.toISOString(),
        });
        if (error) throw error;
        if (alertState === "inactive") continue;
        busy += 1;
        if (alertState !== "alert") continue;
        captureExceptionFn(new Error("Smart signup bootstrap is still claimed past the heal cutoff"), {
          tags: { component: "starterSquadHealSweep", reason: "signup_bootstrap_busy" },
          extra: { teamId: team.id },
        });
        const url = await getOpsWebhookFn();
        if (!url) {
          console.warn("[starterSquadHealSweep] No ops webhook for stuck smart signup bootstrap", team.id);
          continue;
        }
        await sendWebhookFn(url, markOwnerAlert({
          embeds: [{
            title: "Smart signup bootstrap is still claimed",
            description: `Team ID: ${team.id}. Verify the original worker has stopped before releasing the claim.`,
          }],
        }));
      } else if (result?.assigned > 0 || result?.recovered) {
        healed += 1;
      }
    } catch (err) {
      failed += 1;
      errors.push({ teamId: team.id, message: err?.message || String(err) });
      // Per-team isolation: én fejl må ikke stoppe resten af sweep'en.
      console.error(`[starterSquadHealSweep] hold ${team.id} fejlede:`, err?.message || err);
    }
  }

  return { candidates: candidates.length, healed, busy, failed, errors };
}
