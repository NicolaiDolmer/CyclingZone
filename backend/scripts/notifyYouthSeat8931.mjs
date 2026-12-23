#!/usr/bin/env node
// #8931: besked til managerhold, der står til at miste deres plads i ungdomsløbene i sæson 7.
//
//   infisical run --env=prod --silent -- node backend/scripts/notifyYouthSeat8931.mjs
//   infisical run --env=prod --silent -- node backend/scripts/notifyYouthSeat8931.mjs --send --approve=<kode>
//
// Uden --send vises kun modtagerne, antallet, teksterne og en kode. Intet skrives i databasen; listen over
// hold gemmes i balance-internals/8931 (ikke i git) under koden.
// --send kræver ejerens ja til både tekst og afsendelse. Koden er ejerens liste: kun hold på den kan få
// beskeden. Et hold, der har rettet op siden, får ingen. Et hold, der er kommet til, nævnes og får ingen.
// Højst én besked pr. hold: databasen afviser nummer to (notifications_season_cutover_once), også hvis
// scriptet stopper midtvejs og køres igen. Listen er privat og må ikke på GitHub.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { notifyUser } from "../lib/notificationService.js";
import { readAllIn } from "../lib/readAll.ts";
import { fetchSeasonTransitionBoundary } from "../lib/seasonTransitionBoundary.js";
import { loadYouthSeasonState } from "../lib/youthSeasonState8931.ts";
import { YOUTH_SEAT_DEADLINE, YOUTH_SEAT_TARGET_SEASON, buildYouthSeatNotice, seatRuleProblem, youthTeamsAtRisk } from "../lib/youthSeatNotice8931.ts";

const LIST_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../balance-internals/8931");
const USAGE = "Brug: notifyYouthSeat8931.mjs [--send --approve=<kode fra visningen>]";

export function parseArgs(argv) {
  const approve = argv.find((a) => /^--approve=[0-9a-f]{12}$/.test(a))?.slice("--approve=".length) ?? null;
  const send = argv.includes("--send");
  if (argv.length !== Number(send) + Number(approve !== null) || (approve && !send)) throw new Error(USAGE);
  if (send && !approve) throw new Error(`--send kræver koden for den liste, ejeren har sagt ja til. ${USAGE}`);
  return { send, approve };
}

/** Holdene og de trupper, beskeden handler om. Tallene er ikke med, for de må gerne ændre sig. */
export function listEntries(recipients) {
  return recipients.map((r) => `${r.teamId}|${r.squads.map((s) => s.squad).sort().join("+")}`).sort();
}
export const listCode = (entries) => createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 12);

export function saveList(entries, dir = LIST_DIR) {
  mkdirSync(dir, { recursive: true });
  const code = listCode(entries);
  writeFileSync(join(dir, `pladsbesked-${code}.json`), JSON.stringify(entries), "utf8");
  return code;
}
export function readApprovedList(code, dir = LIST_DIR) {
  const entries = JSON.parse(readFileSync(join(dir, `pladsbesked-${code}.json`), "utf8"));
  if (listCode(entries) !== code) throw new Error("listen passer ikke til koden. Intet er sendt");
  return entries;
}

/** Kun hold på ejerens liste, og kun om trupper, han har set. Er noget kommet til, får holdet ingen besked. */
export function onlyApproved(recipients, approved) {
  const seen = new Map(approved.map((e) => e.split("|")).map(([teamId, squads]) => [teamId, new Set(squads.split("+"))]));
  const ok = (r) => seen.has(r.teamId) && r.squads.every((s) => seen.get(r.teamId).has(s.squad));
  return { recipients: recipients.filter(ok), added: recipients.filter((r) => !ok(r)) };
}

/** Teksten nævner en fast frist. Er skiftet flyttet eller fristen overskredet, må den ikke sendes. */
export function deadlineProblem({ plannedAt, now }) {
  if (now.getTime() >= Date.parse(YOUTH_SEAT_DEADLINE)) return "fristen i teksten er overskredet";
  if (!plannedAt || new Date(plannedAt).getTime() !== Date.parse(YOUTH_SEAT_DEADLINE)) return `sæsonskiftet er sat til ${plannedAt ?? "ukendt"}, men teksten siger lørdag 26. december kl. 17`;
  return null;
}

export async function loadRecipients({ supabase, now = new Date() }) {
  const state = await loadYouthSeasonState({ supabase, targetSeason: YOUTH_SEAT_TARGET_SEASON, now });
  const atRisk = youthTeamsAtRisk(state);
  const ids = atRisk.map((t) => t.teamId);
  const teams = new Map((await readAllIn(ids, "id", () => supabase.from("teams").select("id, name, user_id"))).map((t) => [t.id, t]));
  const userIds = [...new Set([...teams.values()].map((t) => t.user_id).filter(Boolean))];
  const languages = new Map((await readAllIn(userIds, "id", () => supabase.from("users").select("id, language"))).map((u) => [u.id, u.language ?? null]));
  const recipients = [], withoutUser = [];
  for (const { teamId, squads } of atRisk) {
    const team = teams.get(teamId);
    if (!team?.user_id) { withoutUser.push(teamId); continue; }
    recipients.push({ teamId, teamName: team.name, userId: team.user_id, squads, ...buildYouthSeatNotice(squads, languages.get(team.user_id) ?? null) });
  }
  return { recipients, withoutUser };
}

export async function sendNotices({ supabase, recipients, notify = notifyUser }) {
  const result = { delivered: 0, already: 0, failed: [] };
  for (const r of recipients) {
    try {
      const sent = await notify({ supabase, userId: r.userId, type: "admin_notice", title: r.title, message: r.message, cutoverKey: `youth-seat-s${YOUTH_SEAT_TARGET_SEASON}:${r.teamId}` });
      if (sent.delivered) result.delivered += 1; else result.already += 1;
    } catch (error) {
      result.failed.push({ teamId: r.teamId, error: error?.message ?? String(error) });
    }
  }
  return result;
}

export function formatRecipients({ recipients, withoutUser }) {
  const has = (squad) => recipients.filter((r) => r.squads.some((s) => s.squad === squad)).length;
  return [
    ...recipients.flatMap((r) => [`${r.teamName}: ${r.title}`, ...r.message.split("\n\n").slice(1, -1).map((line) => `    ${line}`)]),
    `Modtagere: ${recipients.length} hold (junior ${has("junior")}, U23 ${has("u23")}, begge ${recipients.filter((r) => r.squads.length > 1).length}). Privat, må ikke på GitHub.`,
    ...(withoutUser.length ? [`${withoutUser.length} hold har ingen bruger og får intet`] : []),
  ];
}

async function main() {
  const { send, approve } = parseArgs(process.argv.slice(2));
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("SUPABASE_URL og SUPABASE_SERVICE_KEY mangler (kør gennem infisical)");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  const now = new Date();
  const [found, boundary] = await Promise.all([loadRecipients({ supabase, now }), fetchSeasonTransitionBoundary(supabase, { now })]);
  for (const line of formatRecipients(found)) console.log(line);
  const problem = seatRuleProblem() ?? deadlineProblem({ plannedAt: boundary, now });
  if (problem) { console.error(`STOP: ${problem}`); process.exitCode = 1; return; }
  if (!send) { console.log(`Kode for denne liste: ${saveList(listEntries(found.recipients))}. Intet er sendt.`); return; }
  const { recipients, added } = onlyApproved(found.recipients, readApprovedList(approve));
  if (added.length) console.error(`${added.length} hold er ikke på ejerens liste og får ingen besked: ${added.map((r) => r.teamName).join(", ")}`);
  const result = await sendNotices({ supabase, recipients });
  console.log(`Sendt til ${result.delivered} hold. ${result.already} havde den allerede. ${result.failed.length} fejlede.`);
  for (const f of result.failed) console.error(`  ${f.teamId}: ${f.error}`);
  if (result.failed.length) { console.error("Kør samme kommando igen. Hold, der har fået beskeden, får den ikke to gange."); process.exitCode = 1; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
