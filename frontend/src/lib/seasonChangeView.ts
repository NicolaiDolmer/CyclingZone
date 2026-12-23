// #9785: fra serverens svar til linjerne på siden "Sæsonskiftet". Ren model uden React og i18next; tekster er nøgler
// i seasonChange.json (linjen til siden i banners.json), og hver tid vises i dansk tid som i kalenderen.
import type { SeasonChangePage, SeasonChangeStatus, SeasonChangeTodo } from "../data/seasonChange.ts";
import { formatClock24, intlLocale } from "./intlLocale.ts";
import { copenhagenDayKey } from "./raceCentre.js";
import { RACE_TIMEZONE } from "./stageScheduleConfig.js";

export interface TextPart { key: string; params?: Record<string, string | number> }
export type When =
  | { kind: "before" | "clock" | "midnight" | "day" | "date"; at: string }
  | { kind: "after" };
export type WhenText = (TextPart & { text?: undefined }) | { text: string; key?: undefined; params?: undefined };
export interface TimelineRow { id: string; when: When; text: TextPart; bullets: TextPart[] }
export interface TodoRow {
  id: string;
  text: TextPart;
  /** Beløb i CZ$, som siden formaterer og sætter ind som {amount}. */
  amount?: number;
  to: string;
  /** Sidens eget navn i menuen, så link og side altid hedder det samme. */
  link: string;
  danger: boolean;
}

const DAY_MS = 86_400_000;
const CLOCK_DAYS_AFTER = 2;
const RUNNING_CHECK_MS = 2 * 60_000;

function inDanishTime(at: string, language: string, options: Intl.DateTimeFormatOptions): string {
  const date = new Date(at.length === 10 ? `${at}T12:00:00Z` : at);
  return new Intl.DateTimeFormat(intlLocale(language), { timeZone: RACE_TIMEZONE, ...options }).format(date);
}
const capital = (text: string, language: string) => text.charAt(0).toLocaleUpperCase(intlLocale(language)) + text.slice(1);
const shortDay = (at: string, language: string) => capital(inDanishTime(at, language, { weekday: "short" }), language);
const clock = (at: string) => formatClock24(at, RACE_TIMEZONE);
const dayNumber = (at: string | number) => Date.parse(copenhagenDayKey(typeof at === "number" ? at : Date.parse(at)) ?? "") / DAY_MS;

/** "Lørdag 26. december" */
export function longDate(at: string, language: string): string {
  return capital(inDanishTime(at, language, { weekday: "long", day: "numeric", month: "long" }), language);
}
export const changeClock = (status: SeasonChangeStatus) => clock(status.changeAt);

/** Serverens svar kan være nogle minutter gammelt, så uret på enheden tæller også. */
export function changeHasStarted(status: SeasonChangeStatus, nowMs: number): boolean {
  return status.started || nowMs >= Date.parse(status.changeAt);
}

/** Hvornår en side, der står åben, skal spørge igen: når skiftet begynder, og så hvert andet minut, til serveren
 * melder det færdigt. Ellers ville "i gang" blive stående. Højst et døgn: går uret forkert, må tallet ikke løbe over
 * browserens grænse for en timer, for så spørger den uafbrudt. */
export function nextStatusCheck(status: SeasonChangeStatus | null | undefined, nowMs: number): number | false {
  return status ? Math.min(Math.max(Date.parse(status.changeAt) - nowMs, RUNNING_CHECK_MS), DAY_MS) : false;
}

/** Fristen nævner dagen, indtil den er i dag; ellers læses "kl. 17:00" som i dag. */
export function deadlineTitle(changeAt: string, nowMs: number, language: string): TextPart {
  const time = clock(changeAt);
  return dayNumber(nowMs) === dayNumber(changeAt)
    ? { key: "todo.titleToday", params: { time } }
    : { key: "todo.titleDay", params: { day: inDanishTime(changeAt, language, { weekday: "long" }), time } };
}

/** Den ene linje på forsiden og i Kalender (nøglerne ligger i banners.json). */
export function changeLine(status: SeasonChangeStatus, nowMs: number, language: string): TextPart {
  if (changeHasStarted(status, nowMs)) return { key: "seasonChangeLine.started" };
  const time = clock(status.changeAt);
  return dayNumber(nowMs) === dayNumber(status.changeAt)
    ? { key: "seasonChangeLine.today", params: { time } }
    : { key: "seasonChangeLine.day", params: { day: inDanishTime(status.changeAt, language, { weekday: "long" }), time } };
}

export function whenText(when: When, language: string): WhenText {
  switch (when.kind) {
    case "after": return { key: "when.after" };
    case "before": return { key: "when.before", params: { day: shortDay(when.at, language), time: clock(when.at) } };
    case "clock": return { text: `${shortDay(when.at, language)} ${clock(when.at)}` };
    case "midnight": return { text: `${shortDay(when.at, language)} 24:00` };
    case "day": return { text: capital(inDanishTime(when.at, language, { weekday: "long" }), language) };
    case "date": return { text: capital(inDanishTime(when.at, language, { weekday: "short", day: "numeric", month: "short" }), language) };
  }
}

function formAndFatigue(form: number | null, fatigue: number | null): TextPart[] {
  if (form !== null && fatigue !== null) return [{ key: "steps.formAndFatigue", params: { form: String(form), fatigue: String(fatigue) } }];
  if (form !== null) return [{ key: "steps.form", params: { form: String(form) } }];
  if (fatigue !== null) return [{ key: "steps.fatigue", params: { fatigue: String(fatigue) } }];
  return [];
}

/** Kun trin, serveren siger god for: er en regel slukket eller kalenderen ikke lagt, er trinnet der ikke. */
export function timelineRows({ changeAt, fromSeason, toSeason, timeline }: SeasonChangePage, started: boolean): TimelineRow[] {
  const season = String(toSeason);
  const row = (id: string, when: When, text: TextPart, bullets: TextPart[] = []): TimelineRow => ({ id, when, text, bullets });
  const upcoming = (at: string): When => ({ kind: dayNumber(at) - dayNumber(changeAt) <= CLOCK_DAYS_AFTER ? "clock" : "date", at });
  const races = [
    { at: timeline.first_race_at, id: "firstRace", text: { key: "steps.firstRace", params: { season } } },
    { at: timeline.first_junior_race_at, id: "firstJuniorRace", text: { key: "steps.firstJuniorRace" } },
  ].flatMap(({ at, id, text }) => (at === null ? [] : [{ at, id, text }]))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return [
    ...(timeline.train_now && !started ? [row("train", { kind: "before", at: changeAt }, { key: "steps.train" })] : []),
    row("ends", { kind: "clock", at: changeAt }, { key: "steps.ends", params: { season: String(fromSeason) } }, [
      ...(timeline.divisions ? [{ key: "steps.divisions" }] : []),
      { key: "steps.contracts" },
      ...formAndFatigue(timeline.form_target, timeline.fatigue_start),
      ...(timeline.injuries_cleared ? [{ key: "steps.injuries" }] : []),
      { key: timeline.wages_paid ? "steps.sponsorAndWages" : "steps.sponsor" },
    ]),
    row("opens", { kind: "after" }, { key: timeline.auctions_continue ? "steps.opensAuctionsContinue" : "steps.opensAuctionsAgain", params: { season } }),
    ...(timeline.midnight_training ? [row("midnight", { kind: "midnight", at: changeAt }, { key: "steps.midnight" })] : []),
    ...(timeline.race_free_day !== null
      ? [row("raceFree", { kind: "day", at: timeline.race_free_day }, { key: timeline.youth_groups_ready ? "steps.raceFreeYouthReady" : "steps.raceFree" })] : []),
    ...races.map(({ at, id, text }) => row(id, upcoming(at), text)),
  ];
}

/** Rundes op, så ingen tror, at et mindre beløb er nok. Det præcise tal står under Økonomi. */
function roundUp(missing: number): number {
  const step = missing >= 100_000 ? 10_000 : 1_000;
  return Math.ceil(missing / step) * step;
}

const SQUAD_PAGE = {
  junior: { to: "/squads/junior", link: "common:nav.item.juniorTeam" },
  u23: { to: "/squads/u23", link: "common:nav.item.u23Team" },
} as const;

export function todoRows(todo: SeasonChangeTodo[]): TodoRow[] {
  return todo.map((item): TodoRow => {
    switch (item.key) {
      case "contracts":
        return { id: item.key, text: { key: "todo.contracts", params: { count: item.count } }, to: "/team?tab=contracts", link: "team:tabs.contracts", danger: false };
      case "youth_riders":
        return { id: `${item.key}-${item.squad}`, text: { key: `todo.${item.squad}Riders`, params: { riders: String(item.riders), needed: String(item.needed) } }, ...SQUAD_PAGE[item.squad], danger: false };
      case "youth_train_only":
        return { id: `${item.key}-${item.squad}`, text: { key: `todo.${item.squad}TrainOnly` }, ...SQUAD_PAGE[item.squad], danger: false };
      case "wages":
        return { id: item.key, text: { key: item.emergency_loan ? "todo.wagesLoan" : "todo.wages" }, amount: roundUp(item.missing), to: "/finance", link: "common:nav.item.finance", danger: true };
    }
  });
}
