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
//   ... --season 8 --until <tidspunkt, rettelsen kom ud> --backup <privat fil> --apply
//       hæver. Backupfilen skrives først og må ikke findes i forvejen.
//   ... --backup <fil> --notify [--apply]      besked til de hold, der er hævet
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
import { parseArgs } from "node:util";

import { renownTarget } from "../lib/renownEngine.js";
import { generateOffers, FULL_CALENDAR_DAYS } from "../lib/sponsorOffers.js";
import { fetchAllRows } from "../lib/supabasePagination.js";
import { notifyUser } from "../lib/notificationService.js";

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
    const own = standings.find((row) => row.team_id === contract.team_id) ?? null;
    const target = renownTarget({
      division: contract.signed_division,
      lastSeasonStanding: own,
      divisionStandings: own ? standings.filter((row) => row.division === own.division) : [],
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

const readBackup = (file) => JSON.parse(readFileSync(file, "utf8")).raises;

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
  for (const raise of readBackup(backupFile)) {
    const ok = await swapPrices(supabase, raise.contract_id, raise.after, raise.before);
    (ok ? restored : changedMeanwhile).push(raise.contract_id);
  }
  return { restored, changedMeanwhile };
}

export function buildNotice(raise, language) {
  const da = language === "da";
  const cz = (amount) => Number(amount).toLocaleString(da ? "da-DK" : "en-US");
  const from = cz(raise.before.guaranteed_base);
  const to = cz(raise.after.guaranteed_base);
  const rate = raise.after.per_race_day_rate > raise.before.per_race_day_rate;
  const bonus = raise.after.bonus_clauses.some((clause, i) => clause.amount > raise.before.bonus_clauses[i].amount);
  const also = rate && bonus
    ? { da: "Pengene pr. løbsdag og bonussen stiger også. ", en: "The pay per race day and the bonus go up too. " }
    : rate
      ? { da: "Pengene pr. løbsdag stiger også. ", en: "The pay per race day goes up too. " }
      : bonus
        ? { da: "Bonussen stiger også. ", en: "The bonus goes up too. " }
        : { da: "", en: "" };
  return da
    ? {
        title: `Din sponsoraftale til sæson ${raise.season} er sat op`,
        message: `Din aftale med ${raise.sponsor_name} var for lav, fordi den ikke talte dit resultat fra sidste sæson med. `
          + `Garantien stiger fra ${from} til ${to} CZ$ pr. sæson. ${also.da}`
          + "Sponsoren og aftalens type er de samme, og du skal ikke gøre noget.",
      }
    : {
        title: `Your sponsor deal for season ${raise.season} has gone up`,
        message: `Your deal with ${raise.sponsor_name} was too low because it left out your result from last season. `
          + `The guarantee goes from ${from} to ${to} CZ$ per season. ${also.en}`
          + "The sponsor and the type of deal are the same, and there is nothing you need to do.",
      };
}

export async function notifyRaised({ supabase, backupFile, dryRun = true, notify = notifyUser }) {
  const raises = readBackup(backupFile);
  const load = async (table, columns, ids) => {
    const { data, error } = await supabase.from(table).select(columns).in("id", ids);
    if (error) throw error;
    return new Map((data ?? []).map((row) => [row.id, row]));
  };
  const contracts = await load("sponsor_contracts", "id, status, guaranteed_base", raises.map((r) => r.contract_id));
  const teams = await load("teams", "id, user_id", raises.map((r) => r.team_id));
  const users = await load("users", "id, language", [...teams.values()].map((t) => t.user_id).filter(Boolean));

  const notices = raises
    .filter((r) => {
      const now = contracts.get(r.contract_id);
      return now?.status === "pending" && now.guaranteed_base === r.after.guaranteed_base && teams.get(r.team_id)?.user_id;
    })
    .map((r) => {
      const userId = teams.get(r.team_id).user_id;
      return { userId, ...buildNotice(r, users.get(userId)?.language) };
    });
  const stats = { dryRun, recipients: notices.length, delivered: 0, deduped: 0, notices };
  if (dryRun) return stats;
  for (const { userId, title, message } of notices) {
    // notifyUser springer en ens besked over inden for et døgn, så en gentaget kørsel spammer ikke.
    const res = await notify({ supabase, userId, type: "admin_notice", title, message, relatedId: null });
    if (res?.delivered) stats.delivered += 1;
    else if (res?.deduped) stats.deduped += 1;
  }
  return stats;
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
      notify: { type: "boolean", default: false },
      restore: { type: "boolean", default: false },
    },
  });
  if (values.apply && process.env.RAISE_9987_OWNER_ACK !== "true") throw new Error("--apply kræver RAISE_9987_OWNER_ACK=true");
  dotenv.config({ path: join(dirname(fileURLToPath(import.meta.url)), "../.env"), quiet: true });
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("Mangler SUPABASE_URL eller SUPABASE_SERVICE_KEY");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  if (values.notify || values.restore) {
    if (!values.backup || (values.notify && values.restore)) throw new Error("Vælg --notify eller --restore, og angiv --backup");
    if (values.notify) return notifyRaised({ supabase, backupFile: values.backup, dryRun: !values.apply });
    return values.apply
      ? restoreRaises({ supabase, backupFile: values.backup })
      : { dryRun: true, wouldRestore: readBackup(values.backup) };
  }

  const seasonNumber = Number(values.season);
  if (!Number.isInteger(seasonNumber)) throw new Error("Angiv --season");
  if (values.until) assertUntil(values.until);
  const plan = planRaises({ ...(await loadInputs(supabase, seasonNumber)), seasonNumber, until: values.until ?? null });
  if (!values.apply) return { dryRun: true, ...plan };
  if (!values.until || !values.backup) throw new Error("--apply kræver både --until og --backup");
  return { ...(await applyRaises({ supabase, raises: plan.raises, backupFile: values.backup })), untouched: plan.untouched };
}

if (process.argv[1] && process.argv[1].endsWith("raise-9987-picked-sponsor-deals.js")) {
  main()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => { console.error("FEJL:", err.message); process.exitCode = 1; });
}
