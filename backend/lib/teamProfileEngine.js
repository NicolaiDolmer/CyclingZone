import { resolveBoardIdentityRiderSelect } from "./boardProfileAbilities9545.js";
import { createInitialBoardProfile, generateBoardGoals, preserveExternalGoals } from "./boardEngine.js";
import { computeSeasonOneIdentity } from "./boardIdentity.js";
import { readReputationStage, isReputationReadEnabled } from "./reputationFlag.js";
import { allocateStarterSquadForTeam } from "./starterSquadAllocator.js";
import { runAcademyIntakeForTeam } from "./academyIntake.js";
import { isAcademyEnabled } from "./academyFlag.ts";
import { reconcileAiTeamsForPool, withPoolRetiredColumn } from "./aiTeamGenerator.js";
import { pickNewManagerPool, NEW_MANAGER_TIERS } from "./comebackPlacement.js";
import { fetchAllRows } from "./supabasePagination.js";
import { withSeniorSquadScope } from "./squads.js";
import { reconcilePoolCalendarOnActivation } from "./tierCalendarMaterializer.js";
import { captureException as sentryCapture } from "./sentry.js";
import { ensureMidSeasonSponsor } from "./midSeasonSponsor.js";
import { ensureMandateForTeamFormation } from "./boardMandateEngine.js";
import { YOUTH_POOL_SQUADS, YOUTH_GROUP_TIER, YOUTH_GROUP_SIZE, pickYouthGroupForNewTeam } from "./youthPoolAssignment.js";
import { loadStartableYouthCountsForTeam, newTeamSeatDecision } from "./youthSeatPlan.js";
import { isYouthJoinRunning } from "./youthJoinFlag.ts"; // #8931
import { joinYouthGroupsForTeam } from "./youthSeats.ts"; // #8931
import {
  INITIAL_BALANCE,
  MANAGER_ENTRY_DIVISION,
  SPONSOR_INCOME_BASE,
} from "./economyConstants.js";
import { likeEscape } from "./likeEscape.js";
import { createSmartSignupTeam, withSmartSignupBootstrap } from "./smartSignupPlacement.js";
import { isSmartSignupPlacementEnabled } from "./smartSignupPlacementFlag.js";

const DEFAULT_TEAM_VALUES = {
  balance: INITIAL_BALANCE,
  sponsor_income: SPONSOR_INCOME_BASE,
};

const LEGACY_SIGNUP_PLACEHOLDER_VALUES = {
  balance: new Set([500]),
  sponsor_income: new Set([100, 500]),
};

function createHttpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

// Keep the reporting marker separate from the error and its HTTP payload.
const reportedTeamProfileErrors = new WeakSet();

export function wasTeamProfileErrorReported(error) {
  return reportedTeamProfileErrors.has(error);
}

// ── #9920 · to samtidige oprettelser fra samme manager ───────────────────────
// Holdet oprettes én gang, og ét kald ad gangen gør det færdigt under en
// reservation i databasen (#9307). Det andet kald venter på det første. Loftet
// ligger under klar-skærmens 45 s (TEAM_SETUP_HARD_CAP_MS), så svaret når frem.
const BOOTSTRAP_WAIT_LIMIT_MS = 30_000;
const BOOTSTRAP_POLL_MS = 1_000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** 503 med årsagen i log og Sentry. Aldrig bruger, hold eller navn (#9920). */
function signupUnavailable(reason, waitedMs = 0) {
  const detail = `[team-signup] 503 reason=${reason} waited_ms=${waitedMs}`;
  console.error(detail);
  sentryCapture(new Error(detail), {
    level: "warning",
    fingerprint: ["team-signup-unavailable", reason],
    tags: { component: "team-signup-unavailable", reason },
  });
  return createHttpError(503, "Kunne ikke gemme holdprofil");
}

// ── #1264 · DB-håndhævet unikhed ──────────────────────────────────────────────
// Check-then-insert er racet under samtidige signups (empirisk bekræftet i
// load-testen 2026-06-11): applikations-prechecket ser intet, men en samtidig
// transaktion committer mellem precheck og insert. Autoriteten er derfor
// Postgres-unique-indexes (migration 2026-06-11-teams-unique-user-and-name.sql),
// og 23505-violations håndteres gracefully her.
const UNIQUE_VIOLATION_CODE = "23505";
const TEAMS_USER_ID_UNIQUE_INDEX = "teams_user_id_unique_idx";
const TEAMS_NAME_UNIQUE_INDEX = "teams_name_lower_unique_idx";
const NAME_CONFLICT_RETRY_LIMIT = 3;
const NAME_TAKEN_MESSAGE = "Dette holdnavn er allerede taget — vælg et andet";

function isUniqueViolation(error) {
  return error?.code === UNIQUE_VIOLATION_CODE;
}

// Hvilket unique-index udløste 23505? PostgREST sender constraint-navnet i
// message og nøglen i details — vi matcher begge som fallback for hinanden.
function uniqueViolationTarget(error) {
  const text = `${error?.message ?? ""} ${error?.details ?? ""}`;
  if (text.includes(TEAMS_USER_ID_UNIQUE_INDEX) || text.includes("(user_id)")) {
    return "user_id";
  }
  if (text.includes(TEAMS_NAME_UNIQUE_INDEX) || text.includes("lower(name)")) {
    return "name";
  }
  return "unknown";
}

async function fetchTeamByUserId({ supabase, userId }) {
  const { data: teams, error } = await supabase
    .from("teams")
    .select("*")
    .eq("user_id", userId)
    .limit(1);

  if (error) {
    throw createHttpError(500, error.message);
  }

  return (teams || [])[0] || null;
}

// Insert med 23505-håndtering:
// - user_id-konflikt → et samtidigt bootstrap-kald vandt; returnér det
//   eksisterende hold (idempotent svar, ikke 500 → kontoen er aldrig hold-løs).
// - navne-konflikt → en anden bruger tog navnet i race-vinduet; bounded retry
//   med talsuffiks ("Navn 2", "Navn 3", ...) så signup altid lander et
//   funktionelt hold. Brugeren kan omdøbe bagefter via Min Profil.
// Bemærk: ved dobbelt-bootstrap med SAMME navn kan Postgres rapportere navne-
// indexet før user_id-indexet — suffiks-retryet rammer da user_id-konflikten i
// næste forsøg og konvergerer stadig idempotent.
async function insertTeamHandlingConflicts({
  supabase,
  userId,
  normalizedName,
  normalizedManagerName,
  division,
  leagueDivisionId,
  smartSignup = false,
  signupNow,
}) {
  let nameAttempt = 0;

  while (true) {
    const candidateName = nameAttempt === 0
      ? normalizedName
      : `${normalizedName} ${nameAttempt + 1}`;

    let insertError;
    if (smartSignup) {
      try {
        return await createSmartSignupTeam({
          supabase, userId, name: candidateName, managerName: normalizedManagerName,
          division, balance: DEFAULT_TEAM_VALUES.balance, sponsorIncome: DEFAULT_TEAM_VALUES.sponsor_income,
          now: signupNow,
        });
      } catch (error) {
        if (error?.code === "SMART_SIGNUP_SEASON_CLOSING") {
          throw signupUnavailable("season_closing");
        }
        if (!isUniqueViolation(error)) {
          console.error("[smart-signup] placement failed:", error?.message);
          sentryCapture(error, { tags: { component: "smart-signup-placement" } });
          const responseError = createHttpError(500, error.message);
          reportedTeamProfileErrors.add(responseError);
          throw responseError;
        }
        insertError = error;
      }
    } else {
      const { data: insertedTeam, error } = await supabase
        .from("teams")
        .insert({
          user_id: userId,
          name: candidateName,
          manager_name: normalizedManagerName,
          ...DEFAULT_TEAM_VALUES,
          division,
          // #1608 Task 9: pulje-referencen sættes ved team-create (bund-op-placering).
          // null tilladt indtil puljerne findes (pre-migration / mock).
          league_division_id: leagueDivisionId,
        })
        .select("*")
        .single();
      if (!error) {
        return { team: insertedTeam, created: true };
      }
      insertError = error;
    }

    if (!isUniqueViolation(insertError)) {
      throw createHttpError(500, insertError.message);
    }

    const target = uniqueViolationTarget(insertError);

    if (target === "user_id") {
      const existingTeam = await fetchTeamByUserId({ supabase, userId });
      if (!existingTeam) {
        throw createHttpError(500, "Holdoprettelsen ramte en user_id-konflikt, men holdet kunne ikke findes — prøv igen");
      }
      return { team: existingTeam, created: false };
    }

    if (target === "name") {
      nameAttempt += 1;
      if (nameAttempt > NAME_CONFLICT_RETRY_LIMIT) {
        throw createHttpError(409, NAME_TAKEN_MESSAGE);
      }
      continue;
    }

    throw createHttpError(500, insertError.message);
  }
}

function normalizeValue(value) {
  return String(value ?? "").trim();
}

function getEconomyRepairValues(team) {
  const repair = {};

  if (team?.balance == null || LEGACY_SIGNUP_PLACEHOLDER_VALUES.balance.has(Number(team.balance))) {
    repair.balance = INITIAL_BALANCE;
  }

  if (team?.sponsor_income == null || LEGACY_SIGNUP_PLACEHOLDER_VALUES.sponsor_income.has(Number(team.sponsor_income))) {
    repair.sponsor_income = SPONSOR_INCOME_BASE;
  }

  return repair;
}

// #1608 Task 9 / #1688 · pulje-bevidst placering af ÆGTE nye managere.
// #8967 (ejer 1/12): nye managere lander kun i Division 3 eller 4, i gruppen med
// færrest menneskehold (Division 3 ved lighed). Afløser #6650 (kun Division 4).
// Reglen er ren og ligger i comebackPlacement.pickNewManagerPool.
//
// Returnerer { division, leagueDivisionId }. Graceful fallback: findes ingen aktive
// seniorpuljer i Division 3/4 (pre-migration / minimal test-mock), placeres holdet i
// MANAGER_ENTRY_DIVISION med leagueDivisionId = null (NULL-tolerant som
// updateStandings, #1608). Pensionerede puljer (#5642) og ungdomspuljer (#5536) er
// aldrig et mål.
export async function pickDivisionForNewTeam(supabase) {
  const { data: pools, error: poolsError } = await withPoolRetiredColumn((retiredCol) =>
    withSeniorSquadScope((senior) => senior(supabase
      .from("league_divisions")
      .select(`id, tier, pool_index${retiredCol}`))
      .in("tier", [...NEW_MANAGER_TIERS])));

  if (poolsError) {
    throw createHttpError(500, poolsError.message);
  }

  const allPools = pools || [];
  if (!allPools.some((pool) => NEW_MANAGER_TIERS.includes(pool.tier))) {
    return { division: MANAGER_ENTRY_DIVISION, leagueDivisionId: null };
  }

  // #8967-review: pagineret (PostgREST-loftet på 1000 rækker, #3331); alle hold læses,
  // så tællingen af menneskehold pr. gruppe aldrig afkortes stille.
  let teams;
  try {
    teams = await fetchAllRows(() => supabase
      .from("teams")
      .select(NEW_TEAM_PLACEMENT_TEAM_COLUMNS)
      .order("id", { ascending: true }));
  } catch (teamsError) {
    throw createHttpError(500, teamsError?.message || String(teamsError));
  }

  return choosePoolForNewTeam({ pools: allPools, teams: teams.filter((t) => t.league_division_id != null) });
}

// Kolonnerne choosePoolForNewTeam læser pr. hold. Samlet ét sted, så et read-only
// dry-run (scripts/parkingDryRun.js) henter præcis det samme grundlag som den
// rigtige placering.
export const NEW_TEAM_PLACEMENT_TEAM_COLUMNS =
  "id, league_division_id, is_ai, is_test_account, is_frozen, is_bank, retired_at, pending_removal_at";

/**
 * Ren del af pickDivisionForNewTeam: givet puljerne og ALLE holds placerings-felter,
 * hvilken pulje lander et nyt hold i? Ingen DB — så et dry-run kan simulere flere
 * placeringer i træk ved at lægge hvert placeret hold ind i `teams` før næste kald.
 *
 * @param {{ pools: Array<{id:any, tier:number, pool_index?:number}>, teams: object[] }} args
 * @returns {{ division:number, leagueDivisionId:any }}
 */
export function choosePoolForNewTeam({ pools = [], teams = [] } = {}) {
  const placement = pickNewManagerPool({ pools, teams });
  if (!placement) return { division: MANAGER_ENTRY_DIVISION, leagueDivisionId: null };
  return { division: placement.tier, leagueDivisionId: placement.poolId };
}

async function ensureUniqueTeamName({ supabase, normalizedName, existingTeamId = null }) {
  // Security-audit 2026-06-12 (P4, #1338): dette er et EXACT-match unikheds-check,
  // ikke en søgning. Uden escaping ville et holdnavn som "%" eller "Te_m" virke
  // som LIKE-wildcards og matche fremmede hold (falsk 409 / utilsigtet kollision).
  const { data: teams, error } = await supabase
    .from("teams")
    .select("id")
    .ilike("name", likeEscape(normalizedName));

  if (error) {
    throw createHttpError(500, error.message);
  }

  const conflictingTeam = (teams || []).find((team) => team.id !== existingTeamId);
  if (conflictingTeam) {
    throw createHttpError(409, NAME_TAKEN_MESSAGE);
  }
}

async function ensureBoardProfile({ supabase, team }) {
  const { data: boardProfiles, error: boardLookupError } = await supabase
    .from("board_profiles")
    .select("id")
    .eq("team_id", team.id)
    .limit(1);

  if (boardLookupError) {
    throw createHttpError(500, boardLookupError.message);
  }

  if ((boardProfiles || []).length > 0) {
    return false;
  }

  const { error: boardInsertError } = await supabase
    .from("board_profiles")
    .insert(createInitialBoardProfile({
      teamId: team.id,
      balance: team.balance,
      sponsorIncome: team.sponsor_income,
    }));

  if (boardInsertError) {
    // #1264: et samtidigt bootstrap-kald vandt board-insertet
    // (UNIQUE (team_id, plan_type)) — profilen findes, intet at reparere.
    if (isUniqueViolation(boardInsertError)) {
      return false;
    }
    throw createHttpError(500, boardInsertError.message);
  }

  return true;
}

// #2022 · Sæson-agnostisk identitets-grundlag. Et nyt holds board-identitet
// (grundlaget DNA-forslagene udledes af) skal sættes ved DANNELSE — uanset
// hvilken global sæson holdet starter i — så en sæson-2+-nykommer ikke låses ude
// af DNA-valg. Tidligere skrev kun startSequentialNegotiation feltet (ved sæson-1-
// slut). Idempotent: skriver kun når feltet stadig er NULL, så den ikke
// overskriver et frosset grundlag (samme guard som backfill-stien).
export async function ensureSeasonIdentityBasis({ supabase, team, seasonNumber } = {}) {
  if (!team?.id) {
    throw createHttpError(500, "team is required for identity basis");
  }
  if (team.season_1_identity_basis) {
    return false;
  }

  const { data: riders, error: ridersError } = await supabase
    .from("riders")
    .select(await resolveBoardIdentityRiderSelect(supabase))
    .eq("team_id", team.id);
  if (ridersError) {
    throw createHttpError(500, ridersError.message);
  }

  // #2022: stempl den FAKTISKE sæson holdet dannes i (ikke hardcoded 1), så
  // season_number_observed er sandt for en sæson-2+-nykommer. Slås op når kalderen
  // ikke selv har et tal; defaulter defensivt til 1 hvis ingen aktiv sæson findes.
  let resolvedSeasonNumber = seasonNumber;
  if (resolvedSeasonNumber == null) {
    const { data: activeSeason, error: seasonError } = await supabase
      .from("seasons")
      .select("number")
      .eq("status", "active")
      .maybeSingle();
    if (seasonError) {
      throw createHttpError(500, seasonError.message);
    }
    resolvedSeasonNumber = activeSeason?.number ?? 1;
  }

  const basis = computeSeasonOneIdentity({
    team,
    riders: riders || [],
    seasonNumber: resolvedSeasonNumber,
  });

  const { error: updateError } = await supabase
    .from("teams")
    .update({ season_1_identity_basis: basis })
    .eq("id", team.id)
    .is("season_1_identity_basis", null);
  if (updateError) {
    throw createHttpError(500, updateError.message);
  }

  return true;
}

// #2022 fase 2 · Kalibrér et nyt holds formations-board-mål mod den faktiske
// start-trup. createInitialBoardProfile genererer STATISKE fallback-mål (fx
// min_riders 15) fordi boardet oprettes FØR truppen findes — for et 8-rytters
// entry-hold er det strukturelt uopnåeligt og straffer satisfaction uden at
// manageren kan nå det (#2022's rod-klage). Denne funktion kører EFTER
// allokeringen og erstatter målene på det PENDING formations-board med dem
// generateBoardGoals giver MED trup-kontekst — præcis den kalibrering relaunch-/
// forhandlings-stien allerede bruger; vi lukker blot hullet hvor dannelse omgik den.
//
// Kun pending, ikke-baseline boards røres (forhandlede/baseline-mål bevares).
// Idempotent (samme trup → samme kalibrerede mål) + defensiv (tom trup → no-op,
// behold de statiske mål frem for at nulstille til en tom-trup-kalibrering).
export async function ensureBoardGoalsCalibrated({ supabase, team } = {}) {
  if (!team?.id) {
    throw createHttpError(500, "team is required for goal calibration");
  }

  // #4865 · current_goals SKAL med: uden den ville et fremmed-kilde-mål (fx et
  // accepteret bonustilbuds ekstra-mål lagt på det pending board FØR truppen var
  // klar) læses som undefined og gå tabt når kalibreringen nedenfor overskriver
  // rækken — samme hul som /board/sign og auto-accept havde (preserveExternalGoals).
  const { data: boards, error: boardsError } = await supabase
    .from("board_profiles")
    .select("id, plan_type, focus, current_goals")
    .eq("team_id", team.id)
    .eq("is_baseline", false)
    .eq("negotiation_status", "pending");
  if (boardsError) {
    throw createHttpError(500, boardsError.message);
  }
  if (!(boards || []).length) {
    return false;
  }

  const { data: riders, error: ridersError } = await supabase
    .from("riders")
    .select(await resolveBoardIdentityRiderSelect(supabase))
    .eq("team_id", team.id);
  if (ridersError) {
    throw createHttpError(500, ridersError.message);
  }
  if (!(riders || []).length) {
    return false;
  }

  const teamContext = {
    division: team.division,
    sponsor_income: team.sponsor_income,
    balance: team.balance,
    riders,
  };

  let calibratedAny = false;
  const reputationEnabled = isReputationReadEnabled(await readReputationStage(supabase));
  for (const board of boards) {
    // #4865 · Kalibreringen ejer kun de mål generateBoardGoals selv genererer.
    // Fremmede mål (source ≠ genereret) på den eksisterende række bæres med
    // over uændret — samme guard som /board/sign og auto-accept bruger.
    const calibratedGoals = preserveExternalGoals({
      rebuiltGoals: generateBoardGoals({
        focus: board.focus,
        planType: board.plan_type,
        team: teamContext,
        riders,
        standing: null,
        reputationEnabled,
      }),
      previousGoals: board.current_goals ?? [],
    });
    const { error: updateError } = await supabase
      .from("board_profiles")
      .update({ current_goals: calibratedGoals })
      .eq("id", board.id);
    if (updateError) {
      throw createHttpError(500, updateError.message);
    }
    calibratedAny = true;
  }

  return calibratedAny;
}

// #5676 (Y3 opfølgning, del af #4620) · Ungdomsgruppe-FK'en pr. trup.
function youthFkColumn(squad) {
  return squad === "u23" ? "u23_league_division_id" : "junior_league_division_id";
}

// Nuværende grupper for én ungdomstrup, i den facade pickYouthGroupForNewTeam
// forventer (poolIndex + aiTeamIds/managerTeamIds). Kun de hold der allerede
// har en FK ind i netop denne trups grupper tælles med.
async function loadYouthGroupCandidates(supabase, squad) {
  const { data: pools, error: poolsError } = await supabase
    .from("league_divisions")
    .select("id, pool_index, retired_at")
    .eq("squad", squad)
    .eq("tier", YOUTH_GROUP_TIER);
  if (poolsError) throw new Error(`league_divisions (youth ${squad}): ${poolsError.message}`);
  // #6667: en lukket gruppe (retired_at, fx tømt af regroup) har ingen løb;
  // et nyt eller tilbagevendende hold må aldrig lande der.
  const activePools = (pools || []).filter((p) => p.retired_at == null);
  if (!activePools.length) return { pools: [], groups: [] };

  const col = youthFkColumn(squad);
  const poolIds = activePools.map((p) => p.id);
  const { data: occupants, error: occupantsError } = await supabase
    .from("teams")
    .select(`id, is_ai, ${col}`)
    .in(col, poolIds);
  if (occupantsError) throw new Error(`teams (youth ${squad} occupants): ${occupantsError.message}`);

  const byPoolId = new Map(activePools.map((p) => [p.id, { poolIndex: p.pool_index, aiTeamIds: [], managerTeamIds: [] }]));
  for (const t of occupants || []) {
    const group = byPoolId.get(t[col]);
    if (!group) continue;
    (t.is_ai === true ? group.aiTeamIds : group.managerTeamIds).push(t.id);
  }
  return { pools: activePools, groups: [...byPoolId.values()] };
}

// #5676 (CodeRabbit-fund): pickYouthGroupForNewTeam kan vælge en FULD gruppe (size
// >= groupSize) fordi den har en AI-plads at overtage — men vælger den ALDRIG hvis
// den er fuld og AI-fri (se filteret i youthPoolAssignment.js). Er den valgte gruppe
// fuld, skal ét AI-hold vige FØR det nye hold skrives ind, ellers vokser gruppen til
// 25 uden noget der nogensinde retter det (ingen youth-pendant til
// reconcileAiTeamsForPool). Rækkefølge bevidst evict-FØR-assign: fejler selve
// tildelingen bagefter, står AI-holdet blot uden gruppe igen (under-fyldt, ikke
// over-fyldt) — samme "AI-hold uden gruppe fylder op"-gren som seedYouthPools.js'
// top-up-tilstand allerede retter af sig selv ved næste kørsel (selvhelende).
async function evictAiIfGroupIsFull({ supabase, squad, group }) {
  const size = group.managerTeamIds.length + group.aiTeamIds.length;
  if (size < YOUTH_GROUP_SIZE || !group.aiTeamIds.length) return null;
  const col = youthFkColumn(squad);
  const outId = [...group.aiTeamIds].sort().pop();
  const { error } = await supabase.from("teams").update({ [col]: null }).eq("id", outId);
  if (error) throw new Error(`teams.${col} evict (youth ${squad}): ${error.message}`);
  return outId;
}

// #5676 (Y3 opfølgning, Refs #5646 #5660): et NYT hold skal have løb i S4 —
// placér det i ÉN u23- og ÉN junior-ungdomsgruppe med plads, samme regel
// (flest AI-hold at overtage, ellers næste mindste ledige gruppe) som
// seedYouthPools.js' top-up-tilstand bruger (pickYouthGroupForNewTeam, ren,
// backend/lib/youthPoolAssignment.js). Rører ALDRIG et hold der allerede har
// en gruppe i trup'en (idempotent — samme guard som planYouthTopUp).
//
// Ingen gruppe med plads i trup'en (fx grupperne er ikke seedet endnu, #5646
// er et separat spor) → springes stille over pr. trup; et hold uden
// ungdomsgruppe er en genoprettelig blindgyde (backfill kan rette det senere),
// ikke en blokeret hold-oprettelse.
// #8931 (ejer 30/11): plads først ved startbar trup. Et hold uden mindst
// MIN_RACE_ENTRIES løbsberettigede i truppen får ingen plads, og intet AI-hold
// viger for det.
/**
 * @param {{ supabase?: any, team?: any, loadStartable?: (args: { supabase: any, teamId: string }) => Promise<{ u23: number, junior: number }>, now?: Date, wait?: (ms: number) => Promise<void> }} [args]
 */
export async function assignYouthGroupsForNewTeam({ supabase, team, loadStartable = loadStartableYouthCountsForTeam, now = new Date(), wait } = {}) {
  if (!team?.id) return { assigned: {} };
  // #8931: med "Deltag" tændt er der kun én vej til en ungdomsplads, så et hold aldrig springer køen over.
  // Kan kontakten ikke læses efter flere forsøg, gives ingen plads her (kalderen melder fejlen og går videre).
  if (await isYouthJoinRunning(supabase, { wait })) return joinYouthGroupsForTeam({ supabase, team, now });
  /** @type {Record<string, any>} */
  const assigned = {};
  /** @type {{ u23: number, junior: number } | null} */
  let startable = null;
  for (const squad of YOUTH_POOL_SQUADS) {
    const col = youthFkColumn(squad);
    if (team[col] != null) {
      assigned[squad] = { skipped: "already_assigned" };
      continue;
    }
    startable ??= await loadStartable({ supabase, teamId: team.id });
    const gate = newTeamSeatDecision(startable?.[squad]);
    if (!gate.allowed) {
      assigned[squad] = { skipped: gate.reason, missing: gate.missing };
      continue;
    }
    const { pools, groups } = await loadYouthGroupCandidates(supabase, squad);
    const target = pickYouthGroupForNewTeam({ groups, squad });
    if (!target) {
      assigned[squad] = { skipped: "no_group_available" };
      continue;
    }
    const pool = pools.find((p) => p.pool_index === target.poolIndex);
    if (!pool) {
      assigned[squad] = { skipped: "pool_not_found" };
      continue;
    }
    const evictedAiTeamId = await evictAiIfGroupIsFull({ supabase, squad, group: target });
    const { error } = await supabase.from("teams").update({ [col]: pool.id }).eq("id", team.id);
    if (error) throw new Error(`teams.${col} update (youth ${squad}): ${error.message}`);
    assigned[squad] = { leagueDivisionId: pool.id, poolIndex: pool.pool_index, evictedAiTeamId };
  }
  return { assigned };
}

export async function upsertOwnTeamProfile({
  supabase,
  userId,
  existingTeam = null,
  name,
  managerName,
  // #1560: DI så testen kan verificere at allokeringen kaldes (created===true) vs.
  // ikke (created===false) uden at skulle mocke hele riders/derive-kæden.
  allocateStarterSquad = allocateStarterSquadForTeam,
  ensureSignupSponsor = ensureMidSeasonSponsor,
  // Forever-relaunch (spejler #1560): et NYT hold skal også have ét akademi-kuld.
  // DI så testen kan verificere koblingen + den globale flag-gate uden at mocke
  // hele riders/derive-kæden eller app_config.
  runAcademyCohort = runAcademyIntakeForTeam,
  academyEnabled = isAcademyEnabled,
  // #1739: trim ét AI-fyld-hold fra den pulje det nye hold lander i, så pulje-
  // størrelsen holdes konstant. DI så testen kan verificere koblingen uden at mocke
  // hele AI-generator-kæden.
  reconcileAiTeams = reconcileAiTeamsForPool,
  // #2149 forward-guard: aktiverer det nye hold en SOVENDE pulje (første ægte manager i
  // tier 3/4), skal puljens løbskalender materialiseres — ellers står managere i en pulje
  // uden løb indtil næste manuelle/seasonTransition-kørsel. DI så testen kan verificere
  // koblingen uden at mocke hele materialiserings-kæden.
  reconcilePoolCalendar = reconcilePoolCalendarOnActivation,
  // #5676: DI så testen kan verificere ungdomsgruppe-koblingen uden at mocke
  // hele league_divisions/teams-læse-kæden.
  assignYouthGroups = assignYouthGroupsForNewTeam,
  // #6130: DI saa testen kan verificere mandat-koblingen ved holddannelse.
  ensureFormationMandate = ensureMandateForTeamFormation,
  smartSignupEnabled = isSmartSignupPlacementEnabled,
  signupNow = new Date(),
  // #9920: DI, så prøverne ikke venter i rigtig tid.
  bootstrapWait = sleep,
  bootstrapClock = Date.now,
} = {}) {
  if (!supabase?.from) {
    throw createHttpError(500, "Supabase client is required");
  }

  if (!userId) {
    throw createHttpError(400, "userId is required");
  }

  const normalizedName = normalizeValue(name);
  const normalizedManagerName = normalizeValue(managerName);

  if (normalizedName.length < 3) {
    throw createHttpError(400, "Holdnavn skal være mindst 3 tegn");
  }

  if (normalizedManagerName.length < 2) {
    throw createHttpError(400, "Managernavn skal være mindst 2 tegn");
  }

  const smartSignup = !existingTeam?.id && await smartSignupEnabled(supabase);
  let retriedTeam = smartSignup ? await fetchTeamByUserId({ supabase, userId }) : null;
  if (!retriedTeam) {
    try {
      await ensureUniqueTeamName({
        supabase,
        normalizedName,
        existingTeamId: existingTeam?.id ?? null,
      });
    } catch (error) {
      if (!smartSignup || error.statusCode !== 409) throw error;
      retriedTeam = await fetchTeamByUserId({ supabase, userId });
      if (!retriedTeam) throw error;
    }
  }

  let team;
  let created = false;

  if (retriedTeam) {
    team = retriedTeam;
  } else if (existingTeam?.id) {
    const { data: updatedTeam, error: updateError } = await supabase
      .from("teams")
      .update({
        name: normalizedName,
        manager_name: normalizedManagerName,
        ...getEconomyRepairValues(existingTeam),
      })
      .eq("id", existingTeam.id)
      .select("*")
      .single();

    if (updateError) {
      // #1264: en anden bruger tog navnet mellem precheck og update — ved en
      // eksplicit omdøbning er det rigtige svar 409, ikke auto-suffiks.
      if (isUniqueViolation(updateError) && uniqueViolationTarget(updateError) === "name") {
        throw createHttpError(409, NAME_TAKEN_MESSAGE);
      }
      throw createHttpError(500, updateError.message);
    }

    team = updatedTeam;
  } else {
    const { division, leagueDivisionId } = await pickDivisionForNewTeam(supabase);
    const insertResult = await insertTeamHandlingConflicts({
      supabase,
      userId,
      normalizedName,
      normalizedManagerName,
      division,
      leagueDivisionId,
      smartSignup,
      signupNow,
    });

    team = insertResult.team;
    created = insertResult.created;
  }

  const boardProfileCreated = await ensureBoardProfile({ supabase, team });

  // #1560: et NYT hold skal have en spilbar start-trup (8 ryttere fra den svage
  // #1487-pulje) FØR signup-responsen — ellers er holdet en tom-trup-blindgyde
  // (kan ikke stille op til løb, onboarding-trin 2 kan aldrig fuldføres).
  const finishNewTeam = async () => {
    try {
      await allocateStarterSquad(supabase, team.id);
    } catch (allocError) {
      console.error(
        `[teamProfileEngine] #1560 starter-squad-allokering FEJLEDE for nyt hold ${team.id}:`,
        allocError?.message || allocError,
      );
      throw createHttpError(500, `Holdet blev oprettet, men start-truppen kunne ikke tildeles: ${allocError?.message || allocError}`);
    }

    // #2022: beregn holdets identitets-grundlag fra den netop-tildelte start-trup,
    // så board+DNA er valgbart fra dag 1 — uanset global sæson. Skal køre EFTER
    // allokeringen (ellers tom trup). BEVIDST IKKE-FATAL: et manglende grundlag er
    // en blødere blindgyde end en tom trup (backfill-stien i
    // startSequentialNegotiation + boardIdentityBackfillDryRun.js fanger det), så
    // en fejl her må ikke blokere signup.
    try {
      await ensureSeasonIdentityBasis({ supabase, team });
    } catch (basisError) {
      console.error(
        `[teamProfileEngine] #2022 identitets-grundlag FEJLEDE for nyt hold ${team.id} (ikke-fatal, signup fortsætter):`,
        basisError?.message || basisError,
      );
      sentryCapture(
        basisError instanceof Error ? basisError : new Error(String(basisError)),
        { tags: { component: "team-create-identity-basis" }, extra: { teamId: team.id } },
      );
    }

    // #2022 fase 2: kalibrér formations-board-målene mod den netop-tildelte
    // start-trup, så et entry-hold ikke fastlåses af et strukturelt uopnåeligt
    // statisk mål (min_riders 15 på en 8-rytters trup). Skal køre EFTER
    // allokeringen (ellers tom trup → no-op). BEVIDST IKKE-FATAL: ukalibrerede
    // mål er en blødere blindgyde end en tom trup — boardet virker, blot med de
    // statiske mål — så en fejl her må ikke blokere signup.
    try {
      await ensureBoardGoalsCalibrated({ supabase, team });
    } catch (calibrationError) {
      console.error(
        `[teamProfileEngine] #2022 board-mål-kalibrering FEJLEDE for nyt hold ${team.id} (ikke-fatal, signup fortsætter):`,
        calibrationError?.message || calibrationError,
      );
      sentryCapture(
        calibrationError instanceof Error ? calibrationError : new Error(String(calibrationError)),
        { tags: { component: "team-create-board-goal-calibration" }, extra: { teamId: team.id } },
      );
    }

    // #6130: mandatet oprettes ved selve holddannelsen, ikke foerst ved DNA-valget
    // (hold der aldrig valgte DNA stod uden mandat i dagevis). Idempotent. BEVIDST
    // IKKE-FATAL som de andre trin: et manglende mandat repareres af backfill6130.
    try {
      const mandateOutcome = await ensureFormationMandate(supabase, { teamId: team.id });
      if (mandateOutcome?.skipped === "error") {
        console.error(`[teamProfileEngine] #6130 mandat FEJLEDE for nyt hold ${team.id} (ikke-fatal):`, mandateOutcome.reason);
      }
    } catch (mandateError) {
      console.error(
        `[teamProfileEngine] #6130 mandat FEJLEDE for nyt hold ${team.id} (ikke-fatal, signup fortsætter):`,
        mandateError?.message || mandateError,
      );
      sentryCapture(
        mandateError instanceof Error ? mandateError : new Error(String(mandateError)),
        { tags: { component: "team-create-formation-mandate" }, extra: { teamId: team.id } },
      );
    }

    // #3730: sponsorkontrakt + forholdsmæssig udbetaling for RESTEN af den kørende sæson.
    // Uden den findes holdet ikke når season_start_sponsor udbetales, og får hverken
    // kontrakt eller penge før næste sæsonskifte. Målt i sæson 2: 43 af 43 hold oprettet
    // undervejs fik nul, og 29 af dem havde slet ingen kontrakt. Median-indtægten var
    // 31.125 mod 326.596 for de hold der var med fra sæsonstart — samme division.
    //
    // BEVIDST IKKE-FATAL, samme afvejning som identitets-grundlaget og board-målene
    // ovenfor: et hold uden sponsor er fattigt, men spilbart, og kan repareres bagefter.
    // En blokeret signup kan ikke. Fejlen logges + sendes til Sentry, så den ikke er tavs.
    try {
      await ensureSignupSponsor({ supabase, team });
    } catch (sponsorError) {
      console.error(
        `[teamProfileEngine] #3730 forholdsmæssig sponsor FEJLEDE for nyt hold ${team.id} (ikke-fatal, signup fortsætter):`,
        sponsorError?.message || sponsorError,
      );
      sentryCapture(
        sponsorError instanceof Error ? sponsorError : new Error(String(sponsorError)),
        { tags: { component: "team-create-midseason-sponsor" }, extra: { teamId: team.id } },
      );
    }

    // Forever-relaunch (spejler #1560): et NYT hold får også ét akademi-kuld
    // (3-5 offered, nul tvungen cost) ved signup — ellers er akademiet en
    // forever-relaunch-blindgyde for nye signups. Gated GLOBALT via
    // isAcademyEnabled(supabase) UDEN beta-opts (samme som relaunch-stien,
    // relaunchOrchestrator trin 6.4), så ikke-beta nye signups ikke stille
    // springes over mens flaget er 'on'.
    //
    // BEVIDST IKKE-FATAL DELVIS-FEJL: i modsætning til start-truppen ovenfor
    // (hvis fejl = hele bug'en → bobl op) er et manglende akademi en blødere,
    // genoprettelig blindgyde end en blokeret signup. Fanger vi en fejl her,
    // logger vi den (Sentry + console.error) og FORTSÆTTER — holdet beholder sin
    // start-trup og signup lykkes. (Opfølgning: en retry-sweep der hærder
    // akademi-seedingen mod forbigående fejl, analogt til #1563 for start-truppe.)
    try {
      if (await academyEnabled(supabase)) {
        await runAcademyCohort(supabase, team.id);
      }
    } catch (academyError) {
      console.error(
        `[teamProfileEngine] akademi-kuld-seeding FEJLEDE for nyt hold ${team.id} (ikke-fatal, signup fortsætter):`,
        academyError?.message || academyError,
      );
      sentryCapture(
        academyError instanceof Error ? academyError : new Error(String(academyError)),
        { tags: { component: "team-create-academy" }, extra: { teamId: team.id } },
      );
    }

    // #1739: et nyt ægte hold medregnes nu i puljens felt, så AI-fyld-target falder
    // med 1 — trim ét overskuds-AI-hold fra netop denne pulje, så pulje-størrelsen
    // holdes på POOL_TARGET_SIZE i stedet for at vokse. (Tidligere kørte trim-logikken
    // KUN ved relaunch, så et nyt hold midt i sæsonen efterlod AI-feltet urørt.)
    //
    // BEVIDST IKKE-FATAL: et utrimmet AI-hold er en kosmetisk pulje-overfyldning, ikke
    // en blokeret signup. Fanger vi en fejl, logger vi (Sentry + console.error) og
    // FORTSÆTTER — holdet er oprettet, har trup + akademi, og signup lykkes. Trimmen
    // er desuden idempotent (reconcileAiTeamsForPool top-up'er/trimmer mod target hver
    // gang), så en næste reconcile/relaunch retter en sprunget kørsel. Springes når
    // holdet ikke landede i en pulje (league_division_id=null, pre-migration / mock).
    if (!smartSignup && !team.smart_signup_bootstrap_pending && team.league_division_id != null) {
      try {
        await reconcileAiTeams({ supabase, poolId: team.league_division_id });
      } catch (reconcileError) {
        console.error(
          `[teamProfileEngine] #1739 AI-fyld-trim FEJLEDE for nyt hold ${team.id} i pulje ${team.league_division_id} (ikke-fatal, signup fortsætter):`,
          reconcileError?.message || reconcileError,
        );
        sentryCapture(
          reconcileError instanceof Error ? reconcileError : new Error(String(reconcileError)),
          { tags: { component: "team-create-ai-trim" }, extra: { teamId: team.id, poolId: team.league_division_id } },
        );
      }

      // #2149: signup-flowet fyldte AI-hold op i en sovende tier 3/4-pulje (poolHasCalendar
      // blev true), men INTET materialiserede kalenderen — puljen stod uden løb indtil en
      // manuel kørsel (4/7: pulje 8 håndmaterialiseret som engangsfix). Reconcile'n er
      // idempotent (no-op når puljen allerede har løb i den aktive sæson, dvs. alle normale
      // signups) og afgrænset til den ramte puljes tier, fra næste dag, uden forceTiers.
      //
      // BEVIDST IKKE-FATAL (samme mønster som AI-trimmen): en manglende kalender er en
      // genoprettelig blindgyde (materializeren kan køres igen), ikke en blokeret signup.
      try {
        const calSummary = await reconcilePoolCalendar({ supabase, poolId: team.league_division_id });
        if (calSummary && calSummary.skipped == null) {
          console.log(
            `[teamProfileEngine] #2149 sovende pulje ${team.league_division_id} aktiveret af hold ${team.id} — kalender materialiseret (tier ${calSummary.tier}, ${calSummary.racesInserted} løb fra ${calSummary.from})`,
          );
        }
      } catch (calendarError) {
        console.error(
          `[teamProfileEngine] #2149 kalender-reconcile FEJLEDE for nyt hold ${team.id} i pulje ${team.league_division_id} (ikke-fatal, signup fortsætter):`,
          calendarError?.message || calendarError,
        );
        sentryCapture(
          calendarError instanceof Error ? calendarError : new Error(String(calendarError)),
          { tags: { component: "team-create-calendar-reconcile" }, extra: { teamId: team.id, poolId: team.league_division_id } },
        );
      }
    }

    // #5676 (Y3 opfølgning): et nyt hold skal have ungdomsløb i S4 — placér det i
    // én u23- og én junior-ungdomsgruppe med plads. BEVIDST IKKE-FATAL, samme
    // afvejning som akademi/sponsor/AI-trim ovenfor: en manglende ungdomsgruppe er
    // en genoprettelig blindgyde, ikke en blokeret signup.
    try {
      await assignYouthGroups({ supabase, team });
    } catch (youthGroupError) {
      console.error(
        `[teamProfileEngine] #5676 ungdomsgruppe-placering FEJLEDE for nyt hold ${team.id} (ikke-fatal, signup fortsætter):`,
        youthGroupError?.message || youthGroupError,
      );
      sentryCapture(
        youthGroupError instanceof Error ? youthGroupError : new Error(String(youthGroupError)),
        { tags: { component: "team-create-youth-groups" }, extra: { teamId: team.id } },
      );
    }
  };

  if (team.smart_signup_bootstrap_pending) {
    const claim = () => withSmartSignupBootstrap({
      supabase, teamId: team.id, run: finishNewTeam, complete: true,
    });
    const startedAt = bootstrapClock();
    let outcome = await claim();
    // #9920: et andet kald er i gang med samme hold. Vent på det; giver det op,
    // får dette kald reservationen og gør holdet færdigt.
    while (outcome.state === "busy") {
      const waitedMs = bootstrapClock() - startedAt;
      if (waitedMs >= BOOTSTRAP_WAIT_LIMIT_MS) throw signupUnavailable("bootstrap_busy", waitedMs);
      await bootstrapWait(BOOTSTRAP_POLL_MS);
      outcome = await claim();
    }
    // Only the request that completed provisioning runs the route's creation hooks.
    created = outcome.ran === true;
    // Var det et andet kald, er holdet læst før det blev færdigt: læs det igen.
    // Holdet er oprettet, så en fejl her må ikke blive til et fejlsvar.
    let finished = null;
    if (!created) {
      try {
        finished = await fetchTeamByUserId({ supabase, userId });
      } catch (readError) {
        console.error("[team-signup] reread after wait failed (non-fatal):", readError?.message || readError);
        sentryCapture(readError, { tags: { component: "team-signup-reread" } });
      }
    }
    team = { ...(finished ?? team), smart_signup_bootstrap_pending: false };
  } else if (created) {
    await finishNewTeam();
  }

  return {
    team,
    created,
    boardProfileCreated,
  };
}
