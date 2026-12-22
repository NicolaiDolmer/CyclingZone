#!/usr/bin/env node
// #8931: besked til managerhold, der står til at miste deres plads i ungdomsløbene i sæson 7.
//
//   infisical run --env=prod --silent -- node backend/scripts/notifyYouthSeat8931.mjs
//   infisical run --env=prod --silent -- node backend/scripts/notifyYouthSeat8931.mjs --send --max=N
//
// Uden --send vises kun modtagerne, antallet og teksterne. Intet skrives.
// --send kræver ejerens ja til både tekst og afsendelse. N er det antal, ejeren har set. Er der flere, sendes intet.
// Højst én besked pr. hold: databasen afviser nummer to (notifications_season_cutover_once), også hvis
// scriptet stopper midtvejs og køres igen. Listen er privat og må ikke på GitHub.
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { notifyUser } from "../lib/notificationService.js";
import { readAllIn } from "../lib/readAll.ts";
import { fetchSeasonTransitionBoundary } from "../lib/seasonTransitionBoundary.js";
import { loadYouthSeasonState } from "../lib/youthSeasonState8931.ts";
import { YOUTH_SEAT_DEADLINE, YOUTH_SEAT_TARGET_SEASON, buildYouthSeatNotice, youthTeamsAtRisk } from "../lib/youthSeatNotice8931.ts";

export function parseArgs(argv) {
  const known = argv.every((a) => a === "--send" || /^--max=\d+$/.test(a));
  if (!known) throw new Error("Brug: notifyYouthSeat8931.mjs [--send --max=N]");
  const max = argv.find((a) => a.startsWith("--max="));
  const send = argv.includes("--send");
  if (send && !max) throw new Error("--send kræver --max=N, hvor N er det antal modtagere, ejeren har sagt ja til");
  return { send, max: max ? Number(max.slice(6)) : null };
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

export async function sendNotices({ supabase, recipients, max, notify = notifyUser }) {
  if (recipients.length > max) throw new Error(`${recipients.length} modtagere, men ejeren har sagt ja til ${max}. Intet er sendt`);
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
  const { send, max } = parseArgs(process.argv.slice(2));
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("SUPABASE_URL og SUPABASE_SERVICE_KEY mangler (kør gennem infisical)");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  const now = new Date();
  const [found, boundary] = await Promise.all([loadRecipients({ supabase, now }), fetchSeasonTransitionBoundary(supabase, { now })]);
  for (const line of formatRecipients(found)) console.log(line);
  const problem = deadlineProblem({ plannedAt: boundary, now });
  if (problem) { console.error(`STOP: ${problem}`); process.exitCode = 1; return; }
  if (!send) { console.log("Intet er sendt."); return; }
  const result = await sendNotices({ supabase, recipients: found.recipients, max });
  console.log(`Sendt til ${result.delivered} hold. ${result.already} havde den allerede. ${result.failed.length} fejlede.`);
  for (const f of result.failed) console.error(`  ${f.teamId}: ${f.error}`);
  if (result.failed.length) { console.error("Kør samme kommando igen. Hold, der har fået beskeden, får den ikke to gange."); process.exitCode = 1; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
