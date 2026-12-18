// Talentspejder Fase 3 (#2244) — scout_assignments-service: start/cancel + spejder-opslag.
// Mønster: facilityService.js (I/O-lag, ren logik/validering ligger i scoutEngine.js).
// Al balance-mutation går via economyEngine.debitTeam (ledger + idempotency).
//
// Scout-opslag: aktiv team_staff-row med role='scouting' + dens
// staff_derived_abilities (roleSkills: evaluation/reach). Ingen hyret spejder →
// DEFAULT_SCOUT (overall 40) — systemet skal virke for alle hold fra dag 1.
import { DEFAULT_SCOUT, SCOUT_JOB_CONFIG, scoutCapacity, teamScoutCapacity, activeCountByScout, pickScoutForAssignment, travelCostFor, readyDateFor, targetReadyAt, missionReadyAt, canStartAssignment } from "./scoutEngine.js";
import { isScoutPerStaffEnabled } from "./scoutPerStaffFlag.js";
import { debitTeam } from "./economyEngine.js";
import { checkAvailableSpend } from "./availableBalance.js";
import { createScoutAssignmentBeta2176 } from "./marketPurchase2176.ts";
import { FINANCE_REASON } from "./economyConstants.js";
import { hydrateCompletedVisibility } from "./scoutReportVisibility.js";
import { lazyCompleteDueTargetAssignments, recordTargetLook } from "./scoutTargetMaturation.js";
import { fetchAllRowsChunkedIn } from "./supabasePagination.js";
import { SCOUTING_CONFIG } from "./scouting.js";
import { isPotentialEstimateDisplayEnabled } from "./potentialEstimateFlag.js"; // #8878
import { isTeamBeta2176 } from "./marketBeta2176.ts"; // #8878: holdets ejer på stadie beta
import { loadPotentialViews } from "./potentialEstimateRead.js"; // #8878
import { applyFormerRiderStepsToEstimates, loadFormerRiderSteps } from "./formerRiderKnowledge.js"; // #8878

// #9119/#9160 (ejer 6/12: "Den skal gemme flere end 6 talentspejder missioner"):
// completed er nu KUN missioner med sit eget loft. Før delte missioner og
// enkelt-rytter-undersøgelser ét loft på 20, så aktive spillere så ~6 missioner.
// Enkelt-rytter-rapporter har deres egen liste (loadTeamScoutHistory).
const COMPLETED_MISSION_LIMIT = 100;

async function loadTeamBalance(teamId, supabaseClient) {
  const { data, error } = await supabaseClient
    .from("teams")
    .select("balance")
    .eq("id", teamId)
    .single();
  if (error) throw new Error(`scoutAssignmentService: could not load team balance for ${teamId}: ${error.message}`);
  return data.balance ?? 0;
}

// Aktivt hyret talentspejder (staff-rollen fra #2216) eller DEFAULT_SCOUT.
// Eksporteret (#3213): api.js' display-endpoints bruger samme opslag så
// spejder-ratingen driver bånd-gulvet i buildScoutEstimate/buildTypeCeilingBands.
//
// #3489: holdet kan have op til 2 aktive scouting-staff. loadScout giver den
// STÆRKESTE (højeste overall), som driver visning og præcision. #3854: med
// kontakten scout_per_staff_3854 tændt kører hver spejder sine egne opgaver
// (loadScouts + planAssignmentScout); slukket er det ét fælles loft som før.
export async function loadScout(teamId, supabaseClient) {
  const scouts = await loadScouts(teamId, supabaseClient);
  return scouts[0] ?? { ...DEFAULT_SCOUT };
}

function toScout(staffRow, abilities) {
  return {
    id: staffRow.id,
    name: staffRow.name,
    tier: staffRow.tier,
    // #3334: hvornår DENNE scout blev ansat — bruges af scouting-report-provenance
    // (frontend "assessed by X, since <dato>") så rapport-omskrivning ved scout-
    // skift ikke opleves som en uforklaret rytter-forringelse.
    hiredAt: staffRow.created_at ?? null,
    overall: abilities.overall,
    roleSkills: abilities.role_skills ?? DEFAULT_SCOUT.roleSkills,
    isDefault: false,
  };
}

async function loadAbilities(staffIds, supabaseClient, label) {
  const { data: abilityRows, error: abilityError } = await supabaseClient
    .from("staff_derived_abilities")
    .select("staff_id, overall, role_skills")
    .in("staff_id", staffIds);
  if (abilityError) throw new Error(`scoutAssignmentService: could not load staff abilities for ${label}: ${abilityError.message}`);
  return new Map((abilityRows ?? []).map((a) => [a.staff_id, a]));
}

// #3854: alle aktive hyrede spejdere, stærkeste først. Tom liste = kun standardspejderen.
export async function loadScouts(teamId, supabaseClient) {
  const { data: staffRows, error: staffError } = await supabaseClient
    .from("team_staff")
    .select("id, name, role, tier, salary, status, created_at")
    .eq("team_id", teamId)
    .eq("role", "scouting")
    .eq("status", "active");
  if (staffError) throw new Error(`scoutAssignmentService: could not load scouting staff for ${teamId}: ${staffError.message}`);
  if (!staffRows?.length) return [];
  const abilityByStaffId = await loadAbilities(staffRows.map((r) => r.id), supabaseClient, teamId);
  return staffRows
    // #2216 A4 self-heal-scope: ingen ability-row → udelades, ikke crash.
    .filter((row) => abilityByStaffId.has(row.id))
    .map((row) => toScout(row, abilityByStaffId.get(row.id)))
    .sort((a, b) => b.overall - a.overall);
}

// #3854 A2: den spejder, der lavede et bestemt kig, også efter fyring.
// null når rækken eller dens evner ikke findes.
export async function loadScoutById(staffId, supabaseClient) {
  if (!staffId) return null;
  const { data: staffRow, error } = await supabaseClient
    .from("team_staff")
    .select("id, name, role, tier, salary, status, created_at")
    .eq("id", staffId)
    .maybeSingle();
  if (error) throw new Error(`scoutAssignmentService: could not load scout ${staffId}: ${error.message}`);
  if (!staffRow) return null;
  const abilities = (await loadAbilities([staffId], supabaseClient, staffId)).get(staffId);
  return abilities ? toScout(staffRow, abilities) : null;
}

// #3854 A2: spejderen bag rapporten om en rytter. Med kontakten tændt: den, der
// lavede det seneste kig (også efter fyring). Kig uden spejder (standardspejderen
// eller fra før kontakten), egne ryttere (ejer 4/12, valg A) og kontakten slukket:
// holdets stærkeste.
// Én regel for både rapporten (én rytter) og tabellens skøn (mange ryttere), så
// de to flader ikke kan vise forskellig præcision for samme rytter.
export async function loadReportScoutsForRiders(teamId, riderIds, supabaseClient) {
  const fallback = await loadScout(teamId, supabaseClient);
  const ids = [...new Set((riderIds ?? []).filter(Boolean))];
  if (ids.length === 0 || !(await isScoutPerStaffEnabled(supabaseClient))) {
    return { fallback, scoutFor: () => fallback };
  }
  // schema-columns-ok: staff_id kommer fra 2026-12-04-3854-scout-capacity-per-staff.sql, snapshottet er ældre
  const rows = await fetchAllRowsChunkedIn(ids, (chunk) => supabaseClient
    .from("scout_actions")
    .select("rider_id, staff_id, created_at")
    .eq("team_id", teamId)
    .in("rider_id", chunk)
    .order("created_at", { ascending: false })
    .order("rider_id", { ascending: true }));
  // Rækkerne er nyeste først inden for hver chunk, og en rytter ligger kun i én chunk.
  const latestStaff = new Map();
  for (const row of rows ?? []) {
    if (!latestStaff.has(row.rider_id)) latestStaff.set(row.rider_id, row.staff_id ?? null);
  }
  const scoutsById = new Map();
  for (const staffId of new Set([...latestStaff.values()].filter(Boolean))) {
    scoutsById.set(staffId, await loadScoutById(staffId, supabaseClient));
  }
  return {
    fallback,
    // #3854 (ejer 4/12, valg A): egne ryttere vurderes altid af holdets stærkeste.
    scoutFor: (riderId, { own = false } = {}) => (own ? fallback : scoutsById.get(latestStaff.get(riderId)) ?? fallback),
  };
}

// #3854: hvilken spejder der tager en ny opgave, og med hvilke lofter.
//   OFF: holdets stærkeste, ét fælles loft = dens kapacitet (som før #3854).
//   ON : stærkeste med ledig plads; holdloft = summen, spejderloft = dens egen.
// scout er null når alle er optaget (ON).
function planAssignmentScout({ perStaff, scouts, active }) {
  const strongest = scouts[0] ?? { ...DEFAULT_SCOUT };
  if (!perStaff) {
    return { scout: strongest, teamCapacity: scoutCapacity(strongest), staffCapacity: null };
  }
  const scout = pickScoutForAssignment(scouts, active);
  const list = scouts.length ? scouts : [{ ...DEFAULT_SCOUT }];
  return {
    scout,
    teamCapacity: teamScoutCapacity(scouts),
    staffCapacity: scout ? scoutCapacity(scout) : null,
    // Valgt spejder først, derefter resten i styrke-rækkefølge (kapløbs-genforsøg).
    alternatives: scout ? [scout, ...list.filter((s) => s !== scout)] : [],
  };
}

// #3854: kapacitetstjek og INSERT i én transaktion under holdets lås
// (scout_assignment_insert_guarded_3854), så to samtidige klik ikke begge kommer
// over loftet. Findes funktionen ikke endnu (deploy før migration), bruges den
// gamle INSERT, som før.
const MISSING_FUNCTION_CODES = new Set(["PGRST202", "42883"]);

// #8878: højst én aktiv undersøgelse pr. hold og rytter, håndhævet af databasen
// (2026-12-16-8878-one-active-look-per-rider.sql). Af to samtidige kald får det ene
// rækken og betaler; det andet rammer indekset, før noget er trukket.
const ACTIVE_LOOK_INDEX = "scout_assignments_one_active_look_uq";
const isActiveLookConflict = (error) => error?.code === "23505"
  && `${error.message ?? ""} ${error.details ?? ""}`.includes(ACTIVE_LOOK_INDEX);
//
// Med kontakten tændt: afviser guarden den valgte spejder (et samtidigt klik tog
// pladsen), prøves de næste spejdere i rækkefølge, før "capacity" gives.
async function insertAssignmentGuarded(supabaseClient, assignment, plan) {
  const candidates = plan.alternatives?.length ? plan.alternatives : [null];
  let last = null;
  for (const alt of candidates) {
    if (alt) {
      assignment.staff_id = alt.isDefault ? null : alt.id;
      last = await insertAssignmentOnce(supabaseClient, assignment, { teamCapacity: plan.teamCapacity, staffCapacity: scoutCapacity(alt) });
    } else {
      last = await insertAssignmentOnce(supabaseClient, assignment, plan);
    }
    if (last.refused !== "capacity") return last;
  }
  return last;
}

async function insertAssignmentOnce(supabaseClient, assignment, { teamCapacity, staffCapacity }) {
  const { data, error } = await supabaseClient.rpc("scout_assignment_insert_guarded_3854", {
    p_team_id: assignment.team_id,
    p_assignment: assignment,
    p_staff_capacity: staffCapacity,
    p_team_capacity: teamCapacity,
  });
  if (error && MISSING_FUNCTION_CODES.has(error.code)) {
    return supabaseClient.from("scout_assignments").insert(assignment).select("id, created_at").single();
  }
  // error.code 23505 (aktivt kig på samme rytter) håndteres i startTargetAssignment.
  if (error) return { data: null, error };
  if (data?.status === "refused") return { data: null, error: null, refused: data.error ?? "capacity" };
  return { data: data?.assignment ?? null, error: null };
}

// #3548/#3997: aktive scout_assignments får `ready_at` (ISO UTC) med ud.
// Serveren ejer reglen — frontend skal kun vise tidspunktet, ikke udlede det.
// target: created_at + etaMinutes (targetReadyAt, minut-granulær nedtælling).
// mission: created_at + mission.days×24t (missionReadyAt, #3997 — FØR modnede
// missioner via den dags-granulære ready_on-kolonne + den natlige 22-sweep,
// hvilket gjorde en "1-dags" mission til reelt 23-46 timer efter afsendelse;
// ready_at er nu den ENESTE modnings-regel, se scoutMissionMaturation.js).
function withReadyAt(rows) {
  return (rows ?? []).map((row) => {
    if (row?.kind === "target") {
      const readyAt = targetReadyAt(row.created_at);
      return readyAt ? { ...row, ready_at: readyAt.toISOString() } : row;
    }
    if (row?.kind === "mission") {
      const readyAt = missionReadyAt(row.created_at);
      return readyAt ? { ...row, ready_at: readyAt.toISOString() } : row;
    }
    return row;
  });
}

async function loadActiveAssignments(teamId, supabaseClient) {
  const { data, error } = await supabaseClient
    .from("scout_assignments")
    .select("*")
    .eq("team_id", teamId)
    .eq("status", "active");
  if (error) throw new Error(`scoutAssignmentService: could not load active assignments for ${teamId}: ${error.message}`);
  return withReadyAt(data ?? []);
}

async function loadCompletedAssignments(teamId, supabaseClient) {
  const { data, error } = await supabaseClient
    .from("scout_assignments")
    .select("*")
    .eq("team_id", teamId)
    .eq("status", "completed")
    .eq("kind", "mission")
    .order("completed_at", { ascending: false })
    .limit(COMPLETED_MISSION_LIMIT);
  if (error) throw new Error(`scoutAssignmentService: could not load completed assignments for ${teamId}: ${error.message}`);
  return data ?? [];
}

// Holdets nuværende scout-niveau (0..3) på én rytter, udledt af scout_actions
// (samme ledger #1543/scouting.js bruger — niveau bevares på tværs af job-modellen).
async function loadCurrentLevel(teamId, riderId, supabaseClient) {
  const { data, error } = await supabaseClient
    .from("scout_actions")
    .select("rider_id")
    .eq("team_id", teamId)
    .eq("rider_id", riderId);
  if (error) throw new Error(`scoutAssignmentService: could not load scout_actions for ${teamId}/${riderId}: ${error.message}`);
  return Math.min((data ?? []).length, SCOUTING_CONFIG.maxLevel);
}

// Er rytteren holdets egen? Egne ryttere kan ikke scoutes (ejer 7/12, #8878).
async function isOwnRider(teamId, riderId, supabaseClient) {
  const { data, error } = await supabaseClient
    .from("riders").select("id, team_id").eq("id", riderId).maybeSingle();
  if (error) throw new Error(`scoutAssignmentService: could not load rider ${riderId}: ${error.message}`);
  return data?.team_id != null && data.team_id === teamId;
}

// #8878 (ejer 27/11: "Ja, når den er faldet"): må holdet kigge igen på en fuldt scoutet
// rytter? Svaret er `rescoutable` fra præcis den kæde, POST /scouting/estimates viser
// spilleren (gemt skøn + fald), så server og knap aldrig kan være uenige. Uden det
// gemte skøn på skærmen ser spilleren intet fald, og det øverste niveau er slut som før.
// Stadie `beta` afgøres af holdets ejer, så klik og kø får samme svar som skærmen.
// Viser kontakten potential_estimate_display det gemte skøn for dette hold? Kun da
// gælder #8878's nye startregler; slukket starter et kig som på main (kontrol 18/12):
// capacity før max_level, og et dubletkald er et afslag. Egne ryttere afvises dog
// altid (ejer 18/12: "man skal aldrig kunne spejde egne ryttere").
function isRescoutVisible(teamId, supabaseClient, clock) {
  return isPotentialEstimateDisplayEnabled(supabaseClient, {
    viewerIsBeta: () => isTeamBeta2176(supabaseClient, teamId), now: () => clock.getTime(),
  });
}

async function hasFadedKnowledge(teamId, riderId, supabaseClient, clock) {
  const [views, steps] = await Promise.all([
    loadPotentialViews(supabaseClient, { teamId, riderIds: [riderId], clock, fillMissing: null }),
    loadFormerRiderSteps(supabaseClient, { teamId, riderIds: [riderId], clock }),
  ]);
  const shown = applyFormerRiderStepsToEstimates({ [riderId]: { potentialView: views.get(riderId) } }, steps);
  return shown[riderId].rescoutable === true;
}

// Priser/varigheder som frontend skal vise — SSOT er SCOUT_JOB_CONFIG i scoutEngine.js.
// #2644: targetDaysPerLevel afløst af targetEtaMinutes (flad ~30 min, uanset niveau —
// se scoutEngine.js' kommentar for den ærlige nattelige-sweep-forbeholdelse).
const JOB_CONFIG_RESPONSE = Object.freeze({
  targetEtaMinutes: SCOUT_JOB_CONFIG.target.etaMinutes,
  targetCostPerLevel: SCOUT_JOB_CONFIG.target.costPerLevel,
  missionDays: SCOUT_JOB_CONFIG.mission.days,
  missionCost: SCOUT_JOB_CONFIG.mission.cost,
});

// Historik pr. spejder (#3203, Discord-løfte 27/7): hvilke ryttere har DENNE
// spejder (staffId) selv afsluttet en målrettet undersøgelse på — kun
// 'target'-opgaver (individuel rytter-efterretning, niveau 1→3). Mission-
// shortlists (nyopdagede ryttere fra en scene-mission) er en anden feature og
// vises allerede holds-bredt i Scouting-central (ShortlistFeed, #2644) — de
// hører ikke til "ryttere DENNE spejder har scoutet" i samme 1:1-forstand.
//
// Knyttet til staff_id, IKKE til om spejderen stadig er ansat (#2649: en
// fyret spejders tidligere rapporter forbliver hans egne, synlige via hans
// profil hvis den stadig kan tilgås). team_id+staff_id filtreres SAMMEN, så
// et fremmed holds staff-id blot giver en tom liste — ingen data-læk mulig.
//
// Samme synligheds-guard som getScoutState (#2644 beslutning 1/4): en rytter
// der er blevet skjult/utilgængelig siden rapporten blev lavet, må ikke lække
// via historikken.
const SCOUT_HISTORY_LIMIT = 50;

export async function loadScoutHistory({ teamId, staffId }, supabaseClient) {
  if (!staffId) return [];
  const { data, error } = await supabaseClient
    .from("scout_assignments")
    .select("id, rider_id, target_level, completed_at")
    .eq("team_id", teamId)
    .eq("staff_id", staffId)
    .eq("kind", "target")
    .eq("status", "completed")
    .order("completed_at", { ascending: false })
    .limit(SCOUT_HISTORY_LIMIT);
  if (error) throw new Error(`scoutAssignmentService: could not load scout history for ${teamId}/${staffId}: ${error.message}`);
  const rows = (data ?? []).map((r) => ({ ...r, kind: "target" }));
  return hydrateCompletedVisibility(supabaseClient, rows);
}

// #2721 — det REELLE gap efter #3369's "TeamScoutHistory"-sektion (audit
// 2026-08-15 flyttede issuet tilbage til claude:todo): frontend-sektionen
// genbrugte `completed` fra getScoutState, som er BEGRÆNSET til 20 rækker OG
// deler den grænse med mission-fund (loadCompletedAssignments, COMPLETED_LIMIT
// ovenfor). Målrettede undersøgelser modner på ~30 min (#2644) — en aktiv
// spiller kan sagtens nå at skubbe sine egne ældre undersøgelser ud af top-20
// i løbet af én session, præcis den "jeg har spejdet nogle ryttere, men kan
// ikke finde dem igen"-oplevelse issuet blev oprettet for. Pr.-scout-historikken
// (#3203, loadScoutHistory ovenfor) undgår allerede fælden ved at bruge sin
// EGEN target-only forespørgsel med et 50-loft; denne funktion giver
// hold-historikken (på tværs af scouts) samme afkobling og samme loft, i
// stedet for at dele completed's blandede 20-cap.
const TEAM_HISTORY_LIMIT = 200; // #9119: Rapporter-tabellen viser alle enkelt-rytter-rapporter

export async function loadTeamScoutHistory(teamId, supabaseClient) {
  const { data, error } = await supabaseClient
    .from("scout_assignments")
    .select("id, rider_id, target_level, completed_at")
    .eq("team_id", teamId)
    .eq("kind", "target")
    .eq("status", "completed")
    .order("completed_at", { ascending: false })
    .limit(TEAM_HISTORY_LIMIT);
  if (error) throw new Error(`scoutAssignmentService: could not load team scout history for ${teamId}: ${error.message}`);
  const rows = (data ?? []).map((r) => ({ ...r, kind: "target" }));
  return hydrateCompletedVisibility(supabaseClient, rows);
}

// {scout, active, completed, teamHistory, capacity, jobConfig} — al frontend-tilstand for Scouting-central.
// #2644 beslutning 2/3: completed-rapporter hydreres med en server-side synligheds-
// guard (scoutReportVisibility.js) FØR de forlader serveren — en rapport må aldrig
// afsløre en rytter der lige nu er skjult/utilgængelig, uanset hvad den var på
// genererings-tidspunktet (#2623-rod-årsagen).
export async function getScoutState(teamId, supabaseClient) {
  // #2644 (ejer-beslutning 18/7): due enkelt-rytter-undersøgelser (~30 min)
  // modnes ved visning — nattesweepet er kun backstop for hold der aldrig
  // åbner siden. Skal ske FØR active/completed loades, så en netop-due
  // undersøgelse dukker op som færdig rapport i samme svar.
  await lazyCompleteDueTargetAssignments({ supabase: supabaseClient, teamId });
  const [scouts, active, completedRaw, teamHistory, perStaff] = await Promise.all([
    loadScouts(teamId, supabaseClient),
    loadActiveAssignments(teamId, supabaseClient),
    loadCompletedAssignments(teamId, supabaseClient),
    loadTeamScoutHistory(teamId, supabaseClient),
    isScoutPerStaffEnabled(supabaseClient),
  ]);
  const completed = await hydrateCompletedVisibility(supabaseClient, completedRaw);
  const scout = scouts[0] ?? { ...DEFAULT_SCOUT };
  if (!perStaff) {
    return { scout, active, completed, teamHistory, capacity: scoutCapacity(scout), jobConfig: JOB_CONFIG_RESPONSE, perStaff: false };
  }
  // #3854: hver spejder med sit eget loft og antal opgaver i gang.
  const list = scouts.length ? scouts : [{ ...DEFAULT_SCOUT }];
  const counts = activeCountByScout(list, active);
  const scoutsOut = list.map((s) => ({
    ...s, capacity: scoutCapacity(s), activeCount: counts.get(s.isDefault ? null : s.id) ?? 0,
  }));
  return {
    scout, scouts: scoutsOut, active, completed, teamHistory,
    capacity: teamScoutCapacity(scouts), jobConfig: JOB_CONFIG_RESPONSE, perStaff: true,
  };
}

// #8878: kigget er allerede i gang (dobbelttryk, to faner, kø + klik). Kalderen får den
// aktive opgave tilbage, som om den lige var startet: ét kig, én betaling, ingen fejl.
function activeLookResult(active, riderId) {
  const row = active.find((a) => a.kind === "target" && a.rider_id === riderId);
  if (!row) return null;
  return {
    ok: true,
    alreadyActive: true,
    assignment: {
      id: row.id, kind: "target", riderId, targetLevel: row.target_level,
      travelCost: row.travel_cost, startedOn: row.started_on, readyOn: row.ready_on,
      readyAt: row.ready_at ?? null,
    },
  };
}

// Et samtidigt kald kom først. Er det samme kig, er dets opgave svaret; ellers gælder
// `refusal`. Intet er indsat eller trukket her. Skal også spørges, når guarden svarer
// "capacity" eller pengene mangler: det første kald kan have taget sidste plads eller krone.
async function lostActiveLookRace(teamId, riderId, supabaseClient, refusal = { ok: false, error: "failed" }) {
  const active = await loadActiveAssignments(teamId, supabaseClient);
  return activeLookResult(active, riderId) ?? refusal;
}

// #8878: modningen melder opgaven færdig, FØR kigget er skrevet (scoutTargetMaturation).
// I det vindue er der intet aktivt kig, men viden ser stadig gammel ud, så et klik ville
// betale for det samme kig igen. Opgaven tæller derfor som i gang, til kigget er skrevet.
// Vinduet er begrænset, så en afbrudt modning aldrig låser rytteren: efter vinduet skriver
// starten selv det betalte kig (findLookBeingRecorded), og der betales aldrig to gange.
const LOOK_RECORDING_WINDOW_MS = 5 * 60_000;

async function findLookBeingRecorded(teamId, riderId, supabaseClient, now) {
  const { data, error } = await supabaseClient
    .from("scout_assignments")
    .select("*")
    .eq("team_id", teamId)
    .eq("rider_id", riderId)
    .eq("kind", "target")
    .eq("status", "completed")
    .order("completed_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`scoutAssignmentService: could not load the latest look for ${teamId}/${riderId}: ${error.message}`);
  const row = data?.[0];
  if (!row) return null;
  // Læses EFTER opgaven: er kigget skrevet imens, ser resten af starten det også.
  const { data: looks, error: lookError } = await supabaseClient
    .from("scout_actions")
    .select("created_at")
    .eq("team_id", teamId)
    .eq("rider_id", riderId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (lookError) throw new Error(`scoutAssignmentService: could not load looks for ${teamId}/${riderId}: ${lookError.message}`);
  const recorded = looks?.[0] != null && Date.parse(looks[0].created_at) >= Date.parse(row.created_at);
  if (recorded) return null;
  // Inden for vinduet skriver modningen formentlig kigget lige nu: det tæller som i gang.
  if (now.getTime() - Date.parse(row.completed_at) < LOOK_RECORDING_WINDOW_MS) return activeLookResult(withReadyAt([row]), riderId);
  // Efter vinduet er modningen gået i stå (genkontrol 18/12): kigget er betalt, så det
  // skrives nu, og starten fortsætter med det skrevne kig (typisk max_level). Rytteren
  // låses aldrig, og der betales aldrig to gange for samme kig.
  // Atomisk (genkontrol 2, 18/12): kun det kald, der flytter completed_at fra den læste
  // værdi, må skrive kigget. Et samtidigt kald finder 0 rækker og ser kigget som i gang.
  // Fejler skrivningen bagefter, er vinduet åbent igen fra det nye tidspunkt, og et
  // senere kald prøver igen.
  const { data: claimed, error: claimError } = await supabaseClient
    .from("scout_assignments")
    .update({ completed_at: now.toISOString() })
    .eq("id", row.id)
    .eq("status", "completed")
    .eq("completed_at", row.completed_at)
    .select("id");
  if (claimError) throw new Error(`scoutAssignmentService: could not claim the look for ${teamId}/${riderId}: ${claimError.message}`);
  if (!claimed?.length) return activeLookResult(withReadyAt([row]), riderId);
  await recordTargetLook({ supabase: supabaseClient, assignment: row, now });
  return null;
}

export async function startTargetAssignment({ teamId, riderId, seasonId }, supabaseClient, now = new Date()) {
  const [scouts, active, balance, perStaff, rescoutOn] = await Promise.all([
    loadScouts(teamId, supabaseClient),
    loadActiveAssignments(teamId, supabaseClient),
    loadTeamBalance(teamId, supabaseClient),
    isScoutPerStaffEnabled(supabaseClient),
    isRescoutVisible(teamId, supabaseClient, now),
  ]);
  // Egne ryttere kan aldrig scoutes (ejer 18/12), uanset kontakten. Først, for et kig,
  // der aldrig kan starte, må ikke svare "capacity" og havne i køen (#9160).
  if (await isOwnRider(teamId, riderId, supabaseClient)) return { ok: false, error: "own_rider" };
  // Et samtidigt kald kom først. Med kontakten tændt er dets opgave svaret (ét kig, én
  // betaling); slukket er det et afslag som på main. Databasens indeks tillader kun ét
  // aktivt kig pr. hold og rytter (2026-12-16-8878-one-active-look-per-rider.sql), så
  // et dubletkald trækker aldrig penge to gange.
  const lostRace = (refusal = { ok: false, error: "failed" }) => (rescoutOn
    ? lostActiveLookRace(teamId, riderId, supabaseClient, refusal)
    : refusal);
  const { maxLevel } = SCOUTING_CONFIG;
  let level;
  let plan;
  if (rescoutOn) {
    const underway = activeLookResult(active, riderId);
    if (underway) return underway;
    // Rækkefølgen er bindende: aktive opgaver, så den netop færdige, så niveau og fald.
    const beingRecorded = await findLookBeingRecorded(teamId, riderId, supabaseClient, now);
    if (beingRecorded) return beingRecorded;
    level = await loadCurrentLevel(teamId, riderId, supabaseClient);
    if (level >= maxLevel && !(await hasFadedKnowledge(teamId, riderId, supabaseClient, now))) {
      return { ok: false, error: "max_level" };
    }
    plan = planAssignmentScout({ perStaff, scouts, active });
    if (!plan.scout) return { ok: false, error: "capacity" };
  } else {
    // Kontakten slukket: som main, capacity før max_level. Et kig, der allerede er i gang
    // på rytteren, også et, modningen er ved at skrive (genkontrol 18/12), er et afslag
    // ("failed"), ikke en succes og aldrig en ny betaling for samme niveau.
    if (await findLookBeingRecorded(teamId, riderId, supabaseClient, now)) return { ok: false, error: "failed" };
    level = await loadCurrentLevel(teamId, riderId, supabaseClient);
    plan = planAssignmentScout({ perStaff, scouts, active });
    if (!plan.scout) return { ok: false, error: "capacity" };
    if (level >= maxLevel) return { ok: false, error: "max_level" };
    if (active.some((a) => a.kind === "target" && a.rider_id === riderId)) return { ok: false, error: "failed" };
  }
  const scout = plan.scout;

  // Et kig er altid ét trin, også når det gentager det øverste niveau (#8878):
  // samme pris og samme varighed.
  const toLevel = Math.min(level + 1, maxLevel);
  const fromLevel = toLevel - 1;
  const cost = travelCostFor("target", { fromLevel, toLevel });
  const guard = canStartAssignment({ activeCount: active.length, capacity: plan.teamCapacity, balance, cost });
  if (!guard.ok) return lostRace({ ok: false, error: guard.reason });
  // #6237: penge låst i auktionsbud må ikke bruges på rejseomkostning.
  const spendIssue = await checkAvailableSpend(supabaseClient, { teamId, balance, cost });
  if (spendIssue) return lostRace({ ok: false, ...spendIssue });

  const startedOn = now.toISOString().slice(0, 10);
  const readyOn = readyDateFor("target", now, { fromLevel, toLevel }).toISOString().slice(0, 10);

  /** @type {import("./marketPurchase2176.ts").ScoutAssignment2176} */
  const assignment2176 = {
    team_id: teamId,
    staff_id: scout.isDefault ? null : scout.id,
    kind: "target",
    rider_id: riderId,
    target_level: toLevel,
    travel_cost: cost,
    started_on: startedOn,
    ready_on: readyOn,
    season_id: seasonId ?? null,
  };
  const travelMetadata2176 = { code: "tx.scoutTravel", params: { kind: "target", riderId, targetLevel: toLevel } };
  let atomic2176;
  try {
    atomic2176 = await createScoutAssignmentBeta2176(supabaseClient, {
      assignment: assignment2176, sourcePath: "scoutAssignmentService.startTargetAssignment", metadata: travelMetadata2176,
    });
  } catch (err) {
    // Samme transaktion som betalingen, så intet er trukket. Alle andre fejl kastes videre.
    if (isActiveLookConflict(err)) return lostRace();
    throw err;
  }
  if (atomic2176?.status === "refused") return lostRace({ ok: false, ...atomic2176.issue });
  // #3854: INSERT går gennem den låste guard (kapacitet tjekkes i samme transaktion).
  // #3548: created_at læses tilbage fra DB'en (ikke fra `now`), så det
  // klar-tidspunkt klienten viser er udledt af PRÆCIS den timestamp
  // lazyCompleteDueTargetAssignments senere måler deadline'en mod.
  const { data: inserted, error: insertError, refused } = atomic2176?.status === "created"
    ? { data: atomic2176.assignment, error: null } : await insertAssignmentGuarded(supabaseClient, assignment2176, plan);
  if (refused) return lostRace({ ok: false, error: refused });
  if (isActiveLookConflict(insertError)) return lostRace();
  if (insertError) throw new Error(`scoutAssignmentService: target insert failed for ${teamId}/${riderId}: ${insertError.message}`);

  const debit = atomic2176?.status === "created" ? atomic2176.debit : await debitTeam(teamId, cost, "scout_travel", null, seasonId, supabaseClient, {
    idempotent: true,
    metadata: travelMetadata2176,
    audit: {
      sourcePath: "scoutAssignmentService.startTargetAssignment",
      // #3198-fund-8: se facilityService.purchaseFacilityUpgrade for baggrund.
      reasonCode: FINANCE_REASON.SCOUT_TRAVEL,
      idempotencyKey: `scout_travel:${teamId}:${inserted.id}`,
    },
  });

  const readyAt = targetReadyAt(inserted.created_at ?? now);

  return {
    ok: true,
    assignment: {
      id: inserted.id, kind: "target", riderId, targetLevel: toLevel,
      travelCost: cost, startedOn, readyOn,
      // #3548: nedtællingen kan starte med det samme efter POST, uden at vente
      // på næste GET /scouting/me.
      readyAt: readyAt ? readyAt.toISOString() : null,
    },
    ...(debit.skipped ? { skipped: true } : {}),
  };
}

// #2644 del 2 (ejer-go 18/7): missioner target'er nu ENTEN kontraktfrie ELLER
// ryttere på andre managers hold — spillerens valg pr. mission, gemt på selve
// mission_criteria (jsonb, ingen migration nødvendig). Navngivet targetPool for
// IKKE at kollidere med criteria.scope (division/country/u23/nm — det EKSISTERENDE
// geografiske/aldersmæssige missions-filter, en helt anden akse). Default
// "free_agents" (bagudkompatibel: gamle assignments uden feltet læses som
// free_agents af scoutMissionMaturation.js' claimAndCompleteMission, #3997).
export const VALID_MISSION_TARGET_POOLS = Object.freeze(["free_agents", "other_teams"]);

export async function startMission({ teamId, criteria, seasonId }, supabaseClient, now = new Date()) {
  const targetPool = criteria?.targetPool ?? "free_agents";
  if (!VALID_MISSION_TARGET_POOLS.includes(targetPool)) {
    return { ok: false, error: "invalid_target_pool" };
  }
  const normalizedCriteria = { ...criteria, targetPool };

  const [scouts, active, balance, perStaff] = await Promise.all([
    loadScouts(teamId, supabaseClient),
    loadActiveAssignments(teamId, supabaseClient),
    loadTeamBalance(teamId, supabaseClient),
    isScoutPerStaffEnabled(supabaseClient),
  ]);
  const plan = planAssignmentScout({ perStaff, scouts, active });
  if (!plan.scout) return { ok: false, error: "capacity" };
  const scout = plan.scout;

  const cost = travelCostFor("mission");
  const guard = canStartAssignment({ activeCount: active.length, capacity: plan.teamCapacity, balance, cost });
  if (!guard.ok) return { ok: false, error: guard.reason };
  // #6237: samme disponibel-saldo-gate som target-stien.
  const spendIssue = await checkAvailableSpend(supabaseClient, { teamId, balance, cost });
  if (spendIssue) return { ok: false, ...spendIssue };

  const startedOn = now.toISOString().slice(0, 10);
  const readyOn = readyDateFor("mission", now).toISOString().slice(0, 10);

  /** @type {import("./marketPurchase2176.ts").ScoutAssignment2176} */
  const assignment2176 = {
    team_id: teamId,
    staff_id: scout.isDefault ? null : scout.id,
    kind: "mission",
    mission_criteria: normalizedCriteria,
    travel_cost: cost,
    started_on: startedOn,
    ready_on: readyOn,
    season_id: seasonId ?? null,
  };
  const travelMetadata2176 = { code: "tx.scoutTravel", params: { kind: "mission", criteria: normalizedCriteria } };
  const atomic2176 = await createScoutAssignmentBeta2176(supabaseClient, {
    assignment: assignment2176, sourcePath: "scoutAssignmentService.startMission", metadata: travelMetadata2176,
  });
  if (atomic2176?.status === "refused") return { ok: false, ...atomic2176.issue };
  // #3854: INSERT går gennem den låste guard (kapacitet tjekkes i samme transaktion).
  // #3997: created_at læses tilbage fra DB'en (samme mønster som
  // startTargetAssignment) — readyAt i svaret er udledt af PRÆCIS den
  // timestamp completeDueMissionAssignments senere måler deadline'en mod.
  const { data: inserted, error: insertError, refused } = atomic2176?.status === "created"
    ? { data: atomic2176.assignment, error: null } : await insertAssignmentGuarded(supabaseClient, assignment2176, plan);
  if (refused) return { ok: false, error: refused };
  if (insertError) throw new Error(`scoutAssignmentService: mission insert failed for ${teamId}: ${insertError.message}`);

  const debit = atomic2176?.status === "created" ? atomic2176.debit : await debitTeam(teamId, cost, "scout_travel", null, seasonId, supabaseClient, {
    idempotent: true,
    metadata: travelMetadata2176,
    audit: {
      sourcePath: "scoutAssignmentService.startMission",
      // #3198-fund-8: se facilityService.purchaseFacilityUpgrade for baggrund.
      reasonCode: FINANCE_REASON.SCOUT_TRAVEL,
      idempotencyKey: `scout_travel:${teamId}:${inserted.id}`,
    },
  });

  const readyAt = missionReadyAt(inserted.created_at ?? now);

  return {
    ok: true,
    assignment: {
      id: inserted.id, kind: "mission", criteria: normalizedCriteria, travelCost: cost, startedOn, readyOn,
      readyAt: readyAt ? readyAt.toISOString() : null,
    },
    ...(debit.skipped ? { skipped: true } : {}),
  };
}

// Ingen refusion v1 (spec-beslutning) — annullering er en ren status-flip.
export async function cancelAssignment({ teamId, assignmentId }, supabaseClient) {
  const { data: assignment, error } = await supabaseClient
    .from("scout_assignments")
    .select("id, status")
    .eq("id", assignmentId)
    .eq("team_id", teamId)
    .maybeSingle();
  if (error) throw new Error(`scoutAssignmentService: could not load assignment ${assignmentId}: ${error.message}`);
  if (!assignment || assignment.status !== "active") return { ok: false, error: "not_found" };

  const { error: updateError } = await supabaseClient
    .from("scout_assignments")
    .update({ status: "cancelled" })
    .eq("id", assignmentId);
  if (updateError) throw new Error(`scoutAssignmentService: cancel failed for ${assignmentId}: ${updateError.message}`);

  return { ok: true };
}
