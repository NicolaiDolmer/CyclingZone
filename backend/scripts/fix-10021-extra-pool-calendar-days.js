// #10021 · Retter kalenderdagen på løb i en ekstra pulje, der åbnede midt i sæsonen.
//
// Løbene er kopieret fra en almindelig pulje, men fik etapens løbsdag i races.game_day_start
// i stedet for løbets kalenderdag. Sæsonen tæller derfor for mange løbsdage.
//
// Omfang: løb i den aktive sæsons ekstra puljer (league_divisions.overflow_season_id). Den
// rigtige værdi læses fra kildeløbet: samme løb fra samme katalog, samme starttid, i en
// almindelig pulje. Findes der ikke præcis ét svar, stopper scriptet. Kun game_day_start
// skrives, og bagefter tælles sæsonens løbsdage forfra med spillets egen kode. Tider, etaper,
// resultater og penge røres ikke.
//
// Kører ALDRIG mod driften uden ejerens ja til den præcise liste. Fra backend/:
//   node scripts/fix-10021-extra-pool-calendar-days.js
//       tørkørsel (standard): viser listen og skriver intet
//   ... --approved <godkendt liste fra en tørkørsel> --backup <ny privat fil> --apply
//       ændrer kun rækker, der er præcis som i listen. Backupfilen skrives først.
//   ... --backup <fil> --restore [--apply]     ruller tilbage
// --apply kræver desuden FIX_10021_OWNER_ACK=true.
//
// Kør før sæsonens midte (bestyrelsens midtvejstjek). Åbner der en ny ekstra pulje, før
// rettelsen af koden er ude, skal scriptet køres igen for den. Fejler det midtvejs, så kør det igen med en NY
// backupfil. Kør aldrig under et sæsonskifte. Listen og backupfilen hører ikke til i repoet.

import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { readAll } from "../lib/readAll.ts";
import { countDistinctRaceDays, recomputeSeasonRaceDays } from "../lib/seasonRaceDays.js";

const sameRace = (race) => `${race.pool_race_id}|${Date.parse(race.scheduled_for)}`;

/** Læser kalenderen og finder ændringerne. Skriver intet. */
export async function planFixes(supabase) {
  const { data: seasons, error } = await supabase.from("seasons")
    .select("id, number, race_days_total, race_days_completed").eq("status", "active");
  if (error) throw error;
  if (seasons.length !== 1) throw new Error("Scriptet må kun køre, når præcis én sæson er aktiv");
  const [season] = seasons;

  const pools = await readAll(() => supabase.from("league_divisions").select("id, overflow_season_id"));
  const extra = new Set(pools.filter((pool) => pool.overflow_season_id === season.id).map((pool) => pool.id));
  const races = await readAll(() => supabase.from("races")
    .select("id, name, league_division_id, pool_race_id, scheduled_for, game_day_start, status").eq("season_id", season.id));

  const daysOfSource = new Map();
  for (const race of races) {
    if (extra.has(race.league_division_id) || race.pool_race_id == null || race.game_day_start == null) continue;
    daysOfSource.set(sameRace(race), (daysOfSource.get(sameRace(race)) ?? new Set()).add(race.game_day_start));
  }
  const changes = [];
  const fixed = [];
  for (const race of races) {
    if (!extra.has(race.league_division_id)) { fixed.push(race); continue; }
    const days = [...(daysOfSource.get(sameRace(race)) ?? [])];
    if (days.length !== 1) throw new Error(`Løb ${race.id} har ${days.length} mulige kalenderdage, ikke præcis én`);
    fixed.push({ ...race, game_day_start: days[0] });
    if (race.game_day_start !== days[0]) {
      changes.push({ id: race.id, season_id: season.id, name: race.name, scheduled_for: race.scheduled_for, before: race.game_day_start, after: days[0] });
    }
  }
  const count = (list) => ({ total: countDistinctRaceDays(list), completed: countDistinctRaceDays(list, { completedOnly: true }) });
  return {
    seasonId: season.id,
    seasonNumber: season.number,
    raceDays: { stored: { total: season.race_days_total, completed: season.race_days_completed }, before: count(races), after: count(fixed) },
    changes,
  };
}

/** Ejeren har godkendt en bestemt liste. Alt andet skal han se først. */
export function onlyApproved(changes, approvedList) {
  const seen = new Map(approvedList.map((change) => [change.id, change]));
  const ok = (change) => isDeepStrictEqual(seen.get(change.id), change);
  return { approved: changes.filter(ok), notApproved: changes.filter((change) => !ok(change)) };
}

// Rammer kun, hvis rækken stadig har den værdi og den starttid, vi læste.
async function swapDays(supabase, changes, from, to) {
  const changed = [];
  const changedMeanwhile = [];
  for (const change of changes) {
    const { data, error } = await supabase.from("races").update({ game_day_start: change[to] })
      .eq("id", change.id).eq("season_id", change.season_id)
      .eq("game_day_start", change[from]).eq("scheduled_for", change.scheduled_for).select("id");
    if (error) throw error;
    (data?.length === 1 ? changed : changedMeanwhile).push(change.id);
  }
  // Altid, også uden ændringer: ellers blev et tal stående, hvis sidste kørsel fejlede her.
  const { seasonId } = await planFixes(supabase);
  await recomputeSeasonRaceDays({ supabase, seasonId });
  return { changed, changedMeanwhile };
}

const readChanges = (file) => JSON.parse(readFileSync(file, "utf8")).changes;

export async function applyFixes({ supabase, changes, backupFile }) {
  // Bestyrelsens midtvejstjek kører, når et løb bringer sæsonen over midten. Flyttede vi
  // midten ned under de kørte dage, ville tjekket aldrig ske i denne sæson.
  const { raceDays: now } = await planFixes(supabase);
  const reachedMiddle = ({ total, completed }) => completed >= Math.floor(total / 2);
  if (reachedMiddle(now.after) && !reachedMiddle(now.stored)) {
    throw new Error("Sæsonens rigtige midte er nået, men bestyrelsens midtvejstjek er ikke kørt. Kør ikke scriptet nu");
  }
  // "wx": en backup overskrives aldrig. Den skrives, før den første række ændres.
  writeFileSync(backupFile, `${JSON.stringify({ issue: 10021, changes }, null, 2)}\n`, { flag: "wx" });
  const result = await swapDays(supabase, changes, "before", "after");
  const { changes: left, raceDays } = await planFixes(supabase);
  if (!isDeepStrictEqual(raceDays.stored, raceDays.before)) throw new Error("Sæsonens gemte løbsdage passer ikke med kalenderen. Kør igen");
  return { ...result, leftAfter: left.length, raceDays: raceDays.stored };
}

export const restoreFixes = ({ supabase, backupFile }) => swapDays(supabase, readChanges(backupFile), "after", "before");

async function main() {
  const { values } = parseArgs({
    options: {
      approved: { type: "string" },
      backup: { type: "string" },
      apply: { type: "boolean", default: false },
      restore: { type: "boolean", default: false },
    },
  });
  if (values.apply && process.env.FIX_10021_OWNER_ACK !== "true") throw new Error("--apply kræver FIX_10021_OWNER_ACK=true");
  dotenv.config({ path: join(dirname(fileURLToPath(import.meta.url)), "../.env"), quiet: true });
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("Mangler SUPABASE_URL eller SUPABASE_SERVICE_KEY");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  if (values.restore) {
    if (!values.backup) throw new Error("--restore kræver --backup");
    return values.apply
      ? restoreFixes({ supabase, backupFile: values.backup })
      : { dryRun: true, wouldRestore: readChanges(values.backup) };
  }
  if (values.apply && !(values.approved && values.backup)) throw new Error("--apply kræver --approved og --backup");
  const { changes, ...season } = await planFixes(supabase);
  const { approved, notApproved } = values.approved
    ? onlyApproved(changes, readChanges(values.approved))
    : { approved: changes, notApproved: [] };
  if (!values.apply) return { dryRun: true, ...season, changes: approved, notApproved };
  return { ...(await applyFixes({ supabase, changes: approved, backupFile: values.backup })), notApproved };
}

if (process.argv[1] && process.argv[1].endsWith("fix-10021-extra-pool-calendar-days.js")) {
  main()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => { console.error("FEJL:", err.message); process.exitCode = 1; });
}
