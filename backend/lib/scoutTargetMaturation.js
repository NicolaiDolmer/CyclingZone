// #2644 (ejer-beslutning 18/7): enkelt-rytter-undersøgelsen skal svare på ~30
// minutter — ikke først ved 22-sweepet. Delt modul for target-modning, så både
// nattesweepet (scoutSweep.js, backstop for hold der aldrig åbner siden) og
// lazy-finaliseringen ved visning (scoutAssignmentService.getScoutState) bruger
// præcis samme insert-logik. Eget modul frem for scoutSweep.js: sweepen
// importerer allerede fra scoutAssignmentService, så den modsatte retning ville
// være et cirkulært import.
import { SCOUT_JOB_CONFIG } from "./scoutEngine.js";
import { SCOUTING_CONFIG } from "./scouting.js";
import { notifyScoutReportReady } from "./notificationService.js"; // #2945
import { captureException } from "./sentry.js";
import { recordScoutLooks } from "./potentialEstimateWriter.js"; // #7685
import { scoutLookContext } from "./scoutLookContext.js"; // #3854

// #8878 (kontrol 4, 18/12): nøglen skrives kun, når det unikke indeks findes og er gyldigt
// (scout_look_key_ready() fra 2026-12-18-8878-one-look-per-assignment.sql). Før det skrives
// kig uden nøgle, så der ingen nøgler er at lave dubletter med, mens indekset bygges.
// Et ja huskes pr. klient: et gyldigt indeks forsvinder ikke. Et nej spørges om igen.
const lookKeyReady = new WeakSet();
async function canKeyLooks(supabase) {
  if (lookKeyReady.has(supabase)) return true;
  // Fejl = funktionen findes ikke endnu (migrationen er ikke kørt): skriv uden nøgle.
  const { data, error } = await supabase.rpc("scout_look_key_ready", {});
  if (error || data !== true) return false;
  lookKeyReady.add(supabase);
  return true;
}

// scout_actions op til assignmentens target_level (bevarer den eksisterende
// level=COUNT-derivation fra scouting.js). Genberegner behovet fra DB hver gang
// — et re-kald efter delvis indsættelse indsætter kun det manglende.
//
// #8878: et nyt kig på en fuldt scoutet rytter hæver intet niveau, men det er stadig
// ét kig, holdet har betalt for, og det er kiggets tidspunkt, der nulstiller faldet.
// Det skrives derfor også på øverste niveau, medmindre holdet allerede har fået et kig,
// siden opgaven startede (så et re-kald ikke skriver det to gange).
async function insertTargetActions({ supabase, assignment, now }) {
  const { data: existing, error } = await supabase
    .from("scout_actions")
    .select("rider_id, created_at")
    .eq("team_id", assignment.team_id)
    .eq("rider_id", assignment.rider_id);
  if (error) throw new Error(`scout_actions load: ${error.message}`);
  const { maxLevel } = SCOUTING_CONFIG;
  const currentLevel = Math.min((existing ?? []).length, maxLevel);
  const missingLevels = Math.max(0, (assignment.target_level ?? 0) - currentLevel);
  const isRepeatLook = missingLevels === 0 && assignment.target_level === maxLevel;
  const startedAt = Date.parse(assignment.created_at);
  const lookedSinceStart = (existing ?? []).some((look) => Date.parse(look.created_at) >= startedAt);
  const needed = isRepeatLook && Number.isFinite(startedAt) && !lookedSinceStart ? 1 : missingLevels;
  // #3854 A2: kigget husker spejderen (kun med kontakten tændt).
  const look = needed > 0 ? await scoutLookContext(supabase, assignment) : null;

  const keyed = needed > 0 && await canKeyLooks(supabase);
  for (let i = 0; i < needed; i++) {
    const row = {
      team_id: assignment.team_id, rider_id: assignment.rider_id, season_id: assignment.season_id ?? null,
      ...(look?.staffId ? { staff_id: look.staffId } : {}),
    };
    // #8878 (genkontrol 18/12): opgavens id og løbenummer gør skrivningen unik
    // (scout_actions_one_look_per_assignment_uq). Har en anden skrivning af samme opgave
    // allerede gemt kigget, fejler denne med 23505 og stopper stille.
    // schema-columns-ok: assignment_id/look_no tilføjes af
    // database/2026-12-18-8878-one-look-per-assignment.sql og skrives kun, når indekset står.
    const { error: insErr } = await supabase
      .from("scout_actions")
      .insert(keyed ? { ...row, assignment_id: assignment.id, look_no: i } : row);
    if (insErr?.code === "23505") return;
    if (insErr) throw new Error(`scout_actions insert: ${insErr.message}`);
  }
  // #7685: nyt kig = ny viden. Flag-gated, og kaster aldrig.
  if (needed > 0) {
    await recordScoutLooks({ supabase, teamId: assignment.team_id, riderIds: [assignment.rider_id], now, scoutTier: look?.scoutTier });
  }
}

// Sweep-stien (uændret adfærd ift. før #2644-flytningen hertil): actions først,
// derefter status→completed. Dobbeltkørsel afskærmes af sweepens team-dags-mutex
// (scout_sweep_runs), ikke her.
//
// #2945: notify() kaldes EFTER status→completed er bekræftet — notifyScoutReportReady
// isolerer selv sine fejl (fanger, logger, Sentry, kaster aldrig), så en
// notifikationsfejl aldrig kan vælte selve fuldførelsen. `notify` injicérbar for test.
export async function completeTargetAssignment({ supabase, assignment, notify = notifyScoutReportReady, now = new Date() }) {
  await insertTargetActions({ supabase, assignment, now });

  const { error: updErr } = await supabase
    .from("scout_assignments")
    .update({
      status: "completed",
      completed_at: now.toISOString(),
      result: { level: assignment.target_level },
    })
    .eq("id", assignment.id);
  if (updErr) throw new Error(`scout_assignments update: ${updErr.message}`);

  await notify({ supabase, assignment: { ...assignment, status: "completed" } });
}

// #8878 (genkontrol 18/12): skriv kigget for en opgave, der står som færdig uden kig
// (modningen fejlede, og tilbagesætningen fejlede også). Kaldes af startTargetAssignment,
// før et nyt kig kan starte, så spilleren aldrig betaler igen for et kig, der er betalt.
// Samme genberegning som modningen: skriver kun det, der mangler.
export async function recordTargetLook({ supabase, assignment, now = new Date() }) {
  await insertTargetActions({ supabase, assignment, now });
}

// Giv en claimet opgave tilbage, når kigget ikke blev skrevet. Kun hvis den stadig står
// som denne claim satte den; en fejl her logges ikke væk, men den oprindelige fejl vinder.
async function releaseTargetClaim({ supabase, assignment }) {
  try {
    const { error } = await supabase
      .from("scout_assignments")
      .update({ status: "active", completed_at: null, result: null })
      .eq("id", assignment.id)
      .eq("status", "completed");
    if (error) throw new Error(`scout_assignments release: ${error.message}`);
  } catch (releaseErr) {
    // Den oprindelige fejl kastes af kalderen; denne meldes til Sentry.
    captureException(releaseErr, { tags: { area: "scoutTargetMaturation", step: "releaseClaim" }, assignmentId: assignment.id });
  }
}

// Lazy-stien (kaldes ved hver visning af Scouting-centralen): claim FØRST via
// status-conditional update — ved samtidige kald (dashboard + central åbnes
// parallelt, dobbelt Railway-boot) vinder præcis én, og kun vinderen indsætter
// scout_actions. Taberen ser 0 claimede rækker og rører intet. Nattesweepet
// selekterer status='active' og springer derfor allerede-claimede over.
export async function lazyCompleteDueTargetAssignments({
  supabase,
  teamId,
  now = new Date(),
  etaMinutes = SCOUT_JOB_CONFIG.target.etaMinutes,
  notify = notifyScoutReportReady, // #2945, injicérbar for test
}) {
  const dueBefore = new Date(now.getTime() - etaMinutes * 60_000).toISOString();
  const { data: due, error } = await supabase
    .from("scout_assignments")
    .select("*")
    .eq("team_id", teamId)
    .eq("status", "active")
    .eq("kind", "target")
    .lte("created_at", dueBefore);
  if (error) throw new Error(`scout_assignments (lazy target): ${error.message}`);

  let completed = 0;
  for (const assignment of due ?? []) {
    const { data: claimed, error: claimErr } = await supabase
      .from("scout_assignments")
      .update({
        status: "completed",
        completed_at: now.toISOString(),
        result: { level: assignment.target_level },
      })
      .eq("id", assignment.id)
      .eq("status", "active")
      .select("id");
    if (claimErr) throw new Error(`scout_assignments claim: ${claimErr.message}`);
    if (!claimed || claimed.length === 0) continue;

    // #8878 (kontrol 18/12): claim'en melder opgaven færdig, før kigget er skrevet.
    // Fejler skrivningen, sættes opgaven tilbage til aktiv, så den stadig tæller som
    // i gang (ingen ny betaling for samme kig) og næste kald skriver kigget.
    try {
      await insertTargetActions({ supabase, assignment, now });
    } catch (err) {
      await releaseTargetClaim({ supabase, assignment });
      throw err;
    }
    // #2945: dette er hovedstien (#2644 ~30 min) — kaldt inde i en GET-request,
    // så notify() må ALDRIG kaste (notifyScoutReportReady isolerer selv sine fejl).
    await notify({ supabase, assignment: { ...assignment, status: "completed" }, now });
    completed += 1;
  }
  return { completed };
}
