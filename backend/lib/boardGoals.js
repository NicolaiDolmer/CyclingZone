import {
  PLAN_DURATIONS,
  PLAN_PENALTY_MODIFIERS,
  GOAL_METADATA_BY_TYPE,
  DIVISION_SQUAD_LIMITS,
} from "./boardConstants.js";
import {
  deriveTeamIdentityProfile,
  deriveBoardPersonality,
  getDivisionSquadLimits,
  normalizeBoardRider,
  getStarProfileGoalPressure,
  getStarProfileSponsorPressure,
  calculateRiderStarScore,
  getStarRiderScoreThreshold,
  countTeamStarRiders,
} from "./boardIdentity.js";
import { readBoardAbilities } from "./boardProfileAbilities9545.js";
import { isU25ForSeason } from "./riderSeasonAge.js";
import { isSeniorSquadRider } from "./squads.js";
import { applyDnaWeightingToGoals, buildDnaTraditionGoal } from "./boardClubDna.js";
import { stampGoalsOwners } from "./boardMembers.js";
import {
  clamp,
  clampToStep,
  roundNumber,
  safeJsonParse,
  scoreHigherBetter,
  scoreLowerBetter,
  scoreFinanceHealthGoal,
} from "./boardUtils.js";

export function getPlanDuration(planType) {
  return PLAN_DURATIONS[planType] ?? 1;
}

// #4578 · Stabil mål-nøgle UDEN id. Prod-fund (2/9): mål i board_mandates.goals[]
// har ALDRIG haft id'er — issue #4578 antog fejlagtigt "stabile id'er", det
// holder ikke. Nøglen er indholdsbaseret (type + target + nationality_code +
// race_scope + cumulative), deterministisk og uafhængig af felt-rækkefølge og
// ekstra felter på mål-objektet (fx satisfaction_bonus/label/category må gerne
// variere uden at nøglen ændrer sig). Målt mod prod: 0 dubletter blandt de 237
// aktive mandater på denne nøgle.
//
// Bevidst: et forhandlet mål med et NYT target giver en NY nøgle — en
// genforhandling af et mål ER et nyt mål i kvitterings-forstand (dets
// historik/bevægelser starter forfra), ikke en fortsættelse af det gamle måls
// historik. Bruges BÅDE når motoren skriver mål-tilstande (boardMandateEngine.js)
// og når boardRoom.js læser dem tilbage — samme nøgle begge steder er hele
// pointen.
export function buildGoalKey(goal = {}) {
  const type = goal?.type ?? "";
  const target = goal?.target ?? "";
  const nationalityCode = goal?.nationality_code ?? "";
  const raceScope = goal?.race_scope ?? "";
  const cumulative = goal?.cumulative ? 1 : 0;
  return `${type}|${target}|${nationalityCode}|${raceScope}|${cumulative}`;
}

// #5618 · Samme identitet som buildGoalKey, men UDEN target. buildGoalKey
// inkluderer target med vilje (en genforhandling starter måls kvitterings-
// historik forfra, se kommentaren ovenfor) — men det betyder den ALDRIG kan
// bruges til at genfinde "samme mål" hen over en target-ændring. Det er
// præcis hvad reconcileMandateGoalsWithLegacyBoard (boardMandate.js) skal
// gøre: finde det mandat-mål der SVARER til et legacy-forhandlet mål, selvom
// target er ændret siden mandatet sidst blev skrevet.
export function buildGoalIdentityKey(goal = {}) {
  const type = goal?.type ?? "";
  const nationalityCode = goal?.nationality_code ?? "";
  const raceScope = goal?.race_scope ?? "";
  const cumulative = goal?.cumulative ? 1 : 0;
  return `${type}|${nationalityCode}|${raceScope}|${cumulative}`;
}

export function parseBoardGoals(rawGoals) {
  const parsedGoals = Array.isArray(rawGoals)
    ? rawGoals
    : typeof rawGoals === "string" && rawGoals.trim()
      ? safeJsonParse(rawGoals, [])
      : [];

  return parsedGoals.map((goal) => addGoalMetadata(goal));
}

export function generateBoardGoals({
  focus = "balanced",
  planType = "1yr",
  team = null,
  riders = [],
  standing = null,
  // #3514 S-M2a · Opt-in mål-ejerskab (addendum "Stemme-kontrakten" punkt 1).
  // Sendes IKKE af eksisterende kaldere i dag (bagudkompatibelt no-op), men
  // en kalder der har teamets team_board_members ved hånden kan sende dem
  // ind for at få `owner_archetype_key` stemplet på hvert genereret mål ÉN
  // gang. Se boardMembers.js::stampGoalOwner for kontrakten.
  assignedMembers = null,
  reputationEnabled = false,
} = {}) {
  const planDuration = getPlanDuration(planType);
  const isMultiYear = planDuration > 1;
  const penaltyModifier = PLAN_PENALTY_MODIFIERS[planType] || 1.0;
  const riderPool = Array.isArray(riders) && riders.length
    ? riders
    : Array.isArray(team?.riders)
      ? team.riders
      : [];
  const division = normalizeDivisionForGoals(team?.division ?? standing?.division);
  const useDynamicTargets = division != null || riderPool.length > 0 || standing?.rank_in_division != null;
  const identityProfile = useDynamicTargets
    ? deriveTeamIdentityProfile({ team, riders: riderPool, standing, reputationEnabled })
    : null;
  const squadLimits = identityProfile?.squad_limits || (division != null ? getDivisionSquadLimits(division) : null);

  const youthRankingTarget = useDynamicTargets
    ? getDynamicRankingTarget({
      baseTarget: 5,
      focus: "youth_development",
      division,
      standing,
      identityProfile,
    })
    : 5;
  const starRankingTarget = useDynamicTargets
    ? getDynamicRankingTarget({
      baseTarget: 3,
      focus: "star_signing",
      division,
      standing,
      identityProfile,
    })
    : 3;
  const balancedRankingTarget = useDynamicTargets
    ? getDynamicRankingTarget({
      baseTarget: 4,
      focus: "balanced",
      division,
      standing,
      identityProfile,
    })
    : 4;
  const youthStageWinsTarget = useDynamicTargets
    ? getDynamicStageWinsTarget({
      baseTarget: isMultiYear ? Math.round(planDuration * 0.8) : 1,
      focus: "youth_development",
      planDuration,
      isMultiYear,
      standing,
      identityProfile,
    })
    : (isMultiYear ? Math.round(planDuration * 0.8) : 1);
  const starGcWinsTarget = useDynamicTargets
    ? getDynamicGcWinsTarget({
      baseTarget: isMultiYear ? Math.max(1, Math.round(planDuration * 0.6)) : 1,
      planDuration,
      isMultiYear,
      identityProfile,
    })
    : (isMultiYear ? Math.max(1, Math.round(planDuration * 0.6)) : 1);
  const balancedStageTarget = useDynamicTargets
    ? getDynamicStageWinsTarget({
      baseTarget: isMultiYear ? Math.round(2 * planDuration * 0.7) : 2,
      focus: "balanced",
      planDuration,
      isMultiYear,
      standing,
      identityProfile,
    })
    : (isMultiYear ? Math.round(2 * planDuration * 0.7) : 2);
  const youthU25Target = useDynamicTargets
    ? getDynamicU25Target({
      planDuration,
      division,
      identityProfile,
    })
    : 5;
  const starMinRidersTarget = useDynamicTargets
    ? getDynamicMinRiderTarget({
      focus: "star_signing",
      identityProfile,
    })
    : 20;
  const balancedMinRidersTarget = useDynamicTargets
    ? getDynamicMinRiderTarget({
      focus: "balanced",
      identityProfile,
    })
    : 15;
  const balancedNationalIdentityGoal = useDynamicTargets
    ? buildNationalIdentityGoal({ identityProfile })
    : null;
  const sponsorGrowthTarget = useDynamicTargets
    ? getDynamicSponsorGrowthTarget({
      baseTarget: isMultiYear ? planDuration * 5 : 10,
      focus: "star_signing",
      planDuration,
      division,
      standing,
      team,
      identityProfile,
    })
    : (isMultiYear ? planDuration * 5 : 10);

  const baseGoals = {
    youth_development: [
      {
        type: "min_u25_riders",
        target: youthU25Target,
        label: `Min. ${youthU25Target} U25-ryttere pa holdet`,
        satisfaction_bonus: 15,
        satisfaction_penalty: 10,
      },
      {
        type: "top_n_finish",
        target: youthRankingTarget,
        label: isMultiYear
          ? `Top ${youthRankingTarget} i divisionen ved planens afslutning`
          : `Top ${youthRankingTarget} i divisionen`,
        satisfaction_bonus: 10,
        satisfaction_penalty: 5,
      },
      {
        type: "stage_wins",
        target: youthStageWinsTarget,
        label: isMultiYear
          ? `Mindst ${youthStageWinsTarget} sejre over planperioden`
          : `Mindst ${youthStageWinsTarget} sejr${youthStageWinsTarget !== 1 ? "e" : ""}`,
        cumulative: isMultiYear,
        satisfaction_bonus: 20,
        satisfaction_penalty: 0,
      },
      {
        type: "no_outstanding_debt",
        target: 0,
        label: "Positiv nettostilling ved saesonslut",
        satisfaction_bonus: 12,
        satisfaction_penalty: 8,
      },
      // #1137 · gnsn. U25-udvikling/sæson, målt i ability-points (progressions-motoren
      // udvikler abilities, ikke PCM-stats). Target kalibreret til ability-rummet:
      // preview viste median U25 ability-sum-vækst ~+17/sæson, så 8 kræver reel
      // ungdomsudvikling uden at være trivielt. Ejer-justerbart mod board-dynamik.
      {
        type: "u25_development_delta",
        target: 8,
        label: "Gennemsnitlig U25-udvikling >= 8 points/sæson",
        satisfaction_bonus: 18,
        satisfaction_penalty: 8,
      },
    ],
    star_signing: [
      {
        type: "top_n_finish",
        target: starRankingTarget,
        label: isMultiYear
          ? `Top ${starRankingTarget} i divisionen ved planens afslutning`
          : `Top ${starRankingTarget} i divisionen`,
        satisfaction_bonus: 20,
        satisfaction_penalty: 15,
      },
      {
        type: "gc_wins",
        target: starGcWinsTarget,
        label: isMultiYear
          ? `Mindst ${starGcWinsTarget} samlede sejre over planperioden`
          : starGcWinsTarget === 1
            ? "Mindst 1 samlet sejr"
            : `Mindst ${starGcWinsTarget} samlede sejre`,
        cumulative: isMultiYear,
        satisfaction_bonus: 25,
        satisfaction_penalty: 10,
      },
      {
        type: "min_riders",
        target: starMinRidersTarget,
        label: `Hold pa min. ${starMinRidersTarget} ryttere`,
        min_target: squadLimits?.min ?? 5,
        max_target: squadLimits?.max ?? null,
        satisfaction_bonus: 5,
        satisfaction_penalty: 10,
      },
      {
        type: "sponsor_growth",
        target: sponsorGrowthTarget,
        label: isMultiYear
          ? `Sponsor-indkomst vokset med ${sponsorGrowthTarget}% over planperioden`
          : `Sponsor-indkomst vokset med ${sponsorGrowthTarget}%`,
        satisfaction_bonus: 15,
        satisfaction_penalty: 10,
      },
      // S-02d · Q-batch 1B Q13: 1 rytter med højt omdømme.
      // #815: player-facing = "omdømme/renown" (IKKE "stjerne" — det kolliderede med
      // potentiale-stjernerne og var hele forvirringen).
      // #3141 · Tærsklen er board-kortets star-score (popularity+UCI >= 68,
      // boardIdentity.STAR_RIDER_SCORE_THRESHOLD) — SAMME kriterium som
      // "bestyrelsen anerkender N stjerne-ryttere" — forklares i goalHelp (frontend).
      {
        type: "signature_rider",
        target: 1,
        label: "Mindst 1 rytter med højt omdømme",
        label_key: "goal.signatureRider",
        satisfaction_bonus: 18,
        satisfaction_penalty: 10,
      },
    ],
    balanced: [
      {
        type: "top_n_finish",
        target: balancedRankingTarget,
        label: isMultiYear
          ? `Top ${balancedRankingTarget} i divisionen ved planens afslutning`
          : `Top ${balancedRankingTarget} i divisionen`,
        satisfaction_bonus: 15,
        satisfaction_penalty: 8,
      },
      balancedNationalIdentityGoal || {
        type: "min_riders",
        target: balancedMinRidersTarget,
        label: `Hold pa min. ${balancedMinRidersTarget} ryttere`,
        min_target: squadLimits?.min ?? 5,
        max_target: squadLimits?.max ?? null,
        satisfaction_bonus: 5,
        satisfaction_penalty: 10,
      },
      {
        type: "stage_wins",
        target: balancedStageTarget,
        label: isMultiYear
          ? `Mindst ${balancedStageTarget} sejre over planperioden`
          : `Mindst ${balancedStageTarget} sejr${balancedStageTarget !== 1 ? "e" : ""}`,
        cumulative: isMultiYear,
        satisfaction_bonus: 10,
        satisfaction_penalty: 5,
      },
      {
        type: "no_outstanding_debt",
        target: 0,
        label: "Positiv nettostilling ved saesonslut",
        satisfaction_bonus: 12,
        satisfaction_penalty: 8,
      },
      // S-02d · Q-F: slut foran mindst 3 andre managers i divisionen
      {
        type: "relative_rank",
        target: 3,
        label: "Slut foran mindst 3 andre managere i divisionen",
        satisfaction_bonus: 12,
        satisfaction_penalty: 8,
      },
    ],
  };

  const selectedGoals = (baseGoals[focus] || baseGoals.balanced)
    // #57 · u25_development_delta kan aldrig evalueres på en 1-årig plan: den
    // kræver et plan-start-snapshot som baseline (delta = (current_avg −
    // plan_start_avg) / seasons_completed), men en 1yr-plan (= 1 sæson) har aldrig
    // et tidligere snapshot → målet returnerer altid awaiting_data. Hold det ude
    // af 1yr-pakker (kun multi-year, hvor en baseline findes).
    .filter((goal) => isMultiYear || goal.type !== "u25_development_delta")
    // #1267 · sponsor_growth kan ikke påvirkes inden for én sæson: sponsor_income
    // ændres kun ved sæson-skift (via budget_modifier), så plan_start ==
    // current hele 1yr-planen → vækst = 0 % → målet scorer altid 0 og nuller
    // economy-kategorien (eneste economy-mål i star_signing). Det var den anden
    // strukturelle driver bag den høje konsekvens-rate (#1187-B). Beholdes på
    // multi-year-planer, hvor sponsor-indkomsten reelt kan vokse over sæsoner.
    .filter((goal) => isMultiYear || goal.type !== "sponsor_growth");
  const enrichedGoals = selectedGoals.map((goal) => addGoalMetadata({
    ...goal,
    ...(reputationEnabled && goal.type === "signature_rider" ? { star_score_basis: "reputation" } : {}),
    satisfaction_penalty: Math.round(goal.satisfaction_penalty * penaltyModifier),
  }));
  return assignedMembers ? stampGoalsOwners(enrichedGoals, { assignedMembers }) : enrichedGoals;
}

// #1234 · Returnerer den forhandlede (lempede) variant af et mål — eller NULL
// når målet ikke reelt kan lempes. Før kunne binære/minimums-mål
// (no_outstanding_debt, monument_podium/signature_rider på target=1, samt alle
// typer hvis relax-formel rammer sit gulv) "forhandles" til et IDENTISK target
// med halveret satisfaction_penalty — en gratis no-op-rabat. Null betyder:
// ingen negotiation-option i forslaget (frontend disabler knappen, #864),
// finalizeBoardGoals falder tilbage til originalen, og
// inferNegotiationIndexesFromGoals afviser payloads der påstår forhandling.
export function buildNegotiatedGoal(goal) {
  const enrichedGoal = addGoalMetadata(goal);
  const relaxed = relaxGoalTarget(enrichedGoal);

  // Ingen reel lempelse mulig → ingen forhandlings-option.
  if (!relaxed || relaxed.target === enrichedGoal.target) return null;

  return addGoalMetadata({
    ...enrichedGoal,
    target: relaxed.target,
    label: relaxed.label,
    satisfaction_penalty: Math.round(enrichedGoal.satisfaction_penalty * 0.5),
    negotiated: true,
  });
}

// Beregner det lempede target pr. mål-type. Returnerer null for typer der
// aldrig kan lempes (binære mål + ukendte typer). Et target identisk med
// originalen (relax-formlen ramte sit gulv) filtreres af buildNegotiatedGoal.
function relaxGoalTarget(enrichedGoal) {
  switch (enrichedGoal.type) {
    case "top_n_finish": {
      const target = enrichedGoal.target + 2;
      return { target, label: `Top ${target} i divisionen` };
    }
    case "stage_wins": {
      const target = Math.max(1, enrichedGoal.target - 1);
      return {
        target,
        label: enrichedGoal.cumulative
          ? `Mindst ${target} sejre over planperioden`
          : `Mindst ${target} sejr${target !== 1 ? "e" : ""}`,
      };
    }
    case "gc_wins": {
      const target = Math.max(1, enrichedGoal.target - 1);
      return {
        target,
        label: enrichedGoal.cumulative
          ? `Mindst ${target} samlede sejre over planperioden`
          : `Mindst ${target} samlet sejr`,
      };
    }
    case "min_u25_riders": {
      const target = Math.max(1, enrichedGoal.target - 1);
      return { target, label: `Min. ${target} U25-ryttere pa holdet` };
    }
    case "min_national_riders": {
      const target = Math.max(2, enrichedGoal.target - 1);
      return { target, label: buildGoalLabel({ ...enrichedGoal, target }) };
    }
    case "min_riders": {
      const target = Math.max(enrichedGoal.min_target ?? 5, enrichedGoal.target - 3);
      return { target, label: `Hold pa min. ${target} ryttere` };
    }
    case "sponsor_growth": {
      const target = Math.max(5, enrichedGoal.target - 5);
      return { target, label: `Sponsor-indkomst vokset med ${target}%` };
    }
    // S-02d · 7 nye mål-typer. monument_podium/signature_rider lempes på target
    // når target > 1; på minimum (1) er der intet at forhandle → null via guard.
    case "monument_podium":
    case "signature_rider":
    case "jersey_wins":
    case "u25_development_delta":
    case "relative_rank":
    case "domestic_dominance": {
      const target = Math.max(1, enrichedGoal.target - 1);
      return { target, label: buildGoalLabel({ ...enrichedGoal, target }) };
    }
    case "profitable_transfers": {
      const target = Math.max(50_000, enrichedGoal.target - 50_000);
      return { target, label: buildGoalLabel({ ...enrichedGoal, target }) };
    }
    // Binære mål (target er allerede absolut minimum) + ukendte typer:
    // intet meningsfuldt at lempe.
    case "no_outstanding_debt":
    default:
      return null;
  }
}

// #4557 (S-M2c, ejer-svar 2/9 spørgsmål 1: A) · Returnerer den STRAMMEDE
// ("Stretch") variant af et mål på årsmødet — eller NULL når målet ikke
// reelt kan strammes (samme "ingen no-op-rabat"-garanti som buildNegotiatedGoal,
// bare i den modsatte retning). `stretchGoalTarget` er en bevidst SPEJLING af
// `relaxGoalTarget` pr. type (samme trin, modsat fortegn) — se den funktion
// for typernes semantik. Binære mål (`no_outstanding_debt`) kan hverken
// lempes eller strammes → null, knappen deaktiveres i UI'en (#3012-klassen).
export function buildStretchGoal(goal, { generosity = 1.0 } = {}) {
  const enrichedGoal = addGoalMetadata(goal);
  const stretched = stretchGoalTarget(enrichedGoal);

  // Intet reelt hårdere target at tilbyde → ingen Stretch-option.
  if (!stretched || stretched.target === enrichedGoal.target) return null;

  const generosityFactor = Number.isFinite(Number(generosity)) ? Number(generosity) : 1.0;

  return addGoalMetadata({
    ...enrichedGoal,
    target: stretched.target,
    label: stretched.label,
    // Ejer-svar 2/9 §9.1: bonus OG straf × 1,5; tillids-trappen (generosity,
    // 0,80/1,00/1,25) skalerer KUN bonussen, aldrig straffen — en betroet
    // manager får mere ud af at strække sig, uden at risikoen bliver mindre.
    satisfaction_bonus: Math.round((enrichedGoal.satisfaction_bonus || 0) * 1.5 * generosityFactor),
    satisfaction_penalty: Math.round((enrichedGoal.satisfaction_penalty || 0) * 1.5),
    stretch: true,
  });
}

// Beregner det STRAMMEDE target pr. mål-type — spejlfunktion af relaxGoalTarget
// ovenfor (samme trin-størrelse, modsat retning). Returnerer null for typer der
// aldrig kan strammes (binære mål + ukendte typer). Et target identisk med
// originalen (fx top_n_finish der allerede er på target=1) filtreres af
// buildStretchGoal.
function stretchGoalTarget(enrichedGoal) {
  switch (enrichedGoal.type) {
    case "top_n_finish": {
      const target = Math.max(1, enrichedGoal.target - 2);
      return { target, label: `Top ${target} i divisionen` };
    }
    case "stage_wins": {
      const target = enrichedGoal.target + 1;
      return {
        target,
        label: enrichedGoal.cumulative
          ? `Mindst ${target} sejre over planperioden`
          : `Mindst ${target} sejr${target !== 1 ? "e" : ""}`,
      };
    }
    case "gc_wins": {
      const target = enrichedGoal.target + 1;
      return {
        target,
        label: enrichedGoal.cumulative
          ? `Mindst ${target} samlede sejre over planperioden`
          : `Mindst ${target} samlet sejr${target !== 1 ? "e" : ""}`,
      };
    }
    case "min_u25_riders": {
      const target = enrichedGoal.target + 1;
      return { target, label: `Min. ${target} U25-ryttere pa holdet` };
    }
    case "min_national_riders": {
      const target = enrichedGoal.target + 1;
      return { target, label: buildGoalLabel({ ...enrichedGoal, target }) };
    }
    case "min_riders": {
      const uncapped = enrichedGoal.target + 3;
      const target = enrichedGoal.max_target != null ? Math.min(enrichedGoal.max_target, uncapped) : uncapped;
      return { target, label: `Hold pa min. ${target} ryttere` };
    }
    case "sponsor_growth": {
      const target = enrichedGoal.target + 5;
      return { target, label: `Sponsor-indkomst vokset med ${target}%` };
    }
    case "monument_podium":
    case "signature_rider":
    case "jersey_wins":
    case "u25_development_delta":
    case "relative_rank":
    case "domestic_dominance": {
      const target = enrichedGoal.target + 1;
      return { target, label: buildGoalLabel({ ...enrichedGoal, target }) };
    }
    case "profitable_transfers": {
      const target = enrichedGoal.target + 50_000;
      return { target, label: buildGoalLabel({ ...enrichedGoal, target }) };
    }
    // Binære mål (target er allerede absolut minimum) + ukendte typer:
    // intet meningsfuldt at stramme.
    case "no_outstanding_debt":
    default:
      return null;
  }
}

// S-02g · Tradeoff-stramning fra approved board request anvendes på næste plan-renewal.
// Hardkodet pr. request-type (Q-batch 1B Q16):
//   - lower_results_pressure  →  tighten_identity_riders (target+1 på min_u25/min_national)
//   - ease_identity_requirements →  raise_sponsor_growth_target (target+5pp på sponsor_growth)
// Pure function — ingen side-effects, ingen DB. Markerer modificerede mål med tradeoff_tightened: true
// så frontend kan rendere "🔒 Strammet af bestyrelsen"-badge.
export function applyTradeoffTighteningToGoals(goals, payload) {
  if (!payload || !goals?.length) return goals || [];
  const kind = payload.kind;

  if (kind === "tighten_identity_riders") {
    const delta = Number(payload.delta) || 1;
    return goals.map((goal) => {
      if (goal.type === "min_u25_riders" || goal.type === "min_national_riders") {
        const newTarget = Math.max(1, (Number(goal.target) || 0) + delta);
        return addGoalMetadata({
          ...goal,
          target: newTarget,
          label: buildGoalLabel({ ...goal, target: newTarget }),
          tradeoff_tightened: true,
          tradeoff_kind: kind,
        });
      }
      return goal;
    });
  }

  if (kind === "raise_sponsor_growth_target") {
    const deltaPct = Number(payload.delta_pct) || 5;
    return goals.map((goal) => {
      if (goal.type === "sponsor_growth") {
        const newTarget = (Number(goal.target) || 0) + deltaPct;
        return addGoalMetadata({
          ...goal,
          target: newTarget,
          label: buildGoalLabel({ ...goal, target: newTarget }),
          tradeoff_tightened: true,
          tradeoff_kind: kind,
        });
      }
      return goal;
    });
  }

  return goals;
}

export function buildBoardProposal({
  focus = "balanced",
  planType = "1yr",
  team = null,
  riders = [],
  standing = null,
  identityBasis = null,
  dnaKey = null,
  tradeoffPayload = null,
  reputationEnabled = false,
} = {}) {
  const baseGoals = generateBoardGoals({ focus, planType, team, riders, standing, reputationEnabled });
  const personality = deriveBoardPersonality({ focus, planType });
  const identityProfile = deriveTeamIdentityProfile({ team, riders, standing, reputationEnabled });

  // S-02f · Klub-DNA-tradition-mål injiceres som 6. (bonus) mål for 5yr-forslag.
  // Bevarer focus-baserede mål uændret — DNA-mål er bonus, ikke erstatning.
  // Skip duplikat hvis DNA-mål-typen allerede er i base-pakken (fx britisk_allrounder
  // har relative_rank som tradition, men 'balanced'-focus har det allerede).
  // #3095 · team?.division (tier) sendes med så buildDnaTraditionGoal kan droppe
  // et monument_podium-tradition-mål der er strukturelt umuligt i holdets tier.
  const traditionGoal = planType === "5yr" && dnaKey ? buildDnaTraditionGoal(dnaKey, team?.division) : null;
  const goalsWithTradition = traditionGoal && !baseGoals.some((g) =>
    g.type === traditionGoal.type
    && (g.nationality_code || null) === (traditionGoal.nationality_code || null)
  )
    ? [...baseGoals, addGoalMetadata({
      ...traditionGoal,
      ...(reputationEnabled && traditionGoal.type === "signature_rider" ? { star_score_basis: "reputation" } : {}),
    })]
    : baseGoals;

  // S-02f · DNA-vægtning multiplicerer satisfaction_bonus + _penalty på mål
  // hvis type matcher DNA's goal_weighting. Subtilt — bevarer mål-targets uændret.
  const weightedGoals = dnaKey ? applyDnaWeightingToGoals(goalsWithTradition, dnaKey) : goalsWithTradition;

  // S-02b · Identity-feeding-badge på 5yr-mål (Q-batch 1C Q18).
  // For 5yr-forslag annoteres mål med rationale fra det frosne sæson-1-snapshot,
  // så frontend kan rendere "Bygger på din franske kerne (5/8 ryttere)"-badge.
  const annotatedGoals = planType === "5yr" && identityBasis
    ? weightedGoals.map((goal) => annotateGoalWithIdentityBasis(goal, identityBasis))
    : weightedGoals;

  // S-02g · Tradeoff-stramning anvendes sidst — modificerer kun target+label
  // på specifikke mål-typer (identity_riders eller sponsor_growth).
  const finalGoals = tradeoffPayload
    ? applyTradeoffTighteningToGoals(annotatedGoals, tradeoffPayload)
    : annotatedGoals;

  return {
    focus,
    plan_type: planType,
    personality,
    identity_profile: identityProfile,
    identity_basis: identityBasis,
    dna_key: dnaKey,
    tradeoff_applied: Boolean(tradeoffPayload),
    tradeoff_payload: tradeoffPayload,
    goals: finalGoals,
    negotiation_options: finalGoals.map((goal) => buildNegotiatedGoal(goal)),
  };
}

// S-02b · "Bygger på"-badge data for 5yr-mål-kort.
// Returnerer det aktuelle goal med et identity_basis_rationale-felt der beskriver
// hvilken sæson-1-observation der retfærdiggjorde målet. Frontend bruger feltet
// til inline-badge + klikbar expand-text (Q-batch 1C Q18).
export function annotateGoalWithIdentityBasis(goal, identityBasis) {
  if (!goal || !identityBasis) return goal;

  const rationale = buildIdentityBasisRationale(goal, identityBasis);
  if (!rationale) return goal;

  return { ...goal, identity_basis_rationale: rationale };
}

function buildIdentityBasisRationale(goal, identityBasis) {
  const nationalCore = identityBasis.national_core || null;
  const youthShare = Number(identityBasis.youth_share_pct ?? 0);
  const primarySpec = identityBasis.primary_specialization || "balanced";
  const riderCount = Number(identityBasis.rider_count ?? 0);

  switch (goal.type) {
    case "min_national_riders": {
      if (!nationalCore?.established) return null;
      return {
        kind: "national_core",
        short: `Bygger pa din ${nationalCore.code}-kerne (${nationalCore.count}/${riderCount} ryttere)`,
        long: `Ved sæson 1's slut havde du ${nationalCore.count} ${nationalCore.code}-ryttere ud af ${riderCount} (${nationalCore.share_pct}%). Bestyrelsen vil bygge videre på den nationale kerne — derfor dette mål.`,
      };
    }
    case "min_u25_riders": {
      if (identityBasis.youth_level !== "high" && youthShare < 35) return null;
      return {
        kind: "youth_share",
        short: `Bygger pa dit ungdomsaftryk (${youthShare}% U25 i sæson 1)`,
        long: `Ved sæson 1's slut havde du ${youthShare}% U25-ryttere — et tydeligt ungdomsaftryk. Bestyrelsen forventer du fortsat investerer i unge talenter.`,
      };
    }
    case "gc_wins": {
      if (primarySpec !== "gc") return null;
      return {
        kind: "specialization",
        short: "Bygger pa din GC-orientering fra saeson 1",
        long: `Sæson 1 viste GC som dit primære fokus. Bestyrelsen forventer samlede sejre — det er den retning, holdet allerede peger.`,
      };
    }
    case "stage_wins": {
      if (!["sprint", "classics", "breakaway"].includes(primarySpec)) return null;
      const specLabel = primarySpec === "sprint"
        ? "sprint-fokus"
        : primarySpec === "classics" ? "klassiker-profil" : "breakaway-stil";
      return {
        kind: "specialization",
        short: `Bygger pa dit ${specLabel} fra saeson 1`,
        long: `Sæson 1 viste ${specLabel} som dit primære spor. Bestyrelsen forventer etapesejre — det er det realistiske afkast af holdets profil.`,
      };
    }
    default:
      return null;
  }
}

// S-02b · Auto-genererer 1yr-plan fra de længere planer ved sekventiel onboarding.
// Q-batch 1A Q2 + master-doc S-02b: efter 5yr+3yr er signet, foreslår bestyrelsen
// 2 varianter af 1yr — manageren vælger:
//   - "stable":         status quo, mål-vægt fra 5yr-fokus, blødere (ingen ekstra pres)
//   - "results_focus":  resultatpres (top_n_finish + stage/gc_wins skærpes), kort-sigt
//
// Begge varianter bruger 5yr's focus som default — manageren kan stadig justere
// før accept hvis de når det. Auto-accept-cron vælger "stable" (mindst pres).
export function generate1YrFromLongerPlans({
  team = null,
  riders = [],
  standing = null,
  fiveYrBoard = null,
  threeYrBoard = null,
} = {}) {
  // Default focus arver fra 5yr (eller 3yr som fallback). Hvis ingen længere
  // planer findes — defensivt fallback — brug "balanced".
  const inheritedFocus = fiveYrBoard?.focus || threeYrBoard?.focus || "balanced";

  const stableProposal = buildBoardProposal({
    focus: inheritedFocus,
    planType: "1yr",
    team,
    riders,
    standing,
  });

  const resultsProposal = buildBoardProposal({
    focus: inheritedFocus === "youth_development" ? "balanced" : "star_signing",
    planType: "1yr",
    team,
    riders,
    standing,
  });

  return {
    inherited_focus: inheritedFocus,
    variants: [
      {
        key: "stable",
        label: "Stabil",
        description: "Bygger videre paa 5yr-rytmen — bloedere maal, mindre pres.",
        proposal: stableProposal,
      },
      {
        key: "results_focus",
        label: "Resultatfokus nu",
        description: "Skarpere kortsigtede maal — top-N + sejre vejer tungere.",
        proposal: resultsProposal,
      },
    ],
  };
}

export function createInitialBoardProfile({
  teamId,
  seasonId = null,
  balance = 0,
  sponsorIncome = 100,
  focus = "balanced",
  planType = "1yr",
  negotiationStatus = "pending",
} = {}) {
  return {
    team_id: teamId,
    plan_type: planType,
    focus,
    satisfaction: 50,
    budget_modifier: 1.0,
    season_id: seasonId,
    current_goals: generateBoardGoals({ focus, planType }),
    negotiation_status: negotiationStatus,
    is_baseline: false,
    plan_start_balance: balance,
    plan_start_sponsor_income: sponsorIncome,
    seasons_completed: 0,
    cumulative_stage_wins: 0,
    cumulative_gc_wins: 0,
  };
}

// S-02a · Sæson 1 = baseline (Q-batch 1A Q2). Bestyrelsen observerer uden mål,
// modifier holdes på 1.0, og processTeamSeasonEnd skipper evaluering for is_baseline=true.
// Erstattes af 5yr/3yr/1yr-rows ved sekventiel onboarding i sæson 2.
export function createBaselineProfile({
  teamId,
  seasonId = /** @type {string|null} */ (null),
  balance = 0,
  sponsorIncome = 100,
} = {}) {
  return {
    team_id: teamId,
    plan_type: "baseline",
    focus: "balanced",
    satisfaction: 50,
    budget_modifier: 1.0,
    season_id: seasonId,
    current_goals: [],
    negotiation_status: "completed",
    is_baseline: true,
    plan_start_balance: balance,
    plan_start_sponsor_income: sponsorIncome,
    seasons_completed: 0,
    cumulative_stage_wins: 0,
    cumulative_gc_wins: 0,
  };
}

export function finalizeBoardGoals({ goals = [], negotiationIndexes = [] } = {}) {
  const selectedIndexes = new Set(
    (negotiationIndexes || [])
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value >= 0)
  );

  // #1234 · buildNegotiatedGoal returnerer null for mål uden reel lempelse.
  // Fallback til originalen, så et råt negotiations-index fra klienten (POST
  // /board/sign accepterer indexes direkte) aldrig kan udmønte sig i en
  // halveret penalty uden et reelt lempet target.
  return goals.map((goal, index) => (
    selectedIndexes.has(index)
      ? (buildNegotiatedGoal(goal) ?? addGoalMetadata({ ...goal }))
      : addGoalMetadata({ ...goal })
  ));
}

// ── #4865 · Additiv goals-rebuild ───────────────────────────────────────────
//
// Rod-årsagen bag #4865: BÅDE POST /board/sign (routes/api.js) og
// autoAcceptPendingPlan (boardAutoAccept.js) skriver `current_goals` som et
// FRISKT array bygget af buildBoardProposal + finalizeBoardGoals. Alt hvad en
// ANDEN sti tidligere har lagt i arrayet forsvinder derfor lydløst ved næste
// plan-signering. Målt i prod 5/9 (#4865): 11 hold havde et accepteret
// bonustilbuds ekstra-mål (`source: "bonus_offer"`) i `current_goals` 23/8;
// alle 11 rækker bar bagefter et `negotiated: true`-mål (kun /board/sign kan
// producere det — auto-accept sender altid negotiationIndexes: []) og intet
// bonus-mål. Pengene var udbetalt, kravet væk.
//
// Reglen: en rebuild ejer KUN de mål motoren selv genererer. Mål med en
// FREMMED `source` (i dag `bonus_offer`; enhver fremtidig kilde arver reglen
// gratis) bæres med over. Genererede mål er uændrede — helperen tilføjer kun
// bagest, ændrer aldrig rebuild'ens egne elementer eller deres rækkefølge.
export const GENERATED_GOAL_SOURCES = Object.freeze(["club_dna"]);

// Basis-planens mål bærer slet ingen `source`; DNA-traditionsmålet bærer
// "club_dna". Begge regenereres af buildBoardProposal og skal derfor IKKE
// bevares fra den gamle række (ellers ville et forhandlet/lempet target blive
// gen-indsat ved siden af sin egen erstatning).
export function isGeneratedGoalSource(source) {
  return source == null || source === "" || GENERATED_GOAL_SOURCES.includes(source);
}

// Fremmede mål dedupliceres på tilbuds-id når det findes (#4856 skriver
// `bonus_offer_id`), ellers på den indholdsbaserede buildGoalKey — samme
// fallback som hasBonusGoalForOffer (boardBonusGoal.js) bruger for rækker
// skrevet før #4856.
function externalGoalKey(goal) {
  const source = goal?.source ?? "";
  return goal?.bonus_offer_id
    ? `${source}|offer:${goal.bonus_offer_id}`
    : `${source}|${buildGoalKey(goal)}`;
}

// #8118 · Et bonusmål hører til den sæson det blev accepteret i og dømmes ved
// dens slut. Uden denne regel bar hvert årsmøde målet videre ind i næste sæsons
// plan: usynligt i Boardroom (det nye mandat har det ikke), men stadig talt med
// i tilfredshed, kategorier og halvsæson-tjekket.
// #10017 · Et bonusmål uden sæson-stempel (fra før #8118) gælder aldrig, heller ikke
// når sæsonen ikke er kendt. Ellers fulgte det med ind i hver ny plan. Underskriften
// i årsmødet slår sæsonen op på tilbuddet først (boardBonusGoal.js).
/**
 * @param {{ source?: string | null, season_number?: number | null } | null | undefined} goal
 * @param {number | null | undefined} seasonNumber
 * @returns {boolean}
 */
export function isExpiredSeasonBoundGoal(goal, seasonNumber) {
  if (goal?.source !== "bonus_offer") return false;
  const goalSeason = goal?.season_number;
  if (goalSeason == null || !Number.isFinite(Number(goalSeason))) return true;
  if (seasonNumber == null || !Number.isFinite(Number(seasonNumber))) return false;
  return Number(goalSeason) < Number(seasonNumber);
}

/**
 * #10017 · Planens mål uden udløbne bonusmål, til den gamle bestyrelsesside, som
 * viser rækken direkte. Uden udløbne mål returneres værdien uændret.
 */
export function withoutExpiredBonusGoals(rawGoals, seasonNumber) {
  const goals = typeof rawGoals === "string" && rawGoals.trim() ? safeJsonParse(rawGoals, []) : rawGoals;
  if (!Array.isArray(goals) || !goals.some((goal) => isExpiredSeasonBoundGoal(goal, seasonNumber))) return rawGoals;
  return goals.filter((goal) => !isExpiredSeasonBoundGoal(goal, seasonNumber));
}

/**
 * @param {object}       args
 * @param {Array}        args.rebuiltGoals  Nyt array fra finalizeBoardGoals.
 * @param {Array|string} args.previousGoals `board_profiles.current_goals` FØR
 *   skrivningen. Må være et array ELLER en JSON-streng — accept-stien har
 *   historisk skrevet `JSON.stringify(...)` ind i jsonb-kolonnen (målt: præcis
 *   de 11 ramte rækker stod som jsonb-`string`, resten som `array`).
 * @param {number|null}  [args.seasonNumber] Den sæson den nye plan gælder
 *   (issue 8118); bonusmål stemplet med en tidligere sæson følger ikke med.
 * @returns {Array} rebuiltGoals + de fremmede mål der ikke allerede er med.
 */
export function preserveExternalGoals({ rebuiltGoals = [], previousGoals = [], seasonNumber = null } = {}) {
  const rebuilt = Array.isArray(rebuiltGoals) ? rebuiltGoals : [];
  const previous = Array.isArray(previousGoals)
    ? previousGoals
    : typeof previousGoals === "string" && previousGoals.trim()
      ? safeJsonParse(previousGoals, [])
      : [];
  if (!Array.isArray(previous) || previous.length === 0) return rebuilt;

  const seen = new Set(
    rebuilt
      .filter((goal) => !isGeneratedGoalSource(goal?.source))
      .map((goal) => externalGoalKey(goal))
  );

  const carried = [];
  for (const goal of previous) {
    if (!goal || typeof goal !== "object") continue;
    if (isGeneratedGoalSource(goal.source)) continue;
    if (isExpiredSeasonBoundGoal(goal, seasonNumber)) continue;
    const key = externalGoalKey(goal);
    if (seen.has(key)) continue;
    seen.add(key);
    // Bevares ORDRET — evalueringsstien kører selv addGoalMetadata ved læsning
    // (parseBoardGoals), så vi må ikke omskrive det persisterede mål her.
    carried.push(goal);
  }

  return carried.length ? [...rebuilt, ...carried] : rebuilt;
}

export function inferNegotiationIndexesFromGoals({
  goals = [],
  negotiationOptions = [],
  submittedGoals = [],
} = {}) {
  if (!Array.isArray(submittedGoals) || submittedGoals.length !== goals.length) {
    throw new Error("Invalid goals payload");
  }

  const selectedIndexes = [];

  submittedGoals.forEach((submittedGoal, index) => {
    const normalizedSubmitted = normalizeComparableGoal(submittedGoal);
    const normalizedGoal = normalizeComparableGoal(goals[index]);

    if (JSON.stringify(normalizedSubmitted) === JSON.stringify(normalizedGoal)) return;

    // #1234 · Mål uden reel lempelse har ingen negotiation-option (null) — et
    // submitted goal der afviger fra originalen kan derfor aldrig matches her.
    // Guard mod option ≡ original (no-op-rabat) er defensiv: strukturelt
    // umulig efter buildNegotiatedGoal-fixet, men beskytter mod regressioner.
    const negotiationOption = negotiationOptions[index];
    if (negotiationOption) {
      const normalizedNegotiation = normalizeComparableGoal(negotiationOption);
      const negotiationIsRealChange =
        JSON.stringify(normalizedNegotiation) !== JSON.stringify(normalizedGoal);

      if (negotiationIsRealChange
        && JSON.stringify(normalizedSubmitted) === JSON.stringify(normalizedNegotiation)) {
        selectedIndexes.push(index);
        return;
      }
    }

    throw new Error(`Invalid goal payload at index ${index}`);
  });

  return selectedIndexes;
}

// #4377 · Forward-guard mod stale, pre-fix persisterede current_goals-rækker.
// EFTER #4377-fixet er ethvert club_dna-kilde jersey_wins-mål ALTID multi-year
// (kun injiceret på 5yr-forslag, boardGoals.js:480/buildBoardProposal) og skal
// derfor ALTID bære `cumulative: true`. Et mål med `source: "club_dna"` og
// jersey_wins-type der IKKE er cumulative kan derfor kun være en
// current_goals-JSON persisteret FØR fixet (en board_profiles-række der endnu
// ikke er kørt igennem database/2026-09-01-4377-jersey-wins-cumulative-
// repair.sql). Uden dette guard ville en sådan række stille blive evalueret
// som per-sæson (den præcise #4377-fejl) uden nogen synlig advarsel i
// logs/Sentry — reparations-scriptets fremdrift ville være umulig at måle.
// Ren logging, ingen kastede exceptions: evalueringen skal stadig returnere
// et resultat (fallback til per-sæson-grenen), bare synligt flagget som stale.
function warnIfStalePersistedJerseyGoal(enrichedGoal, callerLabel) {
  if (enrichedGoal.type === "jersey_wins" && enrichedGoal.source === "club_dna" && !enrichedGoal.cumulative) {
    console.warn(
      `[boardGoals.${callerLabel}] #4377: persisted jersey_wins club_dna-goal mangler cumulative:true `
      + `— pre-migration current_goals-række, evalueres midlertidigt per-sæson (stale). `
      + `Kør database/2026-09-01-4377-jersey-wins-cumulative-repair.sql for at lukke gabet.`,
      { dnaKey: enrichedGoal.dna_key ?? null }
    );
  }
}

// #6298 · Tæller ryttere mod et signature_rider-mål. Mål med
// star_score_basis "reputation" tæller på omdømme (som rytterprofilen). Et mål
// aftalt FØR omdømme blev synligt har ingen basis og tæller stadig på den
// gamle score (#5828 beskytter allerede opnået fremgang), men tæller nu OGSÅ
// ryttere der er stjerner på omdømme — ellers bliver nye omdømme-ryttere aldrig
// set af et eksisterende mål. Mål med baseline (bonustilbud) holdes på den gamle
// score, fordi deres baseline blev talt dér.
function countSignatureRiders(riders, goal, context = {}) {
  const list = riders || [];
  if (context.reputationEnabled !== true) return countTeamStarRiders(list, { reputationEnabled: false });
  if (goal.star_score_basis === "reputation") return countTeamStarRiders(list, { reputationEnabled: true });
  if (goal.star_score_basis != null || goal.baseline != null) return countTeamStarRiders(list, { reputationEnabled: false });
  const legacyThreshold = getStarRiderScoreThreshold({ reputationEnabled: false });
  const reputationThreshold = getStarRiderScoreThreshold({ reputationEnabled: true });
  return list.filter((rider) =>
    calculateRiderStarScore(rider, { reputationEnabled: false }) >= legacyThreshold
    || calculateRiderStarScore(rider, { reputationEnabled: true }) >= reputationThreshold
  ).length;
}

// #6990 · Én regel for bestyrelsens min_u25_riders-mål: seniortruppens ryttere med
// sæsonalder <= 25 (ejer-valg B, #5898: bestyrelsen ser kun seniortruppen). Alderen er
// UCI-reglen (riderSeasonAge.isU25ForSeason) når sæsonnummer og fødselsdato kendes,
// ellers den lagrede is_u25-kolonne som fallback. Junior- og U23-truppens ryttere
// tælles ikke med.
export function isRiderU25ForBoard(rider, seasonNumber = null) {
  if (!isSeniorSquadRider(rider)) return false;
  if (seasonNumber != null && rider?.birthdate) {
    return isU25ForSeason(rider.birthdate, seasonNumber);
  }
  return Boolean(rider?.is_u25);
}

export function countU25RidersForBoard(riders = [], seasonNumber = null) {
  return (riders || []).filter((rider) => isRiderU25ForBoard(rider, seasonNumber)).length;
}

export function evaluateGoal(goal, standing, team, context = {}) {
  const enrichedGoal = addGoalMetadata(goal);
  const {
    // #2596 · ensrettet mod false (matcher evaluateGoalProgress's default,
    // :895). Var tidligere `true` her og `false` dér — samme manglende felt
    // betød "sidste sæson" ét sted og "ikke sidste sæson" et andet. Inert for
    // alle konsoliderede stier (de sætter feltet eksplicit via
    // buildBoardEvalContext); `false` er den sikre retning for uforudsete
    // fremtidige kald uden feltet. :907's eksplicitte `isFinalSeason: true`
    // (den autoritative "met"-beregning i evaluateGoalProgress) er UÆNDRET —
    // det er ikke en workaround for denne default, se kommentaren dér.
    isFinalSeason = false,
    // #1237 · nettostilling-felter til no_outstanding_debt (se scoreFinanceHealthGoal,
    // boardUtils.js, for den fulde begrundelse). activeLoanCount bruges IKKE her —
    // kun i evaluateGoalProgress's scoreFinanceHealthGoal-kald (eslint no-unused-vars,
    // PR #4779 warning-budget).
    balance = 0,
    activeDebt = 0,
    // #3494 · sponsor_growth genanvender IKKE længere planStartSponsorIncome/
    // currentSponsorIncome (begge kilder er det døde teams.sponsor_income-felt)
    // — se sponsorGrowthBaselineIncome/sponsorGrowthCurrentIncome nedenfor.
    cumulativeStats: _cumulativeStats,
    cumulativeMonumentPodiums,
    cumulativeJerseyWins,
    seasonJerseyWins,
    cumulativeTransferBalance,
    seasonOneDayWins,
    planStartU25StatSum,
    planStartU25Count,
    divisionManagerCount,
    sponsorGrowthCurrentIncome,
    sponsorGrowthBaselineIncome,
  } = context;

  switch (enrichedGoal.type) {
    case "top_n_finish":
      return (standing?.rank_in_division || 99) <= enrichedGoal.target;
    case "stage_wins":
      if (enrichedGoal.cumulative) return null;
      // #4034 · endagssejre tælles med (result_type 'gc' i et race_type='single'-
      // løb registreres ellers som en gc-sejr, ikke en etapesejr — spiller-rapport
      // 20/8). seasonOneDayWins kommer fra loadGoalContextForBoard.
      return ((standing?.stage_wins || 0) + (seasonOneDayWins || 0)) >= enrichedGoal.target;
    case "gc_wins":
      if (enrichedGoal.cumulative) return null;
      return (standing?.gc_wins || 0) >= enrichedGoal.target;
    case "min_u25_riders":
      return countU25RidersForBoard(team?.riders, context.seasonNumber) >= enrichedGoal.target;
    case "min_national_riders":
      return (team?.riders || [])
        .filter((rider) => normalizeBoardRider(rider).nationality_code === enrichedGoal.nationality_code)
        .length >= enrichedGoal.target;
    case "min_riders":
      return (team?.riders || []).length >= enrichedGoal.target;
    case "no_outstanding_debt":
      if (!isFinalSeason) return null;
      // #1237 · binært "opnået"-gulv = nettostilling ikke negativ (balance dækker
      // aktiv gæld) — den absolutte minimumsgrænse, ikke den fulde buffer-mod-løn som
      // score-kurven (scoreFinanceHealthGoal) glider mod 1.0 ved. Se boardUtils.js.
      return (balance || 0) - (activeDebt || 0) >= 0;
    case "sponsor_growth":
      // #3494 · Re-pointet til ægte sponsor_contracts-udbetalinger (boardGoalContext.js).
      // Ingen baseline (plan-sæson 1, endnu ingen afsluttet sæson at måle fra) eller
      // ingen aktuel måling (query-fejl) → null, samme "ikke talt med"-semantik som
      // stage_wins/gc_wins cumulative ovenfor — IKKE en fejlet evaluering.
      if (!isFinalSeason) return null;
      if (!sponsorGrowthBaselineIncome || sponsorGrowthBaselineIncome <= 0) return null;
      if (sponsorGrowthCurrentIncome == null) return null;
      return ((sponsorGrowthCurrentIncome - sponsorGrowthBaselineIncome) / sponsorGrowthBaselineIncome * 100)
        >= enrichedGoal.target;
    // S-02d · 7 nye mål-typer
    case "monument_podium": {
      // Cumulative over plan-perioden (Q-A) — mindst N podie-placeringer.
      // #1238 · race_scope "classics" (klassiker-orienterede boards, fx
      // italiensk_klassiker-DNA) tæller hele klassiker-kategorien (Monuments ⊂
      // klassikere, kanonisk mapping i boardConstants.js); default er Monuments.
      const podiums = enrichedGoal.race_scope === "classics"
        ? context.cumulativeClassicPodiums
        : cumulativeMonumentPodiums;
      if (podiums == null) return null;
      // #3574 · Bonustilbuddets ekstra-mål (source: "bonus_offer") bærer en
      // baseline = podier allerede vundet FØR accept (routes/api.js). Uden
      // dette trækkes intet fra, og et hold der alt havde et podie tidligere
      // i sæsonen ville se målet opfyldt i samme sekund det blev tilføjt —
      // den præcise fejl spillerrapporten beskrev. DNA-tradition-mål bærer
      // aldrig `baseline` og er derfor uændrede (baseline == null → subtraherer 0).
      if (enrichedGoal.baseline != null) return (podiums - enrichedGoal.baseline) >= enrichedGoal.target;
      return podiums >= enrichedGoal.target;
    }
    case "jersey_wins":
      // Cumulative for 3yr/5yr (Q-B), per-sæson for 1yr
      if (enrichedGoal.cumulative) {
        if (cumulativeJerseyWins == null) return null;
        return cumulativeJerseyWins >= enrichedGoal.target;
      }
      warnIfStalePersistedJerseyGoal(enrichedGoal, "evaluateGoal");
      if (seasonJerseyWins == null) return null;
      return seasonJerseyWins >= enrichedGoal.target;
    case "signature_rider": {
      // Q-C: tjekkes ved evaluerings-tidspunkt (rider-snapshot)
      // #3141 · SAMME kriterium som board-kortets "bestyrelsen anerkender
      // N stjerne-ryttere" (star_profile.star_rider_count, boardIdentity.js
      // #1889) — score = popularity*0.70 + uciScore*0.30 >= 68. Før #3141
      // brugte dette mål rå popularity>=75 alene, så en rytter kunne tælle
      // som "stjerne" på kortet uden at tælle mod 5-års-planens mål.
      const starRiderCount = countSignatureRiders(team?.riders, enrichedGoal, context);
      // #3574 · Samme baseline-mekanik som monument_podium ovenfor: bonus-
      // tilbuddets "sign 1 star" var i praksis en beholdning ("har mindst 1
      // stjerne-rytter NU"), ikke en handling — de fleste hold der bliver
      // TILBUDT bonussen (kræver høj tilfredshed + høj mål-opfyldelse) har
      // allerede en. baseline = stjerne-antal på accept-tidspunktet, sat af
      // routes/api.js. Målet kræver nu NETTO +target stjerne-ryttere siden
      // accept. DNA-tradition-mål bærer aldrig `baseline` og er uændrede.
      if (enrichedGoal.baseline != null) return (starRiderCount - enrichedGoal.baseline) >= enrichedGoal.target;
      return starRiderCount >= enrichedGoal.target;
    }
    case "profitable_transfers":
      // Q-D: cumulative netto-balance over plan-perioden
      if (!isFinalSeason) return null;
      if (cumulativeTransferBalance == null) return null;
      return cumulativeTransferBalance >= enrichedGoal.target;
    case "u25_development_delta": {
      // E1: delta = (current_avg − plan_start_avg) / seasons_completed
      if (!isFinalSeason) return null;
      if (!planStartU25Count || planStartU25Count === 0 || planStartU25StatSum == null) return null;
      const currentSum = computeU25StatSum(team?.riders);
      const currentCount = (team?.riders || []).filter((r) => r.is_u25).length;
      if (currentCount === 0) return null;
      const seasonsCompleted = Math.max(context.seasonsCompleted || 1, 1);
      const planStartAvg = planStartU25StatSum / planStartU25Count;
      const currentAvg = currentSum / currentCount;
      const deltaPerSeason = (currentAvg - planStartAvg) / seasonsCompleted;
      return deltaPerSeason >= enrichedGoal.target;
    }
    case "relative_rank": {
      // Q-F: slut foran mindst N andre managers i din division
      if (standing?.rank_in_division == null || divisionManagerCount == null) return null;
      const beatCount = divisionManagerCount - standing.rank_in_division;
      return beatCount >= enrichedGoal.target;
    }
    case "domestic_dominance":
      // Q-G: skeleton — defer faktisk evaluering til S-02g
      return null;
    default:
      return false;
  }
}

// #1137 · sum af U25-rytternes udviklings-værdi. Bruges af u25_development_delta
// + ved snapshot i processSeasonEnd så plan-start-baseline kan beregnes.
//
// MÅLER NU DE AFLEDTE ABILITIES (det progressions-motoren faktisk udvikler), når
// rytter-rowen har en joinet `rider_derived_abilities`. Falder tilbage til legacy
// PCM-stats for rows/kald uden join (eksisterende snapshots + test-fixtures), så
// skiftet er bagudkompatibelt. Før #1137 var stats statiske → delta altid 0 →
// board-ungdomsmålet (#813) var uopfyldeligt; abilities ændrer sig nu over sæsoner.
export const U25_ABILITY_KEYS = [
  "climbing", "time_trial", "flat", "tempo", "sprint", "acceleration",
  "punch", "endurance", "recovery", "durability", "descending", "cobblestone", "positioning", "aggression",
];
const U25_STAT_KEYS = [
  "stat_fl", "stat_bj", "stat_kb", "stat_bk", "stat_tt", "stat_bro",
  "stat_sp", "stat_acc", "stat_udh", "stat_mod", "stat_res", "stat_ftr",
];

// #9545 · Med kontakten board_profile_abilities_9545 tændt joiner alle bestyrelsens
// rytterforespørgsler evnerne under aliaset `board_abilities` (kun da). Uden det alias
// faldt U25-målet tilbage til stat_* (→ 0 for ryttere uden gamle tal) overalt, hvor
// rytterne ikke var hentet med rider_derived_abilities. Slukket: intet alias, uændret.
function riderDevAbilities(rider) {
  const a = rider?.rider_derived_abilities;
  if (Array.isArray(a)) return a[0] ?? readBoardAbilities(rider);
  if (a && typeof a === "object") return a;
  return readBoardAbilities(rider);
}

export function computeU25StatSum(riders = []) {
  return (riders || [])
    .filter((rider) => rider?.is_u25)
    .reduce((sum, rider) => {
      const ab = riderDevAbilities(rider);
      if (ab) return sum + U25_ABILITY_KEYS.reduce((s, k) => s + Number(ab[k] || 0), 0);
      return sum + U25_STAT_KEYS.reduce((s, k) => s + Number(rider?.[k] || 0), 0);
    }, 0);
}

export function countGoalsMet(goals, standing, team, context = {}) {
  if (!goals?.length) return 0;

  return parseBoardGoals(goals).filter((goal) => {
    if (goal.cumulative) {
      // #1074 · Cumulative stage/gc-mål blev altid ekskluderet fra "opfyldt"
      // (returnerede false), men taltes stadig i goals_total → goals_met/goals_total-
      // ratio'en kunne aldrig nå 100% for multi-year-planer med cumulative-mål,
      // hvilket gjorde bonus-offer (lag 6, kræver ≥75% opfyldt) matematisk næsten
      // umulig. De tæller nu som opfyldt når den fulde kumulative optælling når
      // målet (kan nås i en hvilken som helst sæson — ikke pro-rated, ikke
      // sæson-gated, modsat de defer-til-final-typer der håndteres af evaluateGoal).
      const cum = goal.type === "stage_wins" ? (context.cumulativeStats?.stageWins ?? 0)
        : goal.type === "gc_wins" ? (context.cumulativeStats?.gcWins ?? 0)
        : null;
      return cum != null && cum >= goal.target;
    }
    return evaluateGoal(goal, standing, team, context) === true;
  }).length;
}

export function evaluateGoalProgress(goal, standing, team, context = {}) {
  const enrichedGoal = addGoalMetadata(goal);
  const riders = team?.riders || [];
  const planDuration = Math.max(context.planDuration || 1, 1);
  const seasonsCompleted = Math.max(context.seasonsCompleted || 1, 1);
  const isFinalSeason = Boolean(context.isFinalSeason);
  const cumulativeStageWins = context.cumulativeStats?.stageWins ?? 0;
  const cumulativeGcWins = context.cumulativeStats?.gcWins ?? 0;

  // #55 · Autoritativt "opnået"-flag til binær visning (✓ + mål-tæller på
  // BoardPage). `status` ("ahead") pro-rater målet midt-i-plan for cumulative/
  // multi-year-typer (stage_wins/gc_wins/monument_podium/jersey_wins +
  // profitable_transfers/u25_development_delta) og ville derfor markere et mål
  // som opnået på "on pace" frem for "fuldt nået". `met` bruger den fulde
  // sæson-slut-regel (evaluateGoal med fuldt mål), så frontend ikke skal
  // genimplementere mål-logikken (rod-årsag bag #55). Beregnes FØR switch'en så
  // alle return-stier (inkl. relative_rank's early return) bærer flaget.
  let met = evaluateGoal(goal, standing, team, { ...context, isFinalSeason: true }) === true;
  // evaluateGoal returnerer null for cumulative stage_wins/gc_wins (de tælles
  // ikke i countGoalsMet-ratio'en), men til binær visning ER de opnået når den
  // fulde kumulative optælling når målet — ikke det pro-ratede.
  if (!met && enrichedGoal.cumulative
    && (enrichedGoal.type === "stage_wins" || enrichedGoal.type === "gc_wins")) {
    const cumValue = enrichedGoal.type === "stage_wins" ? cumulativeStageWins : cumulativeGcWins;
    met = cumValue >= enrichedGoal.target;
  }

  /** @type {number | null} */
  let actual = null;
  let target = enrichedGoal.target;
  let score = 0.5;
  let status = "neutral";
  let missingData = false;

  switch (enrichedGoal.type) {
    case "top_n_finish":
      if (standing?.rank_in_division == null) {
        missingData = true;
        score = 0.6;
        status = "awaiting_data";
        break;
      }
      actual = standing.rank_in_division;
      score = scoreLowerBetter(actual, target);
      status = actual <= target ? "ahead" : score >= 0.65 ? "near_miss" : "behind";
      break;
    case "stage_wins":
      // #4034 · seasonOneDayWins (endagssejre i indeværende sæson) lægges oveni
      // standing.stage_wins for den ikke-kumulative variant; cumulativeStageWins
      // har allerede cumulativeOneDayWins med (buildBoardEvalContext, #4034).
      actual = enrichedGoal.cumulative
        ? cumulativeStageWins
        : (standing?.stage_wins ?? 0) + (context.seasonOneDayWins ?? 0);
      target = enrichedGoal.cumulative
        ? (isFinalSeason
          ? enrichedGoal.target
          : Math.max(1, enrichedGoal.target * (seasonsCompleted / planDuration)))
        : enrichedGoal.target;
      if (!enrichedGoal.cumulative && standing == null) {
        missingData = true;
        score = 0.6;
        status = "awaiting_data";
        break;
      }
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    case "gc_wins":
      actual = enrichedGoal.cumulative ? cumulativeGcWins : (standing?.gc_wins ?? 0);
      target = enrichedGoal.cumulative
        ? (isFinalSeason
          ? enrichedGoal.target
          : Math.max(1, enrichedGoal.target * (seasonsCompleted / planDuration)))
        : enrichedGoal.target;
      if (!enrichedGoal.cumulative && standing == null) {
        missingData = true;
        score = 0.6;
        status = "awaiting_data";
        break;
      }
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    case "min_u25_riders":
      actual = countU25RidersForBoard(riders, context.seasonNumber);
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    case "min_national_riders":
      actual = riders
        .filter((rider) => normalizeBoardRider(rider).nationality_code === enrichedGoal.nationality_code)
        .length;
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    case "min_riders":
      actual = riders.length;
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    case "no_outstanding_debt": {
      // #1237 · nettostilling (balance minus aktiv gæld) med buffer mod sæsonens
      // lønsum — antal lån er kun et sekundært, lille fradrag. Se scoreFinanceHealthGoal
      // (boardUtils.js) for den fulde formel + begrundelse.
      const debtBalance = context.balance ?? 0;
      const debtActiveDebt = context.activeDebt ?? 0;
      const debtWageBill = context.wageBillPerSeason ?? 0;
      const debtActiveLoanCount = context.activeLoanCount ?? 0;
      actual = debtBalance - debtActiveDebt;
      target = Math.max(debtWageBill || 0, 1);
      score = scoreFinanceHealthGoal({
        balance: debtBalance,
        activeDebt: debtActiveDebt,
        activeLoanCount: debtActiveLoanCount,
        wageBillPerSeason: debtWageBill,
        isFinalSeason,
      });
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    }
    case "sponsor_growth": {
      // #3494 · Re-pointet til ægte sponsor_contracts-udbetalinger. Baseline =
      // planens FØRSTE afsluttede sæsons faktiske udbetaling (boardGoalContext.js);
      // FINDES DEN IKKE (plan-sæson 1, eller historikken mangler) → awaiting_data,
      // ALDRIG et fallback til teams.sponsor_income/SPONSOR_INCOME_BASE (rod-årsagen
      // til at målet strukturelt altid viste 0/N, jf. docs/BOARD_RULES.md §3).
      // awaiting_data tæller IKKE imod goalsMet (samme non-punishing semantik som
      // de øvrige "mangler data endnu"-grene ovenfor) — se PR-body for beviset for
      // at dette ALDRIG kan gøre en plan dårligere stillet end den dødfødte 0%-måling.
      const baseline = context.sponsorGrowthBaselineIncome;
      const currentIncome = context.sponsorGrowthCurrentIncome;
      if (!baseline || baseline <= 0 || currentIncome == null) {
        missingData = true;
        score = 0.6;
        status = "awaiting_data";
        break;
      }

      // #3494 (CodeRabbit-fund, PR #4550) · score/status regnes af den RAA
      // (uafrundede) procent, IKKE den afrundede visnings-værdi. roundNumber
      // (3 decimaler) kan rundes en reel 11.9996 % op til visnings-12 %, hvilket
      // ville vise "ahead" (12 >= target 12) selvom evaluateGoal's autoritative
      // `met`-flag (rå, uafrundet, samme linje 804 ovenfor) korrekt siger false
      // for 11.9996 < 12 — en selvmodsigelse mellem kortets status og den
      // "kilde til sandhed" isBoardGoalAchieved bruger. `actual` afrundes KUN
      // til visning, aldrig til beregning.
      const goalTarget = target; // #7964 (b): målets eget target, til det neutrale udfald
      const rawActual = ((currentIncome - baseline) / baseline) * 100;
      actual = roundNumber(rawActual);
      target = isFinalSeason
        ? enrichedGoal.target
        : Math.max(1, enrichedGoal.target * (seasonsCompleted / planDuration));
      score = scoreHigherBetter(rawActual, target);
      status = rawActual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      // #7964 (b) · overgangsregel: er grundlaget flyttet af rettelsen
      // (sponsorGrowthBaselineShifted, boardGoalContext.js), gav den gamle regel
      // her awaiting_data. Et "behind" holdes da på præcis det neutrale udfald,
      // så rettelsen aldrig sænker tilfredsheden (og dermed sponsor-modifier
      // eller tvungen salgsliste). "on_track" og "ahead" tæller som målt.
      if (status === "behind" && context.sponsorGrowthBaselineShifted === true) {
        actual = null;
        target = goalTarget;
        missingData = true;
        score = 0.6;
        status = "awaiting_data";
      }
      break;
    }
    // S-02d · 7 nye mål-typer
    case "monument_podium": {
      // #1238 · race_scope "classics" læser klassiker-optællingen (se evaluateGoal).
      const cum = enrichedGoal.race_scope === "classics"
        ? context.cumulativeClassicPodiums
        : context.cumulativeMonumentPodiums;
      if (cum == null) {
        missingData = true;
        score = 0.6;
        status = "awaiting_data";
        break;
      }
      // #3574 · Bonustilbuds-mål (baseline sat ved accept, se evaluateGoal
      // ovenfor) viser fremdrift som NETTO-podier siden accept, ikke den rå
      // sæson-sum — ellers ville et allerede-vundet podie vise "ahead" på et
      // mål spilleren endnu ikke har handlet på. Ingen pro-rating: bonus-målet
      // er altid ét sæson-vindue (1yr-boardet det ligger på).
      if (enrichedGoal.baseline != null) {
        actual = Math.max(0, cum - enrichedGoal.baseline);
        target = enrichedGoal.target;
      } else {
        actual = cum;
        target = isFinalSeason
          ? enrichedGoal.target
          : Math.max(1, Math.ceil(enrichedGoal.target * (seasonsCompleted / planDuration)));
      }
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    }
    case "jersey_wins": {
      if (enrichedGoal.cumulative) {
        const cum = context.cumulativeJerseyWins;
        if (cum == null) {
          missingData = true;
          score = 0.6;
          status = "awaiting_data";
          break;
        }
        actual = cum;
        target = isFinalSeason
          ? enrichedGoal.target
          : Math.max(1, Math.ceil(enrichedGoal.target * (seasonsCompleted / planDuration)));
      } else {
        warnIfStalePersistedJerseyGoal(enrichedGoal, "evaluateGoalProgress");
        const seasonCount = context.seasonJerseyWins;
        if (seasonCount == null) {
          missingData = true;
          score = 0.6;
          status = "awaiting_data";
          break;
        }
        actual = seasonCount;
        target = enrichedGoal.target;
      }
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    }
    case "signature_rider": {
      // #3141 · Samme star-score-SSOT som evaluateGoal ovenfor + board-kortet.
      const starRiderCount = countSignatureRiders(riders, enrichedGoal, context);
      // #3574 · Samme netto-siden-accept-visning som monument_podium ovenfor.
      if (enrichedGoal.baseline != null) {
        actual = Math.max(0, starRiderCount - enrichedGoal.baseline);
      } else {
        actual = starRiderCount;
      }
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    }
    case "profitable_transfers": {
      const balance = context.cumulativeTransferBalance;
      if (balance == null) {
        missingData = true;
        score = 0.6;
        status = "awaiting_data";
        break;
      }
      actual = balance;
      target = isFinalSeason
        ? enrichedGoal.target
        : Math.max(50_000, Math.ceil(enrichedGoal.target * (seasonsCompleted / planDuration)));
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    }
    case "u25_development_delta": {
      const planStartSum = context.planStartU25StatSum;
      const planStartCount = context.planStartU25Count;
      if (!planStartCount || planStartCount === 0 || planStartSum == null) {
        missingData = true;
        score = 0.6;
        status = "awaiting_data";
        break;
      }
      const currentU25 = riders.filter((r) => r.is_u25);
      if (currentU25.length === 0) {
        actual = -planStartSum / planStartCount;
        score = 0;
        status = "behind";
        break;
      }
      const currentSum = computeU25StatSum(riders);
      const currentAvg = currentSum / currentU25.length;
      const planStartAvg = planStartSum / planStartCount;
      actual = roundNumber((currentAvg - planStartAvg) / seasonsCompleted);
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      break;
    }
    case "relative_rank": {
      const divisionManagerCount = context.divisionManagerCount;
      if (standing?.rank_in_division == null || divisionManagerCount == null) {
        missingData = true;
        score = 0.6;
        status = "awaiting_data";
        break;
      }
      actual = divisionManagerCount - standing.rank_in_division;
      score = scoreHigherBetter(actual, target);
      status = actual >= target ? "ahead" : score >= 0.65 ? "on_track" : "behind";
      // S-02g · Rich-payload: BoardPage-GoalCard kan rendere "Du staar #X af Y managers"
      // uden at importere standings-state separat. rank_in_division + division_manager_count
      // tilføjes til evaluation-objektet (de øvrige cases får dem ikke — kun her er de relevante).
      return {
        ...enrichedGoal,
        actual,
        target,
        score: roundNumber(score),
        score_pct: Math.round(score * 100),
        status,
        missing_data: missingData,
        met,
        rank_in_division: standing.rank_in_division,
        division_manager_count: divisionManagerCount,
      };
    }
    case "domestic_dominance":
      // Q-G skeleton — kompleks "hjemland"-detektion deferred til S-02g
      missingData = true;
      score = 0.6;
      status = "awaiting_data";
      break;
    default:
      actual = null;
      score = 0.5;
      status = "neutral";
      break;
  }

  return {
    ...enrichedGoal,
    actual,
    target,
    score: roundNumber(score),
    score_pct: Math.round(score * 100),
    status,
    missing_data: missingData,
    met,
  };
}

export function addGoalMetadata(goal = {}) {
  const metadata = GOAL_METADATA_BY_TYPE[goal.type] || {};
  return {
    ...goal,
    category: goal.category ?? metadata.category ?? "results",
    importance: goal.importance ?? metadata.importance ?? "required",
    weight: goal.weight ?? metadata.weight ?? 1.0,
  };
}

export function normalizeComparableGoal(goal) {
  // Null-safe (#1234): negotiation_options kan nu indeholde null for mål uden
  // reel lempelse, og et malformet payload må ikke kunne vælte sammenligningen.
  const enrichedGoal = goal == null ? null : addGoalMetadata(goal);
  return {
    type: enrichedGoal?.type ?? null,
    target: enrichedGoal?.target ?? null,
    label: enrichedGoal?.label ?? null,
    category: enrichedGoal?.category ?? null,
    importance: enrichedGoal?.importance ?? null,
    weight: enrichedGoal?.weight ?? null,
    cumulative: Boolean(enrichedGoal?.cumulative),
    satisfaction_bonus: enrichedGoal?.satisfaction_bonus ?? 0,
    satisfaction_penalty: enrichedGoal?.satisfaction_penalty ?? 0,
    nationality_code: enrichedGoal?.nationality_code ?? null,
    race_scope: enrichedGoal?.race_scope ?? null,
    negotiated: Boolean(enrichedGoal?.negotiated),
  };
}

export function buildGoalLabel(goal = {}) {
  switch (goal.type) {
    case "top_n_finish":
      return goal.label?.includes("ved planens afslutning")
        ? `Top ${goal.target} i divisionen ved planens afslutning`
        : `Top ${goal.target} i divisionen`;
    case "stage_wins":
      return goal.cumulative
        ? `Mindst ${goal.target} sejre over planperioden`
        : `Mindst ${goal.target} sejr${goal.target !== 1 ? "e" : ""}`;
    case "gc_wins":
      return goal.cumulative
        ? `Mindst ${goal.target} samlede sejre over planperioden`
        : goal.target === 1
          ? "Mindst 1 samlet sejr"
          : `Mindst ${goal.target} samlede sejre`;
    case "min_u25_riders":
      return `Min. ${goal.target} U25-ryttere pa holdet`;
    case "min_national_riders":
      return `Min. ${goal.target} ryttere fra ${goal.nationality_code || "holdets kerne"}`;
    case "min_riders":
      return `Hold pa min. ${goal.target} ryttere`;
    case "sponsor_growth":
      return goal.label?.includes("over planperioden")
        ? `Sponsor-indkomst vokset med ${goal.target}% over planperioden`
        : `Sponsor-indkomst vokset med ${goal.target}%`;
    case "no_outstanding_debt":
      return "Positiv nettostilling ved saesonslut";
    // S-02d · 7 nye mål-typer
    case "monument_podium":
      // #1238 · race_scope "classics" dækker alle WT-endagsløb (inkl. Monuments).
      if (goal.race_scope === "classics") {
        return goal.cumulative
          ? `Mindst ${goal.target} podie-placering${goal.target !== 1 ? "er" : ""} i klassikere (inkl. Monuments) over planperioden`
          : `Top-3 i mindst ${goal.target} klassiker-loeb (inkl. Monuments)`;
      }
      return goal.cumulative
        ? `Mindst ${goal.target} podie-placering${goal.target !== 1 ? "er" : ""} i Monuments-loeb over planperioden`
        : `Top-3 i mindst ${goal.target} Monuments-loeb`;
    case "jersey_wins":
      return goal.cumulative
        ? `Mindst ${goal.target} etapeloeb-troejer over planperioden`
        : `Mindst ${goal.target} etapeloeb-troeje${goal.target !== 1 ? "r" : ""} (point/bjerg/young)`;
    case "signature_rider":
      // #815 · omdøbt fra "stjerne-rytter (popularity >= 75)" → "højt omdømme".
      return goal.target === 1
        ? "Mindst 1 rytter med højt omdømme"
        : `Mindst ${goal.target} ryttere med højt omdømme`;
    case "profitable_transfers":
      return `Netto transfer-balance >= ${formatTransferThreshold(goal.target)} over planperioden`;
    case "u25_development_delta":
      return `Gennemsnitlig U25-stat-gevinst >= ${goal.target} stat-points/saeson`;
    case "relative_rank":
      return `Slut foran mindst ${goal.target} andre managere i divisionen`;
    case "domestic_dominance":
      return `Mindst ${goal.target} sejre i hjemlandsloeb pr. saeson`;
    default:
      return goal.label || "";
  }
}

function formatTransferThreshold(target) {
  const value = Number(target || 0);
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 1_000) return `${Math.round(value / 1_000)}K`;
  return `${value}`;
}

function normalizeDivisionForGoals(division) {
  const n = Number(division);
  return DIVISION_SQUAD_LIMITS[n] ? n : null;
}

function getDynamicRankingTarget({ baseTarget, focus, division, standing, identityProfile } = {}) {
  let target = baseTarget;
  const starPressure = getStarProfileGoalPressure(identityProfile?.star_profile);

  if (division === 2) target += 1;
  if (division === 3) target += 1;

  if (standing?.rank_in_division != null) {
    if (standing.rank_in_division <= 2) target -= 1;
    if (standing.rank_in_division >= 6) target += 1;
  }

  if (focus === "star_signing" && identityProfile?.competitive_tier === "contender") {
    target -= 1;
  }

  if (focus === "star_signing" && starPressure > 0) {
    target -= starPressure;
  } else if (
    focus === "balanced"
    && starPressure > 0
    && identityProfile?.competitive_tier !== "rebuilding"
  ) {
    target -= 1;
  }

  if (focus === "youth_development" && identityProfile?.squad_status === "thin") {
    target += 1;
  }

  return clamp(target, 2, 8);
}

function getDynamicStageWinsTarget({
  baseTarget,
  focus,
  planDuration,
  isMultiYear,
  standing,
  identityProfile,
} = {}) {
  let target = baseTarget;
  const starPressure = getStarProfileGoalPressure(identityProfile?.star_profile);

  if (["sprint", "classics", "breakaway"].includes(identityProfile?.primary_specialization)) {
    target += 1;
  }

  if (identityProfile?.competitive_tier === "contender" && focus !== "youth_development") {
    target += 1;
  }

  if (identityProfile?.squad_status === "thin") {
    target -= 1;
  }

  if (focus === "youth_development" && identityProfile?.youth_level === "high" && isMultiYear) {
    target += 1;
  }

  if (standing?.rank_in_division >= 6 && focus === "youth_development") {
    target = Math.max(1, target - 1);
  }

  if (focus === "balanced" && starPressure > 0 && identityProfile?.competitive_tier !== "rebuilding") {
    target += 1;
  }

  return clamp(target, 1, isMultiYear ? planDuration + 3 : 4);
}

function getDynamicGcWinsTarget({ baseTarget, planDuration, isMultiYear, identityProfile } = {}) {
  let target = baseTarget;
  const starPressure = getStarProfileGoalPressure(identityProfile?.star_profile);

  if (identityProfile?.primary_specialization === "gc") {
    target += 1;
  } else if (identityProfile?.secondary_specialization === "gc" && isMultiYear) {
    target += 1;
  }

  target += starPressure;

  if (identityProfile?.squad_status === "thin") {
    target -= 1;
  }

  return clamp(target, 1, isMultiYear ? planDuration + 2 : 3);
}

function getDynamicU25Target({ planDuration, division, identityProfile } = {}) {
  let target = division === 1 ? 6 : division === 2 ? 5 : 4;

  if (identityProfile?.youth_level === "high") {
    target += 1;
  }

  if (identityProfile?.competitive_tier === "rebuilding" && planDuration > 1) {
    target += 1;
  }

  const upperBound = Math.max(3, Math.min((identityProfile?.squad_limits?.max ?? 12) - 1, 8));
  return clamp(target, 3, upperBound);
}

function getDynamicNationalRiderTarget({ identityProfile } = {}) {
  const nationalCore = identityProfile?.national_core;
  if (!nationalCore?.established) return null;

  const upperBound = Math.min(
    identityProfile?.squad_limits?.max ?? nationalCore.count,
    nationalCore.count
  );
  const target = Math.max(3, Math.round(nationalCore.count * 0.75));
  return clamp(target, 3, upperBound);
}

function buildNationalIdentityGoal({ identityProfile } = {}) {
  const nationalCore = identityProfile?.national_core;
  const target = getDynamicNationalRiderTarget({ identityProfile });

  if (!nationalCore?.established || !nationalCore?.code || !target) {
    return null;
  }

  return addGoalMetadata({
    type: "min_national_riders",
    target,
    nationality_code: nationalCore.code,
    label: buildGoalLabel({
      type: "min_national_riders",
      target,
      nationality_code: nationalCore.code,
    }),
    satisfaction_bonus: 8,
    satisfaction_penalty: 8,
  });
}

function getDynamicMinRiderTarget({ focus, identityProfile } = {}) {
  const squadLimits = identityProfile?.squad_limits || getDivisionSquadLimits(identityProfile?.division);
  const range = Math.max(squadLimits.max - squadLimits.min, 0);
  let target = focus === "star_signing"
    ? squadLimits.min + Math.max(1, Math.ceil(range * 0.5))
    : squadLimits.min + Math.max(1, Math.ceil(range * 0.25));

  if (identityProfile?.competitive_tier === "contender" && focus === "star_signing") {
    target += 1;
  }

  if (identityProfile?.squad_status === "thin") {
    target -= 1;
  }

  return clamp(target, squadLimits.min, squadLimits.max);
}

function getDynamicSponsorGrowthTarget({
  baseTarget,
  focus,
  planDuration,
  division,
  standing,
  team,
  identityProfile,
} = {}) {
  let target = baseTarget;
  const sponsorPressure = getStarProfileSponsorPressure(identityProfile?.star_profile);

  if (division === 3) {
    target -= 5;
  }

  if (standing?.rank_in_division != null && standing.rank_in_division <= 2) {
    target += 5;
  }

  if ((team?.balance ?? 0) < 0) {
    target -= 5;
  }

  if (focus === "star_signing" && identityProfile?.competitive_tier === "contender") {
    target += 5;
  }

  target += sponsorPressure;

  return clampToStep(target, 5, 5, planDuration > 1 ? 30 : 20);
}
