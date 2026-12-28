// #9987 · Hæver sponsoraftaler, der blev valgt til for lav pris.
//
// Tilbuddene til næste sæson blev regnet ud fra den nye sæsons tomme stilling. De hold, der
// nåede at vælge, fik derfor for lav en pris låst. Ejeren sagde ja 28/12 til at hæve dem alle:
// samme sponsor og samme type, men prisen fra sidste afsluttede sæson.
//
// Kun ventende aftaler ændres, og kun opad. Der er ikke udbetalt noget på dem endnu, så
// ingen saldo røres. Prisen regnes med spillets egen kode (renownTarget + generateOffers).
//
// Kører ALDRIG mod driften uden ejerens ja til den præcise liste. Fra backend/:
//   node scripts/raise-9987-picked-sponsor-deals.js --season 8
//       tørkørsel (standard): viser listen og skriver intet
//   ... --season 8 --until <tidspunkt, rettelsen kom ud> --approved <godkendt liste> --backup <privat fil> --apply
//       hæver kun de aftaler, ejeren har godkendt, med præcis de beløb. Resten står som
//       notApproved. Backupfilen skrives først og må ikke findes i forvejen. Den godkendte
//       liste er JSON fra en tørkørsel. Tørkørslen kan også få --approved og viser det samme.
//   ... --backup <fil> --restore [--apply]     ruller tilbage
// --apply kræver desuden RAISE_9987_OWNER_ACK=true.
//
// Fejler hævningen midtvejs, så kør den igen med en NY backupfil. Den tager resten, og fuld
// tilbagerulning kræver så begge filer. Kør aldrig under et sæsonskifte.
// `was_flat_price: false` i listen: aftalen lå over grundprisen og blev altså ikke regnet på
// den tomme stilling. Ejeren skal se de hold særskilt.
//
// Listen og backupfilen indeholder hold og beløb. De må ikke ligge i repoet eller på GitHub.

import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { renownTarget } from "../lib/renownEngine.js";
import { generateOffers, FULL_CALENDAR_DAYS } from "../lib/sponsorOffers.js";
import { fetchAllRows } from "../lib/supabasePagination.js";

const pricesOf = (row) => ({
  guaranteed_base: row.guaranteed_base,
  per_race_day_rate: row.per_race_day_rate,
  bonus_clauses: row.bonus_clauses ?? [],
});
const amountsOf = (prices) => [
  prices.guaranteed_base, prices.per_race_day_rate, ...prices.bonus_clauses.map((clause) => clause.amount),
].map(Number);

/** Tidspunktet, rettelsen kom ud. Uden tidszone ville det blive tolket som maskinens egen tid. */
export function assertUntil(until, now = new Date()) {
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(until)) throw new Error("--until skal have tidszone, fx 2026-12-29T13:00:00+01:00");
  const time = Date.parse(until);
  if (Number.isNaN(time)) throw new Error("--until er ikke et tidspunkt");
  if (time > now.getTime()) throw new Error("--until må ikke ligge i fremtiden");
}

/** Ren beregning: hvilke aftaler skal hæves, og hvorfor de andre ikke røres. */
export function planRaises({ contracts, standings, seasonNumber, calendarDays, until = null }) {
  const raises = [];
  const untouched = [];
  for (const contract of contracts) {
    const skip = (reason) => untouched.push({ contract_id: contract.id, team_id: contract.team_id, reason });
    if (contract.status !== "pending" || contract.start_season !== seasonNumber) { skip("not-in-scope"); continue; }
    if (until && new Date(contract.created_at) >= new Date(until)) { skip("picked-after-fix"); continue; }
    if (!Number.isInteger(contract.signed_division)) { skip("no-division"); continue; }

    const flatTarget = renownTarget({ division: contract.signed_division, lastSeasonStanding: null, divisionStandings: [] });
    // Uden stilling i sidste sæson kan spillet bruge en ældre sæson. Den kender scriptet ikke.
    const own = standings.find((row) => row.team_id === contract.team_id);
    if (!own) { skip("no-last-season"); continue; }
    const target = renownTarget({
      division: contract.signed_division,
      lastSeasonStanding: own,
      divisionStandings: standings.filter((row) => row.division === own.division),
    });
    const offer = generateOffers({ teamId: contract.team_id, seasonNumber, renownTargetValue: target, calendarDays })
      .find((o) => o.variant === contract.variant);
    const before = pricesOf(contract);
    const sameDeal = offer && offer.sponsorName === contract.sponsor_name
      && offer.guaranteedFraction === Number(contract.guaranteed_fraction)
      && offer.raceDayShare === Number(contract.race_day_share)
      && offer.clauses.map((c) => c.type).join() === before.bonus_clauses.map((c) => c.type).join();
    if (!sameDeal) { skip("offer-mismatch"); continue; }

    const after = { guaranteed_base: offer.guaranteedBase, per_race_day_rate: offer.perRaceDayRate, bonus_clauses: offer.clauses };
    const from = amountsOf(before);
    const to = amountsOf(after);
    if (to.some((amount, i) => !(amount >= from[i]))) { skip("would-lower"); continue; }
    if (to.every((amount, i) => amount === from[i])) { skip("already-right"); continue; }
    raises.push({
      contract_id: contract.id, team_id: contract.team_id, sponsor_name: contract.sponsor_name,
      variant: contract.variant, season: seasonNumber, before, after,
      was_flat_price: Math.round(before.guaranteed_base / offer.guaranteedFraction) === flatTarget,
    });
  }
  return { raises, untouched };
}

// Betinget opdatering: rammer kun, hvis aftalen stadig venter og stadig har den pris, vi læste.
async function swapPrices(supabase, contractId, from, to) {
  const { data, error } = await supabase
    .from("sponsor_contracts")
    .update(to)
    .eq("id", contractId)
    .eq("status", "pending")
    .eq("guaranteed_base", from.guaranteed_base)
    .select("id");
  if (error) throw error;
  return (data ?? []).length === 1;
}

/** Ejeren har godkendt en bestemt liste. Nye hold og ændrede beløb skal han se først. */
export function onlyApproved(raises, approvedList) {
  const seen = new Map(approvedList.map((raise) => [raise.contract_id, raise]));
  const ok = (raise) => {
    const match = seen.get(raise.contract_id);
    return Boolean(match) && isDeepStrictEqual(raise.before, match.before) && isDeepStrictEqual(raise.after, match.after);
  };
  return { approved: raises.filter(ok), notApproved: raises.filter((raise) => !ok(raise)) };
}

const readRaises = (file) => JSON.parse(readFileSync(file, "utf8")).raises;

export async function applyRaises({ supabase, raises, backupFile }) {
  // "wx": en backup overskrives aldrig. Den skrives, før den første aftale ændres.
  writeFileSync(backupFile, `${JSON.stringify({ issue: 9987, raises }, null, 2)}\n`, { flag: "wx" });
  const raised = [];
  const changedMeanwhile = [];
  for (const raise of raises) {
    const ok = await swapPrices(supabase, raise.contract_id, raise.before, raise.after);
    (ok ? raised : changedMeanwhile).push(raise.contract_id);
  }
  return { raised, changedMeanwhile };
}

export async function restoreRaises({ supabase, backupFile }) {
  const restored = [];
  const changedMeanwhile = [];
  for (const raise of readRaises(backupFile)) {
    const ok = await swapPrices(supabase, raise.contract_id, raise.after, raise.before);
    (ok ? restored : changedMeanwhile).push(raise.contract_id);
  }
  return { restored, changedMeanwhile };
}

async function loadInputs(supabase, seasonNumber) {
  const { data: seasons, error } = await supabase
    .from("seasons")
    .select("id, number, status, race_days_total")
    .in("number", [seasonNumber - 2, seasonNumber - 1]);
  if (error) throw error;
  const lastCompleted = seasons.find((s) => s.number === seasonNumber - 2);
  const running = seasons.find((s) => s.number === seasonNumber - 1);
  if (lastCompleted?.status !== "completed" || running?.status !== "active") {
    throw new Error("Scriptet må kun køre, mens sæsonen før den nye aftale er i gang");
  }
  const standings = await fetchAllRows(() => supabase
    .from("season_standings")
    .select("id, team_id, division, rank_in_division, total_points")
    .eq("season_id", lastCompleted.id)
    .order("id"));
  const contracts = await fetchAllRows(() => supabase
    .from("sponsor_contracts")
    .select("*")
    .eq("status", "pending")
    .eq("start_season", seasonNumber)
    .order("id"));
  const days = Number(running.race_days_total);
  return { standings, contracts, calendarDays: days > 0 ? days : FULL_CALENDAR_DAYS };
}

async function main() {
  const { values } = parseArgs({
    options: {
      season: { type: "string" },
      until: { type: "string" },
      backup: { type: "string" },
      apply: { type: "boolean", default: false },
      approved: { type: "string" },
      restore: { type: "boolean", default: false },
    },
  });
  if (values.apply && process.env.RAISE_9987_OWNER_ACK !== "true") throw new Error("--apply kræver RAISE_9987_OWNER_ACK=true");
  dotenv.config({ path: join(dirname(fileURLToPath(import.meta.url)), "../.env"), quiet: true });
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("Mangler SUPABASE_URL eller SUPABASE_SERVICE_KEY");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  if (values.restore) {
    if (!values.backup) throw new Error("--restore kræver --backup");
    return values.apply
      ? restoreRaises({ supabase, backupFile: values.backup })
      : { dryRun: true, wouldRestore: readRaises(values.backup) };
  }

  const seasonNumber = Number(values.season);
  if (!Number.isInteger(seasonNumber)) throw new Error("Angiv --season");
  if (values.until) assertUntil(values.until);
  const plan = planRaises({ ...(await loadInputs(supabase, seasonNumber)), seasonNumber, until: values.until ?? null });
  const { approved, notApproved } = values.approved
    ? onlyApproved(plan.raises, readRaises(values.approved))
    : { approved: plan.raises, notApproved: [] };
  if (!values.apply) return { dryRun: true, raises: approved, notApproved, untouched: plan.untouched };
  if (!values.until || !values.backup || !values.approved) throw new Error("--apply kræver --until, --approved og --backup");
  const result = await applyRaises({ supabase, raises: approved, backupFile: values.backup });
  return { ...result, notApproved, untouched: plan.untouched };
}

if (process.argv[1] && process.argv[1].endsWith("raise-9987-picked-sponsor-deals.js")) {
  main()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => { console.error("FEJL:", err.message); process.exitCode = 1; });
}
