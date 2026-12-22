#!/usr/bin/env node
// #8931: læg ungdomsgrupperne om til en ny sæson, efter sæsonskiftet og med ejerens ja.
//
//   node backend/scripts/applyYouthSeason8931.mjs                              prøvekørsel, skriver intet
//   ... --apply --owner-go --approve=<kode fra prøvekørslen>                   kør den godkendte plan
//   ... --resume --owner-go                                                    fortsæt en afbrudt kørsel
//   ... --restore --owner-go                                                   læg grupperne tilbage
//   ... --abandon --owner-go                                                   opgiv en kørsel, der ikke har rørt grupperne
//   --season=<nr> (standard 7) · --release-manual: frigiv også manuelle udtagelser hos hold, der flyttes
//
// Trinene er: gem planen, giv computerholdene juniorer, læg grupperne om i én transaktion, tæl efter.
// Hvert trin kan gentages, og kørslen står i databasen (youth_season_runs), ikke på maskinen.
// Koden dækker grupper, hold og antal ryttere. Ændrer noget af det sig, afvises kørslen, og
// ejeren skal se de nye tal. Skærmen viser antal; den fulde plan ligger privat i balance-internals/8931/.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SQUAD_MAX_AGE } from "../lib/squads.js";
import { MIN_RACE_ENTRIES } from "../lib/raceAutopick.js";
import { foldNameNordic } from "../lib/pcmRiderMatcher.js";
import { readAll, readAllIn } from "../lib/readAll.ts";
import { ageForSeason, seasonReferenceYear } from "../lib/riderSeasonAge.js";
import { YOUTH_GROUP_SIZE } from "../lib/youthPoolAssignment.js";
import { selectFreeJuniorCandidates } from "../lib/youthSeatPlan.js";
import {
  DEFAULT_VALUATION_MODEL_ID, loadProductionValueModel, loadValuationModel, loadValuationModelById,
} from "../lib/riderValuationModelSelect.js";
import { loadYouthSeasonState, planYouthSeason } from "../lib/youthSeasonState8931.ts";
import { buildHumanLevelProfile, buildLevelCeilings, loadLevelInputs } from "./generateYouthSquadsS4.js";
import { extensionForecastLines, formatYouthSeasonReport } from "./planYouthSeason8931.mjs";
import { assignmentKeyPrefix, planYouthSeasonRiders, writeYouthSeasonRiders } from "./youthSeasonRiders8931.ts";

const INTERNALS = join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "balance-internals");
const RUNS = "youth_season_runs";
const RUN_COLUMNS = "id, season_id, status, plan, created_at";
const MODES = ["apply", "resume", "restore", "abandon"];
const SEAT = { u23: "u23_league_division_id", junior: "junior_league_division_id" };

export function parseArgs(argv) {
  const opts = { mode: "dry-run", season: 7, approve: null, releaseManual: false };
  let ownerGo = false;
  for (const arg of argv) {
    const [, name, value] = /^--([a-z-]+)(?:=(.+))?$/.exec(arg) ?? [];
    if (MODES.includes(name) && value === undefined) {
      if (opts.mode !== "dry-run") throw new Error("Vælg kun én af --apply, --resume, --restore og --abandon");
      opts.mode = name;
    } else if (name === "owner-go" && value === undefined) ownerGo = true;
    else if (name === "release-manual" && value === undefined) opts.releaseManual = true;
    else if (name === "approve" && /^[0-9a-f]{12}$/.test(value ?? "")) opts.approve = value;
    else if (name === "season" && /^\d+$/.test(value ?? "")) opts.season = Number(value);
    else throw new Error(`Ukendt argument: ${arg}`);
  }
  if (opts.mode !== "dry-run" && !ownerGo) throw new Error(`--${opts.mode} kræver ejerens ja (--owner-go)`);
  if (opts.mode === "apply" && !opts.approve) throw new Error("--apply kræver --approve=<kode fra prøvekørslen>");
  return opts;
}

/** Koden ejeren siger ja til: grupperne hold for hold og antallet af juniorer pr. computerhold. */
export function approvalCode({ groups, closedPoolIds, moves, riders, releaseManual }) {
  const perTeam = {};
  for (const r of riders.assign) (perTeam[r.teamId] ??= [0, 0])[0] += 1;
  for (const r of riders.create) (perTeam[r.teamId] ??= [0, 0])[1] += 1;
  const canon = {
    groups: groups.map((g) => [g.squad, g.poolId, [...g.teamIds].sort()]).sort((a, b) => a[1] - b[1]),
    closedPoolIds: [...closedPoolIds].sort((a, b) => a - b),
    moves: moves.map((m) => `${m.squad}|${m.teamId}|${m.from}|${m.to}`).sort(),
    riders: Object.entries(perTeam).sort(([a], [b]) => (a < b ? -1 : 1)), releaseManual,
  };
  return createHash("sha256").update(JSON.stringify(canon)).digest("hex").slice(0, 12);
}

/** Alle hold hvis plads ændrer sig, også pladser i grupper der allerede var lukket. */
export function seatMoves(teams, plans) {
  return plans.flatMap(({ squad, groups }) => {
    const target = new Map(groups.flatMap((g) => g.teamIds.map((id) => [id, g.poolId])));
    return teams.map((t) => ({ squad, teamId: t.id, from: t[SEAT[squad]] ?? null, to: target.get(t.id) ?? null }))
      .filter((m) => m.from !== m.to);
  });
}

// Toppen af de ledige bliver på markedet, og den regnes af dem, der er ledige nu. Er der allerede
// delt ledige ud i sæsonen, ville en ny runde tage af den beskyttede top. Så bruges kun nye ryttere.
async function loadFreeJuniors(supabase, { targetSeason, today }) {
  const prior = await readAll(() => supabase.from("rider_ownership_events").select("id")
    .like("idempotency_key", `${assignmentKeyPrefix(targetSeason)}:%`));
  if (prior.length) return { poolSize: 0, keptOnMarket: 0, injured: 0, candidates: [] };
  const birthYear = seasonReferenceYear(targetSeason) - SQUAD_MAX_AGE.junior;
  const riders = await readAll(() => supabase.from("riders").select("id, team_id, is_retired, pending_team_id, birthdate, market_value")
    .is("team_id", null).gte("birthdate", `${birthYear}-01-01`).lt("birthdate", `${birthYear + 1}-01-01`));
  const ids = riders.map((r) => r.id);
  const [auctions, offers, injuries] = await Promise.all([
    readAllIn(ids, "rider_id", () => supabase.from("auctions").select("id, rider_id").in("status", ["active", "extended"])),
    readAllIn(ids, "rider_id", () => supabase.from("academy_intake").select("id, rider_id").eq("status", "offered")),
    readAllIn(ids, "rider_id", () => supabase.from("rider_condition").select("rider_id, injured_until").gte("injured_until", today), { key: "rider_id" }),
  ]);
  return selectFreeJuniorCandidates({
    riders, seasonNumber: targetSeason, todayStr: today,
    injuredUntilByRider: new Map(injuries.map((r) => [r.rider_id, r.injured_until])),
    blockedRiderIds: new Set([...auctions, ...offers].map((r) => r.rider_id)),
  });
}

async function loadModels(supabase) {
  return {
    valuationModel: await loadValuationModel(supabase) ?? loadValuationModelById(DEFAULT_VALUATION_MODEL_ID),
    productionValuationModel: await loadProductionValueModel(supabase),
  };
}

/** Hele planen. Kun læsning. */
export async function buildYouthSeasonRun({ supabase, targetSeason, levelPolicy, releaseManual = false, now = new Date(), runId = randomUUID() }) {
  const state = await loadYouthSeasonState({ supabase, targetSeason, now });
  const { plans, before } = planYouthSeason(state);
  const needed = plans.flatMap((p) => p.ridersNeeded);
  let riders = { assign: [], create: [] }, free = null;
  if (needed.length) {
    const [candidates, names, levelInputs, seniorPools, seniorSeats, models] = await Promise.all([
      loadFreeJuniors(supabase, { targetSeason, today: state.today }),
      readAll(() => supabase.from("riders").select("id, firstname, lastname")),
      loadLevelInputs(supabase, []),
      readAll(() => supabase.from("league_divisions").select("id, tier")),
      readAllIn(needed.map((n) => n.teamId), "id", () => supabase.from("teams").select("id, league_division_id")),
      loadModels(supabase),
    ]);
    free = candidates;
    const age = SQUAD_MAX_AGE.junior;
    const peers = levelInputs.humanRows.filter((r) => ageForSeason(r.birthdate, targetSeason) === age);
    const levels = buildHumanLevelProfile(peers, { season: targetSeason }).get(age) ?? null;
    const levelCeiling = buildLevelCeilings(buildHumanLevelProfile(peers, { season: targetSeason, minSamples: 1 }), levelPolicy).get(age);
    if (levelCeiling === undefined) throw new Error("Ingen managerryttere på aldersloftet at måle de nye juniorer mod");
    const tier = new Map(seniorPools.map((p) => [p.id, p.tier]));
    riders = planYouthSeasonRiders({
      runId, needed, freeRiderIds: candidates.candidates, targetSeason, levels, levelCeiling, ...models,
      tierByTeam: new Map(seniorSeats.filter((t) => tier.has(t.league_division_id)).map((t) => [t.id, tier.get(t.league_division_id)])),
      existingNames: new Set(names.map((r) => foldNameNordic(`${r.firstname} ${r.lastname}`))),
    });
  }
  const plan = {
    targetSeason, releaseManual, groupSize: YOUTH_GROUP_SIZE, minStarters: MIN_RACE_ENTRIES,
    groups: plans.flatMap((p) => p.groups.map((g) => ({ squad: p.squad, poolId: g.poolId, teamIds: g.teamIds }))),
    closedPoolIds: plans.flatMap((p) => p.closedPoolIds),
    moves: seatMoves(state.teams, plans),
    riders,
  };
  return { runId, state, plans, before, free, plan, violations: plans.flatMap((p) => p.violations), code: approvalCode(plan) };
}

async function rpc(supabase, name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data;
}

async function setStatus(supabase, runId, from, to) {
  const { data, error } = await supabase.from(RUNS).update({ status: to, updated_at: new Date().toISOString() })
    .eq("id", runId).eq("status", from).select("id");
  if (error) throw new Error(`${RUNS}: ${error.message}`);
  return data.length === 1;
}

export async function loadLiveRun(supabase, targetSeason) {
  const { data: season, error: seasonError } = await supabase.from("seasons").select("id").eq("number", targetSeason).maybeSingle();
  if (seasonError) throw new Error(`seasons: ${seasonError.message}`);
  if (!season) throw new Error(`Sæson ${targetSeason} findes ikke`);
  const { data, error } = await supabase.from(RUNS).select(RUN_COLUMNS).eq("season_id", season.id).neq("status", "restored").maybeSingle();
  if (error) throw new Error(`${RUNS}: ${error.message}`);
  return data ?? null;
}

/** Gem den godkendte plan. Den gemte plan er den eneste, resten af kørslen bruger. */
export async function startRun({ supabase, built, approve, now = new Date() }) {
  const { runId, state, plan, violations, code } = built;
  if (state.activeSeason !== state.targetSeason) throw new Error(`Sæson ${state.targetSeason} er ikke aktiv endnu; grupperne kan først lægges om efter skiftet`);
  if (violations.length) throw new Error(`Planen bryder ejerens krav: ${violations.join("; ")}`);
  if (approve !== code) throw new Error("Tallene er ændret, siden ejeren så dem. Kør prøvekørslen igen, og få et nyt ja");
  const seasonId = [...state.seasonNumberById].find(([, number]) => number === state.targetSeason)[0];
  await rpc(supabase, "assert_youth_groups_movable", { p_season_id: seasonId, p_now: now.toISOString() });
  const { error } = await supabase.from(RUNS).insert({ id: runId, season_id: seasonId, status: "planned", plan });
  if (error?.code === "23505") throw new Error("Der er allerede en kørsel for sæsonen. Brug --resume, --restore eller --abandon");
  if (error) throw new Error(`${RUNS}: ${error.message}`);
  return runId;
}

/** Hold i planens juniorgrupper, der har for få ryttere til at starte. */
async function teamsBelowMinimum(supabase, plan) {
  const ids = plan.groups.filter((g) => g.squad === "junior").flatMap((g) => g.teamIds);
  const riders = await readAllIn(ids, "team_id", () => supabase.from("riders").select("id, team_id, is_retired, pending_team_id").eq("squad", "junior"));
  const count = new Map();
  for (const r of riders) if (r.is_retired !== true && r.pending_team_id === null) count.set(r.team_id, (count.get(r.team_id) ?? 0) + 1);
  return ids.filter((id) => (count.get(id) ?? 0) < plan.minStarters).length;
}

/** Kør fra det trin, kørslen er nået til. Kan kaldes igen efter enhver afbrydelse. */
export async function continueRun({ supabase, targetSeason, models, derive, clock = () => new Date(), log = () => {} }) {
  let run = await loadLiveRun(supabase, targetSeason);
  if (!run) throw new Error("Der er ingen kørsel at fortsætte");
  if (run.status === "planned") {
    const written = await writeYouthSeasonRiders(supabase, run.plan.riders, {
      targetSeason, acquiredAt: run.created_at, ...(models ?? await loadModels(supabase)), ...(derive ? { derive } : {}),
    });
    log(`Juniorer: ${written.assigned} ledige og ${written.created} nye på plads · ${written.lost} ledige nåede at skifte hold`);
    const below = await teamsBelowMinimum(supabase, run.plan);
    if (below) throw new Error(`${below} hold i juniorgrupperne kan ikke starte. Grupperne er urørte; opgiv kørslen med --abandon, og lav en ny plan`);
    await setStatus(supabase, run.id, "planned", "riders");
    run = await loadLiveRun(supabase, targetSeason);
  }
  const result = await rpc(supabase, "apply_youth_season_groups", { p_run_id: run.id, p_now: clock().toISOString() });
  log(result.already ? "Grupperne var allerede lagt om" : `Grupper: ${result.moved} pladser flyttet · ${result.closedGroups} grupper lukket · ${result.removedEntries} udtagelser i gamle grupper fjernet`);
  return result;
}

export async function restoreRun({ supabase, targetSeason, releaseManual = false, now = new Date() }) {
  const run = await loadLiveRun(supabase, targetSeason);
  if (!run) throw new Error("Der er ingen kørsel at lægge tilbage");
  return rpc(supabase, "restore_youth_season_groups", { p_run_id: run.id, p_now: now.toISOString(), p_release_manual: releaseManual });
}

export async function abandonRun({ supabase, targetSeason }) {
  const run = await loadLiveRun(supabase, targetSeason);
  if (!run) throw new Error("Der er ingen kørsel at opgive");
  if (run.status === "applied") throw new Error("Grupperne er allerede lagt om; brug --restore");
  if (!await setStatus(supabase, run.id, run.status, "restored")) throw new Error("Kørslen ændrede sig imens; prøv igen");
}

function report(built, log) {
  const { state, plans, before, plan, violations, code } = built;
  log(`Ungdomsgrupper til sæson ${state.targetSeason}${state.activeSeason < state.targetSeason ? " · FORELØBIG, sæsonen er ikke skiftet" : ""}`);
  for (const line of [...formatYouthSeasonReport({ plans, before }), ...extensionForecastLines(state)]) log(line);
  log(`Juniorer til computerhold: ${plan.riders.assign.length} ledige og ${plan.riders.create.length} nye`);
  if (!violations.length && state.activeSeason === state.targetSeason) log(`Kode til ejerens ja: ${code}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("SUPABASE_URL og SUPABASE_SERVICE_KEY mangler (kør gennem infisical)");
  const { createClient } = await import("@supabase/supabase-js");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  const targetSeason = opts.season, log = console.log;

  if (opts.mode === "restore") {
    const result = await restoreRun({ supabase, targetSeason, releaseManual: opts.releaseManual });
    log(`Grupperne er lagt tilbage: ${result.moved} pladser og ${result.entries} udtagelser. De nye juniorer er ikke rørt`);
    return;
  }
  if (opts.mode === "abandon") { await abandonRun({ supabase, targetSeason }); log("Kørslen er opgivet. Grupperne er urørte"); return; }
  if (opts.mode !== "resume") {
    const levelPolicy = JSON.parse(readFileSync(join(INTERNALS, "youth-level-policy.json"), "utf8"));
    const built = await buildYouthSeasonRun({ supabase, targetSeason, levelPolicy, releaseManual: opts.releaseManual });
    report(built, log);
    mkdirSync(join(INTERNALS, "8931"), { recursive: true });
    const file = join(INTERNALS, "8931", `run-s${targetSeason}-${opts.mode}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(file, JSON.stringify({ code: built.code, violations: built.violations, before: built.before, plans: built.plans, free: built.free, plan: built.plan }, null, 2));
    log(`Fuld plan (privat): ${file}`);
    if (opts.mode === "dry-run") { if (built.violations.length) process.exitCode = 1; return; }
    await startRun({ supabase, built, approve: opts.approve });
  }
  await continueRun({ supabase, targetSeason, log });
  const check = planYouthSeason(await loadYouthSeasonState({ supabase, targetSeason }));
  log("Talt efter:");
  for (const plan of check.plans) {
    const groups = check.before[plan.squad].groups;
    log(`  ${plan.squad}: ${groups.length} grupper · hold ${groups.map((g) => g.teams).join(", ")} · kan starte ${groups.map((g) => g.starters).join(", ")}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
