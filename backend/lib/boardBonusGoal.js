// #4856 · Hvor et ACCEPTERET bonustilbuds ekstra-mål lander.
//
// Rod-årsagen (fundet under #4844): accept-routen skrev ekstra-målet KUN til
// `board_profiles.current_goals` (den gamle tre-planers-model), mens
// Boardroom-siden (#4557/#4844) læser mål fra `board_mandates.goals`. Målet
// blev derfor aldrig vist for spilleren på den nye side — og det er ikke en
// kosmetisk mangel: det er den halvdel af handelen spilleren SKAL kunne se,
// nu hvor pengene allerede er krediteret.
//
// Valget: DOBBELT-SKRIVNING, ikke flytning.
//   * `board_profiles.current_goals` skrives UÆNDRET og ubetinget. Den gamle
//     model er stadig sandheden for penge og satisfaction (BOARD_RULES §6 —
//     mandat-modellen er `beta`), så en flytning ville stille fjerne bonus-
//     målets konsekvens fra sæson-evalueringen.
//   * `board_mandates.goals` skrives OVENI, gated af skrive-gaten
//     (`isBoardMandateModelEnabled(..., { engineWrite: true })`, #4839: `beta`
//     tæller som on for skrivninger, `off` er kill-switch for begge). Med
//     flaget `off` er adfærden dermed bit-for-bit som før; med `beta`/`on`
//     bærer mandatet målet, og Boardroom viser det med `Bonus`-mærkatet
//     (`boardRoom.js`: `isBonus: goal.source === "bonus_offer"`).
//
// Begge skrivninger er idempotente på `bonus_offer_id`: et dobbeltklik eller
// et retry efter net-fejl må ikke give holdet to ekstra-mål for ét tilbud.
// Feltet er ren metadata — `buildGoalKey` (boardGoals.js) er indholdsbaseret
// og ignorerer ekstra felter, og `addGoalMetadata` spreder dem videre.
//
// Baseline-mekanikken (#3574) er flyttet hertil ordret fra api.js: bonus-
// tilbuddets ekstra-mål er en BEHOLDNING (stjerne-ryttere i truppen nu,
// monument-podier i indeværende sæson), så uden en baseline ville et hold der
// allerede kvalificerer sig være "ahead" i samme sekund målet tilføjes.

import { resolveBoardIdentityRiderSelect } from "./boardProfileAbilities9545.js";
import { countTeamStarRiders } from "./boardIdentity.js";
import { loadGoalContextForBoard } from "./boardGoalContext.js";
import { isExpiredSeasonBoundGoal } from "./boardGoals.js";
import { isBoardMandateModelEnabled } from "./boardMandateFlag.js";
import { queryCurrentSeasonActiveMandate } from "./boardMandateEngine.js";
import { readReputationStage, isReputationReadEnabled } from "./reputationFlag.js";

function ensureSupabase(supabase) {
  if (!supabase) throw new Error("supabase client is required");
}

/**
 * Bygger selve mål-objektet. Samme form i BEGGE tabeller — mandatet og
 * profilen skal ikke drifte fra hinanden på feltnavne.
 */
export function buildBonusExtraGoal({ extraGoal, baseline = null, offerId = null, reputationEnabled = false, seasonNumber = null }) {
  return {
    type: extraGoal?.type,
    ...(reputationEnabled && extraGoal?.type === "signature_rider" ? { star_score_basis: "reputation" } : {}),
    target: extraGoal?.target,
    cumulative: false,
    source: "bonus_offer",
    label: extraGoal?.label,
    baseline,
    bonus_offer_id: offerId ?? null,
    // #8118 · Sæsonen målet hører til. Et bonusmål dømmes ved DEN sæsons slut
    // (help: "added to this season's mandate"); preserveExternalGoals bruger
    // stemplet til ikke at bære det med ind i en ny sæsons plan.
    ...(seasonNumber != null && Number.isFinite(Number(seasonNumber)) ? { season_number: Number(seasonNumber) } : {}),
  };
}

/**
 * #8118 · Den aktive sæsons nummer til bonusmålets sæson-stempel. Samme valg
 * som baselinen ovenfor (nyeste aktive sæson). Best-effort: en fejl giver null
 * (intet stempel = adfærden før #8118), aldrig et tabt bonusmål.
 */
export async function loadActiveSeasonNumber({ supabase } = {}) {
  try {
    const { data, error } = await supabase
      .from("seasons")
      .select("id, number")
      .eq("status", "active")
      .order("number", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      console.warn(`  ⚠️  bonus goal: active season lookup failed (#8118): ${error.message}`);
      return null;
    }
    return data?.number != null && Number.isFinite(Number(data.number)) ? Number(data.number) : null;
  } catch (error) {
    // best-effort: et manglende sæson-stempel må aldrig koste spilleren et allerede betalt bonusmål.
    console.warn(`  ⚠️  bonus goal: active season lookup threw (#8118): ${error?.message}`);
    return null;
  }
}

/**
 * #9702 · Sæsonen TILBUDDET gjaldt. Et sæsonslut-tilbud gælder den næste sæson
 * og kan accepteres, før den er aktiv; den aktive sæson på accept-tidspunktet
 * ville da stemple målet med en sæson, der allerede er dømt, og årsmødet ville
 * fjerne det igen.
 *
 *   * Stemplet tilbud: `expires_at_season_id` ER sæsonen.
 *   * Ustemplet tilbud (skiftets hook har ikke kørt endnu): sæsonen efter
 *     planens seneste sæsonslut-snapshot, dog aldrig før den aktive sæson.
 *
 * Best-effort som loadActiveSeasonNumber: kan tilbuddets sæson ikke slås op,
 * bruges den aktive sæson (adfærden før #9702).
 */
export async function loadBonusOfferSeasonNumber({ supabase, offerId } = {}) {
  const toNumber = (value) => (value != null && Number.isFinite(Number(value)) ? Number(value) : null);
  const activeSeasonNumber = await loadActiveSeasonNumber({ supabase });
  if (!offerId) return activeSeasonNumber;
  try {
    const { data: offer, error: offerError } = await supabase
      .from("board_consequences")
      .select("id, expires_at_season_id, source_board_id")
      .eq("id", offerId)
      .maybeSingle();
    if (offerError) throw new Error(offerError.message);

    if (offer?.expires_at_season_id) {
      const { data: season, error } = await supabase
        .from("seasons")
        .select("id, number")
        .eq("id", offer.expires_at_season_id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return toNumber(season?.number) ?? activeSeasonNumber;
    }

    if (offer?.source_board_id) {
      const { data: snapshot, error } = await supabase
        .from("board_plan_snapshots")
        .select("season_number")
        .eq("board_id", offer.source_board_id)
        .order("season_number", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const lastJudged = toNumber(snapshot?.season_number);
      if (lastJudged != null) return Math.max(lastJudged + 1, activeSeasonNumber ?? 0);
    }
  } catch (error) {
    // best-effort: et fejlet opslag må aldrig koste spilleren et allerede betalt bonusmål.
    console.warn(`  ⚠️  bonus goal: offer season lookup failed (#9702): ${error?.message}`);
  }
  return activeSeasonNumber;
}

/**
 * Har et mål-array allerede dette tilbuds ekstra-mål?
 * Ældre rækker (skrevet før #4856) bærer ikke `bonus_offer_id`; for dem falder
 * vi tilbage til type+target+source, så en reparation/retry på et gammelt
 * accepteret tilbud heller ikke dublerer.
 * #10017 · Et udløbet mål fra et andet tilbud er ikke det nye mål, selv om
 * indholdet er ens.
 */
export function hasBonusGoalForOffer(goals, { offerId, extraGoal }) {
  if (!Array.isArray(goals)) return false;
  return goals.some((goal) => {
    if (goal?.source !== "bonus_offer") return false;
    if (offerId && goal?.bonus_offer_id) return goal.bonus_offer_id === offerId;
    if (extraGoal?.season_number != null && isExpiredSeasonBoundGoal(goal, extraGoal.season_number)) return false;
    return goal?.type === extraGoal?.type && goal?.target === extraGoal?.target;
  });
}

/**
 * #3574 · Beholdnings-baseline på accept-tidspunktet. `null` for måltyper der
 * ikke er beholdninger (DNA-tradition-mål bærer aldrig baseline).
 *
 * #8188 · Kun to måltyper kan blive bonus-ekstra-mål (selectBonusExtraGoal i
 * boardConsequences.js): `signature_rider` er en ren beholdning (truppen NU),
 * som både baseline og evaluering måler uden sæsonvindue, så den har ingen
 * vindues-fejl. `monument_podium` er kumulativ over plan-cyklussen, og her
 * SKAL baselinen tælle i præcis samme vindue som visning og evaluering
 * (boardRoom.js, boardGoals.js), ellers trækkes podier fra tidligere sæsoner
 * fra sæsonens podier, og målet står fast på 0. Vinduet er det samme som
 * Boardroom bruger: 1yr-planens `plan_start_season_number`, og mangler den,
 * den aktive sæson (Boardroom falder tilbage til mandatets sæson, som er den
 * aktive).
 */
export async function computeBonusGoalBaseline({
  supabase,
  teamId,
  boardId,
  planStartSeasonNumber = null,
  extraGoal,
  reputationEnabled = false,
  goalSeasonNumber = null,
  loadGoalContext = loadGoalContextForBoard,
} = {}) {
  ensureSupabase(supabase);
  if (extraGoal?.type === "signature_rider") {
    const { data: currentRiders, error } = await supabase
      .from("riders")
      // pagination-safe: ét holds trup er bounded af rostergrænsen (~30-40 ryttere)
      .select(await resolveBoardIdentityRiderSelect(supabase))
      .eq("team_id", teamId);
    if (error) throw new Error(`riders (bonus-offer baseline): ${error.message}`);
    return countTeamStarRiders(currentRiders || [], { reputationEnabled });
  }

  if (extraGoal?.type === "monument_podium") {
    const { data: activeSeason, error } = await supabase
      .from("seasons")
      .select("id, number")
      .eq("status", "active")
      // Samme valg som appendBonusGoalToActiveMandate (#6780): under
      // saesonskiftet kan to saesoner kortvarigt vaere aktive, og maybeSingle
      // ville da fejle og koste holdet ekstra-maalet. Den nyeste vinder.
      .order("number", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`seasons (bonus-offer baseline): ${error.message}`);
    if (!activeSeason?.id) return 0;
    // #9702 · Målets sæson er ikke begyndt: podier fra den aktive sæson ligger
    // uden for målets vindue og må ikke trækkes fra.
    if (goalSeasonNumber != null && activeSeason.number != null && goalSeasonNumber > activeSeason.number) return 0;
    const context = await loadGoalContext({
      supabase,
      teamId,
      boardId,
      currentSeasonId: activeSeason.id,
      planStartSeasonNumber: planStartSeasonNumber ?? activeSeason.number ?? null,
    });
    return context.cumulativeMonumentPodiums ?? 0;
  }

  return null;
}

/**
 * Holdets `completed` 1yr-plan — den række den gamle sti skriver ekstra-målet
 * til, og hvis id + plan-start monument_podium-baselinen måles imod.
 */
export async function loadCompletedOneYearBoard({ supabase, teamId } = {}) {
  ensureSupabase(supabase);
  const { data, error } = await supabase
    .from("board_profiles")
    // #8188 · plan_start_season_number er cyklusvinduets start; uden den
    // tæller baselinen boardets snapshots fra alle tidligere sæsoner.
    .select("id, current_goals, plan_type, plan_start_season_number")
    .eq("team_id", teamId)
    .eq("plan_type", "1yr")
    .eq("negotiation_status", "completed")
    .maybeSingle();
  if (error) throw new Error(`board_profiles lookup failed: ${error.message}`);
  return data ?? null;
}

/**
 * #9702 · Sæsonslut sætter 1yr-planen til `pending` og ruller den frem til næste
 * sæson. Accepteres et tilbud mellem sæsonslut og årsmødets underskrift, findes
 * der ingen `completed` plan, og målet gik tabt, selv om beløbet var udbetalt.
 * Målet lægges i stedet på den ventende række, og underskriften bærer det med
 * (preserveExternalGoals). Kun når planen gælder målets sæson: et mål for en
 * allerede dømt sæson hører ikke til i den næste plan. Er målets sæson ukendt
 * (opslaget fejlede), bruges planen og dens sæson, så målet ikke går tabt (#10017).
 */
export async function loadPendingOneYearBoard({ supabase, teamId, seasonNumber } = {}) {
  ensureSupabase(supabase);
  const { data, error } = await supabase
    .from("board_profiles")
    .select("id, current_goals, plan_type, plan_start_season_number, negotiation_status")
    .eq("team_id", teamId)
    .eq("plan_type", "1yr")
    .eq("negotiation_status", "pending")
    .maybeSingle();
  if (error) throw new Error(`board_profiles pending lookup failed: ${error.message}`);
  const planStart = data?.plan_start_season_number;
  return planStart != null && (seasonNumber == null || Number(planStart) <= Number(seasonNumber)) ? data : null;
}

/**
 * Den gamle sti (uændret adfærd): ekstra-målet på holdets `completed` 1yr-plan.
 * `current_goals` er en JSON-STRENG i `board_profiles` — ikke jsonb som
 * mandatets `goals`.
 */
export async function appendBonusGoalToBoardProfile({ supabase, teamId, goal, offerId, board = undefined } = {}) {
  ensureSupabase(supabase);
  const oneYrBoard = board === undefined
    ? await loadCompletedOneYearBoard({ supabase, teamId })
    : board;
  if (!oneYrBoard) return { written: false, reason: "no_board_profile" };

  const existingGoals = typeof oneYrBoard.current_goals === "string"
    ? JSON.parse(oneYrBoard.current_goals)
    : (oneYrBoard.current_goals || []);

  if (hasBonusGoalForOffer(existingGoals, { offerId, extraGoal: goal })) {
    return { written: false, reason: "already_present", boardId: oneYrBoard.id };
  }

  if (oneYrBoard.negotiation_status === "pending") {
    // #9702 · To forskelle fra den underskrevne plan nedenfor:
    //   * `updated_at` røres ikke. På en ventende plan er den forhandlingens
    //     åbningstid (resolveNegotiationOpenedAt), og et nyt stempel ville
    //     starte fristen forfra.
    //   * Skrivningen gælder kun, så længe planen venter. Er den underskrevet
    //     imens, læses den igen, så de nye mål ikke overskrives af de gamle.
    const { data: updated, error: pendingError } = await supabase.from("board_profiles")
      .update({ current_goals: JSON.stringify([...existingGoals, goal]) })
      .eq("id", oneYrBoard.id)
      .eq("negotiation_status", "pending")
      .select("id");
    if (pendingError) throw new Error(`board_profiles pending goal update failed: ${pendingError.message}`);
    if ((updated || []).length) return { written: true, boardId: oneYrBoard.id };
    return appendBonusGoalToBoardProfile({
      supabase, teamId, goal, offerId, board: await loadCompletedOneYearBoard({ supabase, teamId }),
    });
  }

  const { error: updateError } = await supabase.from("board_profiles")
    .update({
      current_goals: JSON.stringify([...existingGoals, goal]),
      updated_at: new Date().toISOString(),
    })
    .eq("id", oneYrBoard.id);
  if (updateError) throw new Error(`board_profiles goal update failed: ${updateError.message}`);

  return { written: true, boardId: oneYrBoard.id };
}

/**
 * #4856 · Den nye sti: samme ekstra-mål ind i holdets AKTIVE mandat, som er
 * det Boardroom-siden læser. Rækken vælges med præcis samme filter+sortering
 * som `boardRoom.js` bruger (#6773: aktivt mandat for den AKTIVE sæson via
 * `queryCurrentSeasonActiveMandate`), så vi skriver til den række spilleren
 * faktisk får vist, aldrig til et gammelt mandat fra en afsluttet sæson.
 */
// Codex P1 (#6780, runde 3): laase-tokenet skal ALTID rykke frem. Et rent
// ur-tidsstempel kan i samme millisekund skrive det gamle token tilbage, saa
// en anden skriver med det gamle token ogsaa "vinder" og overskriver goals.
// Nyt token = max(nu, gammelt + 1 ms), ligesom closeStaleMandates6773.
export function nextMandateLockToken(previousToken, nowMs = Date.now()) {
  const prevMs = previousToken == null ? Number.NEGATIVE_INFINITY : Date.parse(previousToken);
  const nextMs = Number.isFinite(prevMs) ? Math.max(nowMs, prevMs + 1) : nowMs;
  return new Date(nextMs).toISOString();
}

export async function appendBonusGoalToActiveMandate({ supabase, teamId, goal, offerId } = {}) {
  ensureSupabase(supabase);
  const { data: activeSeason, error: seasonError } = await supabase
    .from("seasons")
    .select("id, number")
    .eq("status", "active")
    // Codex P2 (#6780): under saesonskiftet kan to saesoner kortvarigt vaere
    // aktive. Vaelg den nyeste i stedet for at fejle og falde tilbage til
    // "uden saesonfilter" (som ville ramme det gamle mandat).
    .order("number", { ascending: false })
    .limit(1)
    .maybeSingle();
  // Samme fallback som boardRoom.js: et fejlet sæson-opslag giver nyeste
  // sæsons mandat, ikke et tabt ekstra-mål.
  // #9702 · Et stemplet mål hører til sin egen sæsons mandat, ikke den aktives.
  const seasonNumber = goal?.season_number ?? (seasonError ? null : (activeSeason?.number ?? null));

  // #6773 (Codex P1): optimistisk lås på updated_at. Goals skrives som hele
  // arrayet, så en samtidig skriver (fx reparations-scriptets flytning af
  // bonusmål) ellers kan få sit mål fjernet af vores forældede array. Ved
  // kollision læses mandatet igen; tre forsøg.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const { data: mandate, error } = await queryCurrentSeasonActiveMandate(supabase, {
      teamId,
      seasonNumber,
      select: "id, goals, updated_at",
    });
    if (error) throw new Error(`board_mandates lookup failed: ${error.message}`);
    if (!mandate) return { written: false, reason: "no_active_mandate" };

    // jsonb i skemaet, men vær tolerant: en streng må ikke koste ekstra-målet.
    const existingGoals = Array.isArray(mandate.goals)
      ? mandate.goals
      : (typeof mandate.goals === "string" && mandate.goals.trim() ? JSON.parse(mandate.goals) : []);

    if (hasBonusGoalForOffer(existingGoals, { offerId, extraGoal: goal })) {
      return { written: false, reason: "already_present", mandateId: mandate.id };
    }

    let q = supabase
      .from("board_mandates")
      .update({ goals: [...existingGoals, goal], updated_at: nextMandateLockToken(mandate.updated_at) })
      .eq("id", mandate.id)
      .eq("status", "active");
    q = mandate.updated_at == null ? q.is("updated_at", null) : q.eq("updated_at", mandate.updated_at);
    const { data: updated, error: updateError } = await q.select("id");
    if (updateError) throw new Error(`board_mandates goal update failed: ${updateError.message}`);
    if ((updated || []).length) return { written: true, mandateId: mandate.id };
  }
  throw new Error(`board_mandates goal update lost the optimistic lock 3 times (team ${teamId}, offer ${offerId})`);
}

/**
 * Én indgang for accept-routen: beregn baseline én gang, skriv målet begge
 * steder. Kaster videre — kalderen (api.js) beholder sin best-effort-ramme
 * (#3578: pengene + status er den atomiske kerne, et fejlet mål-skriv må ikke
 * gøre en allerede-krediteret bonus umulig at gennemføre).
 */
export async function applyAcceptedBonusGoal({
  supabase,
  teamId,
  offerId,
  extraGoal,
  loadGoalContext = loadGoalContextForBoard,
  isMandateModelEnabled = isBoardMandateModelEnabled,
  loadSeasonNumber = loadBonusOfferSeasonNumber,
} = {}) {
  ensureSupabase(supabase);
  if (!teamId) throw new Error("teamId is required");
  if (!extraGoal?.type) {
    return {
      goal: null,
      profile: { written: false, reason: "no_extra_goal" },
      mandate: { written: false, reason: "no_extra_goal" },
    };
  }

  // Ét opslag: samme række bærer BÅDE skrivemålet for den gamle sti og det
  // board_id monument_podium-baselinen måles imod (uændret fra api.js).
  const seasonNumber = await loadSeasonNumber({ supabase, offerId });
  const oneYrBoard = await loadCompletedOneYearBoard({ supabase, teamId })
    ?? await loadPendingOneYearBoard({ supabase, teamId, seasonNumber });
  const reputationEnabled = isReputationReadEnabled(await readReputationStage(supabase));

  const baseline = await computeBonusGoalBaseline({
    supabase,
    teamId,
    boardId: oneYrBoard?.id ?? null,
    planStartSeasonNumber: oneYrBoard?.plan_start_season_number ?? null,
    extraGoal,
    reputationEnabled,
    goalSeasonNumber: seasonNumber,
    loadGoalContext,
  });

  const goal = buildBonusExtraGoal({
    extraGoal, baseline, offerId, reputationEnabled,
    // #10017 · Et mål uden sæson tæller aldrig; planens egen sæson er sidste udvej.
    seasonNumber: seasonNumber ?? oneYrBoard?.plan_start_season_number ?? null,
  });

  const profile = await appendBonusGoalToBoardProfile({ supabase, teamId, goal, offerId, board: oneYrBoard });

  // Skrive-gaten (#4839): `beta` tæller som on, `off` slår mandat-skrivningen
  // helt fra — så er adfærden bit-for-bit som før #4856.
  let mandate = { written: false, reason: "flag_off" };
  if (await isMandateModelEnabled(supabase, { engineWrite: true })) {
    mandate = await appendBonusGoalToActiveMandate({ supabase, teamId, goal, offerId });
  }

  // #9702 · Blev årsmødet underskrevet, mens målet blev lagt på den ventende
  // plan, kan underskriften have skrevet planen uden målet. Mandatet har det da
  // allerede (ovenfor); her kommer det tilbage på planen. Ellers sker intet.
  if (oneYrBoard?.negotiation_status === "pending") {
    await appendBonusGoalToBoardProfile({ supabase, teamId, goal, offerId });
  }

  return { goal, profile, mandate };
}

/**
 * #9702 · De accepterede bonusmål på holdets 1-årsplan, som gælder `seasonNumber`.
 * Årsmødets underskrift lægger dem på mandatet, så et mål, der tæller i
 * bestyrelsens dom, også står på listen. Mangler målet sit sæson-stempel, slås
 * sæsonen op på tilbuddet (#10017). Mål for en anden eller ukendt sæson er ikke med.
 */
export async function loadPlanBonusGoals({ supabase, teamId, seasonNumber = null } = {}) {
  ensureSupabase(supabase);
  const { data, error } = await supabase
    .from("board_profiles")
    .select("id, current_goals")
    .eq("team_id", teamId)
    .eq("plan_type", "1yr")
    .maybeSingle();
  if (error) throw new Error(`board_profiles bonus goal lookup failed: ${error.message}`);
  return bonusGoalsForSeason({ supabase, rawGoals: data?.current_goals, seasonNumber });
}

async function bonusGoalsForSeason({ supabase, rawGoals, seasonNumber }) {
  const goals = typeof rawGoals === "string" && rawGoals.trim() ? JSON.parse(rawGoals) : rawGoals;
  if (!Array.isArray(goals)) return [];
  const stamped = await stampBonusGoalsFromOffers({ supabase, goals: goals.filter((goal) => goal?.source === "bonus_offer") });
  return stamped.filter((goal) => goal.season_number != null
    && (seasonNumber == null || Number(goal.season_number) === Number(seasonNumber)));
}

/**
 * #10017 · Giver mål uden sæson-stempel den sæson, deres tilbud gjaldt. Et mål,
 * hvis tilbud eller sæson ikke findes, returneres uden stempel og gælder ikke.
 */
export async function stampBonusGoalsFromOffers({ supabase, goals }) {
  const offerIds = [...new Set(goals.filter((g) => g.season_number == null && g.bonus_offer_id).map((g) => g.bonus_offer_id))];
  if (!offerIds.length) return goals;
  const { data: offers, error } = await supabase
    .from("board_consequences")
    // pagination-safe: ét holds egne accepterede tilbud (højst ét pr. sæson)
    .select("id, expires_at_season_id")
    .in("id", offerIds);
  if (error) throw new Error(`board_consequences bonus goal season lookup failed: ${error.message}`);
  const seasonIds = [...new Set((offers || []).map((o) => o.expires_at_season_id).filter(Boolean))];
  if (!seasonIds.length) return goals;
  const { data: seasons, error: seasonError } = await supabase
    .from("seasons")
    // pagination-safe: højst én sæson pr. tilbud ovenfor
    .select("id, number")
    .in("id", seasonIds);
  if (seasonError) throw new Error(`seasons bonus goal lookup failed: ${seasonError.message}`);
  const numberById = new Map((seasons || []).map((s) => [s.id, s.number]));
  const seasonByOffer = new Map((offers || []).map((o) => [o.id, numberById.get(o.expires_at_season_id)]));
  return goals.map((goal) => {
    const season = goal.season_number == null ? seasonByOffer.get(goal.bonus_offer_id) : null;
    return season == null ? goal : { ...goal, season_number: Number(season) };
  });
}

/**
 * #9702 · Sidste skridt i årsmødets underskrift: planen (det, der dømmes) og
 * mandatet (det, spilleren ser) skal bære de samme bonusmål, også når et tilbud
 * blev accepteret, mens underskriften kørte. Begge skrivninger er idempotente på
 * tilbuddets id, så intet sker, når de allerede er ens.
 */
export async function alignSignedBonusGoals({ supabase, teamId, mandateId, seasonNumber } = {}) {
  ensureSupabase(supabase);
  const planGoals = await loadPlanBonusGoals({ supabase, teamId, seasonNumber });
  const { data: mandate, error } = await supabase
    .from("board_mandates")
    .select("id, goals")
    .eq("id", mandateId)
    .maybeSingle();
  if (error) throw new Error(`board_mandates bonus goal lookup failed: ${error.message}`);
  const mandateGoals = await bonusGoalsForSeason({ supabase, rawGoals: mandate?.goals, seasonNumber });

  const missingFrom = (list) => (goal) => !hasBonusGoalForOffer(list, { offerId: goal.bonus_offer_id, extraGoal: goal });
  for (const goal of planGoals.filter(missingFrom(mandateGoals))) {
    await appendBonusGoalToActiveMandate({ supabase, teamId, goal, offerId: goal.bonus_offer_id });
  }
  for (const goal of mandateGoals.filter(missingFrom(planGoals))) {
    await appendBonusGoalToBoardProfile({ supabase, teamId, goal, offerId: goal.bonus_offer_id });
  }
}
