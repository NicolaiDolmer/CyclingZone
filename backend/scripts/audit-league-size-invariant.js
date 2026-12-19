#!/usr/bin/env node
// Permanent forward-guard for #2377: hver AKTIV liga-pulje (league_divisions)
// SKAL have PRÆCIS 24 hold. Ikke 23, ikke 25 — ejer-kravet er absolut.
//
// DORMANT-UNDTAGELSE (S1→S2-cutover 26/7, #2851): tier 3/4-puljer UDEN ægte
// managere har forventet 0 hold — det er enginens frosne AI-politik (#1688,
// targetAiCountForPool: bund/midte fyldes kun i puljer med >=1 ægte manager).
// #2851-reconcilen tømte D4 C-H for legacy-AI, så "24 overalt" er ikke længere
// sand invariant. Forventningen er nu: 24 for tier 1/2 og for tier 3/4 med
// ægte managere; 0 for tier 3/4 uden. ALT andet (1-23, 25+, eller AI-rest i en
// dormant pulje) er stadig et fund.
//
// S4-FORMEN (#5642, ejer 24/9, pyramide 1/2/4/4): D4 går fra 8 til 4 puljer.
// Dormant-reglen gælder ikke længere for tier 4: aktive D4-puljer (A-D) fyldes med
// AI fra dag ét og forventes at have 24. Pensionerede puljer (league_divisions.
// retired_at, E-H) forventes TOMME (0). Se expectedTeamCount.
//
// BAGGRUND: prod-audit 12/7 fandt 9 overskudshold på tværs af 4 puljer
// (Division 1: 25, Division 3 A-D: 25×4, Division 4 B/C: 26×2) — alle enten
// AI-hold fra pyramide-omlægningen (#2187-rod-årsagen) eller et frosset
// test-hold uden is_test_account-flag. Reparationen (ejer-go krævet,
// destruktiv) er separat spor; dette script er KUN forward-guarden, så
// ENHVER fremtidig afvigelse opdages inden for et døgn uanset årsag.
//
// Ren læse-audit: SELECT teams + league_divisions + riders (til
// rider_count-signalet), INGEN writes. Rapporterer pr. gruppe: label, antal,
// delta (+/-), og en topliste over sandsynlige overskudskandidater — AI-hold
// (nyest oprettet), frosne hold, og 0-rytter-hold — som beslutningshjælp til
// den (manuelle, ejer-godkendte) reparation. Scriptet trimmer INTET selv.
//
// Usage:
//   node backend/scripts/audit-league-size-invariant.js          # human-readable
//   node backend/scripts/audit-league-size-invariant.js --json   # JSON for CI
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_KEY (service-role required)
// Exit: 1 hvis ENHVER gruppe ≠ 24 hold, 0 hvis alt er præcis 24.

import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatSupabaseAuditError } from "./audit-error-classifier.js";
import { getStalledInflightRaceIds, racesFinishedSince, teamInflightRaceIds } from '../lib/aiTeamRaceObligations.js';
import { evaluateFlagStage } from '../lib/featureStage.js';
import { STAGE_SCHEDULER_FLAG_KEY } from '../lib/stageSchedulerFlag.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..", "..");

dotenv.config({ path: join(REPO_ROOT, "backend", ".env"), quiet: true });

export const REQUIRED_TEAM_COUNT = 24;
export const TOP_CANDIDATES = 5;
const PAGE_SIZE = 1000;

// #4753: hvor længe må et hold være markeret `pending_removal_at` og STADIG holdes
// uden for invariant-tællingen? #2639 ekskluderede dem ubetinget, og det gjorde
// auditen blind for præcis den overtrædelse den blev bygget til at fange: prod 4/9
// stod 4 af 15 puljer på 25 hold, hver med præcis ét markeret hold — auditen talte
// dem som 24 og var grøn hele august. Markørerne var sat 28/8 og ville aldrig
// forsvinde (holdene var blokeret af DØDE transfer_offers, som ikke går væk af sig
// selv, #4233).
//
// Tallet er IKKE nyt: det er aiTeamTrimHealSweep.STALE_BACKSTOP_HOURS. Sweep'en
// bruger allerede 120 timer som grænsen for "denne udskydelse er ikke længere en
// lovlig ventetid, den er fastlåst" — auditen deler nu den definition i stedet for
// at have sin egen. Under grænsen: en lovlig udskydelse (et kørende etapeløb, en
// præmieudbetaling der lander om lidt) → holdet tælles ikke med. Over grænsen:
// puljen HAR reelt for mange hold, og det skal ses.
// Duplikeret som konstant frem for importeret, samme grund som fetchAllRows
// nedenfor: scriptet er bevidst et selvstændigt CLI-værktøj uden runtime-
// afhængighed på backend/lib.
export const PENDING_REMOVAL_GRACE_HOURS = 120;

// #9307: et markeret hold, hvis sidste forpligtelse lige er slut, er frit, men står i
// puljen indtil aiTeamTrimHealSweep (hver time) fjerner det. Uden en frist blev auditten
// rød på alle PR'er i op til en time, hver gang et løb sluttede (målt i prod 17/12).
// 90 min = ét oprydnings-interval + margin. Fristen måles fra FRIGIVELSEN, ikke fra
// markøren, så et frit hold som oprydningen ikke får fjernet, stadig bliver et fund.
export const CLEANUP_GRACE_MINUTES = 90;

// Kanonisk paginering (spejler backend/lib/supabasePagination.js — dupliceret
// lokalt i stedet for importeret, så scriptet forbliver et selvstændigt,
// let-testbart CLI-værktøj uden en runtime-afhængighed på backend/lib).
async function fetchAllRows(buildQuery, pageSize = PAGE_SIZE) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const to = from + pageSize - 1;
    const { data, error } = await buildQuery().range(from, to);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

// Forventet antal hold i en pulje. Spejler enginens AI-politik
// (aiTeamGenerator.targetAiCountForPool + SQL-planen plan_ai_pool_retirements):
//   • pensioneret pulje (league_divisions.retired_at sat, #5642: D4 E-H fra S4) → 0.
//   • tier 1/2 og tier 4 (#5642, ejer 24/9: D4 fyldes med AI fra dag ét) → 24,
//     også uden ægte managere. Dormant-reglen gælder ikke længere for D4 A-D.
//   • tier 3 → 24 med ægte managere, ellers 0 (dormant-undtagelsen #2851/#1688).
export function expectedTeamCount(div, realManagers, requiredCount = REQUIRED_TEAM_COUNT) {
  if (div.retired_at != null) return 0;
  if (div.tier <= 2 || div.tier === 4) return requiredCount;
  return realManagers > 0 ? requiredCount : 0;
}

// league_divisions med retired_at. I auto-migrate-vinduet (før
// database/2026-09-25-4592-d4-retire-pools.sql er applied) svarer databasen 42703
// på kolonnen; så findes ingen pensionerede puljer, og én læsning uden kolonnen er
// det korrekte svar. En stale schema-cache (PGRST204) fejler lukket (samme dom som
// aiTeamGenerator.isMissingPoolRetiredColumnError, dupliceret af samme grund som
// fetchAllRows ovenfor).
export function isMissingRetiredAtError(error) {
  if (!error) return false;
  const code = String(error.code ?? "");
  const text = `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`.toLowerCase();
  if (!text.includes("retired_at")) return false;
  if (code === "PGRST204" || text.includes("schema cache")) return false;
  if (code === "42703") return true;
  return /does not exist|undefined column/.test(text);
}

async function fetchDivisions(supabase) {
  const read = (columns) => fetchAllRows(() =>
    supabase.from("league_divisions").select(columns).order("id", { ascending: true }));
  try {
    return await read("id, tier, pool_index, label, retired_at");
  } catch (error) {
    if (!isMissingRetiredAtError(error)) throw error;
    return read("id, tier, pool_index, label");
  }
}

// Overskuds-score: højere = mere sandsynlig sikker trim-kandidat. Matcher
// #2377's observerede overskuds-profil (AI-hold, frosset, eller 0-rytter).
// Ren funktion — ingen sideeffekter, kun rangering til beslutningsstøtte.
export function excessScore(team) {
  let score = 0;
  if (team.is_ai) score += 4;
  if (team.is_frozen) score += 2;
  if (team.rider_count === 0) score += 3;
  return score;
}

function toCandidate(team, riderCountByTeam) {
  return {
    id: team.id,
    name: team.name,
    is_ai: !!team.is_ai,
    is_frozen: !!team.is_frozen,
    created_at: team.created_at,
    rider_count: riderCountByTeam.get(team.id) || 0,
  };
}

// #9307: blev et markeret, nu frit hold frit inden for fristen? Kun positivt bevis
// giver frist. Hvert tidspunkt er en NEDRE grænse for frigivelsen:
//   • markøren selv (før den var der intet at rydde op),
//   • pending_removal_blocked_since, når den gemte årsag ikke er NULL: da var holdet
//     stadig blokeret. Er årsagen NULL, har oprydningen allerede set holdet frit, og så
//     er tidspunktet ikke bevis for en frisk frigivelse,
//   • et af holdets egne løb, der er afsluttet inden for vinduet (racesFinishedSince).
// Transfers, bud og auktioner har intet pålideligt sluttidspunkt; uden et af beviserne
// ovenfor tæller holdet som overskud (fail-loud), og læsefejl kaster.
async function wasFreedWithinGrace({ supabase, team, now, graceMs, finishedRaceIds, teamRaceIds }) {
  const isRecent = (value) => {
    const at = value == null ? NaN : new Date(value).getTime();
    return Number.isFinite(at) && at <= now.getTime() && at >= now.getTime() - graceMs;
  };
  if (isRecent(team.pending_removal_at)) return true;
  if (team.pending_removal_blocked_reason != null && isRecent(team.pending_removal_blocked_since)) return true;
  const raceIds = await finishedRaceIds();
  return raceIds.length > 0 && (await teamRaceIds(supabase, team.id, raceIds)).length > 0;
}

// REN orkestrering (DB injiceres) — testbar uden createClient.
export async function runLeagueSizeAudit({
  supabase,
  requiredCount = REQUIRED_TEAM_COUNT,
  topCandidates = TOP_CANDIDATES,
  now = new Date(),
  pendingGraceHours = PENDING_REMOVAL_GRACE_HOURS,
  getStalledIds = getStalledInflightRaceIds,
  teamBlockingRaceIds = teamInflightRaceIds,
  cleanupGraceMinutes = CLEANUP_GRACE_MINUTES,
  getFinishedIds = racesFinishedSince,
}) {
  const [divisions, teams, riderRows] = await Promise.all([
    fetchDivisions(supabase).catch((error) => {
      throw new Error(formatSupabaseAuditError("league_divisions select", error));
    }),
    fetchAllRows(() =>
      supabase
        .from("teams")
        .select("id, name, user_id, retired_at, is_ai, is_frozen, is_bank, is_test_account, created_at, league_division_id, u23_league_division_id, junior_league_division_id, pending_removal_at, pending_removal_blocked_reason, pending_removal_blocked_since")
        .order("id", { ascending: true })
    ).catch((error) => {
      throw new Error(formatSupabaseAuditError("teams select", error));
    }),
    fetchAllRows(() =>
      supabase.from("riders").select("team_id").not("team_id", "is", null).order("id", { ascending: true })
    ).catch((error) => {
      throw new Error(formatSupabaseAuditError("riders select", error));
    }),
  ]);

  const riderCountByTeam = new Map();
  for (const row of riderRows) {
    riderCountByTeam.set(row.team_id, (riderCountByTeam.get(row.team_id) || 0) + 1);
  }

  // Bank-hold (is_bank) er en systemkonto, ikke et rigtigt hold i en pulje —
  // ekskludér fra invariant-tællingen (spejler #2361-mønstret: match UI/spil-
  // logikkens filter for "rigtige hold").
  // #2639: hold der ER markeret til fjernelse (pending_removal_at) tæller IKKE
  // med i invarianten. De er allerede besluttet ude — men aiTeamTrimHealSweep
  // må ikke slette et hold med igangværende løbs-entries (guarden fra #2074),
  // så markøren består indtil løbene er afviklet. Uden dette filter rapporterer
  // auditen en "overtrædelse" for en pulje der reelt HAR 24 aktive hold, og
  // checket bliver rødt på ALLE PR'er i dagevis (målt 23/7: 11 markerede hold i
  // 5 puljer, hver med 6-7 igangværende løb; hver pulje = præcis 24 uden dem).
  // #4753: eksklusionen er nu TIDSBEGRÆNSET (PENDING_REMOVAL_GRACE_HOURS) — se
  // konstantens doc. En markør der er ældre end grænsen er ikke en ventetid, den er
  // en fastlåsning, og så skal puljen tælle holdet med igen.
  const graceCutoffMs = now.getTime() - pendingGraceHours * 60 * 60 * 1000;
  const isWithinPendingGrace = (team) => {
    if (team.pending_removal_at == null) return false;
    const markedAt = new Date(team.pending_removal_at).getTime();
    // Uparsbar markør → behandl som fastlåst (fail-loud: en ulæselig dato må ikke
    // kunne skjule et overskudshold på ubestemt tid).
    if (!Number.isFinite(markedAt)) return false;
    return markedAt > graceCutoffMs && markedAt <= now.getTime();
  };
  const waiting = [];
  const waitingIds = new Set();
  const raceBoundWaitingIds = new Set();
  let stalledIds;
  let schedulerEnabled;
  // #9307: frie hold, der kun venter på den næste oprydning (eller burde være ryddet op).
  const cleanupPendingIds = new Set();
  const cleanupOverdue = [];
  const cleanupGraceMs = cleanupGraceMinutes * 60 * 1000;
  let finishedIds;
  const finishedRaceIds = async () => {
    finishedIds ??= await getFinishedIds(supabase, new Date(now.getTime() - cleanupGraceMs));
    return finishedIds;
  };
  for (const team of teams) {
    if (!team.is_ai || team.is_bank || team.is_frozen || team.is_test_account ||
        team.user_id != null || team.retired_at != null || !isWithinPendingGrace(team)) continue;
    const { data: reason, error } = await supabase.rpc('ai_team_retirement_reason', { p_team_id: team.id });
    if (error) throw new Error('League audit obligation check: ' + error.message);
    if (reason === null) {
      const entry = { team_id: team.id, pool_id: team.league_division_id, pending_since: team.pending_removal_at };
      const fresh = await wasFreedWithinGrace({ supabase, team, now, graceMs: cleanupGraceMs,
        finishedRaceIds, teamRaceIds: teamBlockingRaceIds }).catch((lookupError) => {
        throw new Error(formatSupabaseAuditError('League audit release-time lookup', lookupError));
      });
      if (fresh) {
        waiting.push({ ...entry, reason: 'cleanup_pending' });
        cleanupPendingIds.add(team.id);
      } else {
        cleanupOverdue.push(entry);
      }
      continue;
    }
    if (reason === 'inflight_entries') {
      // #6098: only an explicit disabled scheduler proves a planned pause.
      // The runtime helper fails off on read errors; an audit must instead fail
      // loudly so an outage can never masquerade as a justified reservation.
      if (schedulerEnabled === undefined) {
        const { data: flag, error: flagError } = await supabase.from('app_config')
          .select('value').eq('key', STAGE_SCHEDULER_FLAG_KEY).maybeSingle();
        if (flagError) throw new Error(formatSupabaseAuditError('League audit scheduler lookup', flagError));
        if (![true, false, 'on', 'off', 'beta'].includes(flag?.value)) {
          throw new Error('League audit scheduler state missing or unknown');
        }
        schedulerEnabled = evaluateFlagStage(flag.value);
      }
      stalledIds ??= schedulerEnabled ? await getStalledIds(supabase, now) : [];
      if (stalledIds.length && (await teamBlockingRaceIds(supabase, team.id, stalledIds)).length) continue;
    }
    if (['inflight_entries','pending_transfer','live_transfer_offers','live_swap_offers','live_auctions'].includes(reason)) {
      waiting.push({team_id:team.id,pool_id:team.league_division_id,reason,pending_since:team.pending_removal_at});
      waitingIds.add(team.id);
      if (reason === 'inflight_entries') raceBoundWaitingIds.add(team.id);
    }
  }
  // #4753: a retired AI with stale youth pointers has no riders and cannot
  // occupy an active youth group. A race-bound pending AI still does occupy
  // youth groups until its final stage, though senior already reserves its exit.
  const realTeams = teams.filter((t) => !t.is_bank && t.retired_at == null);

  // Teams uden league_division_id (endnu ikke pulje-allokeret — typisk
  // dev/test-hold, jf. #1608 "NULL = endnu ikke pulje-allokeret") hører ikke
  // til nogen "gruppe" og er derfor uden for #2377's 24-hold-invariant (den
  // gælder puljer, ikke ikke-allokerede hold). Et separat spor kan tage
  // "team uden pulje" op som sit eget kvalitetstjek hvis det bliver relevant.
  // #4620/#5646 (S4): ungdomsgrupperne (U23/junior) er egne league_divisions-
  // rækker, men holdene peger på dem via u23_/junior_league_division_id, ikke
  // league_division_id. Uden dette talte auditten 0 hold i alle 20 grupper
  // (falsk rød 27/9). Et hold tælles derfor i hver gruppe det står i.
  const teamsByDivision = new Map();
  // #7039: en ungdomsgruppe er en pulje, som hold peger på via u23_/junior-FK.
  const youthDivisionIds = new Set();
  for (const team of realTeams) {
    if (team.u23_league_division_id != null) youthDivisionIds.add(team.u23_league_division_id);
    if (team.junior_league_division_id != null) youthDivisionIds.add(team.junior_league_division_id);
  }
  for (const team of realTeams) {
    const memberships = [team.league_division_id, team.u23_league_division_id, team.junior_league_division_id];
    for (const [index, divId] of memberships.entries()) {
      if (waitingIds.has(team.id) && (index === 0 || !raceBoundWaitingIds.has(team.id))) continue;
      if (divId == null) continue;
      if (!teamsByDivision.has(divId)) teamsByDivision.set(divId, []);
      teamsByDivision.get(divId).push(team);
    }
  }

  const sortedDivisions = [...divisions].sort((a, b) => a.tier - b.tier || a.pool_index - b.pool_index);
  const findings = [];
  // #7039: et pensioneret AI-hold forlader sin ungdomsplads, når ingen sikker
  // erstatning findes (database/2026-10-22-7039-youth-retire-vacate-fallback.sql),
  // så en ungdomsgruppe må køre kort til næste regroup (YOUTH_RULES §2.3). Det er
  // en advarsel, ikke en overtrædelse. For mange hold i en ungdomsgruppe og alle
  // senior-afvigelser er stadig findings.
  const youthShort = [];
  for (const div of sortedDivisions) {
    const allTeams = teamsByDivision.get(div.id) || [];
    // Samme diskriminator som enginens isRealManager (aiTeamGenerator.js).
    const realManagers = allTeams.filter(
      (t) => t.is_ai === false && !t.is_bank && !t.is_frozen && !t.is_test_account,
    ).length;
    const expected = expectedTeamCount(div, realManagers, requiredCount);
    // #9307: hold der venter på oprydning, trækkes kun fra et OVERSKUD. En forældet
    // markør i en pulje på 24 må ikke ligne en mangel (oprydningen rydder markøren, ikke
    // holdet). Kun seniorpladsen: i ungdomsgrupperne står holdet, til det er pensioneret.
    let surplus = Math.max(0, allTeams.length - expected);
    const groupTeams = allTeams.filter((t) => {
      if (surplus === 0 || t.league_division_id !== div.id || !cleanupPendingIds.has(t.id)) return true;
      surplus -= 1;
      return false;
    });
    const count = groupTeams.length;
    if (count === expected) continue;
    const delta = count - expected;
    if (delta < 0 && youthDivisionIds.has(div.id)) {
      youthShort.push({ league_division_id: div.id, label: div.label, count, required: expected, delta });
      continue;
    }
    const candidates = groupTeams
      .map((t) => toCandidate(t, riderCountByTeam))
      .sort((a, b) => excessScore(b) - excessScore(a) || new Date(b.created_at) - new Date(a.created_at))
      .slice(0, topCandidates);
    findings.push({
      league_division_id: div.id,
      label: div.label,
      tier: div.tier,
      pool_index: div.pool_index,
      count,
      required: expected,
      delta,
      top_candidates: delta > 0 ? candidates : [],
    });
  }

  return {
    generated_at: now.toISOString(),
    waiting,
    cleanup_overdue: cleanupOverdue,
    youth_short: youthShort,
    required_team_count: requiredCount,
    groups_checked: sortedDivisions.length,
    total_findings: findings.length,
    findings,
  };
}

function formatCandidateLine(c) {
  const flags = [c.is_ai ? "AI" : null, c.is_frozen ? "frosset" : null, c.rider_count === 0 ? "0-ryttere" : null]
    .filter(Boolean)
    .join(", ");
  const flagsStr = flags ? ` [${flags}]` : "";
  const created = c.created_at ? c.created_at.slice(0, 10) : "?";
  return `      - ${c.name} (${c.id})${flagsStr} — oprettet ${created}, ${c.rider_count} ryttere`;
}

function printHuman(summary) {
  console.log(`League-size invariant audit — ${summary.generated_at}`);
  console.log(`Krav: præcis ${summary.required_team_count} hold pr. aktiv pulje — 0 i dormant tier 3 uden ægte managere (#2851) og i pensionerede puljer (#5642) — (${summary.groups_checked} puljer tjekket)`);
  console.log(`Total findings: ${summary.total_findings}\n`);

  for (const wait of summary.waiting ?? []) {
    console.log('WAIT: pool ' + wait.pool_id + ', AI ' + wait.team_id + ': ' + wait.reason);
  }
  for (const late of summary.cleanup_overdue ?? []) {
    console.log('CLEANUP OVERDUE: pool ' + late.pool_id + ', AI ' + late.team_id + ': frit, men ikke fjernet inden for '
      + CLEANUP_GRACE_MINUTES + ' min (eller frigivelsen kan ikke fastslås); tælles med i puljen');
  }
  if (summary.total_findings === 0) {
    for (const short of summary.youth_short ?? []) {
      console.log("YOUTH SHORT (advarsel, #7039): " + short.label + ": " + short.count + " hold (krav " + short.required + ") indtil næste regroup");
    }
    console.log(summary.waiting?.length
      ? "Ingen uforklarede afvigelser; de viste AI-hold afventer afslutning af eksisterende forpligtelser eller næste oprydning (cleanup_pending)."
      : "OK: alle aktive puljer har præcis 24 hold (dormant og pensionerede puljer 0).\n");
    return;
  }

  for (const f of summary.findings) {
    const sign = f.delta > 0 ? `+${f.delta}` : `${f.delta}`;
    console.log(`  ${f.label}: ${f.count} hold (krav ${f.required}, delta ${sign})`);
    if (f.top_candidates.length > 0) {
      console.log(`    Sandsynlige overskudskandidater (top ${f.top_candidates.length}):`);
      for (const c of f.top_candidates) console.log(formatCandidateLine(c));
    }
  }
  console.log();
}

// ---------------------------------------------------------------------------
// CLI entry — kun når scriptet køres direkte (ikke ved import i tests).
// ---------------------------------------------------------------------------
const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  const JSON_OUT = args.includes("--json");

  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_KEY");
    process.exit(2);
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
  });

  try {
    const summary = await runLeagueSizeAudit({ supabase });
    if (JSON_OUT) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      printHuman(summary);
    }
    process.exit(summary.total_findings > 0 ? 1 : 0);
  } catch (error) {
    console.error(error.message || error);
    process.exit(2);
  }
}
