import { test } from "node:test";
import assert from "node:assert/strict";

import {
  HALF_FINALIZED_ALERT_AFTER_MS,
  RESULTS_WITHOUT_STATUS_ALERT_AFTER_MS,
  PRIZE_UNPAID_ALERT_AFTER_MS,
  RACE_FINALIZE_ALERT_KEY,
  RACE_HELD_ALERT_KEY,
  formatFindings,
  formatHeldRace,
  selectHeldRaces,
  runHalfFinalizedRaceWatch,
  selectCompletedWithoutPrize,
  selectResultsWithoutStatus,
  selectStuckMarkers,
} from "./raceFinalizeWatch.ts";

const NOW = new Date("2026-09-04T18:00:00.000Z");
const minutesAgo = (m) => new Date(NOW.getTime() - m * 60000).toISOString();

// ── Fund 1: fastlåst markering ────────────────────────────────────────────────

test("stuck_marker: en frisk markering (under 10 min) er IKKE et fund", () => {
  const races = [{ id: "r1", name: "GP", finalize_state: { stage_index: 1, stage_number: 2, done: ["write"] }, finalize_updated_at: minutesAgo(4) }];
  assert.deepEqual(selectStuckMarkers(races, [], { now: NOW }), []);
});

test("stuck_marker: over 10 min uden levende claim er et fund", () => {
  const races = [{ id: "r1", name: "GP", finalize_state: { stage_index: 1, stage_number: 2, done: ["write", "standings"] }, finalize_updated_at: minutesAgo(22) }];
  const found = selectStuckMarkers(races, [], { now: NOW });
  assert.equal(found.length, 1);
  assert.equal(found[0].type, "stuck_marker");
  assert.equal(found[0].stalled_minutes, 22);
  assert.deepEqual(found[0].done, ["write", "standings"]);
});

test("stuck_marker: et LEVENDE stage-claim undertrykker fundet (genoptagelsen er på vej)", () => {
  const races = [{ id: "r1", name: "GP", finalize_state: { stage_index: 1, stage_number: 2, done: ["write"] }, finalize_updated_at: minutesAgo(12) }];
  const claims = [{ race_id: "r1", stage_index: 1, claimed_at: minutesAgo(3) }];
  assert.deepEqual(selectStuckMarkers(races, claims, { now: NOW }), []);
});

test("stuck_marker: et UDLØBET claim undertrykker IKKE — ingen kører længere", () => {
  const races = [{ id: "r1", name: "GP", finalize_state: { stage_index: 1, stage_number: 2, done: ["write"] }, finalize_updated_at: minutesAgo(30) }];
  const claims = [{ race_id: "r1", stage_index: 1, claimed_at: minutesAgo(40) }];
  assert.equal(selectStuckMarkers(races, claims, { now: NOW }).length, 1);
});

test("stuck_marker: et claim på en ANDEN etape undertrykker ikke", () => {
  const races = [{ id: "r1", name: "GP", finalize_state: { stage_index: 1, stage_number: 2, done: ["write"] }, finalize_updated_at: minutesAgo(30) }];
  const claims = [{ race_id: "r1", stage_index: 4, claimed_at: minutesAgo(1) }];
  assert.equal(selectStuckMarkers(races, claims, { now: NOW }).length, 1);
});

// ── Fund 2: resultater uden status-flip (Llanera-tilstanden 23/8) ─────────────

test("results_without_status: et løb midt i afviklingen er ikke et fund", () => {
  const races = [{ id: "r1", name: "GP", status: "scheduled", stages: 5, stages_completed: 2 }];
  assert.deepEqual(selectResultsWithoutStatus(races, new Map(), { now: NOW }), []);
});

test("results_without_status: alle etaper kørt + status stadig 'scheduled' = fund", () => {
  const races = [{ id: "r1", name: "Llanera", status: "scheduled", stages: 1, stages_completed: 1 }];
  const last = new Map([["r1", minutesAgo(50)]]);
  const found = selectResultsWithoutStatus(races, last, { now: NOW });
  assert.equal(found.length, 1);
  assert.equal(found[0].type, "results_without_status");
  assert.equal(found[0].status, "scheduled");
});

test("results_without_status: inden for vinduet tier vi — recovery-stien har 5-min-ticks", () => {
  const races = [{ id: "r1", name: "Llanera", status: "scheduled", stages: 1, stages_completed: 1 }];
  const last = new Map([["r1", minutesAgo(3)]]);
  assert.deepEqual(selectResultsWithoutStatus(races, last, { now: NOW }), []);
});

// CYCLINGZONE-5G: den MÅLTE kø-hale, ikke en teoretisk margin.
// Prod 5/9: Settimana-divisionen c443e3a6 blev alarmeret 10:19:58Z (sidste etape
// PLANLAGT 10:00Z = 20 minutter) og afsluttet normalt 10:24:58Z, ét tick senere.
// Ved 10-minutters-tærsklen var det et fund; det må det ikke være.
test("results_without_status: en division i den normale afslutnings-kø (20 min) er IKKE et fund", () => {
  const races = [{ id: "c443e3a6", name: "Settimana di Coppi e Bartali Minore", status: "scheduled", stages: 4, stages_completed: 4 }];
  const last = new Map([["c443e3a6", minutesAgo(20)]]);
  assert.deepEqual(selectResultsWithoutStatus(races, last, { now: NOW }), []);
});

test("results_without_status: hele løbsdagens hale (30 min) er stadig lovlig", () => {
  const races = [{ id: "r1", name: "Tour de la Provence Verte", status: "scheduled", stages: 4, stages_completed: 4 }];
  const last = new Map([["r1", minutesAgo(30)]]);
  assert.deepEqual(selectResultsWithoutStatus(races, last, { now: NOW }), []);
});

test("results_without_status: ukendt sluttidspunkt skjuler IKKE fundet", () => {
  const races = [{ id: "r1", name: "Ukendt", status: "scheduled", stages: 2, stages_completed: 2 }];
  assert.equal(selectResultsWithoutStatus(races, new Map(), { now: NOW }).length, 1);
});

// ── Fund 3: completed uden præmieudbetaling ──────────────────────────────────

test("completed_without_prize: uden præmie-berettigede rækker er der intet at udbetale", () => {
  const races = [{ id: "r1", name: "GP", status: "completed", prize_paid_at: null }];
  const last = new Map([["r1", minutesAgo(300)]]);
  assert.deepEqual(selectCompletedWithoutPrize(races, last, new Map([["r1", 0]]), { now: NOW }), []);
});

test("completed_without_prize: udbetalte løb er ikke fund", () => {
  const races = [{ id: "r1", name: "GP", status: "completed", prize_paid_at: minutesAgo(10) }];
  assert.deepEqual(selectCompletedWithoutPrize(races, new Map(), new Map([["r1", 21]]), { now: NOW }), []);
});

test("completed_without_prize: 21 præmierækker og NULL efter en time = fund", () => {
  const races = [{ id: "r1", name: "Llanera", status: "completed", prize_paid_at: null }];
  const last = new Map([["r1", minutesAgo(120)]]);
  const found = selectCompletedWithoutPrize(races, last, new Map([["r1", 21]]), { now: NOW });
  assert.equal(found.length, 1);
  assert.equal(found[0].payable_rows, 21);
});

test("tærsklerne: 10 min for fastlåst markering, 45 min for status-flip, 60 min for præmier", () => {
  // stuck_marker måles mod finalize_updated_at (hvornår arbejdet FAKTISK stoppede)
  // og har ingen kø-hale — den beholder de 10 minutter. results_without_status måles
  // mod den PLANLAGTE sluttid og skal rumme afslutnings-køens hale (CYCLINGZONE-5G).
  assert.equal(HALF_FINALIZED_ALERT_AFTER_MS, 10 * 60 * 1000);
  assert.equal(RESULTS_WITHOUT_STATUS_ALERT_AFTER_MS, 45 * 60 * 1000);
  assert.equal(PRIZE_UNPAID_ALERT_AFTER_MS, 60 * 60 * 1000);
  assert.ok(
    RESULTS_WITHOUT_STATUS_ALERT_AFTER_MS < PRIZE_UNPAID_ALERT_AFTER_MS,
    "status-flippet skal stadig fanges FØR den manglende præmieudbetaling",
  );
});

test("formatFindings: én linje pr. fund, med løbs-id og årsag", () => {
  const lines = formatFindings([
    { type: "stuck_marker", race_id: "r1", race_name: "GP", stage_number: 2, done: ["write"], stalled_minutes: 22 },
    { type: "results_without_status", race_id: "r2", race_name: "Llanera", status: "scheduled", stages: 1 },
    { type: "completed_without_prize", race_id: "r3", race_name: "Piemonte", payable_rows: 21 },
  ]);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /r1.*etape 2.*22 min/);
  assert.match(lines[1], /r2.*status er stadig 'scheduled'/);
  assert.match(lines[2], /r3.*prize_paid_at er NULL/);
});

// ── I/O-runneren ─────────────────────────────────────────────────────────────

function makeWatchSupabase({ markerRaces = [], claims = [], seasonRaces = [], schedule = [], prizeCount = 0, stateRow = null } = {}) {
  const upserts = [];
  function from(table) {
    const b = {
      __eqs: [],
      select(_c, opts) { b.__head = opts?.head === true; return b; },
      eq(c, v) { b.__eqs.push([c, v]); return b; },
      in() { return b; }, not() { return b; }, gt() { return b; }, is() { return b; },
      order() { return b; }, limit() { return b; },
      maybeSingle() {
        if (table === "ops_alert_state") return Promise.resolve({ data: stateRow, error: null });
        if (table === "seasons") return Promise.resolve({ data: { id: "s3", number: 3 }, error: null });
        return Promise.resolve({ data: null, error: null });
      },
      upsert(row) { upserts.push(row); return Promise.resolve({ error: null }); },
      then(resolve, reject) {
        let data = [];
        if (table === "races") data = b.__eqs.some(([c]) => c === "season_id") ? seasonRaces : markerRaces;
        else if (table === "race_stage_claims") data = claims;
        else if (table === "race_stage_schedule") data = schedule;
        else if (table === "seasons") data = [{ id: "s3", number: 3, status: "active" }];
        const payload = table === "race_results" && b.__head ? { data: null, count: prizeCount, error: null } : { data, error: null };
        return Promise.resolve(payload).then(resolve, reject);
      },
    };
    return b;
  }
  return { from, __upserts: upserts };
}

test("runHalfFinalizedRaceWatch: ingen fund og ingen historik → alarmerer ikke og skriver ingenting", async () => {
  const supabase = makeWatchSupabase({ seasonRaces: [{ id: "r1", name: "GP", status: "scheduled", stages: 5, stages_completed: 2, prize_paid_at: null }] });
  const captured = [];
  const res = await runHalfFinalizedRaceWatch({ supabase, now: NOW, captureExceptionFn: (e) => captured.push(e), isAutoPrizeEnabled: async () => true });
  assert.equal(res.findings, 0);
  assert.equal(res.alerted, false);
  assert.equal(captured.length, 0);
  assert.equal(supabase.__upserts.length, 0, "et roligt tick må ikke skrive noget");
});

test("runHalfFinalizedRaceWatch: et løb der har RETTET sig nulstiller signaturen (så et nyt fund alarmerer straks)", async () => {
  const supabase = makeWatchSupabase({
    seasonRaces: [{ id: "r1", name: "GP", status: "completed", stages: 1, stages_completed: 1, prize_paid_at: minutesAgo(2) }],
    stateRow: { signature: "results_without_status:r1", last_alerted_at: minutesAgo(30) },
  });
  const res = await runHalfFinalizedRaceWatch({ supabase, now: NOW, captureExceptionFn: () => {}, isAutoPrizeEnabled: async () => true });
  assert.equal(res.findings, 0);
  assert.equal(supabase.__upserts.at(-1)?.signature, "", "signaturen skal ryddes når tilstanden er væk");
});

test("runHalfFinalizedRaceWatch: fastlåst markering → ÉN Sentry-capture med fast fingerprint", async () => {
  const supabase = makeWatchSupabase({
    markerRaces: [{ id: "r1", name: "GP", finalize_state: { stage_index: 1, stage_number: 2, done: ["write"] }, finalize_updated_at: minutesAgo(30) }],
    seasonRaces: [],
  });
  const captured = [];
  const res = await runHalfFinalizedRaceWatch({
    supabase, now: NOW,
    captureExceptionFn: (err, ctx) => captured.push({ err, ctx }),
    isAutoPrizeEnabled: async () => true,
    logger: { warn() {}, error() {} },
  });
  assert.equal(res.findings, 1);
  assert.equal(res.alerted, true);
  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0].ctx.fingerprint, [RACE_FINALIZE_ALERT_KEY]);
  assert.match(captured[0].err.message, /Halvt afsluttede loeb: 1 fund/);
});

// CYCLINGZONE-5G: begge prod-events (4/9 + 5/9) havde `findings: ["[Object]"]` i
// Sentry — SDK'ens normalizeDepth kollapser nestede objekter, så triagen ikke kunne
// se HVILKET løb der var fanget uden at grave i Railway-loggen. Extra skal være
// flade strenge, og løbs-id'et skal kunne læses direkte af et menneske.
test("runHalfFinalizedRaceWatch: Sentry-extra er FLADE strenge med løbs-id (ikke nestede objekter)", async () => {
  const supabase = makeWatchSupabase({
    markerRaces: [{ id: "c443e3a6", name: "Settimana", finalize_state: { stage_index: 1, stage_number: 2, done: ["write"] }, finalize_updated_at: minutesAgo(30) }],
    seasonRaces: [],
  });
  const captured = [];
  await runHalfFinalizedRaceWatch({
    supabase, now: NOW,
    captureExceptionFn: (err, ctx) => captured.push({ err, ctx }),
    isAutoPrizeEnabled: async () => true,
    logger: { warn() {}, error() {} },
  });
  const extra = captured[0].ctx.extra;
  assert.ok(extra.findings.every((f) => typeof f === "string"), "findings skal være strenge");
  assert.match(extra.findings[0], /c443e3a6/, "løbs-id skal stå i den læsbare linje");
  assert.deepEqual(extra.raceIds, ["stuck_marker:c443e3a6"]);
});

test("runHalfFinalizedRaceWatch: UÆNDRET fund alarmerer ikke igen (dedupe)", async () => {
  const marker = { id: "r1", name: "GP", finalize_state: { stage_index: 1, stage_number: 2, done: ["write"] }, finalize_updated_at: minutesAgo(30) };
  const supabase = makeWatchSupabase({
    markerRaces: [marker],
    seasonRaces: [],
    stateRow: { signature: "stuck_marker:r1", last_alerted_at: minutesAgo(60) },
  });
  const captured = [];
  const res = await runHalfFinalizedRaceWatch({
    supabase, now: NOW, captureExceptionFn: (e) => captured.push(e),
    isAutoPrizeEnabled: async () => true, logger: { warn() {}, error() {} },
  });
  assert.equal(res.findings, 1);
  assert.equal(res.alerted, false, "samme tilstand må ikke alarmere hvert 15. minut");
  assert.equal(captured.length, 0);
});

test("runHalfFinalizedRaceWatch: præmie-fundet er tavst når auto-prize er slukket", async () => {
  const seasonRaces = [{ id: "r1", name: "GP", status: "completed", stages: 1, stages_completed: 1, prize_paid_at: null }];
  const schedule = [{ race_id: "r1", scheduled_at: minutesAgo(300) }];
  const off = makeWatchSupabase({ seasonRaces, schedule, prizeCount: 21 });
  const resOff = await runHalfFinalizedRaceWatch({ supabase: off, now: NOW, captureExceptionFn: () => {}, isAutoPrizeEnabled: async () => false, logger: { warn() {}, error() {} } });
  assert.equal(resOff.findings, 0, "manuel udbetaling er tilsigtet når flaget er slukket");

  const on = makeWatchSupabase({ seasonRaces, schedule, prizeCount: 21 });
  const resOn = await runHalfFinalizedRaceWatch({ supabase: on, now: NOW, captureExceptionFn: () => {}, isAutoPrizeEnabled: async () => true, logger: { warn() {}, error() {} } });
  assert.equal(resOn.byType.completed_without_prize, 1);
});

test("runHalfFinalizedRaceWatch: vagten skriver ALDRIG til races (read-only)", async () => {
  const touched = [];
  const base = makeWatchSupabase({
    markerRaces: [{ id: "r1", name: "GP", finalize_state: { stage_index: 0, stage_number: 1, done: ["write"] }, finalize_updated_at: minutesAgo(30) }],
    seasonRaces: [{ id: "r2", name: "X", status: "scheduled", stages: 1, stages_completed: 1, prize_paid_at: null }],
  });
  const supabase = {
    from(table) {
      const b = base.from(table);
      b.update = () => { touched.push(table); return b; };
      b.insert = () => { touched.push(table); return b; };
      const origUpsert = b.upsert;
      b.upsert = (row) => { touched.push(`upsert:${table}`); return origUpsert(row); };
      return b;
    },
  };
  await runHalfFinalizedRaceWatch({ supabase, now: NOW, captureExceptionFn: () => {}, isAutoPrizeEnabled: async () => false, logger: { warn() {}, error() {} } });
  assert.deepEqual(touched, ["upsert:ops_alert_state"], "eneste skrivning må være dedupe-rækken");
});

// ── #9248 (ejer 6/12: "alarm + Claude frigiver"): holdte løb i ops-alarmen ──

const HELD_RACE = {
  id: "r9", name: "Junior Tour",
  finalize_state: { stage_index: 1, stage_number: 2, done: [], condition_recovery_hold: { reason: "stage_date_settled", stage_number: 2, tick_date: "2026-09-03", held_at: minutesAgo(90) } },
  finalize_updated_at: minutesAgo(90),
};

test("#9248 et holdt løb er et held_for_review-fund, ikke en fastlåst markering", () => {
  assert.deepEqual(selectStuckMarkers([HELD_RACE], [], { now: NOW }), [], "et hold står bevidst stille");
  const held = selectHeldRaces([HELD_RACE, { id: "r1", finalize_state: { stage_index: 0, stage_number: 1, done: [] } }], { now: NOW });
  assert.equal(held.length, 1);
  assert.deepEqual({ ...held[0] }, { type: "held_for_review", race_id: "r9", race_name: "Junior Tour", reason: "stage_date_settled", stage_number: 2, tick_date: "2026-09-03", held_at: HELD_RACE.finalize_state.condition_recovery_hold.held_at, held_minutes: 90 });
  assert.match(formatHeldRace(held[0]), /releaseSettledDateHold\.mjs --race=r9/);
});

test("#9248 vagten sender ét ops-alarm-payload, der pinger ejeren, og claimer først efter afsendelsen", async () => {
  const supabase = makeWatchSupabase({ markerRaces: [HELD_RACE] });
  const sent = [];
  const res = await runHalfFinalizedRaceWatch({
    supabase, now: NOW, captureExceptionFn: () => {}, isAutoPrizeEnabled: async () => false, logger: { warn() {}, error() {} },
    getOpsWebhookFn: async () => "https://ops.example/hook", sendWebhookFn: async (url, payload) => { sent.push({ url, payload }); },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload[Symbol.for("cz.ownerAlert")], true, "et holdt løb rammer spillerne og pinger ejeren");
  assert.match(sent[0].payload.embeds[0].fields[0].value, /r9/);
  assert.equal(res.byType.held_for_review, 1);
  assert.equal(res.alerted, true);
  const claimed = supabase.__upserts.find((u) => u.alert_key === RACE_HELD_ALERT_KEY);
  assert.equal(claimed?.signature, `r9:2:${HELD_RACE.finalize_state.condition_recovery_hold.held_at}`);
});

test("#9248 et fejlet send bruger ikke alarmen op; uden webhook går alarmen én gang til Sentry", async () => {
  const failing = makeWatchSupabase({ markerRaces: [HELD_RACE] });
  const captured = [];
  await runHalfFinalizedRaceWatch({
    supabase: failing, now: NOW, captureExceptionFn: (e) => captured.push(e), isAutoPrizeEnabled: async () => false, logger: { warn() {}, error() {} },
    getOpsWebhookFn: async () => "https://ops.example/hook", sendWebhookFn: async () => { throw new Error("discord down"); },
  });
  assert.equal(failing.__upserts.filter((u) => u.alert_key === RACE_HELD_ALERT_KEY).length, 0);
  assert.ok(captured.some((e) => /discord down/.test(e.message)));
  const quiet = makeWatchSupabase({ markerRaces: [HELD_RACE] });
  const lines = [];
  const sentry = [];
  await runHalfFinalizedRaceWatch({ supabase: quiet, now: NOW, captureExceptionFn: (e, ctx) => sentry.push(ctx), isAutoPrizeEnabled: async () => false, logger: { warn() {}, error: (l) => lines.push(l) } });
  assert.ok(lines.some((l) => /holdt \(stage_date_settled\)/.test(l)));
  assert.ok(sentry.some((ctx) => ctx?.fingerprint?.[0] === RACE_HELD_ALERT_KEY));
  assert.equal(quiet.__upserts.filter((u) => u.alert_key === RACE_HELD_ALERT_KEY).length, 1, "claimet, så den ikke gentages hvert kvarter");
});

test("#9248 samme holdte løb igen inden for døgnet alarmerer ikke", async () => {
  const supabase = makeWatchSupabase({ markerRaces: [HELD_RACE], stateRow: { signature: `r9:2:${HELD_RACE.finalize_state.condition_recovery_hold.held_at}`, last_alerted_at: minutesAgo(30) } });
  const sent = [];
  await runHalfFinalizedRaceWatch({
    supabase, now: NOW, captureExceptionFn: () => {}, isAutoPrizeEnabled: async () => false, logger: { warn() {}, error() {} },
    getOpsWebhookFn: async () => "https://ops.example/hook", sendWebhookFn: async (url, payload) => { sent.push(payload); },
  });
  assert.equal(sent.length, 0);
});

test("#9248 (dommer fund 6) holdte løb læses med eget opslag, uafhængigt af markerings-loftet", async () => {
  const filters = [];
  const base = makeWatchSupabase({ markerRaces: [HELD_RACE] });
  const supabase = { ...base, from(table) { const b = base.from(table); const not = b.not; b.not = (c, op, v) => { filters.push(c); return not.call(b, c, op, v); }; return b; } };
  await runHalfFinalizedRaceWatch({ supabase, now: NOW, captureExceptionFn: () => {}, isAutoPrizeEnabled: async () => false, logger: { warn() {}, error() {} } });
  assert.ok(filters.includes("finalize_state->condition_recovery_hold"));
});

// Krav e (dirigent 7/12): flere datoer. Vagten kører hvert kvarter; ops_alert_state bærer
// signaturen fra kørsel til kørsel. Ét hold giver én alarm, uanset hvor mange vagtløb der ser det.
test("#9248 krav e: holdet på 4/12 og senere på 5/12 giver hver én alarm, gentagne vagtløb ingen ekstra", async () => {
  const at = (iso) => new Date(iso);
  const heldOn = (stage, tickDate, heldAt) => ({
    id: "r9", name: "Junior Tour", finalize_updated_at: heldAt,
    finalize_state: { stage_index: stage - 1, stage_number: stage, done: [], condition_recovery_hold: { reason: "stage_date_settled", stage_number: stage, tick_date: tickDate, held_at: heldAt } },
  });
  let heldState = null;
  const sent = [];
  const watch = async (markerRaces, now) => {
    const supabase = makeWatchSupabase({ markerRaces, stateRow: heldState });
    await runHalfFinalizedRaceWatch({
      supabase, now, captureExceptionFn: () => {}, isAutoPrizeEnabled: async () => false, logger: { warn() {}, error() {} },
      getOpsWebhookFn: async () => "https://ops.example/hook", sendWebhookFn: async (_url, payload) => { sent.push(payload); },
    });
    const claimed = supabase.__upserts.filter((u) => u.alert_key === RACE_HELD_ALERT_KEY).at(-1);
    if (claimed) heldState = { ...(heldState ?? {}), ...claimed };
  };
  const day4 = heldOn(2, "2026-12-04", "2026-12-05T00:50:00Z");
  await watch([day4], at("2026-12-05T01:00:00Z"));
  await watch([day4], at("2026-12-05T01:15:00Z"));
  await watch([day4], at("2026-12-05T09:00:00Z"));
  assert.equal(sent.length, 1, "4/12-holdet alarmerer én gang");
  assert.match(sent[0].embeds[0].fields[0].value, /r9/);
  // Frigivet: intet hold. Signaturen ryddes, og intet sendes.
  await watch([], at("2026-12-06T10:15:00Z"));
  assert.equal(sent.length, 1);
  // Etape 3 holdes på sin egen dato (5/12): et nyt hold, én ny alarm, og så stille.
  const day5 = heldOn(3, "2026-12-05", "2026-12-06T10:30:00Z");
  await watch([day5], at("2026-12-06T10:45:00Z"));
  await watch([day5], at("2026-12-06T11:00:00Z"));
  await watch([day5], at("2026-12-06T20:00:00Z"));
  assert.equal(sent.length, 2, "5/12-holdet alarmerer én gang");
  assert.equal(heldState.signature, "r9:3:2026-12-06T10:30:00Z");
  // Frigivet og holdt igen på samme etape mellem to vagtløb: vagten ser aldrig frigivelsen,
  // men det nye hold har sit eget held_at og alarmerer straks (Codex 7/12).
  await watch([heldOn(3, "2026-12-05", "2026-12-06T20:10:00Z")], at("2026-12-06T20:15:00Z"));
  assert.equal(sent.length, 3, "et nyt hold af samme etape alarmerer igen");
});

test("#9248 et send, der svarer false (hverken leveret eller i outbox), bruger ikke alarmen op", async () => {
  const supabase = makeWatchSupabase({ markerRaces: [HELD_RACE] });
  const captured = [];
  const res = await runHalfFinalizedRaceWatch({
    supabase, now: NOW, captureExceptionFn: (e) => captured.push(e), isAutoPrizeEnabled: async () => false, logger: { warn() {}, error() {} },
    getOpsWebhookFn: async () => "https://ops.example/hook", sendWebhookFn: async () => false,
  });
  assert.equal(supabase.__upserts.filter((u) => u.alert_key === RACE_HELD_ALERT_KEY).length, 0, "ikke claimet: næste vagtløb prøver igen");
  assert.ok(captured.some((e) => /hverken leveret eller koeet/.test(e.message)));
  assert.equal(res.alerted, false);
});
