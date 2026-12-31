/**
 * #4557 S-M2c · Årsmødet — API-facing aggregering + skrive-logik for
 * `GET /board/meeting`, `POST /board/meeting/focus` og
 * `POST /board/meeting/sign` (spec §4.2-§4.8, addendum "stemme-kontrakten").
 * ==========================================================================
 * Routen (routes/api.js) holdes tynd (flag-tjek + auth/team-scoping + fejl-
 * mapping), resten af aggregering/skrivning sker her, samme mønster som
 * `boardRoom.js::buildBoardRoomPayload`. Kaldere: routes/api.js (manager-
 * flowet) og boardMandateAutoAccept.js (cron-fallback, samme `signMandate`).
 *
 * KENDTE, DOKUMENTEREDE FORTOLKNINGER (spec siger ikke alt eksplicit):
 *
 *  1. §4.3 "afslag pakkes som counter" — de eksisterende gates i
 *     `resolveBoardRequest` (satisfaction/overallScore-tærskler) er
 *     BALANCE, ikke tekst, og omgås ALDRIG for kunstigt at tvinge et
 *     "approved" frem. `resolveMeetingRequestOutcome` pakker i stedet SAMME
 *     afslagsårsag som et modtilbud: `counter_kind: "tradeoff"` når
 *     `TRADEOFF_PAYLOADS_BY_REQUEST` kender typen (2 af 4 typer i dag), ellers
 *     `counter_kind: "deferred"` ("bestyrelsen genovervejer næste sæson").
 *     Der findes ALDRIG et rent `outcome: "rejected"` ud af denne funktion.
 *  2. Vision-slot-forslaget (A7, §4.4) regenereres DETERMINISTISK ved både
 *     GET og sign (samme `generateBoardGoals`-kald på samme input) i stedet
 *     for at blive persisteret mellem de to kald — matcher hvordan
 *     `/board/proposal` → `/board/sign` allerede fungerer i dag (forslaget
 *     er ikke skrevet før underskrift). Et hold hvis roster ændrer sig midt i
 *     mødesessionen kan derfor se et let ændret forslag ved sign — samme
 *     afgrænsning som resten af forhandlings-flowet.
 *  3. Fokus-skift ved sign (§9 spørgsmål 4: frit) regenererer mandatets mål
 *     for det NYE fokus server-side, hvis `sign.focus` afviger fra det
 *     foreslåede — en manager der skifter fokus direkte i sign-kaldet uden at
 *     kalde `/board/meeting/focus` først får stadig et korrekt mandat.
 */

import { buildGoalKey, generateBoardGoals, getPlanDuration, preserveExternalGoals } from "./boardGoals.js";
import { readReputationStage, isReputationReadEnabled } from "./reputationFlag.js";
import {
  buildMandateGoalOptions,
  buildMilestoneKey,
  finalizeMandateGoals,
  MandateAdjustmentBudgetError,
} from "./boardMandate.js";
import {
  buildBoardRequestOptions,
  isValidBoardRequestType,
  resolveBoardRequest,
  TRADEOFF_PAYLOADS_BY_REQUEST,
} from "./boardRequests.js";
import { sampleVoiceLine, BoardVoiceEmptyBucketError } from "./boardVoice.js";
import { resolveGoalOwnerArchetypeKey } from "./boardMembers.js";
import { generateBoardMemberNames } from "./boardMandateNames.js";
import { isBoardMandateModelEnabled } from "./boardMandateFlag.js";
import { buildBoardRoomPayload } from "./boardRoom.js";
import { alignSignedBonusGoals, loadPlanBonusGoals } from "./boardBonusGoal.js";
import { isMandateSeasonEnded } from "./boardMandateEngine.js";
import { boardFullRiderSelectFor, isBoardProfileAbilitiesEnabled } from "./boardProfileAbilities9545.js";
import { fetchAllRows } from "./supabasePagination.js";
import { loadSingleActiveSeason } from "./activeSeasonLookup.js";
import { resolveGoalBasis } from "./boardGoalBasis.js";

export class MandateSignConflictError extends Error {
  constructor(message, { errorCode = "board_mandate_sign_conflict" } = {}) {
    super(message);
    this.name = "MandateSignConflictError";
    this.status = 409;
    this.errorCode = errorCode;
  }
}

function ensureSupabase(supabase) {
  if (!supabase?.from) throw new Error("Supabase client is required");
}

/**
 * @param {any} supabase
 * @param {string} teamId
 * @param {any} mandate planen, målene regnes om for (`resolveGoalBasis`)
 */
async function loadMeetingContext(supabase, teamId, mandate) {
  // #9545 · Tændt følger evnerne med, så årsmødet ser samme holdtype som resten af
  // bestyrelsen. Slukket er forespørgslen uændret.
  const abilitiesOn = await isBoardProfileAbilitiesEnabled(supabase);
  const [teamRes, ridersRes, standingRes, membersRes, relationRes] = await Promise.all([
    supabase.from("teams")
      .select("id, division, balance, sponsor_income, team_dna_key, season_1_identity_basis")
      .eq("id", teamId).maybeSingle(),
    supabase.from("riders").select(boardFullRiderSelectFor(abilitiesOn)).eq("team_id", teamId),
    // Den igangværende sæson: afgør kun, hvordan det går nu, når bestyrelsen svarer på
    // en anmodning. Mål regnes aldrig på den (#9950), se `goalStanding` nedenfor.
    supabase.from("season_standings").select("*").eq("team_id", teamId)
      .order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("team_board_members")
      .select("archetype_key, selection_kind, alignment_score, is_chairman")
      .eq("team_id", teamId),
    supabase.from("board_relations").select("*").eq("team_id", teamId).maybeSingle(),
  ]);
  if (teamRes.error) throw new Error(`teams lookup failed: ${teamRes.error.message}`);
  if (relationRes.error) throw new Error(`board_relations lookup failed: ${relationRes.error.message}`);
  // Uden rytterne ville nyt fokus gemme mål for et tomt hold. Slukket er uændret.
  if (abilitiesOn && ridersRes.error) throw new Error(`riders lookup failed: ${ridersRes.error.message}`);

  const riders = ridersRes.error ? [] : (ridersRes.data ?? []);
  const team = teamRes.data ?? null;
  const { goalTeam, goalStanding } = await resolveGoalBasis(supabase, { mandate, teamId, team });
  return {
    // Anmodningerne læser rytterne fra holdet (som POST /board/request). Slukket mangler
    // de som før, så svarene først ændrer sig, når kontakten tændes.
    team: abilitiesOn && team ? { ...team, riders } : team,
    goalTeam: abilitiesOn ? { ...goalTeam, riders } : goalTeam,
    goalStanding,
    riders,
    standing: standingRes.error ? null : (standingRes.data ?? null),
    assignedMembers: membersRes.error ? [] : (membersRes.data ?? []),
    relation: relationRes.data ?? null,
  };
}

/**
 * #6793 · Den aktive sæsons nummer, eller `null` når ingen sæson er aktiv.
 * Genbruger det delte opslag (`loadSingleActiveSeason`), som tåler to samtidigt
 * aktive sæsoner midt i et sæsonskifte. Mandat-læserne herunder filtrerer på
 * dette nummer (BOARD_RULES): et mandat fra en anden sæson må aldrig svare for
 * den aktive. Uden aktiv sæson (mellem sæsoner) falder de tilbage til nyeste.
 */
async function loadActiveSeasonNumber(supabase) {
  const season = await loadSingleActiveSeason(supabase, { select: "id, number", tag: "board-meeting" });
  const number = Number(season?.number);
  return season && Number.isFinite(number) ? number : null;
}

async function loadProposedMandate(supabase, teamId, activeSeasonNumber = null) {
  let query = supabase
    .from("board_mandates")
    .select("*")
    .eq("team_id", teamId)
    .eq("status", "proposed");
  if (activeSeasonNumber != null) query = query.eq("season_number", activeSeasonNumber);
  const { data, error } = await query
    .order("season_number", { ascending: false, nullsFirst: false })
    .order("proposed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`board_mandates lookup failed: ${error.message}`);
  return data ?? null;
}

/**
 * #5755 (reviewer-fund, forud for launch D lørdag 27/9) · Da `{ available: false }`
 * fra `buildBoardMeetingPayload` IKKE skelner mellem "intet mandat nogensinde"
 * (13 menneskehold i prod uden mandat-række, aldrig kørt igennem
 * `proposeNextMandate`) og "mandatet er underskrevet" (status 'active', ikke
 * længere 'proposed'), læste season-start-guiden (frontend/src/lib/
 * seasonStartGuide.js::resolveBoardStartItem) `available:false` som et falsk
 * "udført"-flueben for hold der aldrig har set et mandat-forslag.
 *
 * Ét ekstra opslag (kun ved `available:false`, altså ikke på den varme sti):
 * seneste mandat-række for holdet, UANSET status, for at afgøre ÅRSAGEN.
 *   • ingen række overhovedet          → "no_mandate"  (aldrig proponeret)
 *   • seneste status = 'active'        → "signed"      (underskrevet, intet at handle på)
 *   • seneste status = alt andet       → "no_proposal" (fx 'completed' — mellem
 *     sæsoner, næste forslag ikke genereret endnu)
 */
async function loadLatestMandateStatus(supabase, teamId, activeSeasonNumber = null) {
  let query = supabase
    .from("board_mandates")
    .select("status")
    .eq("team_id", teamId);
  // #6793 · Med en aktiv sæson tæller kun dens mandat: et gammelt `active`
  // mandat fra en tidligere sæson er ikke "underskrevet" for denne sæson.
  if (activeSeasonNumber != null) query = query.eq("season_number", activeSeasonNumber);
  const { data, error } = await query
    .order("season_number", { ascending: false, nullsFirst: false })
    .order("proposed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`board_mandates lookup failed: ${error.message}`);
  if (!data) return "no_mandate";
  return data.status === "active" ? "signed" : "no_proposal";
}

async function loadOpenVisionSlot(supabase, teamId) {
  const { data, error } = await supabase
    .from("board_vision_milestones")
    .select("*")
    .eq("team_id", teamId)
    .eq("slot_open", true)
    .order("evaluated_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`board_vision_milestones lookup failed: ${error.message}`);
  return data ?? null;
}

/**
 * #5840 · Alle holdets milepæls-rækker (uanset status/slot). Unikt indeks
 * `uq_board_vision_milestones_team_key (team_id, milestone_key)` gælder på
 * tværs af status, så erstatningsforslaget skal kende HELE historikken.
 */
async function loadTeamMilestones(supabase, teamId) {
  // Paginér (PostgREST-cap 1000): en afkortet historik kunne gen-vælge en
  // skjult nøgle.
  try {
    return await fetchAllRows(() => supabase
      .from("board_vision_milestones")
      .select("id, milestone_key, goal, status")
      .eq("team_id", teamId)
      .order("id", { ascending: true }));
  } catch (error) {
    throw new Error(`board_vision_milestones lookup failed: ${error.message}`, { cause: error });
  }
}

function milestoneGoalSignature(goal) {
  return `${goal?.type ?? "unknown"}:${goal?.target ?? "na"}`;
}

/**
 * Deterministisk erstatnings-forslag for et tomt vision-slot (A7, §4.4):
 * ÉT mål fra `generateBoardGoals` for slottets `origin`-plantype, mål-sæson =
 * slottets oprindelige sæson hvis den stadig ligger i fremtiden, ellers næste
 * ledige (nuværende sæson + plan-varigheden). SAMME funktion kaldes af både
 * GET (visning) og sign (accept-skrivning) — se modul-headerens fortolkning 2.
 */
export function buildVisionSlotProposal({
  openSlot, focus, team, riders, standing, currentSeasonNumber, existingMilestones = [], reputationEnabled = false,
} = {}) {
  if (!openSlot) return null;
  const origin = openSlot.origin === "5yr" ? "5yr" : "3yr";
  const candidates = generateBoardGoals({ focus, planType: origin, team, riders, standing, reputationEnabled });
  if (!candidates.length) return null;

  const targetSeasonNumber = Number(openSlot.target_season_number) > Number(currentSeasonNumber)
    ? Number(openSlot.target_season_number)
    : Number(currentSeasonNumber) + getPlanDuration(origin);

  // #5840 · Tidlig opfyldelse er tilsigtet (BOARD_RULES §0.1 / A7), så slottets
  // mål-sæson ligger ofte stadig i fremtiden, og samme plantype + samme input
  // gav præcis den milepæl slottet erstatter — samme nøgle → unikt indeks →
  // hele underskriften fejlede. Vælg derfor (a) første kandidat hvis mål
  // (type+target) holdet ikke allerede har som milepæl, ellers (b) første
  // kandidat med et ubrugt nøgle-indeks. Stadig deterministisk: GET og sign
  // ser samme rækker og giver samme forslag.
  const rows = [openSlot, ...(Array.isArray(existingMilestones) ? existingMilestones : [])];
  const usedKeys = new Set(rows.map((m) => m?.milestone_key).filter(Boolean));
  const usedGoals = new Set(rows.filter((m) => m?.goal).map((m) => milestoneGoalSignature(m.goal)));

  const goal = candidates.find((g) => !usedGoals.has(milestoneGoalSignature(g))) || candidates[0];
  let index = 0;
  let milestoneKey = buildMilestoneKey({ origin, goal, targetSeasonNumber, index });
  while (usedKeys.has(milestoneKey)) {
    index += 1;
    milestoneKey = buildMilestoneKey({ origin, goal, targetSeasonNumber, index });
  }

  return {
    replaces_milestone_id: openSlot.id,
    origin,
    goal,
    target_season_number: targetSeasonNumber,
    milestone_key: milestoneKey,
  };
}

/**
 * Spec §4.3: et afslag pakkes ALTID som et modtilbud — se modul-headerens
 * fortolkning 1.
 */
export function resolveMeetingRequestOutcome({
  mandate, relation, requestType, team, standing, context = {},
} = {}) {
  const boardShaped = {
    current_goals: mandate.goals,
    satisfaction: relation?.confidence ?? 50,
    plan_type: "1yr",
    focus: mandate.focus,
    negotiation_status: "completed",
    major_pivot_used_at: null,
  };

  const outcome = resolveBoardRequest({ board: boardShaped, requestType, team, standing, context });
  if (outcome.outcome !== "rejected") {
    return { ...outcome, meeting_outcome: outcome.outcome };
  }

  const tradeoffPayload = TRADEOFF_PAYLOADS_BY_REQUEST[requestType] || null;
  return {
    ...outcome,
    meeting_outcome: "counter",
    counter_kind: tradeoffPayload ? "tradeoff" : "deferred",
    counter_tradeoff_payload: tradeoffPayload,
  };
}

function buildGoalReactions({ mandateId, goal, options, ownerArchetypeKey, teamId, dnaKey, assignedMembers }) {
  if (!ownerArchetypeKey) return { easier: null, stretch: null };
  const goalKey = buildGoalKey(goal);
  const voiceContext = { teamId, dnaKey, members: assignedMembers };

  const reactionFor = (beat, available) => {
    if (!available) return null;
    try {
      const line = sampleVoiceLine({
        beat,
        archetypeKey: ownerArchetypeKey,
        // #4557 · seedet pr. (mandate, mål, valg) — SAMME linje uanset hvor
        // mange gange GET /board/meeting kaldes for dette mandat (addendum
        // "stemme-kontrakten" punkt 3: seed pr. hændelse, ikke pr. visning).
        seed: `${mandateId}:${goalKey}:${beat}`,
        context: voiceContext,
      });
      return { textKey: line.quote_key, textFallback: line.quote_fallback_da, memberName: line.member.navn };
    } catch (err) {
      // Tom bucket for denne (arketype, beat) — degradér til ingen reaktion
      // i stedet for at vælte hele mødet (samme mønster som
      // boardRoom.js::sampleVoiceLineOrNull).
      if (err instanceof BoardVoiceEmptyBucketError) return null;
      throw err;
    }
  };

  return {
    easier: reactionFor("meeting_easier", Boolean(options.easier)),
    stretch: reactionFor("meeting_stretch", Boolean(options.stretch)),
  };
}

/**
 * `GET /board/meeting` (spec §4.8). Returnerer `{ available: false, reason }`
 * når holdet ikke har et mandat i status `proposed` — `reason` (#5755) er
 * "no_mandate" | "signed" | "no_proposal", se `loadLatestMandateStatus`.
 * KONTRAKT for kaldere (frontend/src/lib/seasonStartGuide.js::
 * resolveBoardStartItem): kun `reason === "signed"` må læses som "udført".
 */
export async function buildBoardMeetingPayload({ supabase, teamId } = {}) {
  ensureSupabase(supabase);
  if (!teamId) throw new Error("teamId is required");

  const activeSeasonNumber = await loadActiveSeasonNumber(supabase);
  const mandate = await loadProposedMandate(supabase, teamId, activeSeasonNumber);
  if (!mandate) {
    const reason = await loadLatestMandateStatus(supabase, teamId, activeSeasonNumber);
    return { available: false, reason };
  }

  const { team, riders, standing, goalTeam, goalStanding, assignedMembers, relation } = await loadMeetingContext(supabase, teamId, mandate);
  const reputationEnabled = isReputationReadEnabled(await readReputationStage(supabase));
  const dnaKey = team?.team_dna_key ?? null;
  const fallbackChairmanKey = assignedMembers.find((m) => m.is_chairman)?.archetype_key
    ?? assignedMembers[0]?.archetype_key
    ?? null;
  const namedMembers = generateBoardMemberNames({
    teamId,
    members: assignedMembers.length ? assignedMembers : (fallbackChairmanKey ? [fallbackChairmanKey] : []),
    dnaKey,
  });
  const namesByArchetype = new Map(namedMembers.map((m) => [m.archetype_key, m]));

  const generosity = mandate.source?.negotiation_power?.counteroffer_generosity ?? 1.0;
  const trustTier = mandate.source?.negotiation_power?.trust_tier ?? null;
  const mandateGoals = Array.isArray(mandate.goals) ? mandate.goals : [];

  const goals = mandateGoals.map((goal) => {
    const ownerArchetypeKey = resolveGoalOwnerArchetypeKey({ goal, assignedMembers, fallbackChairmanKey });
    const owner = ownerArchetypeKey ? namesByArchetype.get(ownerArchetypeKey) : null;
    const options = buildMandateGoalOptions(goal, { generosity });
    return {
      goalKey: buildGoalKey(goal),
      ...goal,
      owner: owner ? { archetypeKey: ownerArchetypeKey, name: owner.full_name, initials: owner.initials } : null,
      options,
      reactions: buildGoalReactions({
        mandateId: mandate.id, goal, options, ownerArchetypeKey, teamId, dnaKey, assignedMembers,
      }),
    };
  });

  const requestBoardShaped = {
    current_goals: mandate.goals,
    satisfaction: relation?.confidence ?? 50,
    plan_type: "1yr",
    focus: mandate.focus,
    negotiation_status: "completed",
    major_pivot_used_at: null,
  };
  const requestOptions = mandate.request_used
    ? []
    : buildBoardRequestOptions({ board: requestBoardShaped, context: { requestUsedThisSeason: false, team, standing, reputationEnabled } });

  const openSlot = await loadOpenVisionSlot(supabase, teamId);
  const visionSlot = openSlot
    ? buildVisionSlotProposal({
      openSlot, focus: mandate.focus, team: goalTeam, riders, standing: goalStanding, currentSeasonNumber: mandate.season_number, reputationEnabled,
      existingMilestones: await loadTeamMilestones(supabase, teamId),
    })
    : null;

  return {
    available: true,
    mandate: {
      id: mandate.id,
      seasonNumber: mandate.season_number,
      focus: mandate.focus,
      deadlineAt: mandate.auto_accept_deadline,
      adjustments: { allowed: mandate.adjustments_allowed, used: mandate.adjustments_used },
      trustTier,
      goals,
    },
    request: { options: requestOptions },
    visionSlot,
  };
}

/**
 * `POST /board/meeting/focus` (spec §4.8): regenererer forslaget for et NYT
 * fokus og nulstiller mandatets valg (nye mål = 0 justeringer brugt endnu).
 * Skriver DIREKTE til den `proposed`-mandate-række (før underskrift er
 * mandatet stadig et forslag, ikke en aftale).
 */
export async function regenerateMandateFocus(supabase, { teamId, focus, isBetaTester = false } = {}) {
  ensureSupabase(supabase);
  if (!await isBoardMandateModelEnabled(supabase, { isBetaTester })) return null;

  // #6793 · Samme sæsonvalg som GET /board/meeting: fokus skiftes på det forslag
  // spilleren faktisk ser, aldrig på et gammelt fra en anden sæson.
  const mandate = await loadProposedMandate(supabase, teamId, await loadActiveSeasonNumber(supabase));
  if (!mandate) return { available: false };

  const { riders, goalTeam, goalStanding, assignedMembers } = await loadMeetingContext(supabase, teamId, mandate);
  const reputationEnabled = isReputationReadEnabled(await readReputationStage(supabase));
  const goals = generateBoardGoals({ focus, planType: "1yr", team: goalTeam, riders, standing: goalStanding, assignedMembers, reputationEnabled });

  const { error } = await supabase
    .from("board_mandates")
    .update({ focus, goals, adjustments_used: 0, updated_at: new Date().toISOString() })
    .eq("id", mandate.id)
    .eq("status", "proposed");
  if (error) throw new Error(`board_mandates focus-update failed: ${error.message}`);

  return buildBoardMeetingPayload({ supabase, teamId });
}

/**
 * Dual-write til legacy `board_profiles` 1yr-rækken (spec §4.6) — samme
 * upsert-form som `POST /board/sign` (routes/api.js), så
 * weekend-/sæson-slut-/konsekvens-motoren (som stadig evaluerer
 * `board_profiles`) og #4578-kvitteringerne fortsætter uændret, indtil
 * `BoardPage.jsx` pensioneres (S-M2d).
 */
export async function writeLegacyOneYearBoard(supabase, {
  teamId, seasonId, seasonNumber, focus, goals, team = null, signedVia = "manager",
} = {}) {
  ensureSupabase(supabase);
  const { data: existingBoard, error: existingError } = await supabase
    .from("board_profiles")
    .select("id, satisfaction, budget_modifier, current_goals")
    .eq("team_id", teamId)
    .eq("plan_type", "1yr")
    .maybeSingle();
  if (existingError) throw new Error(`board_profiles lookup failed: ${existingError.message}`);

  // #4865 · Årsmødet genopbygger hele den legacy 1yr-rækkes current_goals fra
  // mandatets mål. Uden preserveExternalGoals ville et accepteret bonustilbuds
  // ekstra-mål (`source: "bonus_offer"`), lagt på DENNE række af en tidligere
  // /board/bonus-goal-accept, blive slettet stiltiende ved næste årsmøde —
  // samme fejl som #4865 målte for /board/sign, bare på et andet kaldested.
  const finalGoals = preserveExternalGoals({
    rebuiltGoals: goals,
    previousGoals: existingBoard?.current_goals ?? [],
    // #8118 · bonusmål fra en tidligere sæson er dømt og følger ikke med.
    seasonNumber,
  });

  const upsertData = {
    team_id: teamId,
    focus,
    plan_type: "1yr",
    current_goals: finalGoals,
    satisfaction: existingBoard?.satisfaction ?? 50,
    budget_modifier: existingBoard?.budget_modifier ?? 1.0,
    negotiation_status: "completed",
    // #5103 · Samme skel som /board/sign + boardAutoAccept.js: onboarding-trin 4
    // (board_plan_set, routes/api.js /me/onboarding-progress) læser negotiated_at,
    // ikke negotiation_status — signMandate's `signedVia` ('manager' vs 'auto_accept',
    // se dens JSDoc) er ALLEREDE det rigtige signal, den blev bare aldrig ført med
    // over i dette dual-write før nu.
    negotiated_at: signedVia === "auto_accept" ? null : new Date().toISOString(),
    plan_start_season_number: seasonNumber,
    plan_end_season_number: seasonNumber,
    plan_start_balance: team?.balance ?? 0,
    plan_start_sponsor_income: team?.sponsor_income ?? 100,
    seasons_completed: 0,
    cumulative_stage_wins: 0,
    cumulative_gc_wins: 0,
    season_id: seasonId ?? null,
    tradeoff_active_until_season_id: null,
    tradeoff_payload: null,
    major_pivot_used_at: null,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase.from("board_profiles")
    .upsert(upsertData, { onConflict: "team_id,plan_type" }).select("id").single();
  if (error) throw new Error(`board_profiles dual-write failed: ${error.message}`);
  return data;
}

/**
 * `POST /board/meeting/sign` (spec §4.5) OG auto-accept-cronen
 * (boardMandateAutoAccept.js — Keep på alt, ingen anmodning). Idempotent på
 * `mandate.id` + status `proposed`: er mandatet allerede `active`, skrives
 * INTET igen — funktionen returnerer bare den friske Boardroom-payload
 * (retry-sikkert). Alt andet end `proposed`/`active` er en konflikt.
 *
 * #4839: manager-stien (API-ruten) er LÆSE-gatet på `isBetaTester` som før —
 * en spiller der ikke må se Boardroom må heller ikke underskrive. Cron-stien
 * sender `engineWrite: true`, så auto-accept virker for alle hold i 'beta'.
 */
// #6780 · Idempotente tilbagerulnings-trin proeves op til 3 gange; returnerer
// den sidste fejl (eller null), saa kalderen kan afgoere om svaret er sikkert.
async function retryRollbackStep(run, attempts = 3) {
  let lastError = null;
  for (let i = 0; i < attempts; i++) {
    const { error } = await run();
    if (!error) return null;
    lastError = error;
  }
  return lastError;
}

export async function signMandate(supabase, {
  teamId,
  mandateId,
  focus = null,
  adjustments = [],
  request = null,
  visionSlot = null,
  now = new Date(),
  isBetaTester = false,
  engineWrite = false,
  signedVia = "manager",
} = {}) {
  ensureSupabase(supabase);
  if (!await isBoardMandateModelEnabled(supabase, { isBetaTester, engineWrite })) return null;
  if (!mandateId) throw new Error("mandateId is required");

  const { data: mandate, error: mandateError } = await supabase
    .from("board_mandates")
    .select("*")
    .eq("id", mandateId)
    .eq("team_id", teamId)
    .maybeSingle();
  if (mandateError) throw new Error(`board_mandates lookup failed: ${mandateError.message}`);
  if (!mandate) throw new MandateSignConflictError("Mandat ikke fundet.", { errorCode: "board_mandate_not_found" });

  // Idempotens (spec §4.5): allerede underskrevet → no-op, returnér frisk payload.
  if (mandate.status === "active") {
    return buildBoardRoomPayload({ supabase, teamId });
  }
  if (mandate.status !== "proposed") {
    throw new MandateSignConflictError(
      `Mandatet kan ikke underskrives fra status "${mandate.status}".`,
      { errorCode: "board_mandate_not_proposed" }
    );
  }
  // #6773 · Et forslag for en afsluttet sæson underskrives aldrig (hverken af
  // manageren eller auto-accept). Før blev sådanne forslag aktive EFTER
  // skiftet og skyggede for næste sæsons mandat.
  if (await isMandateSeasonEnded(supabase, mandate)) {
    throw new MandateSignConflictError(
      "This mandate belongs to a season that has ended.",
      { errorCode: "board_mandate_season_ended" }
    );
  }

  const { team, riders, standing, goalTeam, goalStanding, assignedMembers, relation } = await loadMeetingContext(supabase, teamId, mandate);
  const reputationEnabled = isReputationReadEnabled(await readReputationStage(supabase));

  // #4557 §9 spørgsmål 4 (frit fokus-skift): et sign med et andet fokus end
  // det foreslåede regenererer mandatets mål server-side, så en manager der
  // ikke kaldte /board/meeting/focus først stadig får et korrekt mandat.
  const finalFocus = focus || mandate.focus;
  const baseGoals = finalFocus !== mandate.focus
    ? generateBoardGoals({ focus: finalFocus, planType: "1yr", team: goalTeam, riders, standing: goalStanding, assignedMembers, reputationEnabled })
    : (Array.isArray(mandate.goals) ? mandate.goals : []);

  const generosity = mandate.source?.negotiation_power?.counteroffer_generosity ?? 1.0;

  let finalizedGoals;
  let adjustmentsUsed;
  try {
    const finalized = finalizeMandateGoals({
      goals: baseGoals,
      adjustments,
      generosity,
      adjustmentsAllowed: mandate.adjustments_allowed,
    });
    finalizedGoals = finalized.goals;
    adjustmentsUsed = finalized.adjustments_used;
  } catch (err) {
    if (err instanceof MandateAdjustmentBudgetError) throw err;
    throw err;
  }

  let requestOutcome = null;
  let goalsAfterRequest = finalizedGoals;
  if (request?.type) {
    if (mandate.request_used) {
      throw new MandateSignConflictError(
        "Mandatets årsmøde-anmodning er allerede brugt.",
        { errorCode: "board_mandate_request_already_used" }
      );
    }
    if (!isValidBoardRequestType(request.type)) {
      throw new Error("Invalid request type");
    }
    requestOutcome = resolveMeetingRequestOutcome({
      mandate: { ...mandate, goals: finalizedGoals, focus: finalFocus },
      relation,
      requestType: request.type,
      team,
      standing,
      context: { team, standing, goalTeam, goalStanding, requestUsedThisSeason: false, reputationEnabled },
    });
    if (requestOutcome?.updated_board?.current_goals) {
      goalsAfterRequest = requestOutcome.updated_board.current_goals;
    }
  }

  // #9702 · Et bonusmål, der er accepteret før årsmødet, venter på 1-årsplanen og
  // tæller i bestyrelsens dom. Det lægges på mandatet her, så spilleren også kan
  // se det. Bonusmålet er ikke til forhandling og kommer derfor på efter
  // justeringer og anmodning.
  const signedGoals = preserveExternalGoals({
    rebuiltGoals: goalsAfterRequest,
    previousGoals: await loadPlanBonusGoals({ supabase, teamId, seasonNumber: mandate.season_number }),
    seasonNumber: mandate.season_number,
  });

  // A7 vision-slot (§4.4): accept opretter milepælen + lukker slottet,
  // decline lukker kun slottet. Regenereret deterministisk — se modul-
  // headerens fortolkning 2.
  let visionSlotOutcome = null;
  let openVisionSlotId = null;
  if (visionSlot != null) {
    const openSlot = await loadOpenVisionSlot(supabase, teamId);
    if (openSlot) {
      openVisionSlotId = openSlot.id;
      const proposal = buildVisionSlotProposal({
        openSlot, focus: finalFocus, team: goalTeam, riders, standing: goalStanding, currentSeasonNumber: mandate.season_number, reputationEnabled,
        existingMilestones: await loadTeamMilestones(supabase, teamId),
      });
      // #5840 (CodeRabbit) · Luk slottet BETINGET først: kun det kald der
      // flipper slot_open true→false må skrive erstatningen. Et samtidigt sign
      // får 0 rækker og en 409 (genforsøg rammer idempotens-stien, når
      // vinderen har sat mandatet active). Fejler insert bagefter, genåbnes
      // slottet, så et genforsøg starter fra en ren tilstand — ingen
      // halv-skrevet erstatning ved siden af et åbent slot.
      const { data: claimed, error: claimError } = await supabase
        .from("board_vision_milestones")
        .update({ slot_open: false, updated_at: new Date().toISOString() })
        .eq("id", openSlot.id)
        .eq("slot_open", true)
        .select("id");
      if (claimError) throw new Error(`board_vision_milestones close-slot failed: ${claimError.message}`);
      if (!claimed?.length) {
        throw new MandateSignConflictError("Vision slot already answered.", { errorCode: "board_mandate_sign_conflict" });
      }

      if (proposal && visionSlot.accept) {
        const { error: insertError } = await supabase.from("board_vision_milestones").insert({
          team_id: teamId,
          milestone_key: proposal.milestone_key,
          goal: proposal.goal,
          target_season_number: proposal.target_season_number,
          origin: proposal.origin,
          weight: 1.0,
          is_headline: true,
          status: "pending",
        });
        if (insertError) {
          const { error: reopenError } = await supabase
            .from("board_vision_milestones")
            .update({ slot_open: true, updated_at: new Date().toISOString() })
            .eq("id", openSlot.id);
          if (reopenError) {
            console.error(`  ⚠️  board_vision_milestones reopen-slot failed for ${openSlot.id}: ${reopenError.message}`);
          }
          if (insertError.code === "23505") {
            throw new MandateSignConflictError("Vision milestone already exists.", { errorCode: "board_mandate_sign_conflict" });
          }
          throw new Error(`board_vision_milestones insert failed: ${insertError.message}`);
        }
        visionSlotOutcome = { accepted: true, milestone_key: proposal.milestone_key };
      } else {
        visionSlotOutcome = { accepted: false };
      }
    }
  }

  const nowIso = now.toISOString();
  const { data: signedRows, error: updateError } = await supabase
    .from("board_mandates")
    .update({
      status: "active",
      focus: finalFocus,
      goals: signedGoals,
      adjustments_used: adjustmentsUsed,
      request_used: Boolean(request?.type),
      signed_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", mandateId)
    .eq("status", "proposed")
    .select("id");
  if (updateError) throw new Error(`board_mandates sign-update failed: ${updateError.message}`);
  // #5840 (CodeRabbit) · 0 rækker = et samtidigt sign vandt den betingede
  // opdatering. Stop FØR kvitteringer og legacy dual-write, så sideeffekterne
  // kun skrives én gang; svar som idempotens-stien ovenfor.
  if (!signedRows?.length) {
    // Codex P1 (#6780): forslaget blev lukket (fx lapsed af saesonskiftet)
    // mellem tjekket og opdateringen. Vision-slot-aendringerne fra DETTE kald
    // rulles tilbage, saa et mandat der ikke blev underskrevet, ikke efterlader
    // en ny milepael eller et lukket slot. (Et samtidigt sign kan ikke naa hertil:
    // det taber allerede slot-claimet ovenfor med 409.)
    // Codex P1 (#6780, runde 2): en fejlet tilbagerulning maa aldrig svare
    // "succes". Hvert trin proeves op til 3 gange (begge er idempotente); lykkes
    // det ikke, kastes en fejl med team/slot/noegle, saa den lander i Sentry og
    // kan repareres, i stedet for at spilleren stille mister sit aabne slot.
    if (visionSlotOutcome && openVisionSlotId) {
      const failures = [];
      if (visionSlotOutcome.accepted && visionSlotOutcome.milestone_key) {
        const delError = await retryRollbackStep(() => supabase
          .from("board_vision_milestones")
          .delete()
          .eq("team_id", teamId)
          .eq("milestone_key", visionSlotOutcome.milestone_key)
          .eq("status", "pending"));
        if (delError) failures.push(`delete milestone ${visionSlotOutcome.milestone_key}: ${delError.message}`);
      }
      const reopenError = await retryRollbackStep(() => supabase
        .from("board_vision_milestones")
        .update({ slot_open: true, updated_at: new Date().toISOString() })
        .eq("id", openVisionSlotId));
      if (reopenError) failures.push(`reopen slot ${openVisionSlotId}: ${reopenError.message}`);
      if (failures.length) {
        throw new Error(`board_vision_milestones rollback incomplete for team ${teamId} (mandate ${mandateId} was not signed): ${failures.join("; ")}`);
      }
    }
    // Codex P2 (#6780): kun et samtidigt sign, der gjorde mandatet aktivt, er
    // en succes. Blev det lapsed imens, svares der konflikt, saa auto-accept
    // ikke melder "underskrevet for dig" om et mandat der aldrig blev det.
    const { data: after, error: reReadError } = await supabase
      .from("board_mandates")
      .select("status")
      .eq("id", mandateId)
      .maybeSingle();
    if (reReadError) throw new Error(`board_mandates re-read failed: ${reReadError.message}`);
    if (after?.status !== "active") {
      throw new MandateSignConflictError(
        `Mandatet kan ikke underskrives fra status "${after?.status ?? "ukendt"}".`,
        { errorCode: "board_mandate_not_proposed" }
      );
    }
    return buildBoardRoomPayload({ supabase, teamId });
  }

  // Kvitteringer (spec §4.5 + addendum "stemme-kontrakten"): formandens
  // meeting_keep-linje som beat for selve underskriften, + evt.
  // request.*-kvittering. satisfaction_delta=0 — underskrift flytter ikke
  // confidence i sig selv, kun den efterfølgende sæson gør.
  // #4557 · Kvitteringen bærer KUN kendte board_satisfaction_events-kolonner
  // (samme disciplin som boardMandateEngine.js::persistConfidenceChange) —
  // ingen ny "hvem sagde det"-kolonne. `reason_category: "mandate.signed"`/
  // `"mandate.auto_signed"` er registreret i boardRoom.js's
  // `CHAIRMAN_BEAT_BY_REASON` → beat `meeting_keep`, så Boardroom-payloaden
  // denne funktion returnerer NEDENFOR selv genfinder formandens linje
  // (samme mønster som milepæls-kvitteringerne, #4578) — ingen dobbelt-kilde.
  // #5359 · `board_satisfaction_events.season_id` er NOT NULL (samme kolonne
  // persistConfidenceChange altid har udfyldt). Begge kvitteringer nedenfor
  // manglede den, så hver underskrift på et hold med relation + formand
  // fejlede EFTER mandatet var sat active — dual-write + svar blev sprunget over.
  const chairmanKey = assignedMembers.find((m) => m.is_chairman)?.archetype_key
    ?? assignedMembers[0]?.archetype_key
    ?? null;
  const confidenceNow = relation?.confidence ?? 50;
  if (chairmanKey && relation) {
    const { error: signedReceiptError } = await supabase.from("board_satisfaction_events").insert({
      team_id: teamId,
      mandate_id: mandateId,
      season_id: mandate.season_id,
      satisfaction_before: confidenceNow,
      satisfaction_after: confidenceNow,
      satisfaction_delta: 0,
      goals_met: 0,
      goals_total: signedGoals.length,
      reason_category: signedVia === "auto_accept" ? "mandate.auto_signed" : "mandate.signed",
    });
    // "kvittering for alt" (spec §2): en manglende kvittering er en RIGTIG
    // fejl, ikke en logline, samme princip som persistConfidenceChange.
    if (signedReceiptError) throw new Error(`board_satisfaction_events (mandate.signed) insert failed: ${signedReceiptError.message}`);
  }
  if (requestOutcome && relation) {
    const { error: requestReceiptError } = await supabase.from("board_satisfaction_events").insert({
      team_id: teamId,
      mandate_id: mandateId,
      season_id: mandate.season_id,
      satisfaction_before: confidenceNow,
      satisfaction_after: confidenceNow,
      satisfaction_delta: 0,
      goals_met: 0,
      goals_total: 0,
      reason_category: `request.${requestOutcome.meeting_outcome}`,
    });
    if (requestReceiptError) throw new Error(`board_satisfaction_events (request) insert failed: ${requestReceiptError.message}`);
  }

  // Dual-write (§4.6): legacy-motoren må aldrig stå uden en 1yr-plan at evaluere.
  await writeLegacyOneYearBoard(supabase, {
    teamId,
    seasonId: mandate.season_id ?? null,
    seasonNumber: mandate.season_number,
    focus: finalFocus,
    goals: signedGoals,
    team,
    signedVia,
  });
  await alignSignedBonusGoals({ supabase, teamId, mandateId, seasonNumber: mandate.season_number });

  const payload = await buildBoardRoomPayload({ supabase, teamId });
  return { ...payload, request_outcome: requestOutcome, vision_slot_outcome: visionSlotOutcome };
}
