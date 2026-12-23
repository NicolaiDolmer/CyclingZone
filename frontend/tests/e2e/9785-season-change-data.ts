// #9785 · Opdigtede svar til siden "Sæsonskiftet" (prøver og billeder). Ingen rigtige hold.
import type { Page, Route } from "@playwright/test";
import { corsHeaders } from "./fixtures.js";

export const NOW = new Date("2026-12-23T12:00:00Z");
export const CHANGE_AT = "2026-12-26T16:00:00.000Z";
const STATUS = { visible: true, started: false, change_at: CHANGE_AT, from_season: 6, to_season: 7 };

/** Sådan er reglerne i dag, med sæson 7's kalender lagt ind. */
export const TIMELINE = {
  train_now: true, divisions: true, form_target: 50, fatigue_start: 20, injuries_cleared: true, wages_paid: true,
  auctions_continue: false, midnight_training: true, race_free_day: "2026-12-27", youth_groups_ready: true,
  first_race_at: "2026-12-28T10:00:00+00:00", first_junior_race_at: "2026-12-28T14:20:00+00:00",
};
export const TODO = [
  { key: "contracts", count: 4 },
  { key: "youth_riders", squad: "junior", riders: 3, needed: 6 },
  { key: "wages", missing: 293_411, emergency_loan: true },
];
/** Tegningens fulde udgave: auktionerne på tværs af sæsoner er slået til. */
export const PAGE_AUCTIONS_ON = {
  ...STATUS,
  todo: [TODO[0], TODO[1], { key: "wages", missing: 293_411, emergency_loan: false }],
  timeline: { ...TIMELINE, auctions_continue: true },
};
export const PAGE_TODAY = { ...STATUS, todo: TODO, timeline: TIMELINE };
export const PAGE_NOTHING_TO_DO = { ...PAGE_TODAY, todo: [] };
export const PAGE_TRAIN_ONLY = {
  ...PAGE_TODAY,
  todo: [{ key: "contracts", count: 1 }, { key: "youth_train_only", squad: "junior" }, { key: "youth_riders", squad: "u23", riders: 5, needed: 6 }],
};
export const PAGE_NO_CALENDAR = {
  ...PAGE_TODAY,
  timeline: { ...TIMELINE, race_free_day: null, youth_groups_ready: false, first_race_at: null, first_junior_race_at: null },
};

type Answer = Record<string, unknown> | { status: number } | (() => Promise<Record<string, unknown> | { status: number }>);

/** Svarer på kontakten, linjens opslag og siden. Alt andet er fællesmockens. Tæller opslagene.
 * `ticking` lader uret gå, så en prøve kan spole frem. */
export async function installSeasonChange(page: Page, { on = true, answer = PAGE_TODAY as Answer, now = NOW, ticking = false }: {
  on?: boolean; answer?: Answer; now?: Date; ticking?: boolean;
} = {}) {
  if (ticking) await page.clock.install({ time: now });
  else await page.clock.setFixedTime(now);
  const calls = { status: 0, page: 0 };
  let current = answer;
  const send = async (route: Route, pick: (value: Record<string, unknown>) => Record<string, unknown>) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const value = typeof current === "function" ? await current() : current;
    const failed = typeof value.status === "number";
    return route.fulfill({
      status: failed ? value.status as number : 200, contentType: "application/json", headers: corsHeaders(request),
      body: JSON.stringify(failed ? { error: "season_change_failed" } : pick(value as Record<string, unknown>)),
    });
  };
  await page.route("**/api/feature-flags**", (route) => (route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
    : route.fulfill({ status: 200, contentType: "application/json", headers: corsHeaders(route.request()), body: JSON.stringify({ flags: { season_change_page_9785: on } }) })));
  await page.route("**/api/season-change", (route) => { if (route.request().method() === "GET") calls.page += 1; return send(route, (value) => value); });
  await page.route("**/api/season-change/status", (route) => {
    if (route.request().method() === "GET") calls.status += 1;
    return send(route, ({ visible, started, change_at, from_season, to_season }) => (visible ? { visible, started, change_at, from_season, to_season } : { visible: false }));
  });
  return { calls, answerWith: (next: Answer) => { current = next; } };
}
