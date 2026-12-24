#!/usr/bin/env node
// #9302: privat kopi lige før et sæsonskifte og en optælling bagefter. Kun læsning, begge gange.
//
//   infisical run --env=prod --silent -- node backend/scripts/countAfterSeasonSwitch.mjs --before --season=7
//   infisical run --env=prod --silent -- node backend/scripts/countAfterSeasonSwitch.mjs --after --copy=<filnavn fra --before>
//
// Stopper skiftet midt i aldringen og bliver genoptaget, kan pensionsbeskeder og punkter på udviklingskurven
// mangle. Optællingen finder dem: pensionerede ryttere mod sendte beskeder pr. hold, ældede ryttere uden nyt
// punkt, og ryttere, der aldrig blev ældet. Forventet er 0.
// Kopien og listen gemmes i balance-internals/9302 (ikke i git). Skærmen viser kun antal.
// Exit: 0 = intet mangler, 1 = noget mangler, 2 = kan ikke afgøres endnu. Mangler noget, sendes intet, før
// ejeren har set listen og sagt ja. Trinene står i docs/SEASON_CUTOVER_RUNBOOK.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { readAll, readAllIn } from "../lib/readAll.ts";
import { seasonStartRetirementInputs, SEASON_RIDER_COLUMNS } from "../lib/riderProgressionEngine.js";
import { RETIREMENT_NOTICE_COLUMNS } from "../lib/retirementNotice.js";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "../../balance-internals/9302");
const USAGE = "Brug: countAfterSeasonSwitch.mjs --before --season=<nyt sæsonnummer> | --after --copy=<filnavn>";

export function parseArgs(argv) {
  const value = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const season = Number(value("season")), copy = value("copy");
  if (argv.length === 2 && argv.includes("--before") && Number.isInteger(season) && season >= 2) return { mode: "before", season };
  if (argv.length === 2 && argv.includes("--after") && copy && basename(copy) === copy) return { mode: "after", copy };
  throw new Error(USAGE);
}

/** Klienten må kun læse: alt andet end GET og HEAD afvises, før det forlader maskinen. */
export function readOnlyFetch(inner = fetch) {
  return (input, init = {}) => {
    const method = String(init.method ?? input?.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") throw new Error(`Kun læsning: ${method} er afvist`);
    return inner(input, init);
  };
}

async function loadSeason(supabase, number) {
  const { data, error } = await supabase.from("seasons").select("id, number, status").eq("number", number).maybeSingle();
  if (error) throw new Error(`sæsonen kan ikke læses: ${error.message ?? error}`);
  return data;
}

/** Skiftets egen kvittering oprettes, når skiftet begynder. `get` gør kaldet til et GET, så det slipper gennem læselåsen. */
async function switchHasBegun(supabase, from, to) {
  const { data, error } = await supabase.rpc("read_season_cutover_preparation", { p_from_season_id: from.id, p_to_season_id: to.id }, { get: true });
  if (error) throw new Error(`skiftets kvittering kan ikke læses: ${error.message ?? error}`);
  return Boolean(data?.from_season_id);
}

const loadAged = (supabase, seasonId) => readAll(() => supabase.from("rider_development_log")
  .select("id, rider_id, retired_this_season").eq("season_id", seasonId));

/** Rytter, hold, alder i den nye sæson, pensioneret eller ej, og om skiftet skal ælde rytteren. */
export async function takeCopy({ supabase, season, now = new Date() }) {
  const [current, target] = await Promise.all([loadSeason(supabase, season - 1), loadSeason(supabase, season)]);
  if (target?.status !== "active" && current?.status !== "active") throw new Error(`Sæson ${season - 1} er ikke den aktive sæson. --season skal være den næste sæson`);
  if (target && (target.status === "active" || await switchHasBegun(supabase, current, target) || (await loadAged(supabase, target.id)).length > 0)) {
    throw new Error(`Skiftet til sæson ${season} er allerede begyndt. En kopi nu viser ikke tilstanden før skiftet`);
  }
  const [riders, teams, abilities] = await Promise.all([
    readAll(() => supabase.from("riders").select(`${SEASON_RIDER_COLUMNS}, ${RETIREMENT_NOTICE_COLUMNS}`)),
    readAll(() => supabase.from("teams").select("id, name, user_id, is_ai, is_bank, is_frozen, is_test_account")),
    readAll(() => supabase.from("rider_derived_abilities").select("rider_id"), { key: "rider_id" }),
  ]);
  const hasAbilities = new Set(abilities.map((a) => a.rider_id));
  return {
    season, takenAt: now.toISOString(), teams,
    riders: riders.map((r) => {
      const inputs = r.is_retired ? null : seasonStartRetirementInputs(r, season);
      return {
        id: r.id, name: `${r.firstname ?? ""} ${r.lastname ?? ""}`.trim(), teamId: r.team_id,
        age: inputs?.age ?? null, retired: r.is_retired === true, willAge: inputs !== null && hasAbilities.has(r.id),
      };
    }),
  };
}

export async function loadAfter({ supabase, copy }) {
  const season = await loadSeason(supabase, copy.season);
  if (!season) throw new Error(`Sæson ${copy.season} findes ikke`);
  const aged = await loadAged(supabase, season.id);
  const agedIds = aged.map((a) => a.rider_id);
  const retiredIds = aged.filter((a) => a.retired_this_season).map((a) => a.rider_id);
  const seen = new Set(agedIds);
  const [points, riders, exits, teams, notAged] = await Promise.all([
    readAllIn(agedIds, "rider_id", () => supabase.from("rider_derived_ability_history")
      .select("id, rider_id").eq("source", "season_transition").eq("season_number", copy.season)),
    readAllIn(retiredIds, "id", () => supabase.from("riders").select("id, firstname, lastname, team_id, is_retired")),
    readAllIn(retiredIds, "rider_id", () => supabase.from("rider_ownership_events")
      .select("id, rider_id, from_team_id, to_team_id, reason").gte("occurred_at", copy.takenAt)),
    readAll(() => supabase.from("teams").select("id, name, user_id, retired_at")),
    readAllIn(copy.riders.filter((r) => r.willAge && !seen.has(r.id)).map((r) => r.id), "id", () => supabase.from("riders").select("id, is_retired")),
  ]);
  const owners = [...new Set(teams.map((t) => t.user_id).filter(Boolean))];
  const messages = await readAllIn(owners, "user_id", () => supabase.from("notifications")
    .select("id, user_id, related_id").eq("type", "rider_retired").gte("created_at", copy.takenAt));
  return { season, aged, points, riders, exits, teams, notAged, messages };
}

/**
 * Ren optælling. Holdet er det, rytteren forlod ved pensionen, ellers det, han stadig står på. Findes ingen af
 * delene, og har han ikke forladt et hold på anden vis (fx en udløbet kontrakt), bruges holdet fra kopien.
 */
export function countMissing(copy, after) {
  const teams = new Map(after.teams.map((t) => [t.id, t]));
  const nowById = new Map(after.riders.map((r) => [r.id, r]));
  const retiredFrom = new Map(after.exits.filter((e) => e.reason === "retirement").map((e) => [e.rider_id, e.from_team_id]));
  const moved = new Set(after.exits.map((e) => e.rider_id));
  const copyTeam = new Map(copy.riders.map((r) => [r.id, r.teamId]));
  const sent = new Map();
  for (const m of after.messages) {
    const key = `${m.user_id}|${m.related_id}`;
    sent.set(key, (sent.get(key) ?? 0) + 1);
  }
  const perTeam = new Map(), missingMessages = [], waitingForRace = [];
  let duplicateMessages = 0, withoutManager = 0;
  for (const { rider_id: id, retired_this_season: retired } of after.aged) {
    if (!retired) continue;
    const rider = nowById.get(id);
    const teamId = retiredFrom.get(id) ?? rider?.team_id ?? (moved.has(id) ? null : copyTeam.get(id));
    const team = teams.get(teamId);
    if (!team?.user_id) { withoutManager += 1; continue; }
    const row = { riderId: id, rider: `${rider?.firstname ?? ""} ${rider?.lastname ?? ""}`.trim(), teamId, team: team.name };
    // #9258: han kører et etapeløb færdigt, og beskeden kommer først, når han forlader holdet.
    if (rider && !rider.is_retired) { waitingForRace.push(row); continue; }
    const got = sent.get(`${team.user_id}|${id}`) ?? 0;
    const line = perTeam.get(teamId) ?? { teamId, team: team.name, retired: 0, messages: 0 };
    line.retired += 1;
    line.messages += Math.min(got, 1);
    perTeam.set(teamId, line);
    if (got === 0) missingMessages.push(row);
    if (got > 1) duplicateMessages += got - 1;
  }
  const withPoint = new Set(after.points.map((p) => p.rider_id));
  const agedIds = new Set(after.aged.map((a) => a.rider_id));
  // Skiftet lukker overskydende computerhold før aldringen (#9307): deres ryttere går ud af spillet uden at blive ældet.
  const retiredNow = new Set(after.notAged.filter((r) => r.is_retired).map((r) => r.id));
  const closedInSwitch = (teamId) => Date.parse(teams.get(teamId)?.retired_at) >= Date.parse(copy.takenAt);
  const notAged = copy.riders.filter((r) => r.willAge && !agedIds.has(r.id))
    .map((r) => ({ riderId: r.id, rider: r.name, teamId: r.teamId, age: r.age, closedTeam: retiredNow.has(r.id) && closedInSwitch(r.teamId) }));
  return {
    seasonOpen: after.season.status === "active",
    aged: agedIds.size, retired: after.aged.filter((a) => a.retired_this_season).length, withoutManager,
    perTeam: [...perTeam.values()], missingMessages, duplicateMessages, waitingForRace,
    missingPoints: [...agedIds].filter((id) => !withPoint.has(id)),
    neverAged: notAged.filter((r) => !r.closedTeam),
    leftWithClosedTeam: notAged.filter((r) => r.closedTeam),
  };
}

export function exitCode(r) {
  if (r.missingMessages.length + r.missingPoints.length + r.neverAged.length + r.duplicateMessages > 0) return 1;
  return r.seasonOpen && r.waitingForRace.length === 0 ? 0 : 2;
}

export function report(result) {
  const teamsShort = result.perTeam.filter((t) => t.messages < t.retired).length;
  return [
    `Ældede ryttere: ${result.aged}. Pensionerede: ${result.retired}, heraf ${result.withoutManager} uden en manager.`,
    `Pensionsbeskeder: ${result.perTeam.reduce((n, t) => n + t.messages, 0)} af ${result.perTeam.reduce((n, t) => n + t.retired, 0)} er sendt til ${result.perTeam.length} hold.`,
    `MANGLER BESKED: ${result.missingMessages.length} ryttere på ${teamsShort} hold (forventet 0).`,
    `DOBBELTE BESKEDER: ${result.duplicateMessages} (forventet 0).`,
    `MANGLER PUNKT PÅ KURVEN: ${result.missingPoints.length} ryttere (forventet 0).`,
    `ALDRIG ÆLDET: ${result.neverAged.length} ryttere (forventet 0).`,
    `Gået ud med et lukket computerhold: ${result.leftWithClosedTeam.length} ryttere på ${new Set(result.leftWithClosedTeam.map((r) => r.teamId)).size} hold. Det er ikke en mangel.`,
    `Venter på et etapeløb: ${result.waitingForRace.length}. De får beskeden, når løbet er slut. Tæl igen bagefter.`,
    ...(result.seasonOpen ? [] : ["SÆSONEN ER IKKE ÅBEN ENDNU: tallene er foreløbige. Tæl igen, når skiftet er færdigt."]),
    ...(result.missingMessages.length ? ["En spiller kan selv have slettet sin besked. Send intet, før ejeren har set listen og sagt ja."] : []),
  ].join("\n");
}

function save(name, content) {
  mkdirSync(DIR, { recursive: true });
  // wx: en kopi fra før skiftet må aldrig blive overskrevet.
  writeFileSync(join(DIR, name), JSON.stringify(content), { encoding: "utf8", flag: "wx" });
  return name;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // Uden den delte, private mappe ville filen havne i en arbejdsmappe, der kan blive slettet.
  if (!existsSync(dirname(DIR))) throw new Error("balance-internals findes ikke her. Kør fra C:\\Dev\\CyclingZone");
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("SUPABASE_URL og SUPABASE_SERVICE_KEY mangler. Kør gennem infisical run --env=prod");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false }, global: { fetch: readOnlyFetch() } });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  if (args.mode === "before") {
    const copy = await takeCopy({ supabase, season: args.season });
    const file = save(`foer-saeson-${args.season}-${stamp}.json`, copy);
    console.log(`Kopi gemt: ${file}\nRyttere: ${copy.riders.length}, heraf skal ${copy.riders.filter((r) => r.willAge).length} ældes. Hold: ${copy.teams.length}.\nEfter skiftet: --after --copy=${file}`);
    return;
  }
  const copy = JSON.parse(readFileSync(join(DIR, args.copy), "utf8"));
  const result = countMissing(copy, await loadAfter({ supabase, copy }));
  console.log(`${report(result)}\nListen er gemt: ${save(`efter-saeson-${copy.season}-${stamp}.json`, result)}`);
  process.exitCode = exitCode(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error("Optællingen stoppede:", err.message); process.exitCode = 2; });
}
