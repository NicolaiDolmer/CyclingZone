/**
 * #3514 S-M2b · Boardroom-endpointet (`GET /board/room`)s aggregerings-modul.
 * =========================================================================
 * Spec: docs/superpowers/specs/2026-08-07-board-mandate-rework-design.md §3.4
 * Addendum: docs/superpowers/specs/2026-09-01-board-mandate-addendum-personer-med-stemme.md
 * Plan: docs/slices/09-board-mandate-rework-MASTER.md
 *
 * `buildBoardRoomPayload({ supabase, teamId })` er den ENESTE aggregator
 * for Boardroom-siden. Route'en (routes/api.js `GET /board/room`) holdes tynd:
 * flag-tjek + auth/team-scoping, resten af sammensætningen sker her, så den kan
 * unit-testes uden Express.
 *
 * KENDTE AFVIGELSER FRA DEN BINDENDE KONTRAKT (rapporteret i PR-beskrivelsen,
 * frontend-workeren skal kunne rette op):
 *
 *  1. `mandate.goals[].labelKey`/`labelParams` er en NY i18n-konvention
 *     (`goalType.<type>`) — der findes IKKE i dag i18n-nøgler for mål-typer i
 *     `board.json` (boardGoals.js::buildGoalLabel returnerer rå dansk tekst).
 *     Content for disse nøgler skal skrives, dette er kun den strukturelle krog.
 *  2. LUKKET 2/9 (#4579): `mandate.goals[].status`-udregningen brugte en LET
 *     håndbygget kontekst (planDuration 1, cumulativeStats 0/0 hardkodet) i
 *     stedet for den fulde `loadGoalContextForBoard`-loader. 177 af 237 aktive
 *     mandater i prod har et `relative_rank`-mål — den lette kontekst manglede
 *     `divisionManagerCount`, så ALLE disse mål evaluerede til
 *     `evaluateGoalProgress`s `awaiting_data` (mappet til `on_track`, se
 *     `mapGoalEvaluationToStatus`) uanset reel placering. Nu: mandatets 1yr-
 *     `board_profiles`-row (`mandateRow.source.from_board_id`, fallback
 *     team_id+plan_type='1yr') hentes best-effort, `loadGoalContextForBoard`
 *     kaldes med den (injicerbar via `loadGoalContext`-parameteren til test),
 *     og den DELTE `buildBoardEvalContext` (samme bygger som /board/status,
 *     weekend- og season-end-stierne, #2469) bygger evaluerings-konteksten.
 *     `awaiting_data` (ægte datamangel — fx plan-sæson 1 uden baseline,
 *     `domestic_dominance` som stadig er et skelet) mappes STADIG til
 *     `on_track` (aldrig en falsk alarm), men hvert `mandate.goals[]`-objekt
 *     bærer nu `awaitingData: boolean` så frontend kan skelne "reelt on
 *     track" fra "vi mangler data endnu".
 *  3. `mandate.goals[].unitKey` er altid `null` — der findes ikke et etableret
 *     enheds-nøgle-system for mål-typer i dag.
 *  4. LUKKET 2/9 (#4578): `board_satisfaction_events.goal_states` (ny nullable
 *     jsonb-kolonne, `database/2026-09-02-4578-board-satisfaction-events-goal-
 *     states.sql`) bærer nu et mål-for-mål-snapshot pr. kvittering, skrevet af
 *     `boardMandateEngine.js::buildGoalStatesFromEvaluation`. `deriveGoalMovements`
 *     sammenligner nabo-tilstande PR. `goal_key` (`boardGoals.js::buildGoalKey`
 *     — indholdsbaseret, IKKE et id, mål har aldrig haft id'er) og finder
 *     "bevægelser" (status/met skifter). `mandate.goals[].receipt.lastMovementAt`/
 *     `lastMovementKey` udfyldes nu fra den seneste bevægelse for målets
 *     nøgle, talt i EJERENS stemme. Rækker skrevet FØR denne PR (og enhver
 *     legacy-række uden `goal_states`) har intet at sammenligne imod og
 *     bidrager ikke til nogen bevægelse — kvitteringen forbliver `null` for
 *     dem, uden fejl (se `deriveGoalMovements`s "legacy-rækker springes over").
 *  5. LUKKET 2/9 (#4578): en `minutes[]`-række kan nu tale i EJERENS stemme,
 *     HVIS rækken bærer `goal_states` og mindst én bevægelse i netop den
 *     række kan tilskrives ét mål med en kendt ejer (`goal_key` slået op mod
 *     mandatets `goals[]` via `resolveGoalOwnerArchetypeKey`) — ved flere
 *     bevægede mål i samme række vinder den med størst `|toRank − fromRank|`
 *     (uafgjort: mandatets mål-rækkefølge). En række UDEN nogen tilskrivelig
 *     bevægelse (legacy-rækker, mandat-niveau-rækker uden `goal_states`,
 *     eller rækker hvor ingen af de bevægede mål har en ejer) falder STADIG
 *     tilbage til FORMANDEN med `receipt_positive`/`receipt_negative` ud fra
 *     fortegnet på `satisfaction_delta` — det er ikke længere ALLE mandat-
 *     niveau-rækker, kun dem uden en tilskrivelig mål-bevægelse. Milepæls-
 *     afgørelser (`mandate.milestone.*`) er stadig ALTID formands-beats,
 *     uanset `goal_states`.
 *  6. `board.members[].role` er en AFLEDT visning (chairman → "chair", ellers
 *     arketypens højeste `category_alignment`-kategori) — `role` er ikke et
 *     persisteret felt på `team_board_members`.
 *  7. LUKKET 2/9 (#4578): `board.members[].mood` afledes nu OGSÅ af mål-
 *     bevægelser på medlemmets EJEDE mål (improved = +1, worsened = -1),
 *     oveni de eksisterende milepæls-linkede kvitteringer — begge slags
 *     samles og sorteres nyeste-først FØR `deriveMemberMood`s 5-seneste-
 *     vindue (MOOD_WINDOW) vælger ud. `deriveMemberMood`s signatur er
 *     UÆNDRET (den filtrerer stadig `ownedEvents` på `ownerArchetypeKey`);
 *     det er kun INPUT-listen kalderen bygger der nu er bredere.
 *  8. `confidence.consequence.lineKey` genbruger `boardConsequences.js`'
 *     eksisterende `consequence.layer.*`-nøgler, som resolves i
 *     `backendMessages`-namespacet, IKKE `board`-namespacet addendummet ellers
 *     bruger til alt andet.
 *  9. `vision.startSeason` er mandatets `season_number` (indeværende sæson),
 *     `endSeason` er den seneste `target_season_number` blandt milepælene.
 *     Ingen af de to er et dedikeret persisteret "vision-vindue"-felt.
 *
 * OPDATERET 1/9 efter integrations-afstemning med frontend-PR'en (#4569, mod
 * denne PR #4570): orkestratoren godkendte afvigelse 2/4/5/6-9 uændret og
 * bad om fire konkrete tilføjelser (afvigelse 1 er dermed rettet, ikke længere
 * en afvigelse):
 *  - `mandate.goals[]`/`vision.milestones[]` bærer nu RÅ mål-felter
 *    (`type`, `target`, `label`, `cumulative`, `race_scope`,
 *    `nationality_code`) så frontend kan bruge sin egen kanoniske
 *    `getBoardGoalLabel`-resolver (`frontend/src/lib/boardGoalLabel.js`)
 *    direkte på objektet. `labelKey`/`labelParams` bevares som separat
 *    fallback (frontend afgør selv hvornår den bruges).
 *  - Ny top-level `team: { dnaKey }`.
 *  - `vision.titleKey` = `vision.title.<dnaKey>` (eller `.default` uden
 *    dnaKey) — ren nøgle-afledning, intet indhold her.
 *  - `board.members[].sinceSeason`: AFLEDT (ikke persisteret) af
 *    `teams.created_at` mod `seasons.start_date` — samme tal for alle
 *    medlemmer i denne runde (ejer-godkendt forenkling), se
 *    `deriveFoundingSeasonNumber`.
 *
 * RETTET 2/9 (#4586): alle tre `sampleVoiceLineOrNull`-kald (chairmanQuote,
 * goal-receipt, minutes) sender nu `context.members: assignedMembers` med —
 * den SAMME liste `namesByArchetype` bygges af. boardVoice.js's kollisions-
 * salt (se boardMandateNames.js) afhænger af de foregående medlemmer i
 * listen, så et enkelt-medlems-kald (uden `members`) kunne give et ANDET
 * navn end medlemskortene for samme (team, arketype) når to basisnavne
 * kolliderede. Se boardVoice.js's modul-header for kontrakten.
 *
 * RETTET 2/9 (#4578): kvitterings-events bærer nu mål-tilstande
 * (`board_satisfaction_events.goal_states`, skrevet af boardMandateEngine.js)
 * — lukker afvigelse 4/5/7 ovenfor. `deriveGoalMovements(events)` finder
 * status/met-skift PR. `goal_key` (`boardGoals.js::buildGoalKey`), og
 * `mandate.goals[].id` er nu SELVE `goal_key` i stedet for den tidligere
 * `type-index`-fallback (mål har aldrig haft persisterede id'er). Ingen
 * historik at migrere: 0 rækker med `mandate_id` var skrevet i prod pr. 2/9
 * (motoren skriver først ved fuld aktivering), så feltet er rent
 * fremadrettet — eksisterende/legacy-rækker uden `goal_states` bidrager
 * hverken til bevægelser eller stemning, og falder tilbage til den
 * eksisterende formands-adfærd (se afvigelse 4/5/7).
 */

import { resolveBoardIdentityRiderSelect } from "./boardProfileAbilities9545.js";
import { getArchetypeByKey } from "./boardArchetypes.js";
import { generateBoardMemberNames } from "./boardMandateNames.js";
import { resolveGoalOwnerArchetypeKey } from "./boardMembers.js";
import { buildGoalKey, countU25RidersForBoard, evaluateGoalProgress, isExpiredSeasonBoundGoal, parseBoardGoals } from "./boardGoals.js";
import { buildBoardEvalContext, loadGoalContextForBoard } from "./boardGoalContext.js";
// #1237 · nettostilling-hjælpere (activeDebt/wageBillPerSeason) til
// no_outstanding_debt (scoreFinanceHealthGoal, boardUtils.js).
import { sumActiveLoanDebt, sumRiderSalaries } from "./boardUtils.js";
import { sampleVoiceLine, BoardVoiceEmptyBucketError } from "./boardVoice.js";
import { MANDATE_CATEGORIES, resolveMandateDisplayGoals } from "./boardMandate.js";
// #7963 · Kategorimetrene regnes af SAMME funktion som dashboardets kort (/board/status → buildBoardOutlook).
import { calculateBoardPerformance } from "./boardEvaluation.js";
import { BOARD_MANDATE_MODEL_FLAG_KEY } from "./boardMandateFlag.js";
import { queryCurrentSeasonActiveMandate } from "./boardMandateEngine.js";
import { readFlagStage } from "./featureStage.js";
import { getActiveConsequencesForTeam, getLayerLabelKey, CONSEQUENCE_LAYERS } from "./boardConsequences.js";
import { areBonusOffersHidden, withoutClosedBonusOffers } from "./bonusOfferDuringSwitch9744.ts";
// #5632 · Samme rene visnings-beregninger som det gamle bestyrelsesrum
// (/board/status, routes/api.js) — genbrugt uændret, ikke kopieret. Se
// derivePassiveModifierForRoom/deriveBonusOfferProgressForRoom nedenfor.
import { computeBonusOfferProgress, computePassiveModifierInfo } from "./boardTransparency.js";
import { isReputationReadEnabled, readReputationStage } from "./reputationFlag.js";
import { captureException } from "./sentry.js";
import { summarizeBoardSponsorEffect } from "./sponsorBoardEffect.js";
import { loadSingleActiveSeason } from "./activeSeasonLookup.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import {
  YOUTH_RESULT_SOURCE,
  deriveYouthResultMoodEvents,
  loadYouthRaceResultsForBoard,
  readYouthMoodTuning,
} from "./boardYouthEvaluation.js";

// #7096 · Ungdomsevalueringen bor i boardYouthEvaluation.js; re-eksporteret her,
// så Boardroom-kalderne og testene har ét indgangspunkt.
export {
  YOUTH_JERSEY_TYPES,
  YOUTH_PODIUM_MAX_RANK,
  YOUTH_RESULT_TYPES,
  deriveYouthResultMoodEvents,
  isYouthFocusedArchetype,
  loadYouthRaceResultsForBoard,
} from "./boardYouthEvaluation.js";

const MINUTES_LIMIT = 10;
const EVENTS_FETCH_LIMIT = 50; // bredere vindue end minutes-loftet, så mood har nok historik
const MOOD_WINDOW = 5;
// Højst ét bonustilbud pr. hold pr. sæson (BOARD_RULES §4, expires_at_season_id-
// guarden), men vi henter et par rækker så sæson-filtreringen i deriveBonusOffer
// har noget at vælge imellem ved sæsonskifte.
const BONUS_OFFER_FETCH_LIMIT = 4;

// #4578 · Rang-orden for goal_states's `status`, brugt af `deriveGoalMovements`
// til at afgøre om et mål er flyttet sig OP eller NED siden sin forrige kendte
// tilstand. `met:true` overtrumfer status og er altid rang 4 (uanset om
// status'en bag et opnået mål tilfældigvis stadig siger "ahead"/"on_track").
// `awaiting_data`/`neutral` (og enhver ukendt status) mapper til `undefined`
// → `null` via `??` → ignoreres helt (hverken bevægelse eller baseline-ændring).
const GOAL_STATUS_RANK = {
  behind: 0,
  watch: 1,
  near_miss: 1,
  on_track: 2,
  ahead: 3,
};

function rankOfGoalState(state) {
  if (!state) return null;
  if (state.met === true) return 4;
  return GOAL_STATUS_RANK[state.status] ?? null;
}

function ensureSupabase(supabase) {
  if (!supabase?.from) throw new Error("Supabase client is required");
}

// reason_category → boardVoice-beat for ÆGTE formands-beats. Milepæls-udfald
// skrives af boardMandateEngine.js's persistMilestoneOutcome (afvigelse 5/7 i
// modul-headeren); "mandate.signed"/"mandate.auto_signed" skrives af
// boardMandateMeeting.js::signMandate (#4557 S-M2c, spec §4.5: "formandens
// meeting_keep-linje som beat") — samme kort giver derfor automatisk et
// friskt formandscitat på Boardroom-payloaden underskrift returnerer.
const CHAIRMAN_BEAT_BY_REASON = {
  "mandate.milestone.achieved": "milestone_achieved",
  "mandate.milestone.achieved_early": "milestone_achieved",
  "mandate.milestone.missed": "milestone_missed",
  "mandate.signed": "meeting_keep",
  "mandate.auto_signed": "meeting_keep",
};

// ---------------------------------------------------------------------------
// Rene, testbare hjælpefunktioner
// ---------------------------------------------------------------------------

/** Chairman → "chair"; ellers arketypens højest-alignede kategori (afvigelse 6). */
export function deriveMemberRole({ archetypeKey, isChairman } = {}) {
  if (isChairman) return "chair";
  const archetype = getArchetypeByKey(archetypeKey);
  const alignment = archetype?.category_alignment || {};
  let best = null;
  for (const category of MANDATE_CATEGORIES) {
    const score = Number(alignment[category] ?? 0);
    if (!best || score > best.score) best = { category, score };
  }
  return best?.category ?? MANDATE_CATEGORIES[0];
}

/**
 * Mapper `evaluateGoalProgress`s status/met-udfald til kontraktens 5-værdi-enum.
 * `mandateStatus` afgør om et ikke-nået mål er "behind" (stadig tid) eller
 * "failed" (mandatet er completed/lapsed, sæsonen er slut).
 */
export function mapGoalEvaluationToStatus({ evaluation, mandateStatus } = {}) {
  if (!evaluation) return "behind";
  if (evaluation.met) return "achieved";
  const isConcluded = mandateStatus === "completed" || mandateStatus === "lapsed";
  if (evaluation.status === "ahead" || evaluation.status === "on_track") {
    return isConcluded ? "failed" : "on_track";
  }
  if (evaluation.status === "near_miss" || evaluation.status === "watch") {
    return isConcluded ? "failed" : "at_risk";
  }
  if (evaluation.status === "behind") {
    return isConcluded ? "failed" : "behind";
  }
  // awaiting_data/neutral (manglende live-data, se afvigelse 2) — en datamangel
  // skal aldrig læses som en falsk alarm, derfor on_track i stedet for et
  // opfundet 6. statustal.
  return isConcluded ? "failed" : "on_track";
}

/** Tal → visningsstreng. Heltal uden decimal, ellers ét decimal. `null` for manglende data. */
export function formatGoalDisplayValue(value) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const num = Number(value);
  return Number.isInteger(num) ? String(num) : String(Math.round(num * 10) / 10);
}

/**
 * Hvem "taler" for én `board_satisfaction_events`-række i referatet, og med
 * hvilket boardVoice-beat? Se afvigelse 5 i modul-headeren.
 *
 * #4578 · `movements` er kalderens FORUDFILTREREDE liste af
 * `deriveGoalMovements`-bevægelser der hører til DENNE række (`eventId ===
 * row.id`), hver beriget med `ownerArchetypeKey` (mål-nøglens ejer, eller
 * `null` hvis ukendt/ikke persisteret i mandatet) og `goalIndex` (målets
 * position i mandatets `goals[]`, brugt til uafgjort-tiebreak). Findes der
 * mindst én bevægelse MED en kendt ejer, taler ejeren af den bevægelse med
 * størst `|toRank − fromRank|` (uafgjort: laveste `goalIndex`, dvs.
 * mandatets egen mål-rækkefølge) — beat'et følger bevægelsens retning, IKKE
 * rækkens samlede `satisfaction_delta`-fortegn. Milepæls-rækker er ALTID
 * formands-beats, uanset `movements` — tjekket sker FØR movements-grenen.
 * Ingen tilskrivelig bevægelse → uændret formands-fallback (fortegn af
 * `satisfaction_delta`).
 */
export function resolveEventSpeaker({ row, chairmanArchetypeKey, movements = [] } = {}) {
  if (!chairmanArchetypeKey) return null;
  const milestoneBeat = CHAIRMAN_BEAT_BY_REASON[row?.reason_category];
  if (milestoneBeat) {
    return { archetypeKey: chairmanArchetypeKey, beat: milestoneBeat, isChairmanBeat: true };
  }

  const attributableMovements = (movements || [])
    .filter((m) => m?.eventId === row?.id && m?.ownerArchetypeKey);
  if (attributableMovements.length) {
    const best = attributableMovements.reduce((champion, candidate) => {
      const championMagnitude = Math.abs(champion.toRank - champion.fromRank);
      const candidateMagnitude = Math.abs(candidate.toRank - candidate.fromRank);
      if (candidateMagnitude > championMagnitude) return candidate;
      if (candidateMagnitude < championMagnitude) return champion;
      // Uafgjort magnitude: mandatets egen mål-rækkefølge afgør (laveste index vinder).
      const championIndex = champion.goalIndex ?? Number.POSITIVE_INFINITY;
      const candidateIndex = candidate.goalIndex ?? Number.POSITIVE_INFINITY;
      return candidateIndex < championIndex ? candidate : champion;
    });
    return {
      archetypeKey: best.ownerArchetypeKey,
      beat: best.direction === "improved" ? "receipt_positive" : "receipt_negative",
      isChairmanBeat: false,
    };
  }

  const beat = Number(row?.satisfaction_delta ?? 0) < 0 ? "receipt_negative" : "receipt_positive";
  return { archetypeKey: chairmanArchetypeKey, beat, isChairmanBeat: false };
}

/**
 * Stemning pr. medlem (addendum §5): seneste N=5 milepæls-kvitteringer på
 * medlemmets ejede mål → positive/neutral/negative. Kun milepæls-linkede
 * events indgår (afvigelse 7) — `ownedEvents` skal være FORUDFILTRERET og
 * -sorteret (nyeste først) af kalderen. Kalderen lægger også mål-bevægelser
 * (#4578) og, for ungdomsfokuserede medlemmer, holdets ungdomsresultater
 * (#7096, `deriveYouthResultMoodEvents`) i samme pulje.
 *
 * `youthWindowCap` (#7096, fra den private tuning) begrænser hvor mange
 * ungdomsresultat-events der kan fylde de 5 pladser: de nyeste op til loftet
 * tæller, ældre ungdomsevents springes over, og pladserne går i stedet til
 * medlemmets øvrige events. Uden loft (null) gælder vinduet som hidtil.
 */
function selectMoodWindow({ ownedEvents = [], archetypeKey, youthWindowCap = null } = {}) {
  const owned = (ownedEvents || []).filter((e) => e.ownerArchetypeKey === archetypeKey);
  const relevant = [];
  let youthTaken = 0;
  for (const event of owned) {
    if (relevant.length >= MOOD_WINDOW) break;
    if (youthWindowCap != null && event.source === YOUTH_RESULT_SOURCE) {
      if (youthTaken >= youthWindowCap) continue;
      youthTaken += 1;
    }
    relevant.push(event);
  }
  return relevant;
}

/**
 * #7928 (F4, ejer 4/12) · Hvorfor et medlem er tilfreds/utilfreds: den NYESTE
 * haendelse i samme 5-vindue som deriveMemberMood, med samme fortegn som
 * stemningen. `null` for neutral eller naar haendelsen ikke kan forklares.
 * Haendelserne beriges i buildBoardRoomPayload med `moodKind` + `moodGoal`.
 */
export function deriveMemberMoodReason({ ownedEvents = [], archetypeKey, youthWindowCap = null, mood } = {}) {
  if (mood !== "positive" && mood !== "negative") return null;
  const wantSign = mood === "positive" ? 1 : -1;
  const event = selectMoodWindow({ ownedEvents, archetypeKey, youthWindowCap })
    .find((e) => Math.sign(Number(e.satisfaction_delta ?? 0)) === wantSign && e.moodKind);
  if (!event) return null;
  const goal = event.moodGoal
    ? { ...buildGoalLabelSource(event.moodGoal), labelKey: `goalType.${event.moodGoal.type ?? "unknown"}` }
    : null;
  return { kind: event.moodKind, goal };
}

export function deriveMemberMood({ ownedEvents = [], archetypeKey, youthWindowCap = null } = {}) {
  const relevant = selectMoodWindow({ ownedEvents, archetypeKey, youthWindowCap });
  if (!relevant.length) return "neutral";
  const sum = relevant.reduce((acc, e) => acc + Number(e.satisfaction_delta ?? 0), 0);
  if (sum > 0) return "positive";
  if (sum < 0) return "negative";
  return "neutral";
}

/**
 * #4578 · Finder "bevægelser" (status/met-skift) pr. mål-nøgle på tværs af
 * `board_satisfaction_events.goal_states`-snapshots. `events` forventes
 * NYESTE-FØRST (samme konvention som resten af filen — boardRoom's egen
 * fetch bruger `.order("created_at", { ascending: false })`); funktionen
 * behandler dem internt ÆLDST→NYEST pr. mål-nøgle, fordi en bevægelse er
 * defineret relativt til målets FORRIGE kendte tilstand.
 *
 * Den FØRSTE gang en `goal_key` optræder er IKKE en bevægelse (der er intet
 * at sammenligne med endnu) — den sætter kun baseline-rangen. Rækker uden
 * `goal_states` (legacy, eller skrevet før #4578) springes helt over: de
 * bidrager hverken til en bevægelse eller til at flytte en mål-nøgles
 * baseline. `awaiting_data`/`neutral`-tilstande (se `rankOfGoalState`)
 * ignoreres på samme måde — en datamangel er hverken en bevægelse eller en
 * ny baseline at sammenligne fremtidige tilstande imod.
 *
 * Returnerer bevægelserne i KRONOLOGISK rækkefølge (ældst → nyest) — den
 * SIDSTE bevægelse for en given `goalKey` i det returnerede array er derfor
 * altid den seneste, hvilket gør "seneste bevægelse pr. mål"-opslag til en
 * simpel sidste-skriv-vinder-reduktion for kaldere.
 */
export function deriveGoalMovements(events = []) {
  const chronological = [...(events || [])].reverse();
  const lastRankByGoalKey = new Map();
  const movements = [];

  for (const row of chronological) {
    const goalStates = Array.isArray(row?.goal_states) ? row.goal_states : null;
    if (!goalStates) continue;

    for (const state of goalStates) {
      const goalKey = state?.goal_key;
      if (!goalKey) continue;
      const rank = rankOfGoalState(state);
      if (rank == null) continue;

      const previousRank = lastRankByGoalKey.get(goalKey);
      if (previousRank != null && previousRank !== rank) {
        movements.push({
          eventId: row.id,
          goalKey,
          at: row.created_at,
          direction: rank > previousRank ? "improved" : "worsened",
          fromRank: previousRank,
          toRank: rank,
        });
      }
      lastRankByGoalKey.set(goalKey, rank);
    }
  }

  return movements;
}

/**
 * Wrapper om `sampleVoiceLine` der degraderer en tom bucket til `null` i
 * stedet for at lade `BoardVoiceEmptyBucketError` boble op og vælte
 * endpointet (design punkt 5 / opgavens arbejdsregler). Enhver ANDEN fejl
 * (ukendt beat/archetypeKey — programmørfejl, ikke en tom bucket) kastes
 * videre uændret.
 *
 * `sampleFn` er injicerbar KUN til test (alle 9 arketyper har i dag fuldt
 * indhold i alle buckets, se boardVoice.js's modul-header — der er derfor
 * ingen ægte tom-bucket-case at ramme med rigtige data i en unit-test).
 * Produktionskode kalder altid med default (den ægte `sampleVoiceLine`).
 */
export function sampleVoiceLineOrNull({ sampleFn = sampleVoiceLine, ...args } = {}) {
  try {
    return sampleFn(args);
  } catch (err) {
    if (err instanceof BoardVoiceEmptyBucketError) return null;
    throw err;
  }
}

/**
 * Værste (højeste-lag) aktive konsekvens → confidence.consequence-linjen.
 *
 * #4557 (overblik + faner) · Lag 6 (bonustilbud) filtreres FRA. Det er
 * bestyrelsens BELØNNING, ikke en straf, og "højeste lag vinder"-reduktionen
 * lod derfor et aktivt tilbud stå som holdets "værste aktive konsekvens" på
 * tillidskortet. Tilbuddet har nu sin egen stribe i mandat-resuméet
 * (`bonusOffer` nedenfor), så samme række ville ellers stå to steder med to
 * modsatte betydninger.
 */
export function deriveConsequenceLine(consequences = []) {
  const penalties = (consequences || []).filter((c) => Number(c.layer) !== CONSEQUENCE_LAYERS.BONUS_OFFER);
  if (!penalties.length) return { active: false, lineKey: null, lineParams: {} };
  const worst = penalties.reduce((a, b) => (Number(b.layer) > Number(a.layer) ? b : a));
  return { active: true, lineKey: getLayerLabelKey(worst.layer), lineParams: {} };
}

/**
 * #9047 · Er tidspunktet på eller efter sæsonens startdag? `startDate` er en
 * dansk kalenderdato, så tidspunktet oversættes til dansk dato før de
 * sammenlignes. Ukendt start → true (kalderen beholder rækken).
 */
function isResolvedInSeason(resolvedAt, startDate) {
  const startDay = String(startDate ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDay)) return true;
  const resolved = new Date(resolvedAt ?? NaN);
  if (Number.isNaN(resolved.getTime())) return false;
  return copenhagenDateString(resolved) >= startDay;
}

/**
 * #4557 · Bonustilbuddet (BOARD_RULES §4, lag 6) på Boardroom-payloaden.
 *
 * Ren visning — INGEN ny mekanik: rækken læses som den er, og accept/afslag
 * går uændret til de eksisterende `POST /board/bonus-offer/{accept,decline}`.
 * `rows` er holdets lag 6-rækker (nyeste først) i status `active`/`accepted`.
 *
 * Sæson-scoping: et tilbud hører til den sæson det blev givet i
 * (`expires_at_season_id`, se `expireSeasonScopedConsequences`). En række med
 * et ANDET sæson-id end den aktive springes over, så sidste sæsons accepterede
 * bonus ikke bliver stående på siden. Et AKTIVT tilbud med `null` (må indløses
 * næste sæson, re-stemples af sæsonskifte-hooket) tæller altid med.
 *
 * #9047 · Hooket stempler kun aktive rækker. Et tilbud accepteret mellem
 * sæsonslut og hooket beholder derfor `null` for altid, og kvitteringen hører
 * kun til den sæson, det blev accepteret i. Kendes sæsonens start ikke, vises
 * rækken som før.
 */
export function deriveBonusOffer({ rows = [], currentSeasonId = null, currentSeasonStartDate = null } = {}) {
  const inSeason = (rows || []).filter((row) => {
    const seasonId = row?.expires_at_season_id ?? null;
    if (seasonId == null && row?.status === "accepted") {
      return isResolvedInSeason(row.resolved_at, currentSeasonStartDate);
    }
    return seasonId == null || currentSeasonId == null || seasonId === currentSeasonId;
  });
  const row = inSeason.find((r) => r?.status === "active") ?? inSeason.find((r) => r?.status === "accepted") ?? null;
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    amount: Number(row.severity ?? 0),
    acceptedAt: row.status === "accepted" ? (row.resolved_at ?? null) : null,
    // Rå mål-felter, samme form som mandate.goals[] — frontends kanoniske
    // getBoardGoalLabel læser præcis disse navne (buildGoalLabelSource).
    extraGoal: {
      type: row.payload?.extra_goal_type ?? null,
      target: row.payload?.extra_goal_target ?? null,
      label: row.payload?.extra_goal_label ?? null,
    },
  };
}

/**
 * Rå mål-felter til frontends kanoniske `getBoardGoalLabel`-resolver
 * (`frontend/src/lib/boardGoalLabel.js`), som læser disse EXAKTE snake_case-
 * navne direkte af goal-objektet. Delt mellem mandate.goals[] og
 * vision.milestones[] — begge kommer fra samme rå mål-form.
 */
/**
 * #7963 · Tillidskortets fire kategorimetre, regnet LIVE af den samme motor-
 * funktion som dashboardets bestyrelseskort (/board/status → buildBoardOutlook →
 * calculateBoardPerformance). Før læste Boardroom `board_relations.category_scores`,
 * et øjebliksbillede fra seneste løbsweekend, mens dashboardet regnede nu: samme
 * økonomi-mål kunne derfor stå med to forskellige procenter. Ét regnestykke, to
 * visninger. Tom liste når der intet 1yr-board er (kalderen beholder da det
 * gemte billede).
 */
export function deriveLiveCategoryScores({ board, standing = null, team = null, context = {} } = {}) {
  if (!board) return [];
  const { scoreBreakdown } = calculateBoardPerformance({ board, standing, team, context });
  const categories = scoreBreakdown?.categories || {};
  // Dashboardet viser `score_pct` (loftet ved 100). Samme felt her, ikke en ny
  // afrunding af `score`, ellers kan de to afvige med et point.
  return MANDATE_CATEGORIES
    .filter((key) => categories[key]?.score_pct != null && Number.isFinite(Number(categories[key].score_pct)))
    .map((key) => ({ key, score: Math.max(0, Math.min(100, Number(categories[key].score_pct))) }));
}

export function buildGoalLabelSource(goal = {}) {
  return {
    type: goal?.type ?? null,
    target: goal?.target ?? null,
    label: goal?.label ?? null,
    cumulative: Boolean(goal?.cumulative),
    race_scope: goal?.race_scope ?? null,
    nationality_code: goal?.nationality_code ?? null,
  };
}

/**
 * Team-ancienniteten et hold på boardet fik sin bestyrelse fra: den seneste
 * sæson hvis `start_date` ligger på eller før `teamCreatedAt`. Falder tilbage
 * til den TIDLIGSTE kendte sæson hvis holdet er oprettet før nogen sæsons
 * `start_date` (fx test-/migrations-data), aldrig `null` når mindst én sæson
 * findes. `seasons` behøver ikke være sorteret af kalderen.
 */
export function deriveFoundingSeasonNumber({ teamCreatedAt, seasons = [] } = {}) {
  const sorted = [...(seasons || [])]
    .filter((s) => Number.isFinite(Number(s?.number)))
    .sort((a, b) => Number(a.number) - Number(b.number));
  if (!sorted.length) return null;

  const createdMs = teamCreatedAt ? new Date(teamCreatedAt).getTime() : NaN;
  if (!Number.isFinite(createdMs)) return Number(sorted[0].number);

  let match = sorted[0];
  for (const season of sorted) {
    const startMs = season.start_date ? new Date(season.start_date).getTime() : null;
    if (startMs != null && Number.isFinite(startMs) && startMs <= createdMs) {
      match = season;
    }
  }
  return Number(match.number);
}

/** 'pending' + sæson-sammenligning → kontraktens current/upcoming; achieved/missed går igennem uændret. */
export function deriveMilestoneStatus({ milestone, currentSeasonNumber } = {}) {
  if (milestone?.status === "achieved") return { status: "achieved", isCurrentSeason: false };
  if (milestone?.status === "missed") return { status: "missed", isCurrentSeason: false };
  const target = Number(milestone?.target_season_number);
  const hasCurrent = currentSeasonNumber != null && Number.isFinite(Number(currentSeasonNumber));
  const isCurrentSeason = hasCurrent && target === Number(currentSeasonNumber);
  // Forfaldne-men-ikke-evaluerede milepæle (target < indeværende sæson, endnu
  // ikke behandlet af season-end-syncet) vises som "current" — de er ikke
  // fremtid, og "missed" må kun sættes af selve evalueringen, aldrig gættes
  // her ud fra sæson-tal alene.
  const isUpcoming = hasCurrent && target > Number(currentSeasonNumber);
  return { status: isUpcoming ? "upcoming" : "current", isCurrentSeason };
}

// ---------------------------------------------------------------------------
// Aggregator
// ---------------------------------------------------------------------------

// Ingen `locale`-parameter: payloaden bærer kun i18n-NØGLER (+ params), aldrig
// oversat tekst — oversættelse sker i frontend (`board`-namespace), jf.
// addendummets stemme-kontrakt punkt 4. En locale-parameter her ville være
// død kode indtil endpointet en dag også skal levere serversiderenderet tekst.
export async function buildBoardRoomPayload({
  supabase,
  teamId,
  // #4579 · injicerbar KUN til test (samme mønster som boardWeekendFinalization.js's
  // deps.loadGoalContext) — produktionskode kalder altid med default.
  loadGoalContext = loadGoalContextForBoard,
  // #7096 · injicerbar KUN til test, samme mønster som loadGoalContext.
  loadYouthResults = loadYouthRaceResultsForBoard,
  // #7096 · vægte/loft fra den private runtime-kilde (fail-closed: null = ungdoms-
  // inputtet er slået fra). Injicerbar til test med syntetiske tal.
  youthTuning = readYouthMoodTuning(),
} = {}) {
  ensureSupabase(supabase);
  if (!teamId) throw new Error("teamId is required");

  // #6773 · Mandatet vælges for den AKTIVE sæson. Uden sæsonfilter vandt et
  // gammelt mandat der var underskrevet efter sit eget sæsonskifte (nyere
  // signed_at end det aktuelle). Sæson-opslaget er derfor startet først, og
  // mandat-opslaget venter kun på det, resten kører stadig parallelt.
  // #6876 · Under sæsonskiftet kan to sæsoner være aktive. Den fælles loader
  // vælger den nyeste og returnerer ét promise, som begge forbrugere deler.
  const activeSeasonPromise = loadSingleActiveSeason(supabase, {
    select: "id, number, start_date", tag: "board-room",
  }).catch((err) => {
    // Preserve Boardroom's best-effort payload on an actual season read error.
    captureException(err);
    return null;
  });
  const mandatePromise = activeSeasonPromise.then((season) =>
    queryCurrentSeasonActiveMandate(supabase, {
      teamId,
      seasonNumber: season?.number ?? null,
    }));
  // #7096 · Ungdomsresultater i indeværende sæson (kun til ungdomsfokuserede
  // medlemmers stemning). Best-effort: en fejlet læsning koster kun dette input,
  // aldrig siden, og påvirker hverken mål, tillid eller seniormål.
  const youthResultsPromise = activeSeasonPromise
    .then((season) => (season?.id && youthTuning
      ? loadYouthResults({ supabase, teamId, seasonId: season.id })
      : []))
    .catch((err) => {
      captureException(err);
      return [];
    });

  // #7928 (ejer 4/12, W1) · Sæsonens faktiske sponsortillæg fra bestyrelsen:
  // sæsonstartens kontrakt-udbetaling bærer kontraktbeløbet (params.base) og
  // modifieren i metadata, så tillidskortet kan vise kroner i stedet for kun
  // en procent. Best-effort: en fejlet læsning koster kun dette tal.
  const sponsorEffectPromise = activeSeasonPromise
    .then(async (season) => {
      if (!season?.id) return null;
      const { data, error } = await supabase.from("finance_transactions")
        .select("amount, metadata")
        .eq("team_id", teamId)
        .eq("season_id", season.id)
        .eq("type", "sponsor")
        .limit(200); // pagination-safe: sponsor-raekker for ét hold i én saeson er faa
      if (error) throw new Error(`sponsor effect lookup failed: ${error.message}`);
      return summarizeBoardSponsorEffect(data ?? [], season.number ?? null);
    })
    .catch((err) => {
      captureException(err);
      return null;
    });

  const [
    relationRes,
    membersRes,
    mandateRes,
    milestonesRes,
    teamRes,
    activeSeason,
    seasonsListRes,
    standingRes,
    ridersRes,
    loansRes,
    eventsRes,
    bonusOfferRes,
    bonusOffersHidden,
    reputationStage,
    mandateModelStage,
    youthResultRows,
  ] = await Promise.all([
    supabase.from("board_relations").select("*").eq("team_id", teamId).maybeSingle(),
    supabase.from("team_board_members")
      .select("archetype_key, selection_kind, alignment_score, is_chairman")
      .eq("team_id", teamId),
    mandatePromise,
    supabase.from("board_vision_milestones").select("*").eq("team_id", teamId)
      .order("target_season_number", { ascending: true }),
    // #4579 · sponsor_income tilføjet: buildBoardEvalContext's currentSponsorIncome
    // (sponsor_growth-målets ikke-baseline-halvdel, se boardGoalContext.js).
    // #1237 · balance tilføjet: nettostilling-input til no_outstanding_debt
    // (scoreFinanceHealthGoal).
    // #7963 · division: identitetsprofilen i deriveLiveCategoryScores (samme felt som /board/status).
    supabase.from("teams").select("team_dna_key, created_at, sponsor_income, balance, division").eq("id", teamId).maybeSingle(),
    activeSeasonPromise,
    // #4557 (1/9-tillæg) · Hele sæson-listen, kun til board.members[].sinceSeason
    // (deriveFoundingSeasonNumber). Lille tabel (én række pr. sæson) — billig
    // ekstra-query, ikke en ny tabel-afhængighed af betydning.
    supabase.from("seasons").select("number, start_date").order("number", { ascending: true }),
    supabase.from("season_standings").select("*").eq("team_id", teamId)
      .order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("riders").select(await resolveBoardIdentityRiderSelect(supabase)).eq("team_id", teamId),
    // #1237 · amount_remaining tilføjet (droppet head:true): activeDebt-input til
    // nettostillingen (scoreFinanceHealthGoal).
    supabase.from("loans").select("id, amount_remaining")
      .eq("team_id", teamId).eq("status", "active"),
    // #4578 · goal_states tilføjet: mål-for-mål-snapshottet deriveGoalMovements
    // sammenligner naboer af pr. goal_key (se boardMandateEngine.js).
    // schema-columns-ok: goal_states tilføjes af database/2026-09-02-4578-board-
    // satisfaction-events-goal-states.sql (applies post-merge under #2642); nullable,
    // ingen graceful-fallback nødvendig (kolonnen findes altid efter merge).
    supabase.from("board_satisfaction_events")
      .select("id, race_name, satisfaction_before, satisfaction_after, satisfaction_delta, goals_met, goals_total, reason_category, created_at, mandate_id, milestone_id, goal_states")
      .eq("team_id", teamId)
      .or("mandate_id.not.is.null,milestone_id.not.is.null")
      .order("created_at", { ascending: false })
      .limit(EVENTS_FETCH_LIMIT),
    // #4557 (overblik + faner) · Lag 6 (bonustilbud, BOARD_RULES §4). Ren
    // LÆSNING — accept/afslag går uændret til de eksisterende
    // POST /board/bonus-offer/{accept,decline}. `getActiveConsequencesForTeam`
    // ovenfor giver kun de AKTIVE rækker; det accepterede tilbud (kvitteringen
    // "Accepted 30 Aug, +200.000 CZ$ credited") kræver også status 'accepted'
    // og rækkens payload/resolved_at, derfor en egen lille query.
    supabase.from("board_consequences")
      .select("id, status, severity, payload, resolved_at, expires_at_season_id")
      .eq("team_id", teamId)
      .eq("layer", CONSEQUENCE_LAYERS.BONUS_OFFER)
      .in("status", ["active", "accepted"])
      .order("created_at", { ascending: false })
      .limit(BONUS_OFFER_FETCH_LIMIT),
    areBonusOffersHidden(supabase),
    readReputationStage(supabase),
    // #5946 · Stadiet afgør om et underskrevet mandats mål er autoritative
    // (resolveMandateDisplayGoals). Fail-safe: fejl/fravær → null → #5751-
    // reconciliationen som før.
    readFlagStage(supabase, BOARD_MANDATE_MODEL_FLAG_KEY),
    youthResultsPromise,
  ]);

  for (const [label, res] of [
    ["board_relations", relationRes],
    ["team_board_members", membersRes],
    ["board_mandates", mandateRes],
    ["board_vision_milestones", milestonesRes],
    ["teams", teamRes],
    ["board_satisfaction_events", eventsRes],
    // #1237 · loans er IKKE best-effort (CodeRabbit, PR #4779): activeDebt/
    // activeLoanCount fodrer no_outstanding_debt-scoren direkte, og en fejlet
    // lookup faldt før tilbage til `[]` = "ingen gæld" = falsk topscore. Kast
    // i stedet, samme retning som boardWeekendFinalization.js's fetchAllRows
    // for samme query (propagerer via Promise.all, ingen stille nul-gæld).
    ["loans", loansRes],
  ]) {
    if (res.error) throw new Error(`${label} lookup failed: ${res.error.message}`);
  }
  // season_standings/riders/seasons-listen er (stadig) best-effort — et hold uden
  // aktiv sæson-standing (fx helt nyt) skal stadig kunne se sit Boardroom, og
  // en fejlende sæson-liste skal kun koste sinceSeason (null), ikke hele siden.
  const standing = standingRes.error ? null : (standingRes.data ?? null);
  const riders = ridersRes.error ? [] : (ridersRes.data ?? []);
  const activeLoanRows = loansRes.data ?? [];
  const activeLoanCount = activeLoanRows.length;
  // #1237 · nettostilling-input til no_outstanding_debt (scoreFinanceHealthGoal).
  const activeDebt = sumActiveLoanDebt(activeLoanRows);
  const seasonsList = seasonsListRes.error ? [] : (seasonsListRes.data ?? []);
  // Best-effort som season_standings/riders: en fejlet lag 6-læsning må koste
  // bonus-striben (null), aldrig hele Boardroom-siden.
  const bonusOfferRows = bonusOfferRes.error ? []
    : withoutClosedBonusOffers(bonusOfferRes.data, { hidden: bonusOffersHidden, currentSeasonId: null });

  const relation = relationRes.data ?? null;
  const assignedMembers = membersRes.data ?? [];
  const mandateRow = mandateRes.data ?? null;
  const milestoneRows = milestonesRes.data ?? [];
  const dnaKey = teamRes.data?.team_dna_key ?? null;
  const currentSeasonNumber = activeSeason?.number ?? null;
  const currentSeasonId = activeSeason?.id ?? null;
  const reputationEnabled = isReputationReadEnabled(reputationStage);
  const events = eventsRes.data ?? [];
  const sinceSeason = deriveFoundingSeasonNumber({
    teamCreatedAt: teamRes.data?.created_at ?? null,
    seasons: seasonsList,
  });

  const fallbackChairmanKey = assignedMembers.find((m) => m.is_chairman)?.archetype_key
    ?? assignedMembers[0]?.archetype_key
    ?? null;

  // ---- #4578: mål-bevægelser (Last movement/stemning/ejer-stemme i referatet) ----
  // `goalOwnerByKey` slår en `goal_key` op mod mandatets EGNE `goals[]` (samme
  // resolveGoalOwnerArchetypeKey-regel `mandate.goals[]`-loopet bruger nedenfor)
  // — en mål-nøgle uden match i mandatet (fx et bonus-mål lagt på et 1yr-board
  // senere end mandatet blev underskrevet) har ingen kendt ejer og ignoreres.
  // Beregnes UBETINGET (tomt map når der ikke er noget mandat) så movements
  // altid kan berige sig selv, uanset om `mandate` ender null nedenfor.
  const mandateGoalsRaw = Array.isArray(mandateRow?.goals) ? mandateRow.goals : [];
  const goalOwnerByKey = new Map();
  mandateGoalsRaw.forEach((goal, index) => {
    goalOwnerByKey.set(buildGoalKey(goal), {
      ownerArchetypeKey: resolveGoalOwnerArchetypeKey({ goal, assignedMembers, fallbackChairmanKey }),
      goalIndex: index,
    });
  });

  // Kronologisk (ældst→nyest) — se deriveGoalMovements's modul-header. Beriges
  // med ejer + mandatets mål-rækkefølge (tiebreak i resolveEventSpeaker).
  const goalMovements = deriveGoalMovements(events);
  const movementsWithOwner = goalMovements.map((movement) => {
    const owner = goalOwnerByKey.get(movement.goalKey) ?? null;
    return { ...movement, ownerArchetypeKey: owner?.ownerArchetypeKey ?? null, goalIndex: owner?.goalIndex ?? null };
  });
  // Kronologisk kildeliste → sidste-skriv-vinder giver den SENESTE bevægelse
  // pr. mål-nøgle, brugt af mandate.goals[]-loopets receipt.lastMovementAt/Key.
  const lastMovementByGoalKey = new Map();
  for (const movement of goalMovements) lastMovementByGoalKey.set(movement.goalKey, movement);

  const namedMembers = generateBoardMemberNames({
    teamId,
    members: assignedMembers.length ? assignedMembers : (fallbackChairmanKey ? [fallbackChairmanKey] : []),
    dnaKey,
  });
  const namesByArchetype = new Map(namedMembers.map((m) => [m.archetype_key, m]));

  // ---- confidence ----
  let consequences = [];
  try {
    consequences = await getActiveConsequencesForTeam(supabase, teamId);
  } catch (err) {
    captureException(err);
    consequences = [];
  }

  const categoryScores = relation?.category_scores || {};
  const categories = MANDATE_CATEGORIES
    .filter((key) => categoryScores[key] != null)
    .map((key) => ({ key, score: Number(categoryScores[key]) }));

  const confidence = {
    value: relation?.confidence ?? null,
    updatedAt: relation?.last_event_at ?? relation?.updated_at ?? null,
    categories,
    consequence: deriveConsequenceLine(consequences),
  };

  // ---- board members (chairman + role, mood filled in efter milestone-events) ----
  const milestoneEventsWithOwner = events
    .filter((e) => e.milestone_id)
    .map((e) => {
      const milestone = milestoneRows.find((m) => m.id === e.milestone_id);
      const ownerArchetypeKey = milestone
        ? resolveGoalOwnerArchetypeKey({
          goal: milestone.goal || {},
          assignedMembers,
          fallbackChairmanKey,
        })
        : null;
      const delta = Number(e.satisfaction_delta ?? 0);
      return {
        ...e,
        ownerArchetypeKey,
        // #7928 (F4) · Til medlemmets "hvorfor" (deriveMemberMoodReason).
        moodKind: delta < 0 ? "milestoneMissed" : delta > 0 ? "milestoneAchieved" : null,
        moodGoal: milestone?.goal ?? null,
      };
    });

  // #4578 · Mål-bevægelser med en kendt ejer bidrager til samme mood-pulje
  // som milepæls-kvitteringerne (improved = +1, worsened = -1, matcher
  // deriveMemberMood's sum-af-fortegn-regel). Slået sammen og sorteret
  // nyeste-først FØR deriveMemberMood's 5-seneste-vindue vælger ud — se
  // afvigelse 7 (lukket) i modul-headeren.
  const movementMoodEvents = movementsWithOwner
    .filter((m) => m.ownerArchetypeKey)
    .map((m) => ({
      ownerArchetypeKey: m.ownerArchetypeKey,
      satisfaction_delta: m.direction === "improved" ? 1 : -1,
      created_at: m.at,
      moodKind: m.direction === "improved" ? "goalAhead" : "goalBehind",
      moodGoal: m.goalIndex != null ? mandateGoalsRaw[m.goalIndex] ?? null : null,
    }));
  // #7096 · Ungdomsresultater (U23/junior) som input til de ungdomsfokuserede
  // medlemmers stemning. Samme pulje og samme 5-seneste-vindue; seniormålene
  // og tilliden læser dem ikke.
  const youthResultMoodEvents = deriveYouthResultMoodEvents({
    rows: youthResultRows ?? [],
    assignedMembers,
    tuning: youthTuning,
  });
  const moodEvents = [
    ...milestoneEventsWithOwner,
    ...movementMoodEvents,
    ...youthResultMoodEvents.map((e) => ({ ...e, moodKind: "youthResults", moodGoal: null })),
  ]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  const youthWindowCap = youthTuning?.windowCap ?? null;
  const boardMembers = assignedMembers.map((m) => {
    const named = namesByArchetype.get(m.archetype_key);
    const mood = deriveMemberMood({ ownedEvents: moodEvents, archetypeKey: m.archetype_key, youthWindowCap });
    return {
      archetypeKey: m.archetype_key,
      name: named?.full_name ?? null,
      initials: named?.initials ?? null,
      role: deriveMemberRole({ archetypeKey: m.archetype_key, isChairman: m.is_chairman }),
      mood,
      moodReason: deriveMemberMoodReason({ ownedEvents: moodEvents, archetypeKey: m.archetype_key, youthWindowCap, mood }),
      // Samme tal for alle medlemmer i denne runde (ejer-godkendt forenkling,
      // 1/9-tillæg) — se deriveFoundingSeasonNumber.
      sinceSeason,
    };
  });

  // ---- chairmanQuote (seneste ægte formands-beat, ellers null) ----
  let chairmanQuote = null;
  if (fallbackChairmanKey) {
    const latestChairmanEvent = events.find((e) => CHAIRMAN_BEAT_BY_REASON[e.reason_category]);
    if (latestChairmanEvent) {
      const beat = CHAIRMAN_BEAT_BY_REASON[latestChairmanEvent.reason_category];
      const line = sampleVoiceLineOrNull({
        beat,
        archetypeKey: fallbackChairmanKey,
        seed: latestChairmanEvent.id,
        // #4586 · HELE bestyrelses-listen med, så boardVoice's kollisions-
        // salt matcher namesByArchetype (medlemskortene) i stedet for at
        // navngive dette ene medlem isoleret (salt altid 0).
        context: { teamId, dnaKey, members: assignedMembers },
      });
      chairmanQuote = line ? {
        textKey: line.quote_key,
        textParams: {},
        memberName: line.member.navn,
        contextKey: `chairmanBeat.${beat}`,
      } : null;
    }
  }

  // ---- 1yr-board mandatet stammer fra (#4579) ----
  // loadGoalContextForBoard kræver et board_id (til board_plan_snapshots).
  // Primært via mandatets migrations-kilde (planToMandate stempler
  // source.from_board_id, se boardMandate.js); fallback for mandater uden den
  // kilde: holdets seneste 1yr-row. Best-effort — en fejlende opslag logges
  // (captureException) men vælter ALDRIG siden; uden et 1yr-board falder
  // loadGoalContext tilbage til goalContext={} nedenfor.
  let oneYearBoard = null;
  if (mandateRow) {
    // #5618 · current_goals tilføjet: reconcileMandateGoalsWithLegacyBoard
    // (boardMandate.js) skal kende de mål den gamle side forhandlede.
    // #5751 · negotiation_status tilføjet: reglen afgøres af om legacy-
    // forhandlingen er AFSLUTTET, ikke af negotiated_at (null på næsten alle
    // prod-rækker). negotiated_at hentes stadig som bagudkompatibelt fallback.
    // #5632 (reviewer-fund) · budget_modifier tilføjet: computePassiveModifierInfo
    // nedenfor skal bruge det PERSISTEREDE tal sponsorEngine/economyEngine
    // faktisk anvender (economyEngine.js:1784, sponsorEngine.js:199), ikke kun
    // et fallback udregnet af confidence.value — se kommentaren ved kaldet.
    // #7963 · focus: kategorivægtene i deriveLiveCategoryScores (samme række som /board/status).
    const BOARD_PROFILE_SELECT = "id, plan_type, focus, seasons_completed, plan_start_season_number, "
      + "plan_start_sponsor_income, current_goals, negotiation_status, negotiated_at, budget_modifier";
    try {
      const fromBoardId = mandateRow.source?.from_board_id ?? null;
      if (fromBoardId) {
        const { data, error } = await supabase.from("board_profiles")
          .select(BOARD_PROFILE_SELECT).eq("id", fromBoardId).maybeSingle();
        // #5618 (CodeRabbit-fund) · Et query-error blev tidligere tavst droppet
        // (samme som "ingen 1yr-board fundet") — en reel DB-fejl (fx et RLS-
        // hul, ikke skema: current_goals/negotiated_at er verificeret mod
        // database/schema-snapshot.json) ville da stille springe #5618-
        // reconciliationen over UDEN et spor i Sentry. Logget, men stadig
        // best-effort (vælter ikke hele Boardroom-siden) — samme resiliens-
        // kontrakt denne funktion allerede havde for sit oprindelige formål
        // (loadGoalContextForBoard's board_id-opslag, #4579).
        if (error) captureException(new Error(`board_profiles (from_board_id) lookup failed: ${error.message}`));
        else oneYearBoard = data ?? null;
      }
      if (!oneYearBoard) {
        const { data, error } = await supabase.from("board_profiles")
          .select(BOARD_PROFILE_SELECT).eq("team_id", teamId).eq("plan_type", "1yr").maybeSingle();
        if (error) captureException(new Error(`board_profiles (team_id+1yr) lookup failed: ${error.message}`));
        else oneYearBoard = data ?? null;
      }
    } catch (err) {
      captureException(err);
      oneYearBoard = null;
    }
  }

  // ---- fuld goal-kontekst (#4579) ----
  // Kaldes kun når der ER et mandat OG en aktiv sæson (uden currentSeasonId er
  // der intet at evaluere cumulative-felter imod). Best-effort: fejler
  // loaderen, fortsættes med goalContext={} — mål der kræver de manglende
  // felter falder tilbage til evaluateGoalProgress's egen awaiting_data-gren
  // (se awaitingData nedenfor).
  let goalContext = {};
  if (mandateRow && currentSeasonId) {
    try {
      goalContext = await loadGoalContext({
        supabase,
        teamId,
        boardId: oneYearBoard?.id ?? null,
        currentSeasonId,
        division: standing?.division ?? null,
        // #1608 · pulje-rang: divisionManagerCount skal tælles pr. pulje når
        // holdet er pulje-allokeret (ellers tier-bredt fallback, se boardGoalContext.js).
        leagueDivisionId: standing?.league_division_id ?? null,
        standings: null,
        planStartSeasonNumber: oneYearBoard?.plan_start_season_number ?? mandateRow.season_number ?? null,
      });
    } catch (err) {
      captureException(err);
      goalContext = {};
    }
  }

  // ---- mandate + goals ----
  let mandate = null;
  // #5632 · Afstand til et bonustilbud (lag 6) + sponsoreffekten (lag 1) —
  // spillerrapport: begge var synlige i det gamle rum (BoardPage.jsx's
  // PassiveModifierLine/BonusOfferProgressLine) men manglede helt i det nye
  // Boardroom. Samme rene funktioner som /board/status (#2310), genbrugt
  // uændret — kun inputtet er mandat-formet i stedet for board_profiles-formet:
  // satisfaction → confidence.value (samme 0-100-skala board_relations.confidence
  // blev migreret fra), goalsMet/goalsTotal → mandatets EGNE mål-tæller (efter
  // #5618-reconciliation ovenfor, så de aldrig kan vise et andet tal end
  // goal-kortene selv). Ingen budget_modifier-kolonne på board_mandates —
  // computePassiveModifierInfo falder da tilbage til satisfactionToModifier(
  // confidence.value), samme fallback funktionen allerede har for et board_profiles-
  // row uden en override.
  let passiveModifier = null;
  let bonusOfferProgress = null;
  if (mandateRow) {
    // #4579 · DELT bygger (samme som /board/status, weekend + season-end,
    // #2469-princippet) — boardRoom driftede før fra de andre live-stier via
    // en håndbygget kontekst; nu er der ét sted en ny kontekst-parameter tilføjes.
    const evalContext = buildBoardEvalContext({
      board: oneYearBoard ?? { plan_type: "1yr", seasons_completed: 0 },
      standing,
      activeLoanCount,
      // #1237 · nettostilling til no_outstanding_debt (scoreFinanceHealthGoal).
      balance: teamRes.data?.balance ?? 0,
      activeDebt,
      wageBillPerSeason: sumRiderSalaries(riders),
      currentSponsorIncome: teamRes.data?.sponsor_income ?? null,
      goalContext,
      seasonNumber: currentSeasonNumber,
      extra: { assignedMembers, reputationEnabled },
    });

    // #7963 · Én sandhed for kategorimetrene: live, som dashboardet.
    if (oneYearBoard) {
      const liveCategories = deriveLiveCategoryScores({
        board: oneYearBoard,
        standing,
        team: { division: teamRes.data?.division ?? null, riders },
        context: evalContext,
      });
      if (liveCategories.length) confidence.categories = liveCategories;
    }

    // #5618/#5751 · En AFSLUTTET legacy 1yr-forhandling (board_profiles.current_goals)
    // overtager target/label pr. mål uanset tidsstempel — men KUN i 'beta'/'off'
    // eller for et ikke-underskrevet mandat. #5946 · Med mandat-modellen 'on' er
    // et underskrevet mandats mål autoritative; den gamle række er en afledt
    // kopi der kan være forældet. Se isMandateGoalsAuthoritative (boardMandate.js).
    const goalsSource = resolveMandateDisplayGoals({
      // #10017 · et bonusmål fra en tidligere eller ukendt sæson gælder ikke og vises ikke.
      mandateGoals: (Array.isArray(mandateRow.goals) ? mandateRow.goals : [])
        .filter((goal) => !isExpiredSeasonBoundGoal(goal, mandateRow.season_number ?? null)),
      mandateSignedAt: mandateRow.signed_at ?? null,
      mandateModelStage: mandateModelStage ?? null,
      legacyGoals: parseBoardGoals(oneYearBoard?.current_goals),
      legacyNegotiationStatus: oneYearBoard?.negotiation_status ?? null,
      legacyNegotiatedAt: oneYearBoard?.negotiated_at ?? null,
    });
    const goals = goalsSource.map((goal) => {
      const goalKey = buildGoalKey(goal);
      const evaluation = evaluateGoalProgress(goal, standing, { riders }, evalContext);
      const ownerArchetypeKey = resolveGoalOwnerArchetypeKey({
        goal,
        assignedMembers,
        fallbackChairmanKey,
      });
      const ownerName = ownerArchetypeKey ? namesByArchetype.get(ownerArchetypeKey) : null;
      const status = mapGoalEvaluationToStatus({ evaluation, mandateStatus: mandateRow.status });

      // #4578 · Last movement: den SENESTE goal_states-bevægelse for denne
      // mål-nøgle, talt i EJERENS stemme (ikke status-baseret som før — se
      // afvigelse 4, lukket, i modul-headeren). Ingen bevægelse endnu (ny
      // mål-nøgle, eller kun legacy-rækker uden goal_states) → begge felter
      // forbliver null, som frontends GoalReceipt allerede kræver.
      const lastMovement = lastMovementByGoalKey.get(goalKey) ?? null;
      let lastMovementKey = null;
      let lastMovementAt = null;
      if (lastMovement && ownerArchetypeKey) {
        const beat = lastMovement.direction === "improved" ? "receipt_positive" : "receipt_negative";
        const line = sampleVoiceLineOrNull({
          beat,
          archetypeKey: ownerArchetypeKey,
          seed: `${lastMovement.eventId}:${goalKey}`,
          // #4586 · se kommentaren ved chairmanQuote ovenfor.
          context: { teamId, dnaKey, members: assignedMembers },
        });
        lastMovementKey = line?.quote_key ?? null;
        lastMovementAt = lastMovement.at;
      }

      const achievedDisplay = formatGoalDisplayValue(evaluation?.actual);
      // #6903: gældsmålets krav er nettostilling >= 0 (goal.target = 0). Evalueringens
      // target er score-kurvens buffer (en sæsons lønsum) og må ikke vises som målet.
      const targetDisplay = formatGoalDisplayValue(goal?.type === "no_outstanding_debt"
        ? (goal?.target ?? 0)
        : (evaluation?.target ?? goal?.target));

      return {
        // #4578 · goal_key (indholdsbaseret) i stedet for den tidligere
        // type-index-fallback — mål har aldrig haft persisterede id'er.
        id: goalKey,
        // #4557 (1/9-tillæg) · rå felter til frontends getBoardGoalLabel — se
        // buildGoalLabelSource + modul-headeren.
        ...buildGoalLabelSource(goal),
        labelKey: `goalType.${goal?.type ?? "unknown"}`,
        labelParams: {
          target: goal?.target ?? null,
          nationalityCode: goal?.nationality_code ?? null,
          raceScope: goal?.race_scope ?? null,
          cumulative: Boolean(goal?.cumulative),
        },
        achievedDisplay,
        targetDisplay,
        unitKey: null,
        status,
        // #4579 · ægte datamangel (evaluateGoalProgress's awaiting_data, mappet
        // til on_track ovenfor for aldrig at vise en falsk alarm) — frontend kan
        // nu vise "vi mangler data endnu" i stedet for at læse status som reel.
        awaitingData: evaluation?.missing_data === true,
        isStretch: goal?.importance === "bonus",
        // #4557 · Et accepteret bonustilbuds ekstra-mål stemples med
        // `source: "bonus_offer"` af accept-routen (api.js). Det er en ANDEN
        // ting end `isStretch` (et hårdere forhandlet mandat-mål), og
        // mockup'en giver de to hver sin mærkat.
        isBonus: goal?.source === "bonus_offer",
        owner: ownerArchetypeKey ? {
          archetypeKey: ownerArchetypeKey,
          name: ownerName?.full_name ?? null,
          initials: ownerName?.initials ?? null,
        } : null,
        receipt: {
          countedKey: `goalReceipt.counted.${goal?.type ?? "unknown"}`,
          countedParams: { achieved: achievedDisplay, target: targetDisplay },
          lastMovementKey,
          lastMovementParams: {},
          lastMovementAt,
          weightedByName: ownerName?.full_name ?? null,
          weightedByLineKey: ownerArchetypeKey ? `archetypes.${ownerArchetypeKey}.label` : null,
        },
      };
    });

    mandate = {
      seasonNumber: mandateRow.season_number ?? null,
      signedAt: mandateRow.signed_at ?? null,
      goals,
    };

    // #5632 (CodeRabbit-fund) · confidence.value er `null` for et mandat UDEN
    // en board_relations-række (fx en ny/backfillet mandat-only relation der
    // endnu ikke har fået sit første confidence-tal). Begge transparency-
    // funktioner behandler `null` som 0 (`satisfaction || 0` internt) — uden
    // denne guard ville et hold med UKENDT tilfredshed vise en falsk "stærk
    // straf"-sponsoreffekt og en beregnet bonus-afstand ud fra et tal der
    // aldrig er målt. Begge felter forbliver `null`, samme disciplin som
    // `mandate`/`vision` når data mangler.
    if (confidence.value != null) {
      // #5632 · Tælles EFTER reconciliation, af de SAMME goals frontend viser
      // — kan aldrig drifte fra goal-kortenes egne "achieved"-mærkater.
      const goalsMet = goals.filter((g) => g.status === "achieved").length;
      const goalsTotal = goals.length;
      // #5632 (reviewer-fund) · Det gamle rum kaldte computePassiveModifierInfo
      // med HELE board_profiles-rækken, så den brugte board.budget_modifier —
      // den PERSISTEREDE modifier sponsorEngine/economyEngine faktisk anvender
      // (economyEngine.js:1784, sponsorEngine.js:199; se BOARD_PROFILE_SELECT
      // ovenfor). Uden `budget_modifier` her faldt funktionen tilbage til
      // satisfactionToModifier(confidence.value), et AFLEDT tal fra
      // board_relations.confidence — ikke samme værdi som den persisterede
      // modifier for knap halvdelen af de aktive mandat-hold (reviewer-fund).
      // `oneYearBoard` er allerede slået op ovenfor til præcis dette formål
      // (#4579/#5618), genbruges her i stedet for et nyt opslag.
      passiveModifier = computePassiveModifierInfo({
        satisfaction: confidence.value,
        budget_modifier: oneYearBoard?.budget_modifier,
      });
      bonusOfferProgress = computeBonusOfferProgress({
        satisfaction: confidence.value,
        goalsMet,
        goalsTotal,
      });
    }
  }

  // ---- vision ----
  let vision = null;
  if (milestoneRows.length) {
    const targetSeasons = milestoneRows.map((m) => Number(m.target_season_number)).filter(Number.isFinite);
    vision = {
      startSeason: mandateRow?.season_number ?? (targetSeasons.length ? Math.min(...targetSeasons) : null),
      endSeason: targetSeasons.length ? Math.max(...targetSeasons) : null,
      // #7928 (F6) · Tidslinjens "Du er her" er den nuværende sæson, ikke mandatets.
      currentSeason: currentSeasonNumber != null && Number.isFinite(Number(currentSeasonNumber)) ? Number(currentSeasonNumber) : null,
      // #4557 (1/9-tillæg) · ren nøgle-afledning, INTET indhold her — frontend
      // forfatter oversættelserne (`vision.title.<dnaKey>`/`.default`).
      titleKey: `vision.title.${dnaKey ?? "default"}`,
      milestones: milestoneRows.map((milestone) => {
        const { status, isCurrentSeason } = deriveMilestoneStatus({ milestone, currentSeasonNumber });
        return {
          id: milestone.id,
          seasonNumber: milestone.target_season_number ?? null,
          // #4557 (1/9-tillæg) · rå felter til frontends getBoardGoalLabel.
          ...buildGoalLabelSource(milestone.goal || {}),
          labelKey: `goalType.${milestone.goal?.type ?? "unknown"}`,
          labelParams: {
            target: milestone.goal?.target ?? null,
            nationalityCode: milestone.goal?.nationality_code ?? null,
            raceScope: milestone.goal?.race_scope ?? null,
            cumulative: Boolean(milestone.goal?.cumulative),
          },
          status,
          isCurrentSeason,
          // #6990/#6991 · "x af 6" på tælle-milepæle. Samme tæller som målets evaluering.
          progress: milestone.goal?.type === "min_u25_riders"
            ? { current: countU25RidersForBoard(riders, currentSeasonNumber), target: milestone.goal?.target ?? null }
            : null,
        };
      }),
    };
  }

  // ---- minutes (kvitterings-feed) ----
  const minutes = events.slice(0, MINUTES_LIMIT).map((row) => {
    // #4578 · resolveEventSpeaker filtrerer selv movementsWithOwner ned til
    // denne rækkes eventId — se afvigelse 5 (lukket) i modul-headeren.
    const speaker = resolveEventSpeaker({ row, chairmanArchetypeKey: fallbackChairmanKey, movements: movementsWithOwner });
    let textKey = null;
    let memberName = null;
    if (speaker) {
      const named = namesByArchetype.get(speaker.archetypeKey);
      memberName = named?.full_name ?? null;
      const line = sampleVoiceLineOrNull({
        beat: speaker.beat,
        archetypeKey: speaker.archetypeKey,
        seed: row.id,
        // #4586 · se kommentaren ved chairmanQuote ovenfor.
        context: { teamId, dnaKey, members: assignedMembers },
      });
      if (line) {
        textKey = line.quote_key;
        memberName = line.member.navn;
      }
    }
    return {
      id: row.id,
      delta: row.satisfaction_delta ?? null,
      textKey,
      textParams: { raceName: row.race_name ?? null },
      memberName,
      occurredAt: row.created_at,
    };
  });

  return {
    enabled: true,
    // #4557 (1/9-tillæg) · frontend viser mockup-undertitlen "{formand}, chair
    // · {DNA-label}" ud fra board.members (role=chair) + dette felt.
    team: { dnaKey },
    confidence,
    mandate,
    // #4557 (overblik + faner) · Lag 6-striben i mandat-resuméet. `null` når
    // holdet hverken har et aktivt eller et accepteret tilbud i denne sæson.
    bonusOffer: deriveBonusOffer({
      rows: bonusOfferRows,
      currentSeasonId,
      currentSeasonStartDate: activeSeason?.start_date ?? null,
    }),
    // #5632 · Afstand til NÆSTE bonustilbud (lag 6, null uden et aktivt mandat)
    // + sponsoreffekten (lag 1, samme tal det gamle rum viste) — se
    // modul-kommentaren ved mandate-blokken ovenfor.
    bonusOfferProgress,
    passiveModifier,
    // #7928 · Sæsonens faktiske tillæg i kroner (null uden kontrakt-række).
    sponsorEffect: await sponsorEffectPromise,
    vision,
    board: { members: boardMembers, chairmanQuote },
    minutes,
  };
}

/**
 * #5946 / #6122 · Onboarding-trin 4 (board_plan_set, GET /me/onboarding-progress)
 * med mandat-modellen 'on'. Trinnet læste kun board_profiles.negotiated_at —
 * men under 'on' er årsmødet den eneste forhandlingsflade, og den gamle
 * 1yr-række (som bærer negotiated_at) kan blive genskrevet efter underskriften
 * (sæsonslut → 'pending' → den gamle auto-accept nulstiller negotiated_at).
 * Spillerrapport: manglende flueben trods underskrevet mandat.
 *
 * Returnerer to signaler, så #5103-skellet (kun en SPILLERHANDLING tæller som
 * done) bevares:
 *   signed           — holdet har et underskrevet mandat (board_mandates.signed_at).
 *   signedByManager  — underskriften var managerens egen: signMandate skriver
 *                      kvitteringen 'mandate.signed' (manager) hhv.
 *                      'mandate.auto_signed' (auto-accept-cronen) i samme kald
 *                      som signed_at (boardMandateMeeting.js).
 * Uden for 'on' (eller ved en fejlet læsning) er begge false, og trinnet falder
 * tilbage til den gamle regel uændret. Kaster aldrig.
 */
export async function loadMandateOnboardingSignal({ supabase, teamId } = {}) {
  const none = { signed: false, signedByManager: false };
  if (!supabase?.from || !teamId) return none;
  try {
    const stage = await readFlagStage(supabase, BOARD_MANDATE_MODEL_FLAG_KEY);
    if (stage !== true && stage !== "on") return none;
    const [signedRes, manualRes] = await Promise.all([
      supabase.from("board_mandates").select("id", { count: "exact", head: true })
        .eq("team_id", teamId).not("signed_at", "is", null),
      supabase.from("board_satisfaction_events").select("id", { count: "exact", head: true })
        .eq("team_id", teamId).eq("reason_category", "mandate.signed"),
    ]);
    if (signedRes.error) throw new Error(`board_mandates (onboarding) lookup failed: ${signedRes.error.message}`);
    if (manualRes.error) throw new Error(`board_satisfaction_events (onboarding) lookup failed: ${manualRes.error.message}`);
    const signed = (signedRes.count || 0) > 0;
    return { signed, signedByManager: signed && (manualRes.count || 0) > 0 };
  } catch (err) {
    captureException(err);
    return none;
  }
}
