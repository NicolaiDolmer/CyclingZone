import test from "node:test";
import assert from "node:assert/strict";
import {
  DIGEST_ISSUE,
  DIGEST_MARKER,
  buildDigestComment,
  digestLogLine,
  isOwnerAlert,
  markOwnerAlert,
  postOwnerDigest,
  routeToDigest,
  summarizePayload,
} from "./ownerAlertRouting.js";
import { buildOutagePayload } from "./outageMonitor.js";

test("markOwnerAlert — markeringen overlever spread, men serialiseres aldrig", () => {
  const p = markOwnerAlert({ embeds: [{ title: "x" }] });
  assert.equal(isOwnerAlert(p), true);
  assert.equal(isOwnerAlert({ ...p }), true);
  assert.equal(isOwnerAlert({ embeds: [] }), false);
  assert.equal(isOwnerAlert(null), false);
  assert.equal(JSON.stringify(p), '{"embeds":[{"title":"x"}]}');
});

test("routing — kun 'spillerne rammes'-alarmer er markeret (udfald, tavse stalls, penge-drift)", async () => {
  const down = buildOutagePayload({ kind: "down", since: Date.now(), failures: 3, detail: "HTTP 503" }, null);
  const up = buildOutagePayload({ kind: "recovered", since: Date.now() - 60_000, until: Date.now() }, null);
  assert.equal(isOwnerAlert(down), true);
  assert.equal(isOwnerAlert(up), true);
  const { readFileSync } = await import("node:fs");
  const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
  assert.match(read("./stallWatchdog.js"), /markOwnerAlert\(\{\s*embeds/);
  assert.match(read("./balanceDriftWatch.js"), /markOwnerAlert\(withOpsMention/);
  // Ejer 4/12 (#9031): træningsdage og træningspoint rammer spillerne, så de pinger ogsaa.
  assert.match(read("./trainingSlotHealthWatch.js"), /markOwnerAlert\(withOpsMention/);
  assert.match(read("./trainingDateClose.js"), /markOwnerAlert\(withOpsMention/);
  // Alt andet er digest: ingen anden lib markerer.
  for (const f of ["./emailOpsAlert.js", "./actionTimingMonitor8101.js", "./resendWebhook.js", "./discordNotifier.js"]) {
    assert.doesNotMatch(read(f), /markOwnerAlert\(/, `${f} må ikke pinge ejeren`);
  }
});

test("summarizePayload + digestLogLine — titel og kort tekst, aldrig flere linjer", () => {
  const p = { embeds: [{ title: "Mail-loop: 3 fejl", description: "linje 1\nlinje 2" }] };
  assert.deepEqual(summarizePayload(p), { title: "Mail-loop: 3 fejl", detail: "linje 1 linje 2" });
  assert.equal(digestLogLine(p), "[ops-digest] Mail-loop: 3 fejl | linje 1 linje 2");
  assert.equal(digestLogLine({ content: "kun tekst" }), "[ops-digest] kun tekst");
});

test("routeToDigest — logger og melder leveret", () => {
  const logs = [];
  assert.equal(routeToDigest({ content: "x" }, { logFn: (l) => logs.push(l) }), true);
  assert.deepEqual(logs, ["[ops-digest] x"]);
});

test("buildDigestComment — skjult markør, kilde og tid, kapper lange tekster", () => {
  const body = buildDigestComment({ source: "db-watchdog", title: "T".repeat(500), detail: "d", url: "https://run", at: new Date("2026-12-03T10:15:00Z") });
  assert.ok(body.startsWith(DIGEST_MARKER));
  assert.match(body, /\*\*db-watchdog\*\* · 2026-12-03 10:15 UTC/);
  assert.ok(body.includes("https://run"));
  assert.ok(body.split("\n")[3].length <= 200);
});

test("postOwnerDigest — kommenterer på digest-issuet; uden token sker intet; fejl kaster ikke", async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return { ok: true }; };
  const env = { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r" };
  assert.equal(await postOwnerDigest({ fetchFn, env, source: "s", title: "t" }), true);
  assert.equal(calls[0].url, `https://api.github.com/repos/o/r/issues/${DIGEST_ISSUE}/comments`);
  assert.ok(JSON.parse(calls[0].init.body).body.startsWith(DIGEST_MARKER));
  assert.equal(await postOwnerDigest({ fetchFn, env: {}, source: "s", title: "t" }), false);
  assert.equal(await postOwnerDigest({ fetchFn: async () => { throw new Error("net"); }, env, source: "s", title: "t" }), false);
});

test("digestLogLine — rolige rapporter (markDigestInfo) får et ignore-tag, resten [ops-digest]", async () => {
  const { markDigestInfo } = await import("./ownerAlertRouting.js");
  assert.match(digestLogLine(markDigestInfo({ embeds: [{ title: "Mail-rapport" }] })), /^\[ops-digest-info\] /);
  assert.match(digestLogLine({ embeds: [{ title: "Brud" }] }), /^\[ops-digest\] /);
});

test("cronHeartbeat — kun spil-kritiske jobs pinger ejeren", async () => {
  const { OWNER_CRITICAL_CRON_SLUGS } = await import("./cronHeartbeat.js");
  for (const slug of ["auctions", "stage-scheduler", "race-finalize-watch", "auto-prize", "wage-deduction-sweep", "stall-watchdog"]) {
    assert.ok(OWNER_CRITICAL_CRON_SLUGS.has(slug), slug);
  }
  assert.equal(OWNER_CRITICAL_CRON_SLUGS.has("email-retry-sweep"), false);
});
