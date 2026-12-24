// #9785 · Svar til siden "Sæsonskiftet" (prøver og billeder), afledt af preview-mockens opdigtede hold.
import type { Page, Route } from "@playwright/test";
import { seasonChangeSample, seasonChangeSampleStatus, type SeasonChangeSample } from "../../src/preview/seasonChange9785PreviewMock.ts";
import { corsHeaders } from "./fixtures.js";

export const NOW = new Date("2026-12-23T12:00:00Z");
/** Reglerne, som de er i dag, med sæson 7's kalender lagt ind. */
export const PAGE_TODAY: SeasonChangeSample = seasonChangeSample(NOW);
/** Auktionerne på tværs af sæsoner er slået til. */
export const PAGE_AUCTIONS_ON: SeasonChangeSample = {
  ...PAGE_TODAY,
  todo: PAGE_TODAY.todo!.map((item) => (item.key === "wages" ? { ...item, emergency_loan: false } : item)),
  timeline: { ...PAGE_TODAY.timeline, auctions_continue: true },
};
/** Holdet fører auktioner, og buddene er regnet med. */
export const PAGE_WITH_BIDS: SeasonChangeSample = {
  ...PAGE_TODAY,
  todo: PAGE_TODAY.todo!.map((item) => (item.key === "wages" ? { ...item, with_bids: true } : item)),
};
/** Lønnen kunne ikke regnes, men resten er der. */
export const PAGE_PARTIAL: SeasonChangeSample = { ...PAGE_TODAY, todo: PAGE_TODAY.todo!.filter((item) => item.key !== "wages"), todo_complete: false };
/** Holdets tal kunne slet ikke hentes. */
export const PAGE_NO_TODO: SeasonChangeSample = { ...PAGE_TODAY, todo: null, todo_complete: false };
export const PAGE_NOTHING_TO_DO: SeasonChangeSample = { ...PAGE_TODAY, todo: [] };
export const PAGE_TRAIN_ONLY: SeasonChangeSample = {
  ...PAGE_TODAY,
  todo: [{ key: "contracts", count: 1 }, { key: "youth_train_only", squad: "junior" }, { key: "youth_riders", squad: "u23", riders: 5, needed: 6 }],
};
export const PAGE_NO_CALENDAR: SeasonChangeSample = {
  ...PAGE_TODAY,
  timeline: { ...PAGE_TODAY.timeline, race_free_day: null, youth_groups_ready: false, first_race_at: null, first_junior_race_at: null },
};

/** null = intet skifte at vise; et tal = serveren svarer med den fejlkode. */
type Answer = SeasonChangeSample | null | number;

/** Svarer på kontakten, linjens opslag og siden. Alt andet er fællesmockens. Tæller opslagene.
 * `ticking` lader uret gå, så en prøve kan spole frem. */
export async function installSeasonChange(page: Page, { on = true, answer = PAGE_TODAY, now = NOW, ticking = false, flags = {} }: {
  on?: boolean; answer?: Answer; now?: Date; ticking?: boolean; flags?: Record<string, boolean>;
} = {}) {
  if (ticking) await page.clock.install({ time: now });
  else await page.clock.setFixedTime(now);
  const calls = { status: 0, page: 0 };
  let current: Answer = answer;
  let flagsFail = false;
  const reply = (route: Route, body: unknown, status = 200) => {
    const headers = corsHeaders(route.request());
    return route.request().method() === "OPTIONS" ? route.fulfill({ status: 204, headers })
      : route.fulfill({ status, contentType: "application/json", headers, body: JSON.stringify(body) });
  };
  const send = (route: Route, kind: keyof typeof calls, pick: (sample: SeasonChangeSample) => unknown) => {
    if (route.request().method() === "GET") calls[kind] += 1;
    if (typeof current === "number") return reply(route, { error: "season_change_failed" }, current);
    return reply(route, current ? pick(current) : { visible: false });
  };
  await page.route("**/api/feature-flags**", (route) => (flagsFail ? reply(route, {}, 503) : reply(route, { flags: { season_change_page_9785: on, ...flags } })));
  await page.route("**/api/season-change", (route) => send(route, "page", (sample) => sample));
  await page.route("**/api/season-change/status", (route) => send(route, "status", seasonChangeSampleStatus));
  return { calls, answerWith: (next: Answer) => { current = next; }, failFlags: () => { flagsFail = true; } };
}
