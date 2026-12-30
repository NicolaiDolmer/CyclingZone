// backend/lib/sponsorContractsService.js
// DB-laget for sponsor-kontrakter (#1663, Økonomi Fase 2 · udvidet i #2948
// "Sponsorvalg 2.0"). Tilbud genereres deterministisk on-demand (ingen offers-
// tabel) via sponsorOffers.generateOffers ud fra holdets renown (division +
// sidste-sæsons placering, renownEngine). At acceptere et tilbud skriver en
// kontrakt-række med variant, frosne andele og bonusklausuler.
//
// supabase injiceres som service_role-klient (tests injicerer en mock).
//
// Schema-fakta (database/schema.sql + database/2026-07-25-sponsor-choice-2.sql):
//   sponsor_contracts.status CHECK ∈ {'active','expired','replaced','pending'}; to delvise
//     UNIQUE indekser → højst ÉN status='active' OG højst ÉN status='pending' pr. hold.
//     Flip altid den eksisterende aktive/pending væk FØR insert af en ny af samme status.
//   variant/guaranteed_fraction/race_day_share/bonus_clauses er kontraktens frosne
//     sandhed fra pick-tidspunktet; results_bonus_paid håndhæver results_cap.
//   Flow: manager vælger et tilbud for KOMMENDE sæson under nuværende sæson → 'pending'
//     (start_season = kommende). Ved sæson-skifte aktiveres den pending (eller default
//     'safe' oprettes hvis ingen — #2914: et ikke-valg binder 1 sæson, ikke 3).
//   seasons.number er sæson-heltallet; season_standings keyer på season_id (UUID FK
//     til seasons.id), IKKE et nummer → resolv forrige sæsons id først.
import { renownTarget } from "./renownEngine.js";
import { fetchAllRowsChunkedIn } from "./supabasePagination.js";
import { readAll, readAllIn } from "./readAll.ts";
import { applyHumanTeamFilter } from "./humanTeamFilter.js";
import { loadSingleActiveSeason } from "./activeSeasonLookup.js";
import { generateOffers, FULL_CALENDAR_DAYS, guaranteedFractionForLength } from "./sponsorOffers.js";
import { incrementBalanceWithAudit } from "./balanceRpc.js";
import { notifyTeamOwner } from "./notificationService.js";
import { captureException } from "./sentry.js";
import { withSeniorSquadScope } from "./squads.js";
import {
  FINANCE_ACTOR_TYPE,
  FINANCE_REASON,
  FINANCE_RELATED_ENTITY,
} from "./economyConstants.js";

// #3315 (ejer-godkendt 4/8): notificér holdejeren om en sponsor-bonus-udbetaling
// (signing eller season-objective). Aldrig-kastende — kaldes fra sæson-
// transitionens kritiske sti (expireAndRenewContracts/evaluateSeasonObjectives),
// og en notifikationsfejl må ikke vælte fornyelsen/evalueringen, samme forsvar
// som economyEngine.notifyManagerSafe og sponsorRaceDayIncome.notifySponsorPaidSafe.
const SPONSOR_BONUS_MESSAGE_BY_VARIANT = {
  signingBonus: (sponsor, amount) => `${sponsor} paid out a ${amount} CZ$ signing bonus.`,
  objectiveBonus: (sponsor, amount) => `${sponsor} paid out ${amount} CZ$ for meeting your season objective.`,
};

async function notifySponsorBonusPaidSafe(supabase, { teamId, sponsorName, amount, variant }) {
  const sponsor = sponsorName || "Your sponsor";
  try {
    await notifyTeamOwner({
      supabase,
      teamId,
      type: "sponsor_paid",
      title: "Sponsor payout",
      message: SPONSOR_BONUS_MESSAGE_BY_VARIANT[variant](sponsor, amount),
      metadata: {
        titleCode: `notif.sponsorPaid.${variant}.title`,
        titleParams: {},
        messageCode: `notif.sponsorPaid.${variant}.message`,
        messageParams: { sponsor, amount },
      },
    });
  } catch (error) {
    console.error(
      `  ❌ [sponsorContractsService] sponsor_paid notification (${variant}) failed for team ${teamId}: ${error?.message || error}`
    );
    captureException(error, { tags: { flow: "sponsor-contracts", stage: "notify", variant }, teamId });
  }
}

// #2914 (ejer-beslutning 25/7): default ved ikke-valg = 1-sæsons safe-aftale.
// 47 af 73 hold der valgte, valgte 1 sæson — defaulten skal matche flertallet,
// ikke binde passive hold i 3 sæsoner.
// Eksporteret i #2926 så sæson-transitionens PREVIEW bruger nøjagtig samme
// default som fornyelsen — ikke en kopi der kan drive fra hinanden.
export const DEFAULT_RENEW_VARIANT = "safe";

// Henter den reelle sæson-kalenderlængde (seasons.race_days_total) for den aktive
// sæson — bruges som DISPLAY-divisor i tilbud. Falder tilbage til FULL_CALENDAR_DAYS.
async function loadCalendarDays({ supabase }) {
  const { data, error } = await supabase
    .from("seasons")
    .select("race_days_total")
    .eq("status", "active")
    .maybeSingle();
  if (error) throw error;
  const days = Number(data?.race_days_total);
  return Number.isFinite(days) && days > 0 ? days : FULL_CALENDAR_DAYS;
}

// #2913 (ejer-beslutning 25/7): enheden er PR. ETAPE, og divisoren er holdets
// FAKTISKE etapetal i den nye sæson — ikke 28/60 kalenderdage. Bygger et opslag
// { poolId → etapetal } + { tier → gennemsnitligt etapetal } for én sæson, så
// aktiveringen kan sætte raten mod det etapetal holdet reelt kan køre.
// Udbetalingen (sponsorRaceDayIncome) ganger med race.stages pr. løb — med denne
// divisor summer den variable del til race_day_share × target ved fuld deltagelse.
export async function loadSeasonStageCounts({ supabase, seasonNumber }) {
  const { data: season, error: seasonError } = await supabase
    .from("seasons")
    .select("id, number, race_days_total")
    .eq("number", seasonNumber)
    .maybeSingle();
  if (seasonError) throw seasonError;
  const fallbackDays = Number(season?.race_days_total) > 0
    ? Number(season.race_days_total)
    : FULL_CALENDAR_DAYS;
  if (!season?.id) return { byPool: {}, byTier: {}, fallbackDays };

  // #5536: divisoren er holdets SENIOR-etapetal. Ungdomsløb og ungdomspuljer (samme
  // tier 1-4) må hverken tælle med pr. pulje eller i tier-gennemsnittet.
  const { data: races, error: racesError } = await withSeniorSquadScope((senior) => senior(supabase
    .from("races")
    .select("league_division_id, stages"))
    .eq("season_id", season.id));
  if (racesError) throw racesError;

  const byPool = {};
  for (const r of races || []) {
    if (r.league_division_id == null) continue;
    byPool[r.league_division_id] =
      (byPool[r.league_division_id] || 0) + (Number(r.stages) || 1);
  }

  const { data: pools, error: poolsError } = await withSeniorSquadScope((senior) => senior(supabase
    .from("league_divisions")
    .select("id, tier")));
  if (poolsError) throw poolsError;

  const tierTotals = {};
  for (const p of pools || []) {
    const stageCount = byPool[p.id];
    if (!stageCount) continue;
    if (!tierTotals[p.tier]) tierTotals[p.tier] = { sum: 0, pools: 0 };
    tierTotals[p.tier].sum += stageCount;
    tierTotals[p.tier].pools += 1;
  }
  const byTier = {};
  for (const [tier, t] of Object.entries(tierTotals)) {
    byTier[tier] = Math.round(t.sum / t.pools);
  }

  return { byPool, byTier, fallbackDays };
}

// Vælg divisor for ét hold: egen pulje → tier-gennemsnit → race_days_total → 60.
export function resolveStageDivisor(stageCounts, team) {
  const byPool = stageCounts?.byPool || {};
  const byTier = stageCounts?.byTier || {};
  const poolCount = team?.league_division_id != null ? byPool[team.league_division_id] : null;
  if (Number(poolCount) > 0) return Number(poolCount);
  const tierCount = team?.division != null ? byTier[team.division] : null;
  if (Number(tierCount) > 0) return Number(tierCount);
  const fallback = Number(stageCounts?.fallbackDays);
  return fallback > 0 ? fallback : FULL_CALENDAR_DAYS;
}

// Genberegn per_race_day_rate ved AKTIVERING (pending→active) mod holdets reelle
// etape-divisor (#2589 + #2913). Nye rækker (#2948) bærer guaranteed_fraction +
// race_day_share eksplicit — baglæns-udled target fra guaranteed_base og sæt
// raten som race_day_share × target / divisor. Legacy-rækker (uden fraction)
// falder tilbage til length_seasons-opslaget, hvor den variable pulje pr.
// definition var resten (1 − fraction).
//
// Math.round på originalRenownTarget FØRST: fraction (fx 0.55) er ikke eksakt
// repræsentérbar i IEEE-754; uden genopretning af heltallet kan slut-rundingen
// vippe forkert (verificeret eksempel i #2589-kommentaren).
export function recomputeActivationRate(pending, divisor) {
  const guaranteedBase = Number(pending?.guaranteed_base);
  const div = Number(divisor) > 0 ? Number(divisor) : FULL_CALENDAR_DAYS;

  const storedFraction = Number(pending?.guaranteed_fraction);
  const storedShare = Number(pending?.race_day_share);
  if (storedFraction > 0 && Number.isFinite(guaranteedBase)) {
    const originalRenownTarget = Math.round(guaranteedBase / storedFraction);
    const share = Number.isFinite(storedShare) && storedShare >= 0
      ? storedShare
      : 1 - storedFraction;
    return Math.round((originalRenownTarget * share) / div);
  }

  const fraction = guaranteedFractionForLength(pending?.length_seasons);
  if (!fraction || !Number.isFinite(guaranteedBase)) {
    // Ukendt/legacy variant-længde → kan ikke baglæns-udlede sikkert. Behold den
    // lagrede rate frem for at gætte forkert.
    return pending?.per_race_day_rate ?? 0;
  }
  const originalRenownTarget = Math.round(guaranteedBase / fraction);
  return Math.round((originalRenownTarget - guaranteedBase) / div);
}

// ─── #2926 · Delte, rene kontrakt-regler (preview ⇄ udførelse) ────────────────
// Sæson-transitionens dry-run modellerede tidligere en KONTRAKTFRI tilstand
// (division-base + variabel pulje) selvom udbetalingen sker EFTER
// expireAndRenewContracts har gjort én kontrakt aktiv pr. hold. Reglerne herunder
// er den eneste kilde til "hvilken kontrakt bærer den garanterede base i sæson N",
// så previewet og fornyelsen ikke kan drive fra hinanden.

/** Dækker kontrakten stadig `seasonNumber`? (samme test som expireAndRenewContracts). */
export function contractCoversSeason(contract, seasonNumber) {
  return Boolean(contract) && Number(contract.expires_after_season) >= Number(seasonNumber);
}

/** Er den pending kontrakt valgt netop TIL `seasonNumber`? */
export function pendingAppliesToSeason(pending, seasonNumber) {
  return Boolean(pending) && Number(pending.start_season) === Number(seasonNumber);
}

/**
 * Hvilken kontrakt bærer holdets garanterede base i `newSeasonNumber`?
 * Spejler expireAndRenewContracts' tre grene 1:1:
 *   1. "locked"  — den aktive kontrakt dækker stadig sæsonen (beholdes urørt)
 *   2. "pending" — managerens valg for netop denne sæson aktiveres
 *   3. "default" — intet valg → 'safe'-aftalen tildeles automatisk (#2914)
 *
 * Ren funktion: ingen I/O. `renownTargetValue` skal være beregnet med
 * renownEngine.renownTarget mod holdets NUVÆRENDE division + forrige sæsons
 * standings — nøjagtig samme input som loadRenownTargetValue henter i drift.
 * `calendarDays` rører kun DISPLAY-raten; den garanterede base er uafhængig.
 *
 * @returns {{ source: "locked"|"pending"|"default", contract: object }}
 */
export function resolveContractForNewSeason({
  teamId,
  newSeasonNumber,
  activeContract = null,
  pendingContract = null,
  renownTargetValue = 0,
  calendarDays = FULL_CALENDAR_DAYS,
  // #4376: den division default-aftalen ville blive prissat mod. Preview og udfoerelse
  // skal skrive samme vaerdi, ellers viser previewet et divisions-tillaeg der ikke opstaar.
  teamDivision = null,
  // #4860 D: default-grenen prissaettes til vindues-prisen (jf.
  // getUpcomingOffers), ikke slutstillingen.
  // Udelades den, bruges `renownTargetValue` som hidtil — kaldere der ikke kender
  // vindues-prisen faar altsaa uaendret adfaerd.
  defaultRenownTargetValue = null,
} = {}) {
  if (contractCoversSeason(activeContract, newSeasonNumber)) {
    return { source: "locked", contract: activeContract };
  }
  if (pendingAppliesToSeason(pendingContract, newSeasonNumber)) {
    return { source: "pending", contract: pendingContract };
  }
  const offers = generateOffers({
    teamId,
    seasonNumber: newSeasonNumber,
    renownTargetValue: Number.isFinite(defaultRenownTargetValue)
      ? defaultRenownTargetValue
      : renownTargetValue,
    calendarDays,
  });
  const chosen = offers.find((o) => o.variant === DEFAULT_RENEW_VARIANT);
  if (!chosen) throw new Error(`Ukendt variant: ${DEFAULT_RENEW_VARIANT}`);
  return {
    source: "default",
    contract: {
      team_id: teamId,
      sponsor_name: chosen.sponsorName,
      guaranteed_base: chosen.guaranteedBase,
      per_race_day_rate: chosen.perRaceDayRate,
      length_seasons: chosen.lengthSeasons,
      start_season: newSeasonNumber,
      expires_after_season: newSeasonNumber + chosen.lengthSeasons - 1,
      status: "active",
      variant: chosen.variant,
      guaranteed_fraction: chosen.guaranteedFraction,
      race_day_share: chosen.raceDayShare,
      bonus_clauses: chosen.clauses,
      signed_division: Number.isInteger(teamDivision) ? teamDivision : null,
      // Markør: rækken findes ikke i DB endnu — den OPRETTES af
      // expireAndRenewContracts ved skiftet. Kun til preview/rapportering.
      simulated: true,
    },
  };
}

// #7928: contractRaceDayPool bor nu i sponsorOffers.js (ren, ingen DB-imports),
// så finance-prognosen kan bruge samme regnestykke. Re-eksporteret her.
export { contractRaceDayPool } from "./sponsorOffers.js";

/** Signing-bonussen på en kontrakt (0 hvis klausulen ikke findes). */
export function contractSigningBonus(contract) {
  const clause = (contract?.bonus_clauses || []).find((c) => c?.type === "signing");
  const amount = Number(clause?.amount);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

export async function getActiveContract({ supabase, teamId }) {
  const { data, error } = await supabase
    .from("sponsor_contracts")
    .select("*")
    .eq("team_id", teamId)
    .eq("status", "active")
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

export async function getPendingContract({ supabase, teamId }) {
  const { data, error } = await supabase
    .from("sponsor_contracts")
    .select("*")
    .eq("team_id", teamId)
    .eq("status", "pending")
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

// #4376: holdets division NU — den værdi et tilbud prissættes mod. Skrives på
// kontrakten som `signed_division` ved signering. Eksporteret så preview-stien og
// tests kan bruge nøjagtig samme opslag som forhandlingen.
// `.single()` (ikke `.maybeSingle()`) med vilje: vi er midt i at skrive en kontrakt for
// holdet, så et manglende hold er en reel fejl der skal kastes — og det er samme
// query-form som loadRenownTargetValue lige har brugt til at prissætte tilbuddet.
export async function loadTeamDivision({ supabase, teamId }) {
  const { data, error } = await supabase
    .from("teams")
    .select("id, division")
    .eq("id", teamId)
    .single();
  if (error) throw error;
  return Number.isInteger(data?.division) ? data.division : null;
}

// Beregner holdets renownTarget for en kommende sæson ud fra forrige sæsons
// placering. Frisk hold (ingen forrige sæson / ingen placering) → renownTarget
// falder tilbage til division-base × 1,0.
//
// `priceDivision` (#4376 timing-fix): override af den division tilbuddet
// prissættes mod. Bruges KUN af expireAndRenewContracts' default-fornyelse
// (se dér) til at prissætte mod holdets division FØR sæsonskiftets
// oprykninger/nedrykninger — ellers er `team.division` allerede den NYE
// værdi (komprimeringen skriver den FØR denne funktion kaldes) og aftalen
// låser den nye divisions fulde base. Alle andre kaldere (interaktiv
// tilbudsvisning/-valg) lader den stå på null og beholder eksisterende adfærd.
//
// `renownSeasonNumber` (#4860 D): hvilken sæsons tilbudsvindue multiplieren skal
// læses som-af. Default er `seasonNumber` (= i dag: standings for seasonNumber-1).
// getUpcomingOffers sætter den ét trin tilbage (#9987) for at
// genskabe den pris safe-tilbuddet blev VIST til da vinduet åbnede — se dér.

// Én sæsons placeringer, ufiltreret. #2909: et hold der er rykket op/ned mellem
// sæsoner findes IKKE i sin NYE division sidste sæson — filtrér derfor aldrig FØR
// opslag på team_id. Præcis samme mønster som udbetalings-stien (economyEngine.js
// processSeasonStart / seasonTransition.js preview).
async function loadStandingsForSeasonNumber({ supabase, seasonNumber }) {
  if (!Number.isFinite(seasonNumber) || seasonNumber < 1) return [];
  const { data: season, error: seasonError } = await supabase
    .from("seasons")
    .select("id, number")
    .eq("number", seasonNumber)
    .maybeSingle();
  if (seasonError) throw seasonError;
  if (!season?.id) return [];

  const { data: rows, error: standingsError } = await supabase
    .from("season_standings")
    .select("season_id, team_id, division, rank_in_division, total_points")
    .eq("season_id", season.id);
  if (standingsError) throw standingsError;
  return rows || [];
}

async function loadRenownTargetValue({
  supabase,
  teamId,
  seasonNumber,
  priceDivision = null,
  renownSeasonNumber = null,
}) {
  const { data: team, error: teamError } = await supabase
    .from("teams")
    .select("id, division")
    .eq("id", teamId)
    .single();
  if (teamError) throw teamError;
  const division = Number.isInteger(priceDivision) ? priceDivision : (team?.division ?? null);

  const asOfSeason = Number.isInteger(renownSeasonNumber) ? renownSeasonNumber : seasonNumber;

  // Primærkilden er sæsonen lige før tilbudsvinduet (asOfSeason - 1).
  let allStandings = await loadStandingsForSeasonNumber({
    supabase,
    seasonNumber: asOfSeason - 1,
  });
  let lastSeasonStanding = allStandings.find((s) => s.team_id === teamId) || null;

  // #4860 A (ejer-beslutning 17/9): findes der INGEN stilling for holdet i den
  // sæson — typisk fordi sæsonen lige er begyndt og season_standings stadig er
  // tom — så brug sidste AFSLUTTEDE sæsons SLUTSTILLING (asOfSeason - 2) i stedet
  // for tavst at falde til multiplier 1,00. Et etableret hold der vælger sponsor
  // FØR sæsonens første løb fik ellers 1,00, mens nøjagtig samme valg en uge
  // senere gav op til 1,40 (målt i prod 6/9: 30 af 43 pending S4-aftaler).
  // Findes heller ikke den, er svaret 1,00 som hidtil (renownTarget med
  // lastSeasonStanding = null) — aldrig et gæt.
  if (!lastSeasonStanding) {
    const olderStandings = await loadStandingsForSeasonNumber({
      supabase,
      seasonNumber: asOfSeason - 2,
    });
    const olderStanding = olderStandings.find((s) => s.team_id === teamId) || null;
    if (olderStanding) {
      allStandings = olderStandings;
      lastSeasonStanding = olderStanding;
    }
  }

  // Sammenligningskonteksten (median/rank-faktor) er divisionen holdet FAKTISK
  // konkurrerede i den sæson stillingen kommer fra — standingens EGEN division,
  // ikke holdets nye.
  const divisionStandings = lastSeasonStanding
    ? allStandings.filter((s) => s.division === lastSeasonStanding.division)
    : [];

  return renownTarget({ division, lastSeasonStanding, divisionStandings });
}

// `renownTargetValue`: allerede beregnet target (springer opslaget over). Bruges af
// expireAndRenewContracts' default-fornyelse, der selv skal sammenholde to targets
// (#4860 D). Alle andre kaldere lader den stå på null.
export async function getOffers({
  supabase,
  teamId,
  seasonNumber,
  priceDivision = null,
  renownTargetValue = null,
}) {
  const resolvedTarget = Number.isFinite(renownTargetValue)
    ? renownTargetValue
    : await loadRenownTargetValue({
        supabase,
        teamId,
        seasonNumber,
        priceDivision,
      });
  const calendarDays = await loadCalendarDays({ supabase });
  return generateOffers({
    teamId,
    seasonNumber,
    renownTargetValue: resolvedTarget,
    calendarDays,
  });
}

// #9987 (ejer 28/12): tilbud til den KOMMENDE sæson regnes ud fra den sidst AFSLUTTEDE
// sæsons slutstilling, hele vejen gennem den igangværende. Tilbudsvinduet for sæson N
// åbner, når N−1 starter, så det er N−2 (`renownSeasonNumber: N − 1` læser sæsonen før N−1).
// Den igangværende sæsons stilling bruges aldrig: den er tom ved starten, selv om alle hold
// har en række fra dag ét (seasonStandingsBootstrap), og ét løb siger næsten intet.
//
// ÉN funktion for det viste tilbud, det valgte, default-'safe' ved skiftet og prognosen.
// Derfor kan tavshed aldrig give mere end handling (#4860 D), og prisen afhænger ikke af,
// om sæsonskiftet når at sætte den gamle sæson til completed først.
export async function getUpcomingOffers({ supabase, teamId, upcomingSeasonNumber, priceDivision = null }) {
  // Sæson 1 → 2: der findes ingen afsluttet sæson før vinduet, så dér gælder den
  // hidtidige regel uændret.
  const renownSeasonNumber = upcomingSeasonNumber - 2 < 1 ? null : upcomingSeasonNumber - 1;
  const renownTargetValue = await loadRenownTargetValue({
    supabase,
    teamId,
    seasonNumber: upcomingSeasonNumber,
    priceDivision,
    renownSeasonNumber,
  });
  return getOffers({ supabase, teamId, seasonNumber: upcomingSeasonNumber, priceDivision, renownTargetValue });
}

// #7928 F1: det 'safe'-tilbud et hold faktisk får, hvis det ikke vælger. ÉN kilde for
// både sæsonskiftets default-fornyelse og økonomiprognosen. `priceDivision` = holdets
// division før skiftet; null betyder teams.division (midt i sæsonen er det samme division).
export async function getDefaultRenewOffer({ supabase, teamId, newSeasonNumber, priceDivision = null }) {
  const offers = await getUpcomingOffers({ supabase, teamId, upcomingSeasonNumber: newSeasonNumber, priceDivision });
  return offers.find((o) => o.variant === DEFAULT_RENEW_VARIANT) || null;
}

// #4376 timing-fix: holdets division i sæsonen der lige sluttede (season_standings
// for newSeasonNumber-1), IKKE teams.division — komprimeringen (compressPyramid)
// skriver oprykninger/nedrykninger til teams.division FØR expireAndRenewContracts
// kører i samme sæsonskifte-batch, så et opslag mod teams her ville prissætte den
// auto-fornyede 'safe'-aftale mod divisionen EFTER flytningen. Samme kilde som
// database/2026-08-29-division-adjustment.sql's signed_division-backfill bruger
// som primær kandidat. Batch-hentet ÉN gang for hele transitionen (ikke pr. hold)
// — samme mønster som loadSeasonStageCounts.
async function loadPreTransitionDivisions({ supabase, newSeasonNumber }) {
  const prevNumber = newSeasonNumber - 1;
  if (prevNumber < 1) return new Map();

  const { data: prevSeason, error: seasonError } = await supabase
    .from("seasons")
    .select("id")
    .eq("number", prevNumber)
    .maybeSingle();
  if (seasonError) throw seasonError;
  if (!prevSeason?.id) return new Map();

  const { data: rows, error: standingsError } = await supabase
    .from("season_standings")
    .select("team_id, division")
    .eq("season_id", prevSeason.id);
  if (standingsError) throw standingsError;

  return new Map((rows || []).map((r) => [r.team_id, r.division]));
}

// #2948: varianten persisteres nu på rækken → stabil markering af managerens
// valg. Legacy pending-rækker (variant IS NULL trods backfill burde ikke
// findes) falder tilbage til det gamle length+base-match.
function derivePendingVariant(pending, targetSeasonNumber, offers) {
  if (!pending || pending.start_season !== targetSeasonNumber) return null;
  if (pending.variant) return pending.variant;
  const match = offers.find(
    (o) =>
      o.lengthSeasons === pending.length_seasons &&
      o.guaranteedBase === pending.guaranteed_base,
  );
  return match ? match.variant : null;
}

// Forhandlings-tilstand for nuværende sæson.
//
// #3316 (ejer-beslutning 4/8): et hold der INGEN aktiv kontrakt har overhovedet
// — et nyoprettet hold midt i sæsonen, eller en af de kontraktløse D4-hold
// audit'en fandt (16 uden nogen sponsor_contracts-række) — skal IKKE vente til
// næste sæsonskifte. De forhandler for INDEVÆRENDE sæson (immediate: true), og
// accept aktiverer straks (se acceptOfferImmediately) i stedet for at skrive en
// 'pending' der først aktiveres ved sæsonskiftet. Ingen separat backfill-sti
// nødvendig: tilbuddene genereres deterministisk on-demand her, så de 16 hold
// rammer denne gren automatisk næste gang de henter /sponsor/offers (fx ved
// Board-side-mount) — se PR-body for begrundelsen.
//
// Et hold MED en aktiv kontrakt kan forhandle for den KOMMENDE sæson
// (currentSeasonNumber + 1) hvis kontrakten udløber ved slutningen af
// nuværende sæson (expires_after_season <= currentSeasonNumber) — uændret
// pending-semantik, fornyelser venter stadig til sæsonskiftet.
export async function getNegotiationState({ supabase, teamId, currentSeasonNumber }) {
  const active = await getActiveContract({ supabase, teamId });

  if (!active) {
    const offers = await getOffers({ supabase, teamId, seasonNumber: currentSeasonNumber });
    const pending = await getPendingContract({ supabase, teamId });
    // Rører IKKE en pending for en SENERE sæson (fx et af de 5 D4-hold der
    // allerede har valgt et tilbud for næste sæson under den gamle semantik —
    // den forbliver urørt og aktiveres normalt ved det sæsonskifte, #3316
    // PR-scope). Kun en pending der (usædvanligt) allerede peger på
    // INDEVÆRENDE sæson vises som "valgt" her.
    const pendingVariant = derivePendingVariant(pending, currentSeasonNumber, offers);
    return {
      negotiable: true,
      upcomingSeasonNumber: currentSeasonNumber,
      offers,
      pendingVariant,
      immediate: true,
    };
  }

  const upcomingSeasonNumber = currentSeasonNumber + 1;
  const negotiable = active.expires_after_season <= currentSeasonNumber;

  const offers = negotiable
    ? await getUpcomingOffers({ supabase, teamId, upcomingSeasonNumber })
    : [];

  const pending = await getPendingContract({ supabase, teamId });
  const pendingVariant = derivePendingVariant(pending, upcomingSeasonNumber, offers);

  return { negotiable, upcomingSeasonNumber, offers, pendingVariant, immediate: false };
}

// Manager vælger et tilbud for den KOMMENDE sæson. Skriver en 'pending' række
// (start_season = upcomingSeasonNumber) med variant + frosne andele + klausuler;
// den aktiveres ved sæson-skiftet via expireAndRenewContracts.
export async function acceptOffer({ supabase, teamId, upcomingSeasonNumber, variant }) {
  const offers = await getUpcomingOffers({ supabase, teamId, upcomingSeasonNumber });
  const chosen = offers.find((o) => o.variant === variant);
  if (!chosen) throw new Error(`Ukendt variant: ${variant}`);

  // #4376: den division tilbuddet blev prissat mod. Det er PRAECIS den vaerdi
  // loadRenownTargetValue lige har laest i getOffers ovenfor — den lagres her frem for
  // at blive rekonstrueret senere, fordi rekonstruktionen er udefineret for hold uden
  // standing i den forrige saeson (23 af 230 maalt 29/8). Se docs/SPONSOR_RULES.md §3.
  const signedDivision = await loadTeamDivision({ supabase, teamId });

  // Flip en evt. eksisterende pending til 'replaced' FØR insert (delvist UNIQUE
  // index tillader kun én pending pr. hold).
  const { error: updateError } = await supabase
    .from("sponsor_contracts")
    .update({ status: "replaced" })
    .eq("team_id", teamId)
    .eq("status", "pending");
  if (updateError) throw updateError;

  const row = {
    team_id: teamId,
    sponsor_name: chosen.sponsorName,
    guaranteed_base: chosen.guaranteedBase,
    per_race_day_rate: chosen.perRaceDayRate,
    length_seasons: chosen.lengthSeasons,
    start_season: upcomingSeasonNumber,
    expires_after_season: upcomingSeasonNumber + chosen.lengthSeasons - 1,
    status: "pending",
    variant: chosen.variant,
    guaranteed_fraction: chosen.guaranteedFraction,
    race_day_share: chosen.raceDayShare,
    bonus_clauses: chosen.clauses,
    signed_division: signedDivision,
  };
  const { data, error } = await supabase
    .from("sponsor_contracts")
    .insert(row)
    .select()
    .single();
  if (error) throw error;
  return data || row;
}

// #3316 (ejer-beslutning 4/8, løsning A): manager vælger et tilbud for
// INDEVÆRENDE sæson — holdet har ingen aktiv kontrakt (nyoprettet midt i
// sæsonen, eller en af de kontraktløse D4-hold audit'en fandt). Aktiverer
// straks (status='active', activated_at=now) i stedet for at skrive 'pending'.
//
// Rammer (ejer-mandat):
//   - race-day-rate + bonusklausuler (signing her) gælder fra activated_at —
//     sponsorRaceDayIncome filtrerer løb completet FØR dette tidspunkt, så
//     der aldrig sker bagudbetaling for løb holdet allerede kørte uden
//     kontrakt.
//   - INGEN guaranteed_base-udbetaling her. Basen krediteres udelukkende af
//     economyEngine.processSeasonStart ved den næste RIGTIGE sæson-start —
//     den kører ikke om igen for dette hold nu, så feltet skrives som
//     kontraktens frosne sandhed (bruges korrekt af næste sæsons ceiling/
//     payout-beregning) uden at nogen kreditering sker i denne funktion.
//   - per_race_day_rate genberegnes mod holdets EGEN etape-divisor for
//     INDEVÆRENDE sæson (samme #2913-mønster som expireAndRenewContracts'
//     default-fornyelse) — ikke pick-tidens FULL_CALENDAR_DAYS-fallback.
export async function acceptOfferImmediately({ supabase, teamId, seasonNumber, variant, now = new Date() }) {
  const offers = await getOffers({ supabase, teamId, seasonNumber });
  const chosen = offers.find((o) => o.variant === variant);
  if (!chosen) throw new Error(`Ukendt variant: ${variant}`);

  // Flip KUN en eksisterende pending der peger på DENNE sæson (defensiv
  // oprydning af en usædvanlig dangling række). Rør ALDRIG en pending for en
  // SENERE sæson — det er præcis de 5 D4-holds allerede-valgte tilbud for
  // næste sæson, som denne PR bevidst IKKE må røre (se PR-body).
  const existingPending = await getPendingContract({ supabase, teamId });
  if (existingPending && existingPending.start_season === seasonNumber) {
    const { error: updateError } = await supabase
      .from("sponsor_contracts")
      .update({ status: "replaced" })
      .eq("id", existingPending.id);
    if (updateError) throw updateError;
  }

  // Samme #2913-mønster som expireAndRenewContracts: bulk .in()-opslag (ikke
  // .single()) så league_division_id er pålideligt med — resolveStageDivisor
  // skal kunne ramme holdets EGEN pulje, ikke kun tier-gennemsnittet.
  const stageCounts = await loadSeasonStageCounts({ supabase, seasonNumber });
  const { data: teamRows, error: teamError } = await supabase
    .from("teams")
    .select("id, division, league_division_id")
    .in("id", [teamId]);
  if (teamError) throw teamError;
  const teamRow = (teamRows || []).find((t) => t.id === teamId) || null;
  const divisor = resolveStageDivisor(stageCounts, teamRow);

  const target = Math.round(chosen.guaranteedBase / chosen.guaranteedFraction);
  const perRaceDayRate = Math.round((target * chosen.raceDayShare) / divisor);

  const row = {
    team_id: teamId,
    sponsor_name: chosen.sponsorName,
    guaranteed_base: chosen.guaranteedBase,
    per_race_day_rate: perRaceDayRate,
    length_seasons: chosen.lengthSeasons,
    start_season: seasonNumber,
    expires_after_season: seasonNumber + chosen.lengthSeasons - 1,
    status: "active",
    variant: chosen.variant,
    guaranteed_fraction: chosen.guaranteedFraction,
    race_day_share: chosen.raceDayShare,
    bonus_clauses: chosen.clauses,
    // #4376: den division tilbuddet blev prissat mod. loadRenownTargetValue laeste
    // netop denne vaerdi da tilbuddet blev genereret ovenfor.
    signed_division: teamRow?.division ?? null,
    activated_at: now.toISOString(),
  };
  const { data, error } = await supabase
    .from("sponsor_contracts")
    .insert(row)
    .select()
    .single();
  if (error) throw error;

  const contract = data || row;
  await creditSigningBonus({ supabase, contract });
  return contract;
}

// Signing bonus (#2948): krediteres én gang ved aktivering. Idempotent pr.
// kontrakt via idempotency_key — gentagne transition-kørsler er harmløse.
const signingBonusAmount = (contract) =>
  Number((contract.bonus_clauses || []).find((c) => c.type === "signing")?.amount) || 0;
const signingBonusKey = (contract) => `sponsor_signing:${contract.id}`;

async function creditSigningBonus({ supabase, contract }) {
  const amount = signingBonusAmount(contract);
  if (amount <= 0) return;
  const { skipped } = await incrementBalanceWithAudit(
    supabase,
    {
      teamId: contract.team_id,
      delta: amount,
      payload: {
        type: "sponsor_signing_bonus",
        amount,
        description: `Sponsor — signing bonus (${contract.sponsor_name})`,
        // #3198-fund-7b: metadata.code lader FinancePage vise en oversat tekst
        // i stedet for den rå engelske description ovenfor (kun brugt som
        // fallback for legacy-rækker uden metadata).
        metadata: {
          code: "tx.sponsor.signingBonus",
          params: { sponsorName: contract.sponsor_name },
        },
        actor_type: FINANCE_ACTOR_TYPE.SYSTEM,
        actor_id: null,
        source_path: "sponsorContractsService.creditSigningBonus",
        reason_code: FINANCE_REASON.SPONSOR_SIGNING_BONUS,
        related_entity_type: FINANCE_RELATED_ENTITY.SEASON,
        related_entity_id: null,
        idempotency_key: signingBonusKey(contract),
      },
    },
    { allowDuplicate: true }
  );
  // #3315 (ejer-godkendt 4/8): kun ved faktisk kreditering (ikke et idempotent skip).
  if (!skipped) {
    await notifySponsorBonusPaidSafe(supabase, {
      teamId: contract.team_id,
      sponsorName: contract.sponsor_name,
      amount,
      variant: "signingBonus",
    });
  }
}

// Sæsonmåls-klausul-typer (#2948 "top_half", #3192 "top_40pct" — se
// docs/audits/2026-08-03-sponsor-archetype-ev-3192.md). NYE ambition-tilbud
// genereres kun med "top_40pct" (sponsorOffers.ARCHETYPES), men allerede-tegnede
// kontrakter med "top_half" skal blive ved med at evaluere korrekt for deres
// fulde løbetid — frosne klausuler må ALDRIG ændres retroaktivt.
const OBJECTIVE_THRESHOLD_FRACTION = { top_half: 0.5, top_40pct: 0.4 };

// #7928 (F10, ejer 4/12) · Holdets placering i sin pulje lige nu, til
// "Du er nr. 9 af 20, top 45 %" ved saesonmaals-klausulen. Samme pulje-regel som
// evaluateSeasonObjectives (league_division_id, rank_in_division). null uden en
// placering (ingen standing endnu, eller ingen pulje).
export function divisionStandingFromRows(rows = [], teamId) {
  const own = (rows || []).find((r) => r?.team_id === teamId);
  const rank = Number(own?.rank_in_division);
  if (!own || own.league_division_id == null || !Number.isFinite(rank) || rank < 1) return null;
  const poolSize = (rows || []).filter((r) => r?.league_division_id === own.league_division_id).length;
  if (poolSize < 1) return null;
  return { rank, poolSize };
}

export async function loadDivisionStanding({ supabase, teamId, seasonNumber }) {
  if (!Number.isInteger(seasonNumber)) return null;
  const { data: season, error: seasonError } = await supabase
    .from("seasons").select("id").eq("number", seasonNumber).maybeSingle();
  if (seasonError || !season?.id) return null;
  const { data: own, error: ownError } = await supabase
    .from("season_standings").select("team_id, league_division_id, rank_in_division")
    .eq("season_id", season.id).eq("team_id", teamId).maybeSingle();
  if (ownError || !own || own.league_division_id == null) return null;
  // pagination-safe: én division i én sæson, få hold (langt under 1000 rækker).
  const { data: pool, error: poolError } = await supabase
    .from("season_standings").select("team_id, league_division_id, rank_in_division")
    .eq("season_id", season.id).eq("league_division_id", own.league_division_id);
  if (poolError) return null;
  return divisionStandingFromRows(pool || [], teamId);
}

// Sæsonmåls-klausul (#2948): "slut i top-X af din division" → engangs-
// beløb ved sæsonafslutning. Evalueres for ALLE aktive kontrakter med klausulen
// (flersæsons-aftaler tjener den hver sæson), FØR expireAndRenewContracts flipper
// status. Idempotent pr. (kontrakt, sæson). Additiv-isoleret: kaldes i try/catch
// fra seasonTransition — en fejl her må ikke vælte skiftet.
export async function evaluateSeasonObjectives({ supabase, finishedSeasonNumber }) {
  const { data: season, error: seasonError } = await supabase
    .from("seasons")
    .select("id")
    .eq("number", finishedSeasonNumber)
    .maybeSingle();
  if (seasonError) throw seasonError;
  if (!season?.id) return { evaluated: 0, paid: 0 };

  const { data: contracts, error: contractsError } = await supabase
    .from("sponsor_contracts")
    .select("id, team_id, sponsor_name, bonus_clauses")
    .eq("status", "active");
  if (contractsError) throw contractsError;

  const withObjective = (contracts || []).filter((c) =>
    (c.bonus_clauses || []).some((cl) => cl.type === "season_objective")
  );
  if (!withObjective.length) return { evaluated: 0, paid: 0 };

  const { data: standings, error: standingsError } = await supabase
    .from("season_standings")
    .select("team_id, league_division_id, rank_in_division")
    .eq("season_id", season.id);
  if (standingsError) throw standingsError;

  const poolSizes = {};
  for (const s of standings || []) {
    if (s.league_division_id == null) continue;
    poolSizes[s.league_division_id] = (poolSizes[s.league_division_id] || 0) + 1;
  }
  const standingByTeam = new Map((standings || []).map((s) => [s.team_id, s]));

  let paid = 0;
  for (const contract of withObjective) {
    const clause = contract.bonus_clauses.find((cl) => cl.type === "season_objective");
    const amount = Number(clause?.amount) || 0;
    if (amount <= 0) continue;

    const standing = standingByTeam.get(contract.team_id);
    const poolSize = standing ? poolSizes[standing.league_division_id] : null;
    const rank = Number(standing?.rank_in_division);
    const thresholdFraction = OBJECTIVE_THRESHOLD_FRACTION[clause.objective];
    const achieved =
      thresholdFraction != null &&
      Number.isFinite(rank) &&
      Number(poolSize) > 0 &&
      rank <= Math.ceil(poolSize * thresholdFraction);
    if (!achieved) continue;

    const { skipped } = await incrementBalanceWithAudit(
      supabase,
      {
        teamId: contract.team_id,
        delta: amount,
        payload: {
          type: "sponsor_objective_bonus",
          amount,
          description: `Sponsor — season objective met (${contract.sponsor_name})`,
          // #3198-fund-7b: se creditSigningBonus ovenfor.
          metadata: {
            code: "tx.sponsor.objectiveBonus",
            params: { sponsorName: contract.sponsor_name },
          },
          actor_type: FINANCE_ACTOR_TYPE.SYSTEM,
          actor_id: null,
          source_path: "sponsorContractsService.evaluateSeasonObjectives",
          reason_code: FINANCE_REASON.SPONSOR_OBJECTIVE_BONUS,
          related_entity_type: FINANCE_RELATED_ENTITY.SEASON,
          related_entity_id: season.id,
          idempotency_key: `sponsor_objective:${contract.id}:${finishedSeasonNumber}`,
        },
      },
      { allowDuplicate: true }
    );
    if (!skipped) {
      paid += 1;
      // #3315 (ejer-godkendt 4/8): kun ved faktisk kreditering.
      await notifySponsorBonusPaidSafe(supabase, {
        teamId: contract.team_id,
        sponsorName: contract.sponsor_name,
        amount,
        variant: "objectiveBonus",
      });
    }
  }

  return { evaluated: withObjective.length, paid };
}

// #4515 · results_cap er et SÆSON-loft, ikke et kontrakt-loft.
//
// results_bonus_paid akkumulerer hver gang en sejr-/podie-bonus udbetales
// (sponsorRaceDayIncome.js) og blev aldrig nulstillet. For 'results'-varianten,
// der er toårig (sponsorOffers.js), betød det at et hold som brugte loftet op i
// sit første år kørte hele det andet år uden en eneste resultat-bonus — mens
// den garanterede base og løbsdagsraten blev fornyet per sæson som normalt.
// Målt i prod 31/8: Team WolkerWessels havde brugt 238.000 af 238.000 i S2 og
// fik 0 i S3; BPTrain havde 3.780 tilbage af 166.950.
//
// Loftet følger nu samme rytme som resten af kontrakten. Dette er det eneste
// sted en flersæsons-kontrakt krydser en sæsongrænse — aktiverings- og
// default-stierne nedenfor opretter altid en frisk række med forbrug 0.
//
// Betinget write: uden guarden ville hver sæsonovergang skrive en række pr.
// låst kontrakt (200+ i prod) blot for at sætte 0 til 0.
async function resetResultsBonusCap({ supabase, contract }) {
  if (!contract?.id) return;
  if (!(Number(contract.results_bonus_paid) > 0)) return;

  const { error } = await supabase
    .from("sponsor_contracts")
    .update({ results_bonus_paid: 0 })
    .eq("id", contract.id);
  if (error) throw error;
  contract.results_bonus_paid = 0;
}

// Sæson-skifte: for hvert hold — behold en stadig-låst kontrakt; ellers udløb den
// gamle ('expired') og AKTIVÉR holdets pending valg (flip pending->active) med
// per-etape-rate mod holdets reelle etape-divisor (#2913) + signing bonus. Hvis
// ingen matchende pending findes: opret default 'safe'-kontrakt (#2914).
//
// activatedAt (#3316): sættes kun, når fornyelsen sker EFTER skiftet
// (renewContractAfterSwitch). Så gælder samme regel som for et valg midt i sæsonen:
// ingen løbspenge bagud. Selve skiftet lader den være NULL.
export async function expireAndRenewContracts({ supabase, newSeasonNumber, teamIds, activatedAt = null }) {
  const activation = activatedAt ? { activated_at: activatedAt } : {};
  // Ét opslag for divisorer + holdenes nye pulje/tier (komprimeringen har kørt
  // FØR transitionen, jf. drejebogen — teams bærer S2-værdierne her).
  const stageCounts = await loadSeasonStageCounts({ supabase, seasonNumber: newSeasonNumber });
  // #4376 timing-fix: holdenes division FØR denne transitions oprykninger/
  // nedrykninger — bruges KUN til at prissætte default-fornyelsen (se dér).
  const preTransitionDivisionByTeam = await loadPreTransitionDivisions({
    supabase,
    newSeasonNumber,
  });
  // #3014 · teamIds er ALLE menneske-hold i spillet (kaldes ved hver
  // sæson-transition, seasonTransition.js) — vokser med spillerbasen ligesom
  // sæsonens løb gjorde. Chunket for at undgå samme PostgREST URL-længde-cap.
  const teamRows = await fetchAllRowsChunkedIn(teamIds, (chunk) => supabase
    .from("teams")
    .select("id, division, league_division_id")
    .in("id", chunk)
    .order("id"));
  const teamById = new Map((teamRows || []).map((t) => [t.id, t]));

  for (const teamId of teamIds) {
    const active = await getActiveContract({ supabase, teamId });
    // Kontrakten dækker stadig den nye sæson → behold (låst), men ryd
    // resultat-loftets forbrug (#4515).
    if (active && active.expires_after_season >= newSeasonNumber) {
      await resetResultsBonusCap({ supabase, contract: active });
      continue;
    }

    // Udløb den gamle aktive FØR vi aktiverer pending (kun én aktiv pr. hold).
    if (active) {
      const { error } = await supabase
        .from("sponsor_contracts")
        .update({ status: "expired" })
        .eq("id", active.id);
      if (error) throw error;
    }

    const divisor = resolveStageDivisor(stageCounts, teamById.get(teamId));

    const pending = await getPendingContract({ supabase, teamId });
    if (pending && pending.start_season === newSeasonNumber) {
      // Aktivér managerens valg: pending -> active, MED genberegnet
      // per_race_day_rate mod holdets etape-divisor (#2589 + #2913).
      const perRaceDayRate = recomputeActivationRate(pending, divisor);
      // Bonussen udbetales FØR aftalen bliver aktiv. En aktiv aftale springes over af
      // næste kørsel, så et stop imellem ville ellers koste holdet bonussen. Nøglen pr.
      // aftale sikrer, at den kun udbetales én gang.
      await creditSigningBonus({
        supabase,
        contract: { ...pending, per_race_day_rate: perRaceDayRate },
      });
      const { error } = await supabase
        .from("sponsor_contracts")
        .update({ status: "active", per_race_day_rate: perRaceDayRate, ...activation })
        .eq("id", pending.id);
      if (error) throw error;
      continue;
    }

    // Ingen matchende pending → default-forny med 'safe' for den nye sæson (#2914).
    //
    // #4376 timing-fix: prissæt mod holdets division FØR denne transitions
    // oprykning/nedrykning (season_standings-rækken fra sæsonen der lige sluttede),
    // ikke teams.division — komprimeringen har allerede skrevet den NYE division på
    // dette tidspunkt (jf. drejebogen ovenfor), så et opslag mod teams her ville give
    // en auto-'safe'-aftale den fulde nye divisions base i stedet for den gamle.
    // Målt i prod 4/9 (docs/audits/sponsor-timing-hul-alle-divisioner-2026-09-04.md):
    // 30 hold ramt på tværs af D1-D3. Falder tilbage til teams.division for hold
    // uden en standings-række (nyoprettet midt i sæson — ingen flytning at ramme af).
    const priceDivision =
      preTransitionDivisionByTeam.get(teamId) ?? teamById.get(teamId)?.division ?? null;
    // #4860 D: prissæt tavsheden til den pris safe-tilbuddet blev vist til da
    // tilbudsvinduet åbnede. Et manuelt valg giver samme pris (#9987).
    const chosen = await getDefaultRenewOffer({
      supabase,
      teamId,
      newSeasonNumber,
      priceDivision,
    });
    if (!chosen) throw new Error(`Ukendt variant: ${DEFAULT_RENEW_VARIANT}`);

    const target = Math.round(chosen.guaranteedBase / chosen.guaranteedFraction);
    const row = {
      team_id: teamId,
      sponsor_name: chosen.sponsorName,
      guaranteed_base: chosen.guaranteedBase,
      per_race_day_rate: Math.round((target * chosen.raceDayShare) / divisor),
      length_seasons: chosen.lengthSeasons,
      start_season: newSeasonNumber,
      expires_after_season: newSeasonNumber + chosen.lengthSeasons - 1,
      status: "active",
      variant: chosen.variant,
      guaranteed_fraction: chosen.guaranteedFraction,
      race_day_share: chosen.raceDayShare,
      bonus_clauses: chosen.clauses,
      // #4376: samme division tilbuddet lige blev prissat mod ovenfor — et hold der
      // rykkede op/ned får dermed et divisions-tillæg (gulv+50%) i stedet for at
      // aftalen tavst låser den nye divisions fulde base.
      signed_division: priceDivision,
      ...activation,
    };
    const { error } = await supabase
      .from("sponsor_contracts")
      .insert(row)
      .select()
      .single();
    if (error) throw error;
  }
}

// ─── #3316: hold, som skiftets fornyelse ikke nåede ──────────────────────────
//
// Skiftet fornyer én gang, for den holdliste det henter ved start. Et hold, der først
// vælger en etårig aftale bagefter, eller som var frosset og vender tilbage, stod derfor
// med en 'active' aftale for en gammel sæson. Den udbetaler intet (en aftale betaler kun
// for sine egne sæsoner), og den spærrede samtidig for et nyt valg til sæsonen efter.
// Holdet får her, hvad skiftet ville have givet: sit eget valg for sæsonen, ellers
// standardaftalen. Garantibeløbet udbetales ikke her; kun løbspenge fra nu af.

async function renewContractAfterSwitch({ supabase, teamId, seasonNumber, now }) {
  await expireAndRenewContracts({
    supabase, newSeasonNumber: seasonNumber, teamIds: [teamId], activatedAt: now.toISOString(),
  });
}

/**
 * Et valg midt i sæsonen gør aftalen aktiv, før underskriftsbonussen udbetales. Stopper
 * serveren imellem, hentes bonussen her. Kun aftaler, der gælder nu, og kun rigtige hold,
 * der ikke er frosne. Betalte bonusser sorteres fra, og nøglen pr. aftale (unik i databasen)
 * holder den til én udbetaling, også hvis valget og eftertjekket kører samtidig.
 */
async function payMissingSigningBonuses({ supabase, contracts, seasonNumber }) {
  const due = contracts.filter((c) => contractCoversSeason(c, seasonNumber) && signingBonusAmount(c) > 0);
  if (!due.length) return;
  const paid = new Set((await readAllIn(due.map(signingBonusKey), "idempotency_key", () => supabase
    .from("finance_transactions")
    .select("id, idempotency_key"))).map((row) => row.idempotency_key));
  for (const contract of due) {
    if (paid.has(signingBonusKey(contract))) continue;
    try {
      await creditSigningBonus({ supabase, contract });
    } catch (/** @type {any} */ error) {
      console.error("[sponsor-catch-up] signing bonus failed for team:", contract.team_id, error?.message || error);
      captureException(error, { tags: { flow: "sponsor-catch-up", stage: "signing-bonus" }, teamId: contract.team_id });
    }
  }
}

/**
 * Kører sammen med den faste udbetaling i den aktive sæson. Finder hold, hvis aftale er
 * løbet ud, uden at en ny har afløst den. Det gælder også, når en tidligere kørsel nåede at
 * udløbe den gamle aftale, men fejlede før den nye: så prøver næste kørsel igen.
 * Et hold, der aldrig har haft en aftale, vælger stadig selv (getNegotiationState,
 * immediate). Frosne hold og testkonti er ikke med.
 */
export async function renewOutdatedSponsorContracts({ supabase, seasonNumber, now = new Date() }) {
  if (!Number.isInteger(seasonNumber)) throw new Error("sponsor catch-up: season has no number");
  const active = await readAll(() => supabase
    .from("sponsor_contracts")
    .select("id, team_id, sponsor_name, start_season, expires_after_season, bonus_clauses")
    .eq("status", "active"));
  // Er skiftet til næste sæson begyndt at forny, er det skiftets opgave.
  if (active.some((c) => Number(c.start_season) > seasonNumber)) {
    return { renewed: 0, failed: 0, skipped: "season_switch_running" };
  }

  const activeByTeam = new Map(active.map((c) => [c.team_id, c]));
  const teams = await readAll(() => applyHumanTeamFilter(supabase.from("teams").select("id")));
  const playing = new Set(teams.map((t) => t.id));
  try {
    await payMissingSigningBonuses({ supabase, contracts: active.filter((c) => playing.has(c.team_id)), seasonNumber });
  } catch (/** @type {any} */ error) {
    // Må ikke spærre for de nye aftaler nedenfor; næste kørsel prøver igen.
    console.error("[sponsor-catch-up] signing bonus check failed:", error?.message || error);
    captureException(error, { tags: { flow: "sponsor-catch-up", stage: "signing-bonus-check" } });
  }
  const uncovered = teams.map((t) => t.id).filter((id) => !contractCoversSeason(activeByTeam.get(id), seasonNumber));
  if (!uncovered.length) return { renewed: 0, failed: 0 };

  const withoutActive = uncovered.filter((id) => !activeByTeam.has(id));
  const ended = withoutActive.length ? await readAllIn(withoutActive, "team_id", () => supabase
    .from("sponsor_contracts")
    .select("id, team_id, expires_after_season")
    .eq("status", "expired")) : [];
  const hadContract = new Set(ended.map((c) => c.team_id));
  // Er aftalen for DENNE sæson udløbet, er skiftet netop nået til holdet: det giver selv den nye.
  for (const c of ended) if (contractCoversSeason(c, seasonNumber)) hadContract.delete(c.team_id);

  let renewed = 0;
  let failed = 0;
  for (const teamId of uncovered) {
    if (!activeByTeam.has(teamId) && !hadContract.has(teamId)) continue;
    try {
      await renewContractAfterSwitch({ supabase, teamId, seasonNumber, now });
      renewed += 1;
    } catch (/** @type {any} */ error) {
      failed += 1;
      console.error("[sponsor-catch-up] renewal failed for team:", teamId, error?.message || error);
      captureException(error, { tags: { flow: "sponsor-catch-up", stage: "renew" }, teamId });
    }
  }
  return { renewed, failed };
}

/**
 * Et frosset hold tøs op: giv det en aftale for den aktive sæson, også når det slet ingen
 * har. Kaster ved fejl (se thawTeam).
 */
export async function ensureSponsorForReturningTeam({ supabase, teamId, now = new Date() }) {
  const season = await loadSingleActiveSeason(supabase, { select: "id, number", tag: "sponsor-returning-team" });
  const seasonNumber = season?.number;
  if (!Number.isInteger(seasonNumber)) return { skipped: "no_active_season" };
  const active = await getActiveContract({ supabase, teamId });
  if (contractCoversSeason(active, seasonNumber)) return { skipped: "already_covered" };
  await renewContractAfterSwitch({ supabase, teamId, seasonNumber, now });
  return { renewed: true };
}

/**
 * Optøningen: aftalen FØRST, så holdet. Fejler aftalen, er holdet stadig frosset, og admin
 * kan prøve igen. Omvendt ville et hold uden tidligere aftaler stå optøet uden sponsor,
 * og eftertjekket rører det ikke, fordi det ligner et hold, der selv skal vælge.
 */
export async function thawTeam({ supabase, teamId, now = new Date() }) {
  await ensureSponsorForReturningTeam({ supabase, teamId, now });
  const { error } = await supabase.from("teams").update({ is_frozen: false }).eq("id", teamId);
  if (error) throw error;
}
