import { readMarketSpendIssue2176 } from "./marketBeta2176.ts";
// Akademi-intake (#1308) — genererer kandidat-kuld pr. menneske-hold og
// indsætter dem i riders + academy_intake. Flag-gated via academyFlag.js;
// opkalderen (relaunchOrchestrator) checker flaget FØR kald. Idempotent
// pr. sæson: hold allerede i academy_intake springes over.

import { generateAcademyCandidates } from "./academyGenerator.js";
import { fetchAllRows } from "./supabasePagination.js";
import { fetchExistingFoldedRiderNames } from "./riderNamePool.js";
import { makeRng } from "./fictionalRiderGenerator.js";
import { ACADEMY } from "./academyFlag.js";
import { calculateRiderMarketValue } from "./marketUtils.js";
import { computeFrozenSalary, cappedContractTerm } from "./contractSeed.js";
import { DUPLICATE_VIOLATION_CODE } from "./balanceRpc.js";
import { notifyTeamOwner, notifyIfContractExpiresThisSeason } from "./notificationService.js";
import { checkAvailableSpend, INSUFFICIENT_AVAILABLE_BALANCE } from "./availableBalance.js";
import { deriveForRiderIds } from "./backfillCores.js";
import { ageForSeason, seasonReferenceYear, LAUNCH_REFERENCE_YEAR } from "./riderSeasonAge.js";
import { academyIntakePlacementSquads, squadCapRpcArgs, SQUAD_CAPS } from "./squads.js";
import { isMissingSchemaError, signingFeeForSource } from "./academyIntakeSource.ts";
import { loadAcademyPotentialP } from "./potentialP6110Load.js";

// Deterministisk 32-bit hash (FNV-1a) — samme algoritme som
// starterSquadAllocator.hashStringToSeed, bevidst dupliceret (få linjer) for ikke
// at koble akademi-intake til startholds-allokatoren. Bruges til per-hold PRNG-seed
// så to nye hold ikke får identiske kuld, men hvert hold er reproducerbart.
export function hashStringToSeed(str) {
  let h = 0x811c9dc5;
  const s = String(str ?? "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// VAGT (#3632) på SKRIVE-stien: ingen ny akademi-rytter må lande i `riders` uden
// et to-delt anlæg. drawArchetypePair kaster allerede, men vagten står her fordi
// det er HER skaden sker — en rytter født med `secondary: null` får sin
// secondary_type udfyldt af klassifikatoren og drifter så ved hver natlig
// genberegning (#3593's måling: 574 af 761 i kompensations-kuldet 9/8).
// Vagten er BEVIDST ikke afledt af et populationstal eller en tærskel: den
// læser rytterens eget anlæg, så den ikke kan forfalde af at en anden skrivevej
// ændrer bestanden (postmortem 2026-08-11-guard-premise-decay-archetype-draw.md).
function assertToDeltAnlaeg(draw, teamId) {
  if (!draw || typeof draw !== "object" || !draw.primary || !draw.secondary || draw.primary === draw.secondary) {
    throw new Error(
      `academy-intake (hold ${teamId}): rytter uden gyldigt to-delt anlæg ` +
      `(${JSON.stringify(draw)}) — alle ryttere skal fødes med en sekundær arketype ` +
      "forskellig fra den primære (#3632)"
    );
  }
  return draw;
}

/**
 * Returnerer antal ryttere med is_academy=true for et givet hold.
 * Bruges af squad-cap-logik (Task 7).
 *
 * @param {object} supabase
 * @param {string} teamId
 * @returns {Promise<number>}
 */
export async function getTeamAcademyCount(supabase, teamId) {
  const { count, error } = await supabase
    .from("riders")
    .select("id", { count: "exact", head: true })
    .eq("team_id", teamId)
    .eq("is_academy", true);
  if (error) throw new Error(`getTeamAcademyCount: ${error.message}`);
  return count ?? 0;
}

/**
 * Slå den aktive sæson op. Returnerer { id, number, start_date } eller null.
 * Delt af batch- og per-hold-stien, så de altid rammer SAMME sæson-definition.
 */
export async function fetchActiveSeason(supabase) {
  const seasonRes = await supabase
    .from("seasons")
    .select("id, number, start_date")
    .eq("status", "active")
    .maybeSingle();
  if (seasonRes?.error) throw new Error(`academy-intake season lookup: ${seasonRes.error.message}`);
  return seasonRes?.data ?? null;
}

// #3611: SÆSONENS referenceår, ikke kalenderåret i start_date. Generatoren clamper
// kandidaternes alder til 16-21 MOD dette årstal (birthdate = referenceYear − age),
// mens resten af spillet — klassifikation (selectTypesBaseline), værdi (v4's alders-
// led), akademi-aldersgrænsen (isAcademyAge) — læser alderen via ageForSeason, som
// er LAUNCH_REFERENCE_YEAR + (N−1). De to var kun ens i S1.
//
// Alle sæsoner hidtil kører inden for kalenderåret 2026, så start_date-året står
// stille på 2026 mens sæson-referenceåret vokser med 1 pr. sæson: forskydningen var
// 0 i S1, +1 i S2 og ville være +2 i S3. Målt i prod 10/8: 29 af 397 s2-kandidater
// blev født med sæson-alder 22 — uden for akademiets egen aldersgrænse, klassificeret
// mod VOKSEN-baselinen og uden ungdoms-multiplikator. Fremskrevet til S3 ville det
// ramme ~17 % af hvert kuld.
//
// Rettelsen flytter kun fødselsåret. Verificeret på 2.000 kandidater pr. variant
// (samme seed): alle ti FYSISKE evner er bit-identiske, fordi abilityDerivations
// youth/experience-kurver er flade over hele 16-21-intervallet. Eneste forskel er
// `tactics` for de ældste (16,9 → 11,9), hvilket er den rigtige retning — en
// akademikandidat skal ikke have en semi-voksens taktiske modenhed.
// Eksporteret så sundayIntakeTick deler DENNE ene definition. Den havde sin egen
// kopi af udtrykket, og en duplikeret alders-formel er præcis hvordan de to stier
// kunne drifte fra hinanden i første omgang (jf. #3089).
export function referenceYearForSeason(season) {
  return seasonReferenceYear(season?.number)
    ?? (parseInt(String(season?.start_date).slice(0, 4), 10) || LAUNCH_REFERENCE_YEAR);
}

// #1584-markør: "fik dette hold nogensinde sit FØRSTE akademi-kuld?"
// (teams.academy_intake_seeded_at). SANDHEDEN for idempotens — IKKE academy_intake-
// rækkerne — så et hold der selv har underskrevet/afvist sine pladser aldrig får et
// gratis-kuld. Service-role-managed (api.js/teamProfileEngine + cron). 1:1-spejling
// af starterSquadAllocator.readSquadMarker/setSquadMarker.
async function readAcademyMarker(supabase, teamId) {
  const { data, error } = await supabase
    .from("teams").select("academy_intake_seeded_at").eq("id", teamId).single();
  if (error) throw new Error(`read academy-intake marker ${teamId}: ${error.message}`);
  return data?.academy_intake_seeded_at ?? null;
}

async function setAcademyMarker(supabase, teamId, nowIso) {
  const { error } = await supabase
    .from("teams").update({ academy_intake_seeded_at: nowIso }).eq("id", teamId);
  if (error) throw new Error(`set academy-intake marker ${teamId}: ${error.message}`);
}

export { fetchExistingFoldedRiderNames };

/**
 * DELT KERNE (batch + per-hold): generér ét kuld for ÉT hold, indsæt ryttere
 * (pcm_id null, is_academy false) og academy_intake-rækker (status 'offered').
 * Muterer `existingNames` (navne-dedup) og returnerer de nyindsatte rider-id'er.
 *
 * KØRER IKKE afled-pipelinen — det ejer opkalderen, så batch kan afled'e ALLE
 * nyindsatte ryttere i ÉT kald (uændret #1478-adfærd) mens per-hold afled'er sit
 * eget kuld. Begge call-sites deler dermed nøjagtig samme generering+insert-logik,
 * så batch og signup-stien ikke kan drifte fra hinanden.
 *
 * @param {number|null} [opts.countOverride]         #2064 S0: overstyr antal (søndags-drip)
 *   (5844) generatorOptions: ekstra generator-parametre (ageBand,
 *   nationalityWeights, topTalentIndex, topTalentMin); null = uændret.
 *   (5844) source: academy_intake.source; null = kolonnen sendes IKKE
 *   (DB-default 'intake'), så de eksisterende stier skriver præcis samme payload
 *   som før migrationen.
 *   (8521) loadPotentialP: henter den aftalte fordeling af potentiale. Kernen gør det
 *   selv, så intet kuld kan blive trukket uden den; null = den gamle fordeling.
 * @returns {Promise<string[]>} de nyindsatte akademi-rytteres id'er
 */
export async function seedAcademyCohortForTeam(supabase, {
  teamId,
  season,
  referenceYear,
  existingNames,
  rng,
  identityBasis = null,
  countOverride = /** @type {number|null} */ (null), // #6666: pull sender candidatesForTier(tier)
  generatorOptions = null,
  atomicSeasonIntake = false,
  source = /** @type {string|null} */ (null), // #6155: "pull" fra ugens hent-knap
  loadPotentialP = loadAcademyPotentialP,
}) {
  const candidates = generateAcademyCandidates({
    rng,
    referenceYear,
    existingNames,
    identityBasis: identityBasis || null,
    countOverride,
    ...(generatorOptions ?? {}),
    potentialP: await loadPotentialP({ supabase }),
  });

  // #2064/#2493: generation_tag = 's<sæsonnummer>' på alle ungdoms-genererede ryttere.
  const generationTag = `s${season.number}`;
  // #3570 fase 2: persistér det TRUKNE anlæg (archetypeDraw — se academyGenerator.js's
  // kommentar for hvorfor det historisk aldrig blev spredt ind her). deriveForRiderIds
  // (kaldt lige nedenfor i denne funktions call-sites) bruger den til at forme
  // ability_caps af DET TRUKNE anlæg i stedet for et bootstrap-gæt.
  const riderPayload = candidates.map((c) => ({
    ...c.rider,
    generation_tag: generationTag,
    archetype_draw: assertToDeltAnlaeg(c.archetypeDraw, teamId),
  }));
  if (atomicSeasonIntake) {
    const { data, error } = await supabase.rpc("commit_cutover_academy_intake", {
      p_team_id: teamId, p_season_id: season.id,
      p_candidates: riderPayload.map((rider, index) => ({ rider, is_serious: candidates[index].is_serious })),
    });
    if (error) throw new Error(error.message);
    return data ?? [];
  }
  const { data: insertedRiders, error: riderErr } = await supabase
    .from("riders")
    .insert(riderPayload)
    .select("id");
  if (riderErr) throw new Error(`academy-intake rider insert (team ${teamId}): ${riderErr.message}`);

  const intakeRows = insertedRiders.map((r, idx) => ({
    team_id: teamId,
    rider_id: r.id,
    season_id: season.id,
    is_serious: candidates[idx].is_serious,
    status: "offered",
    ...(source ? { source } : {}),
  }));

  const { error: intakeErr } = await supabase
    .from("academy_intake")
    .insert(intakeRows);
  const insertedIds = insertedRiders.map((/** @type {{ id: string }} */ r) => r.id);
  if (intakeErr) {
    // #6666: ryd de netop indsatte ryttere, så en fejl aldrig efterlader kandidater
    // uden intake-række (kalderen kender ikke deres id'er når vi kaster).
    const { error: cleanupErr } = await supabase.from("riders").delete().in("id", insertedIds);
    const cleanupNote = cleanupErr ? `; cleanup of ${insertedIds.length} riders failed: ${cleanupErr.message}` : "";
    const seedErr = new Error(`academy-intake intake insert (team ${teamId}): ${intakeErr.message}${cleanupNote}`);
    // Codex 16/10: fejlede oprydningen, skal kalderen vide hvilke ryttere der
    // ligger tilbage, saa ugens claim ikke frigives over forældreløse ryttere.
    if (cleanupErr) /** @type {any} */ (seedErr).orphanRiderIds = insertedIds;
    throw seedErr;
  }

  return insertedIds;
}

/**
 * Kør akademi-intake: ét kandidat-kuld pr. ikke-seedet menneske-hold i den
 * aktive sæson. Skriver til riders + academy_intake i apply-mode.
 *
 * @param {object} supabase
 * @param {object} opts
 * @param {boolean} [opts.dryRun=true]
 * @param {number}  [opts.seed=2026]
 * @param {Function} [opts.getManagerTeams]  DI-hook til tests (returnerer hold med season_1_identity_basis)
 * @param {Function} [opts.deriveRiders]     DI-hook til tests; default deriveForRiderIds (afled-pipeline)
 * @param {Function} [opts.loadPotentialP]   DI-hook til tests; default loadAcademyPotentialP (#8521)
 * @returns {Promise<{dryRun, teams, candidates} | {dryRun, teams, candidates, note}>}
 */
export async function runAcademyIntake(supabase, {
  dryRun = true,
  seed = 2026,
  getManagerTeams,
  deriveRiders = deriveForRiderIds,
  loadPotentialP = loadAcademyPotentialP,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");

  // ── Resolver manager-hold ────────────────────────────────────────────────────
  // getBetaManagerTeams selekterer ikke season_1_identity_basis, så vi bruger
  // enten den injicerede getManagerTeams (tests + fremtidige overskrivninger)
  // eller foretager en direkte forespørgsel der inkluderer kolonnen.
  let teams;
  if (getManagerTeams) {
    teams = await getManagerTeams(supabase);
  } else {
    // Hent alle manager-hold med season_1_identity_basis via getBetaManagerTeams-
    // filtret men med udvidet SELECT. Vi genkalder betaResetService's filter
    // direkte (is_ai=false, is_bank=false, is_frozen=false, is_test_account=false)
    // for at undgå at modificere getBetaManagerTeams-signaturen (#1309-aftale).
    const fallbackRes = await supabase
      .from("teams")
      .select("id, user_id, season_1_identity_basis")
      .eq("is_ai", false)
      .eq("is_bank", false)
      .eq("is_frozen", false)
      .eq("is_test_account", false);
    if (fallbackRes?.error) {
      throw new Error(`runAcademyIntake teams lookup: ${fallbackRes.error.message}`);
    }
    teams = fallbackRes?.data || [];
  }

  // ── Aktiv sæson ─────────────────────────────────────────────────────────────
  const season = await fetchActiveSeason(supabase);

  if (!season) {
    if (dryRun) {
      return { dryRun: true, teams: 0, candidates: 0, note: "no active season in preview" };
    }
    throw new Error("runAcademyIntake: no active season - run after season transition");
  }

  const referenceYear = referenceYearForSeason(season);

  // ── Navne-unikhed (mod eksisterende ryttere) ─────────────────────────────────
  const existingNames = await fetchExistingFoldedRiderNames(supabase);

  // ── Idempotens: find allerede-seedede hold for denne sæson ───────────────────
  const seededRows = await fetchAllRows(() =>
    supabase.from("academy_intake").select("team_id").eq("season_id", season.id).order("id")
  );
  const seededTeamIds = new Set(seededRows.map((r) => r.team_id));

  // ── Delt PRNG (deterministisk pr. seed, på tværs af alle hold) ───────────────
  const rng = makeRng(seed);

  // ── Per-hold kandidat-generering ─────────────────────────────────────────────
  let totalTeams = 0;
  let totalCandidates = 0;
  const insertedRiderIds = []; // alle nyindsatte akademi-ryttere (til afled-pipeline)
  // #8521: fordelingen læses én gang pr. kørsel, så alle hold får den samme, og prøvekørslen
  // trækker med samme fordeling som den rigtige kørsel.
  const potentialP = await loadPotentialP({ supabase });

  for (const team of teams) {
    if (seededTeamIds.has(team.id)) continue; // allerede behandlet

    // Tæl kandidater i dry-run via samme generator (ingen writes). I apply-mode
    // går vi gennem den delte kerne (seedAcademyCohortForTeam) som batch og
    // per-hold-stien deler.
    if (dryRun) {
      const candidates = generateAcademyCandidates({
        rng,
        referenceYear,
        existingNames,
        identityBasis: team.season_1_identity_basis || null,
        potentialP,
      });
      totalTeams++;
      totalCandidates += candidates.length;
      continue;
    }

    const newIds = await seedAcademyCohortForTeam(supabase, {
      teamId: team.id,
      season,
      referenceYear,
      existingNames,
      rng,
      identityBasis: team.season_1_identity_basis || null,
      loadPotentialP: async () => potentialP,
    });
    totalTeams++;
    totalCandidates += newIds.length;
    for (const id of newIds) insertedRiderIds.push(id);
  }

  // ── Afled-pipeline for de nyindsatte akademi-ryttere (#1478) ─────────────────
  // Akademiryttere oprettes EFTER den globale backfill-kæde (relaunch trin 4 vs
  // 6.4) og uden for relaunch slet ikke — så uden dette får de aldrig physiology,
  // rider_derived_abilities, primary/secondary_type eller base_value. Konsekvens:
  // de springes over i træning-engine (#1478 bug #3), mangler ryttertype (#bug 2)
  // og viser rå PCM-stats i stedet for de nye afledte evner (#bug 4).
  if (!dryRun && insertedRiderIds.length > 0) {
    await deriveRiders(supabase, insertedRiderIds, { dryRun: false });
  }

  return { dryRun, teams: totalTeams, candidates: totalCandidates };
}

/**
 * #1560-SPEJLING — PER-HOLD akademi-intake: ét nyt hold (oprettet efter relaunch
 * via den normale signup-flow) får automatisk ÉT akademi-kuld (3-5 offered, nul
 * tvungen cost) ved team-create, akkurat som relaunch-holdene fik. Uden dette er
 * akademiet en forever-relaunch-blindgyde for nye signups.
 *
 * Deler kerne-generering + insert (seedAcademyCohortForTeam) med batch-stien, så
 * de to varianter ikke kan drifte. Genbruger de NØJAGTIGT samme kuld-parametre
 * (ACADEMY.INTAKE_MIN/MAX + den geometriske potentiale-fordeling i
 * generateAcademyCandidates, #2064) — ingen nye parametre. Kører afled-pipelinen
 * for kuldet (#1478-fælden: ellers mangler
 * kandidaterne physiology/abilities/type/base_value og springes i træning).
 *
 *   • Idempotens-guard på MARKØREN academy_intake_seeded_at (#1584), IKKE
 *     academy_intake-rækkerne: markør sat → no-op (også hvis holdet selv har
 *     underskrevet/afvist alle sine kandidater → INGEN gratis-kuld-exploit).
 *     Spejler allocateStarterSquadForTeam's markør-gate (#1563). Som
 *     bælte-og-seler beholdes academy_intake-tjekket: rammer markør-NULL stien
 *     et hold der allerede HAR rækker for sæsonen (fx pre-#1584 relaunch-hold
 *     under back-/forward-fill), markeres det blot uden at dobbelt-seede.
 *   • Per-hold PRNG-seed (seed XOR hash(teamId)) → varierede men reproducerbare
 *     kuld på tværs af nye hold; samme determinisme-mønster som start-truppen.
 *   • null season_1_identity_basis (et splinternyt post-relaunch hold) er gyldigt
 *     → generateAcademyCandidates falder tilbage til default-nation-vægte.
 *
 * @param {object} supabase
 * @param {string} teamId
 * @param {object} [opts]
 * @param {number}  [opts.seed=2026]
 * @param {object|null} [opts.identityBasis]  nation-bias (default null = default-vægte)
 * @param {Function} [opts.deriveRiders]      DI-hook; default deriveForRiderIds
 * @param {Function} [opts.now]               DI-hook; default () => new Date()
 * @returns {Promise<{teamId, candidates} | {teamId, skipped}>}
 */
export async function runAcademyIntakeForTeam(supabase, teamId, {
  seed = 2026,
  identityBasis = null,
  deriveRiders = deriveForRiderIds,
  now = () => new Date(),
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!teamId) throw new Error("teamId required");

  // ── Markør-gate (#1584): fik holdet nogensinde sit første kuld? ──────────────
  // Markøren er sandheden for idempotens (IKKE academy_intake-rækkerne), så et
  // hold der selv har underskrevet/afvist sine pladser aldrig får et gratis-kuld.
  // Spejler allocateStarterSquadForTeam's markør-gate. Markør sat → rent no-op.
  const marker = await readAcademyMarker(supabase, teamId);
  if (marker) {
    return { teamId, skipped: "already-seeded", seededAt: marker, candidates: 0 };
  }

  // ── Aktiv sæson ──────────────────────────────────────────────────────────────
  const season = await fetchActiveSeason(supabase);
  if (!season) throw new Error("runAcademyIntakeForTeam: no active season - run after season transition");

  // ── Bælte-og-seler: har holdet ALLEREDE et kuld for denne sæson? ─────────────
  // Markør-NULL men eksisterende academy_intake-rækker = et pre-#1584 hold der
  // fik sit kuld før markøren fandtes (eller et samtidigt kald der vandt racen).
  // Sæt blot markøren — dobbelt-seed aldrig.
  const existing = await fetchAllRows(() =>
    supabase.from("academy_intake").select("id").eq("team_id", teamId).eq("season_id", season.id).order("id")
  );
  if (existing.length > 0) {
    await setAcademyMarker(supabase, teamId, now().toISOString());
    return { teamId, skipped: "already-has-cohort", existing: existing.length, candidates: 0 };
  }

  const referenceYear = referenceYearForSeason(season);
  const existingNames = await fetchExistingFoldedRiderNames(supabase, { forTeamBootstrap: true });

  // Per-hold seed: basis-seed XOR hash(teamId) → varieret men reproducerbart kuld.
  const teamSeed = (((seed >>> 0) ^ hashStringToSeed(teamId)) >>> 0);
  const rng = makeRng(teamSeed);

  const newIds = await seedAcademyCohortForTeam(supabase, {
    teamId,
    season,
    referenceYear,
    existingNames,
    rng,
    identityBasis: identityBasis || null,
  });

  // Afled-pipeline (#1478): physiology→abilities→type→base_value for kuldet,
  // ellers springes kandidaterne i træning og viser rå PCM-stats.
  if (newIds.length > 0) {
    await deriveRiders(supabase, newIds, { dryRun: false });
  }

  // Markér holdet som seedet (#1584) → self-heal-sweep'en og en re-signup
  // re-seeder ALDRIG. Sættes EFTER seed+derive: fejler noget undervejs forbliver
  // markøren NULL → sweep'en heler holdet. Sandheden, ikke intake-rækkerne.
  await setAcademyMarker(supabase, teamId, now().toISOString());

  return { teamId, candidates: newIds.length };
}

// #5844: intake-rækken inkl. `source`. Før migrationen er kørt (deploy-vinduet
// før auto-migrate.yml) findes kolonnen ikke; så læses rækken uden den, og den
// behandles som et normalt tilbud (ingen gave-rækker kan eksistere endnu).
/**
 * @param {any} supabase
 * @param {{ teamId: string, riderId: string }} ids
 * @returns {Promise<{ id: string, status: string, source?: string } | null>}
 */
async function fetchIntakeRowForSigning(supabase, { teamId, riderId }) {
  /** @param {string} cols */
  const read = (cols) => supabase
    .from("academy_intake")
    .select(cols)
    .eq("team_id", teamId)
    .eq("rider_id", riderId)
    .maybeSingle();
  let { data, error } = await read("id, status, source");
  if (error && isMissingSchemaError(error)) ({ data, error } = await read("id, status"));
  if (error) throw new Error(`signAcademyCandidate intake lookup: ${error.message}`);
  return data ?? null;
}

/**
 * Signer en akademi-kandidat til holdet.
 *
 * #1558: cap-check (loft pr. ungdomstrup, #5432) + rider-update + signing-fee-debit sker ATOMISK i
 * finalize_academy_acquisition-RPC'en under pg_advisory_xact_lock(team_id), så en
 * samtidig youth-auktion-finalize ikke kan dobbelt-debitere samme rytter. Kun
 * offered-check'en sker før RPC-kaldet; RPC'en er den autoritative cap/balance-gate.
 *
 * @param {object} supabase
 * @param {object} opts
 * @param {string} opts.teamId
 * @param {string} opts.riderId
 * @param {number} opts.seasonNumber   — aktiv sæsons nummer (bruges til contract_end_season)
 * @param {Date} [opts.now]
 * @param {import("./notificationService.js").ContractNoticeNotify} [opts.notify]
 * @returns {Promise<{riderId, salary, fee, contractEndSeason}>}
 * @throws {Error} 'not_offered' | 'academy_full' | 'insufficient_balance' | 'already_assigned'
 */
export async function signAcademyCandidate(supabase, { teamId, riderId, seasonNumber, now = new Date(), notify = notifyTeamOwner }) {
  // 1. Hent academy_intake-rækken — skal eksistere og have status 'offered'.
  // #5844: `source` med, så bestyrelsens gave-kuld signes gratis.
  const intakeRow = await fetchIntakeRowForSigning(supabase, { teamId, riderId });
  if (!intakeRow || intakeRow.status !== "offered") throw new Error("not_offered");

  // 2. Hent rytterens markedsværdi og beregn løn + signing-fee.
  const { data: rider, error: riderErr } = await supabase
    .from("riders")
    .select("id, team_id, firstname, lastname, birthdate, market_value, base_value, prize_earnings_bonus, current_production_value")
    .eq("id", riderId)
    .maybeSingle();
  if (riderErr) throw new Error(`signAcademyCandidate rider lookup: ${riderErr.message}`);
  if (!rider) throw new Error(`signAcademyCandidate: rytter ${riderId} ikke fundet`);

  // #4213: ejerskabs-tjek FØR RPC-kaldet. En 'offered'-række kan pege på en
  // rytter der i mellemtiden er blevet ejet af et andet hold (stale intake).
  // RPC-guarden afviser nu selv ('rider_owned'); tjekket her sparer bare det
  // spildte kald. Racen tjek→RPC er ufarlig: RPC'en er den autoritative gate.
  //
  // TILBUDDET RØRES BEVIDST IKKE (ejer-beslutning 29/8). En tidligere version
  // selv-healede rækken til 'rejected' her, så kortet forsvandt fra spillerens
  // flade. Det er den stille tilbagetrækning ejeren valgte FRA: de resterende
  // stale rækker er ryttere der ER på vej tilbage til fri agent-status
  // (repair4213AcademyOffers.mjs, 105 udskudte mens deres etapeløb kører).
  // Afviste vi tilbuddet nu, ville manageren miste et kort der virker om få
  // dage. Han får i stedet en præcis besked og beholder tilbuddet.
  if (rider.team_id && rider.team_id !== teamId) {
    throw new Error("rider_owned");
  }

  // #2594: løn = current_production_value × per-division-sats (holdets division).
  // Signing-fee er derimod en KØBSPRIS og bliver korrekt på markedsværdien.
  //
  // #3550: den symbolske intake-pull-værdi (punkt 2, academyIntakePull.js) ligger
  // i market_value/base_value og påvirker DERFOR IKKE denne løn — løn prissættes
  // udelukkende fra current_production_value (#2594-decouplingen, bekræftet af
  // #3989's ejer-beslutning: markedsværdi er IKKE et løngrundlag).
  //
  // #3989: teams-opslaget her hentede kun `division` til løn-satsen. Satsen er nu
  // global, så opslaget er fjernet — ét DB-kald mindre pr. signering.
  const value = calculateRiderMarketValue(rider);
  const salary = computeFrozenSalary({
    current_production_value: rider.current_production_value,
  });
  // #5844: bestyrelsens gave (source 'board_gift') signes gratis; lønnen er normal.
  const fee = signingFeeForSource(intakeRow.source, Math.round(value * ACADEMY.SIGNING_FEE_RATE));
  // #3550 punkt 3: intake-signeringer bruger INTAKE_CONTRACT_LENGTH (1 sæson),
  // isoleret fra den delte CONTRACT_LENGTH (3) som demote-stien (academyTransfer.js)
  // og youth-auktionsvinderen (auctionFinalization.js) fortsat bruger uændret.
  // #7138: samme fælles loft som alle andre oprettelsesveje.
  const intakeTerm = cappedContractTerm(seasonNumber, ACADEMY.INTAKE_CONTRACT_LENGTH);
  const contractEndSeason = intakeTerm.contract_end_season;
  const riderName = `${rider.firstname ?? ""} ${rider.lastname ?? ""}`.trim();
  const acquiredAt = now.toISOString();

  // #6264: signing-fee må ikke betales med penge låst i auktionsbud. RPC'en
  // nedenfor forbliver den autoritative rå-saldo-gate (insufficient_balance).
  if (fee > 0) {
    // supabase er utypet (`object`) i denne fil; en lokal any-cast undgaar at ratchetten tæller en ny tsc-fejl.
    const { data: teamRow, error: teamErr } = await /** @type {any} */ (supabase)
      .from("teams").select("balance").eq("id", teamId).single();
    if (teamErr) throw new Error(`signAcademyCandidate team balance lookup: ${teamErr.message}`);
    const spendIssue = await checkAvailableSpend(supabase, { teamId, balance: teamRow?.balance, cost: fee });
    if (spendIssue?.error === INSUFFICIENT_AVAILABLE_BALANCE) {
      throw Object.assign(new Error(INSUFFICIENT_AVAILABLE_BALANCE), { locked: spendIssue.locked, available: spendIssue.available });
    }
  }

  // 3. #1558: cap-check (loft pr. ungdomstrup, #5432) + rider-update + signing-fee-debit sker nu
  // ATOMISK i én RPC under pg_advisory_xact_lock(team_id). Tidligere var
  // cap-tjekket (ulåst getTeamAcademyCount) adskilt fra writes, og denne sti
  // brugte INGEN idempotency_key — så en samtidig finalize (youth_auction_winner)
  // gav to separate finance_transactions (dobbelt-debit). RPC'en lukker racen;
  // idempotency_key nedenfor gør gentagne signeringer af samme rytter sikre.
  //
  // #1483: struktureret metadata så Historik-fanen renderer rytternavnet via
  // backendMessages-i18n i stedet for den rå UUID i description-fallbacken.
  //
  // #8605: eligible youth squads keep priority. Capacity failures are
  // side-effect free, so the same intake can then try a senior seat.
  /** @param {"junior"|"u23"|"senior"} squad */
  const finalizeAcquisition = (squad) => supabase.rpc("finalize_academy_acquisition", {
    p_team_id: teamId,
    p_rider_id: riderId,
    p_price: fee,
    p_salary: salary,
    p_contract_length: intakeTerm.contract_length,
    p_contract_end_season: contractEndSeason,
    p_acquired_at: acquiredAt,
    p_finance_payload: {
      type: "academy_signing",
      academy_intake_id: intakeRow.id,
      amount: -fee,
      description: riderName
        ? `Akademi-signing af ${riderName}`
        : `Akademi-signing af rytter ${riderId}`,
      metadata: {
        code: "tx.academySigning",
        params: { riderName: riderName || riderId },
      },
      // En rytter kan kun optages i ét akademi én gang — riderId er derfor en
      // stabil, unik nøgle der lukker racen mod youth_auction_winner:<auctionId>.
      // (seasonId er ikke i scope her; en akademi-optagelse er en éngangshændelse
      // pr. rytter, så riderId alene er tilstrækkeligt unikt.)
      idempotency_key: `academy_signing:${riderId}`,
    },
    // #5432: kandidaten tælles mod sin ungdomstrups loft (squads.js), og RPC'en
    // skriver truppen i samme række-skrivning som is_academy.
    ...(squad === "senior"
      ? { p_squad: squad, p_squad_cap: SQUAD_CAPS.senior }
      : squadCapRpcArgs(squad)),
  });

  const youthSquads = academyIntakePlacementSquads(rider.birthdate, seasonNumber);
  const placementSquads = ageForSeason(rider.birthdate, seasonNumber) === null
    ? youthSquads
    : [...youthSquads, /** @type {const} */ ("senior")];
  let placedSquad = placementSquads[0];
  /** @type {any} */
  let acq = null;
  /** @type {any} */
  let acqErr = null;
  for (const squad of placementSquads) {
    placedSquad = squad;
    ({ data: acq, error: acqErr } = await finalizeAcquisition(squad));
    if (acqErr?.code === "23514" &&
        (acqErr.message === "academy_full" || (squad === "senior" && acqErr.message === "squad_full"))) {
      acq = { ok: false, code: "academy_full" };
      acqErr = null;
    }
    // Before the #8605 migration runs, the RPC rejects a senior placement as
    // invalid_squad. Both youth squads were full, so answer academy_full (409).
    if (squad === "senior" && acq?.code === "invalid_squad") acq = { ok: false, code: "academy_full" };
    if (acqErr || acq?.code !== "academy_full") break;
  }

  if (acqErr) {
    const issue = readMarketSpendIssue2176(acqErr);
    if (issue) throw Object.assign(new Error(issue.error), issue);
    // 23505 = denne rytter er allerede optaget (cron-/dobbeltklik-retry). Behandl
    // som idempotent no-op snarere end hård fejl.
    if (acqErr.message === "club_roster_full") throw new Error("club_roster_full");
    if (acqErr.code === DUPLICATE_VIOLATION_CODE) throw new Error("already_assigned");
    throw acqErr;
  }
  if (acq?.code === "academy_full") throw new Error("academy_full");
  if (acq?.code === "not_offered") throw new Error("not_offered");
  if (acq?.code === "insufficient_balance") throw new Error("insufficient_balance");
  if (acq?.code === "already_assigned") throw new Error("already_assigned");
  // #4213: RPC'ens ejerskabs-guard slog til (rytteren blev ejet i vinduet mellem
  // precheck og RPC). Samme behandling som precheck'en: tilbuddet bevares.
  if (acq?.code === "rider_owned") throw new Error("rider_owned");
  if (!acq?.ok) throw new Error(`finalize_academy_acquisition uventet svar: ${JSON.stringify(acq)}`);

  await notifyIfContractExpiresThisSeason({
    supabase, teamId, seasonNumber, now, notify,
    rider: { ...rider, contract_end_season: contractEndSeason, squad: placedSquad, is_academy: placedSquad !== "senior" },
  });

  // 4. Opdatér academy_intake → signed. #2793: persistér signing-fee'en som
  // rytterens kostbasis — uden dette kunne hverken akademi-P&L'en (kostbasis
  // pr. rytter) eller transfer-profit-panelet (køb→salg-parring) regne et
  // realiseret salg af en akademi-udviklet rytter.
  // Older database versions do not resolve the offer in the RPC.
  if (acq.intake_resolved !== true) {
    const { error: intakeUpdateErr } = await supabase
      .from("academy_intake")
      .update({ status: "signed", resolved_at: now.toISOString(), signing_fee: fee })
      .eq("id", intakeRow.id);
    if (intakeUpdateErr) throw new Error(`signAcademyCandidate intake update: ${intakeUpdateErr.message}`);
  }

  // 5. Notifikation til hold-ejeren. notifyTeamOwner henter user_id selv.
  // #4423: RPC'en kan have UDSKUDT selve akademi-optagelsen (rytteren har en
  // levende race_entries-binding i et aktivt fleretape-løb hos DETTE hold —
  // se database/2026-08-31-4423-academy-signing-defer.sql). Kontrakt/betaling
  // er sket uanset; kun beskeden skal fortælle den rigtige historie. Er den
  // udskudt, sender flushDeferredAcademySigningsForRace (raceRunner.js, ved
  // løbs-finalisering) den "han er nu ankommet"-besked senere.
  const deferred = acq?.deferred === true;
  // #8605: a senior placement never defers and does not join the academy.
  const senior = placedSquad === "senior";
  await notifyTeamOwner({
    supabase,
    teamId,
    type: "academy_signed",
    // EN-first fallback (#1068 i18n-leak: ingen rå dansk i backend); locale-aware
    // rendering via backendMessages-koderne nedenfor (#666).
    title: deferred ? "Academy signing confirmed" : "Academy signing complete",
    message: deferred
      ? `${riderName || "Your academy prospect"} will join your academy once his current stage race is finished. He keeps racing for your senior squad until then.`
      : senior
        ? `${riderName || "Your academy prospect"} has joined your senior squad.`
        : "Your academy prospect has joined your academy.",
    relatedId: riderId,
    metadata: deferred
      ? {
          titleCode: "notif.academySigningDeferred.title",
          messageCode: "notif.academySigningDeferred.message",
          titleParams: { riderName: riderName || riderId },
          messageParams: { riderName: riderName || riderId },
        }
      : senior
        ? {
            titleCode: "notif.academySignedSenior.title",
            messageCode: "notif.academySignedSenior.message",
            messageParams: { riderName: riderName || riderId },
          }
        : {
            titleCode: "notif.academySigned.title",
            messageCode: "notif.academySigned.message",
            // #9514: navn og kontraktlængde, så indbakken kan samle flere
            // underskrifter i én linje (frontend/src/lib/inboxDigests.ts).
            ...(riderName ? { riderName } : {}),
            contractEndSeason,
          },
  });

  return { riderId, salary, fee, contractEndSeason, deferred, squad: placedSquad };
}

/**
 * Default youth-auktion-lister: dynamisk import af youthMarket bryder den
 * statiske import-cyklus (youthMarket → academyIntake.getTeamAcademyCount).
 */
async function defaultListYouthAuction(supabase, riderId) {
  const { listRejectedAsYouthAuction } = await import("./youthMarket.js");
  return listRejectedAsYouthAuction(supabase, { riderId });
}

/**
 * Afvis en akademi-kandidat. Fase B: den afviste kandidat listes straks som en
 * individuel ungdomsauktion (auctions.is_youth=true, ingen sælger). Får den ingen
 * bud, forbliver rytteren en fri ungdom (auctionFinalization-grenen).
 *
 * @param {object} supabase
 * @param {object} opts
 * @param {string} opts.teamId
 * @param {string} opts.riderId
 * @param {Function} [opts.listYouthAuction]  DI-hook (test): (supabase, riderId) => auction
 * @returns {Promise<{riderId, status:'rejected', auctionId: string|null}>}
 * @throws {Error} 'not_offered'
 */
export async function rejectAcademyCandidate(supabase, { teamId, riderId, listYouthAuction = defaultListYouthAuction } = {}) {
  // Verificér at der eksisterer en 'offered' intake-række for (teamId, riderId).
  const { data: intakeRow, error: intakeErr } = await supabase
    .from("academy_intake")
    .select("id, status")
    .eq("team_id", teamId)
    .eq("rider_id", riderId)
    .maybeSingle();
  if (intakeErr) throw new Error(`rejectAcademyCandidate intake lookup: ${intakeErr.message}`);
  if (!intakeRow || intakeRow.status !== "offered") throw new Error("not_offered");

  // Opdatér status → rejected.
  const { data: rejected, error: updateErr } = await supabase
    .from("academy_intake")
    .update({ status: "rejected", resolved_at: new Date().toISOString() })
    .eq("id", intakeRow.id)
    .eq("status", "offered")
    .select("id")
    .maybeSingle();
  if (updateErr) throw new Error(`rejectAcademyCandidate update: ${updateErr.message}`);
  if (!rejected) throw new Error("not_offered");

  // Fase B: list rytteren som ungdomsauktion. Ejerskabet ændres ikke her —
  // rytteren forbliver team_id=NULL indtil en auktionsvinder optager ham i sit
  // akademi (auctionFinalization). Usolgt → fortsat fri ungdom.
  const auction = await listYouthAuction(supabase, riderId);
  return { riderId, status: "rejected", auctionId: auction?.id ?? null };
}
