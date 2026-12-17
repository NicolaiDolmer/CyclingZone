import test from "node:test";
import assert from "node:assert/strict";
import {
  assessPlannedTransition,
  buildSeasonTransitionReminder,
  copenhagenDaysUntil,
  reminderStepAt,
  splitAffectedRiders,
  REMINDER_FROM_HOUR,
} from "./seasonTransitionReminder7250.js";
import { SEASON_TRANSITION_REMINDER_WALL_CLOCK } from "./cronMonitorRegistry.js";
import { bundledLanguages, translate } from "./i18nServer.js";
import { buildDeadlinePayload } from "./pushService.js";

const CHANGE = new Date("2026-12-26T14:30:00Z"); // 15:30 dansk tid
const LAST_STAGE = new Date("2026-12-26T14:00:00Z");
const step = (iso, plannedAt = CHANGE) => reminderStepAt({ plannedAt, now: new Date(iso) });

test("trinnene åbner 19/12 og 24/12 kl. 10 dansk tid og sender aldrig om natten", () => {
  assert.equal(step("2026-12-18T12:00:00Z"), null, "8 dage før");
  assert.equal(step("2026-12-19T08:59:59Z"), null, "09:59 dansk tid");
  assert.equal(step("2026-12-19T09:00:00Z"), "7d", "10:00 dansk tid");
  assert.equal(step("2026-12-19T18:59:59Z"), "7d", "19:59 dansk tid");
  assert.equal(step("2026-12-19T19:00:00Z"), null, "20:00 dansk tid");
  assert.equal(step("2026-12-22T12:00:00Z"), "7d", "4 dage før: sidste indhentning");
  assert.equal(step("2026-12-23T12:00:00Z"), null, "3 dage før: aldrig 7d lige oven i 48h");
  assert.equal(step("2026-12-24T08:59:59Z"), null);
  assert.equal(step("2026-12-24T09:00:00Z"), "48h");
  assert.equal(step("2026-12-25T12:00:00Z"), "48h", "dagen før: sidste indhentning");
  assert.equal(step("2026-12-26T09:00:00Z"), null, "selve dagen");
  assert.equal(step("2026-12-27T12:00:00Z"), null, "efter skiftet");
  assert.equal(SEASON_TRANSITION_REMINDER_WALL_CLOCK.hour, REMINDER_FROM_HOUR);
});

test("dagene tælles i danske kalenderdage hen over sommer- og vintertid", () => {
  // Vintertid begynder 25/10-2026, sommertid 28/3-2027.
  const autumn = new Date("2026-10-28T23:30:00Z"); // 29/10 kl. 00:30 dansk tid
  assert.equal(copenhagenDaysUntil(autumn, new Date("2026-10-22T08:00:00Z")), 7);
  assert.equal(step("2026-10-22T07:59:00Z", autumn), null, "09:59 sommertid");
  assert.equal(step("2026-10-22T08:00:00Z", autumn), "7d", "10:00 sommertid");
  assert.equal(step("2026-10-27T08:30:00Z", autumn), null, "09:30 vintertid");
  assert.equal(step("2026-10-27T09:00:00Z", autumn), "48h", "10:00 vintertid");
  // Et skifte lige efter midnat ligger under 3,5 døgn væk om aftenen 4 kalenderdage før.
  assert.equal(step("2026-10-25T18:30:00Z", autumn), "7d", "19:30 fire dage før");
  const spring = new Date("2027-03-30T22:30:00Z"); // 31/3 kl. 00:30 sommertid
  assert.equal(step("2027-03-24T09:00:00Z", spring), "7d", "10:00 vintertid");
  assert.equal(step("2027-03-29T08:00:00Z", spring), "48h", "10:00 sommertid");
});

test("en manglende, forkert eller passeret dato afvises", () => {
  const now = new Date("2026-12-19T09:00:00Z");
  const reason = (raw, lastStageAt = LAST_STAGE) => assessPlannedTransition({ raw, lastStageAt, now }).reason;
  assert.equal(reason(null), "date_missing");
  assert.equal(reason(""), "date_missing");
  for (const raw of ["snart", "2026-12-26", "2026-12-26T15:30:00", "2026-13-40T15:30:00Z", 1798295400000, { at: "x" }]) {
    assert.equal(reason(raw), "date_invalid", String(raw));
  }
  assert.equal(reason("2026-11-28T14:30:00.000Z"), "date_passed", "datoen fra forrige skifte");
  assert.equal(reason("2026-12-24T14:30:00Z"), "date_before_last_stage");
  assert.equal(reason("2027-01-20T14:30:00Z"), "date_too_long_after_last_stage");
  assert.equal(reason(CHANGE.toISOString(), null), "no_stage_schedule");
  const ok = assessPlannedTransition({ raw: "2026-12-26T14:30:00.000Z", lastStageAt: LAST_STAGE, now });
  assert.equal(ok.ok, true);
  assert.equal(ok.plannedAt.getTime(), CHANGE.getTime());
});

test("en gammel dato larmer først, når sæsonens slutning nærmer sig", () => {
  const raw = "2026-11-28T14:30:00.000Z";
  const at = (iso) => assessPlannedTransition({ raw, lastStageAt: LAST_STAGE, now: new Date(iso) }).quiet;
  assert.equal(at("2026-12-01T12:00:00Z"), true);
  assert.equal(at("2026-12-19T09:00:00Z"), false);
  // En fremtidig dato før sidste etape er forkert, uanset hvor langt der er igen.
  assert.equal(assessPlannedTransition({ raw: "2026-12-10T12:00:00Z", lastStageAt: LAST_STAGE, now: new Date("2026-12-01T12:00:00Z") }).quiet, false);
});

const rider = (id, extra = {}) => ({
  id, firstname: "Rider", lastname: id, squad: "senior", is_academy: false, market_value: 1000,
  birthdate: "2000-01-01", contract_end_season: 6, pending_team_id: null, ...extra,
});

test("alle trupper tæller; solgte, forlængede og pensionerede blandes aldrig ind som kontrakter", () => {
  const { expiring, retiring } = splitAffectedRiders([
    rider("senior", { market_value: 10 }), rider("u23", { squad: "u23", market_value: 30 }),
    rider("junior", { squad: "junior", market_value: 20 }), rider("academy", { squad: "junior", is_academy: true, market_value: 5 }),
    rider("overdue", { contract_end_season: 5, market_value: 1 }),
    rider("extended", { contract_end_season: 7 }), rider("none", { contract_end_season: null }),
    rider("sold", { pending_team_id: "buyer" }),
    rider("retires", { birthdate: "1988-01-01", retirement_notice_season: 6, retirement_notice_after_season: 6 }),
    rider("stays", { birthdate: "1988-01-01", retirement_notice_season: 6, retirement_notice_after_season: null, market_value: 0 }),
  ], 6);
  assert.deepEqual(expiring.map((r) => r.id), ["u23", "junior", "senior", "academy", "overdue", "stays"]);
  assert.deepEqual(retiring.map((r) => r.id), ["retires"]);
});

test("teksten passer til antal, navne og dato på alle sprog", () => {
  const many = Array.from({ length: 12 }, (_, i) => rider(`N${i + 1}`));
  const en = (args) => buildSeasonTransitionReminder({ step: "7d", plannedAt: CHANGE, retiring: [], ...args });
  assert.equal(en({ expiring: [rider("A")] }).message,
    "1 contract expires at the season change on Saturday, December 26: Rider A. If you do nothing, the rider leaves your team. Before then, you can extend on the Contracts tab on My Team.");
  assert.match(en({ expiring: many }).message, /^12 contracts expire .*Rider N5 and 7 more\. If you do nothing, the riders leave/);
  assert.equal(en({ expiring: [], retiring: [rider("B")] }).message,
    "1 rider retires at the season change on Saturday, December 26: Rider B. This cannot be prevented.");
  assert.notEqual(en({ expiring: many }).title, buildSeasonTransitionReminder({ step: "48h", plannedAt: CHANGE, expiring: many, retiring: [] }).title);

  assert.equal(bundledLanguages().length, 5);
  for (const language of bundledLanguages()) {
    for (const [expiring, retiring] of [[many, []], [[rider("A")], []], [[], [rider("B")]], [many, [rider("B"), rider("C")]]]) {
      for (const s of ["7d", "48h"]) {
        const { metadata } = buildSeasonTransitionReminder({ step: s, plannedAt: CHANGE, expiring, retiring });
        const title = translate(metadata.titleCode, {}, { language });
        const text = translate(metadata.messageCode, metadata.messageParams, { language });
        assert.match(text, /26/, language);
        assert.doesNotMatch(`${title}${text}`, /[{}]|notif\.|undefined|2026-12-26|—/, language);
        if (retiring.length) assert.ok(text.includes("Rider B"), language);
      }
    }
  }
});

test("datoen i teksten er den danske kalenderdag", () => {
  const justAfterMidnight = new Date("2026-12-26T23:30:00Z"); // 27/12 kl. 00:30 dansk tid
  const { metadata } = buildSeasonTransitionReminder({ step: "48h", plannedAt: justAfterMidnight, expiring: [rider("A")], retiring: [] });
  assert.equal(metadata.messageParams.changeDate, "2026-12-27");
});

test("push tæller alle berørte kontrakter, ikke kun dem der er nævnt i beskeden", () => {
  const payload = buildSeasonTransitionReminder({
    step: "7d", plannedAt: CHANGE, retiring: [], expiring: Array.from({ length: 12 }, (_, i) => rider(`N${i}`)),
  });
  const push = buildDeadlinePayload({ type: payload.type, notifications: [payload], language: "en" });
  assert.match(push.title, /12/);
});
