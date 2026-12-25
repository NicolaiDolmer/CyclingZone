// #9090: et klokkeslæt vises i spillerens egen tid. En fast zone er kun lovlig med en grund herunder.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const ZONE = String.raw`(?:RACE_TIMEZONE|GAME_TIMEZONE|GAME_TZ|["']Europe/Copenhagen["'])`;
const FIXED_CLOCK = [
  new RegExp(String.raw`formatClock24\([^()]*(?:\([^()]*\))?[^()]*,\s*${ZONE}`),
  new RegExp(String.raw`(?:formatDateTime|toLocaleString|toLocaleTimeString)\([^;]*?timeZone:\s*${ZONE}`),
  new RegExp(String.raw`\{[^{}]*timeZone:\s*${ZONE}[^{}]*\b(?:hour|timeStyle):`),
  new RegExp(String.raw`\{[^{}]*\b(?:hour|timeStyle):[^{}]*timeZone:\s*${ZONE}`),
];
const ALLOWED: Record<string, string> = {
  "components/race/StageScheduleCard.jsx": "skriver selv zonen (CET), og bruges ikke på nogen side",
  "components/training/trainNowClock.ts": "resten af #9090: træningen",
  "pages/TrainingPage.jsx": "resten af #9090: træningen",
  "lib/scoutCountdown.js": "kun nogle af teksterne siger dansk tid; resten af #9090",
  "lib/seasonChangeView.ts": "resten af #9090: sæsonskiftet, hvor kun nogle af teksterne siger dansk tid",
  "lib/auctionEndTime.js": "omregner sluttiden, der vælges i spillets tid",
  "lib/auctionSeasonChange.ts": "følger feltet, hvor sluttiden vælges i spillets tid",
  "components/transfers/AutoAcceptAuctionDialog.tsx": "følger feltet, hvor sluttiden vælges i spillets tid",
  "components/forum/forumIdentity.js": "resten af #9090: forummet",
};

test("#9090: ingen ny fil skriver et klokkeslæt direkte i dansk tid (en zone sendt som prop eller standardværdi ses ikke)", () => {
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).map((f) => f.replaceAll("\\", "/"))
    .filter((f) => /\.(jsx?|tsx?)$/.test(f) && !/\.test\.|^preview\/|^pages\/admin\/|^components\/admin\//.test(f));
  const fixed = files.filter((f) => {
    const source = readFileSync(root + f, "utf8");
    return FIXED_CLOCK.some((pattern) => pattern.test(source));
  });
  assert.deepEqual(fixed.sort(), Object.keys(ALLOWED).sort());
});
