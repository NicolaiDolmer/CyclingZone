// #9031: guard for ejer-beslutning 3/12: Discord pinger kun ejeren, naar spillerne rammes.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { OWNER_PING_KINDS } from "./ops/db-watchdog.mjs";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");

// Ejer 4/12 (#9031): race-truth-guard pinger ogsaa, fordi forkerte resultater rammer spillerne.
test("kun db-watchdog og race-truth-guard maa kende en Discord-webhook (spillerne rammes)", () => {
  const withDiscord = readdirSync(new URL(".github/workflows/", root))
    .filter((f) => f.endsWith(".yml"))
    .filter((f) => {
      const code = read(`.github/workflows/${f}`).replace(/^[ ]*#.*$/gm, "");
      return /DISCORD_[A-Z_]*WEBHOOK/.test(code);
    });
  assert.deepEqual(withDiscord.sort(), ["db-watchdog.yml", "race-truth-guard.yml"]);
});

test("db-watchdog: kun nede/oppe igen/5xx pinger Discord; genstart og langsomme forespoergsler er digest", () => {
  assert.deepEqual([...OWNER_PING_KINDS].sort(), ["api5xx", "down", "recovered"]);
});

test("workflows der samler en alarm skriver til digest-issuet med den skjulte markoer", () => {
  for (const wf of ["deploy-verify", "cron-proof", "drift-monitor", "weekly-steering-report"]) {
    const text = read(`.github/workflows/${wf}.yml`);
    assert.match(text, /gh issue comment 9056/, wf);
    assert.match(text, /<!-- owner-alert-digest -->/, wf);
  }
});

test("SessionStart viser digest-alarmerne for Claude-sessionerne", () => {
  assert.ok(existsSync(new URL("scripts/hooks/session-owner-alert-digest.sh", root)));
  const settings = JSON.parse(read(".claude/settings.json"));
  const cmds = settings.hooks.SessionStart.flatMap((g) => g.hooks.map((h) => h.command));
  assert.ok(cmds.some((c) => c.includes("session-owner-alert-digest.sh")));
  const hook = read("scripts/hooks/session-owner-alert-digest.sh");
  assert.match(hook, /owner-alert-digest/);
  assert.match(hook, /exit 0/);
});

test("backend-digest-linjerne ([ops-digest]) har en taerskel i Railway-logvagten", () => {
  const thresholds = JSON.parse(read("scripts/ops/railway-log-thresholds.json"));
  assert.equal(thresholds.tags["ops-digest"], 1);
});
