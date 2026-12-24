import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { SeasonChangePage, SeasonChangeTimeline } from "../data/seasonChange.ts";
import {
  changeHasStarted, changeLine, deadlineTitle, longDate, nextStatusCheck, timelineRows, todoRows, whenText,
} from "./seasonChangeView.ts";

const CHANGE = "2026-12-26T16:00:00.000Z"; // lørdag kl. 17 dansk tid
const FULL: SeasonChangeTimeline = {
  train_now: true, divisions: true, form_target: 50, fatigue_reset: true, injuries_cleared: true, wages_paid: true,
  auctions_continue: true, midnight_training: true, race_free_day: "2026-12-27", youth_groups_ready: true,
  first_race_at: "2026-12-28T10:00:00+00:00", first_junior_race_at: "2026-12-31T14:20:00+00:00",
};
const NOTHING: SeasonChangeTimeline = {
  train_now: false, divisions: false, form_target: null, fatigue_reset: false, injuries_cleared: false, wages_paid: false,
  auctions_continue: false, midnight_training: false, race_free_day: null, youth_groups_ready: false,
  first_race_at: null, first_junior_race_at: null,
};
const page = (timeline: Partial<SeasonChangeTimeline> = {}, base = FULL): SeasonChangePage => ({
  started: false, changeAt: CHANGE, fromSeason: 6, toSeason: 7, todo: [], todoComplete: true, timeline: { ...base, ...timeline },
});
const at = (iso: string) => Date.parse(iso);

test("#9785 rækkefølgen er tegningens syv trin, når alt er tændt og kalenderen findes", () => {
  const rows = timelineRows(page(), false);
  assert.deepEqual(rows.map((row) => row.id), ["train", "ends", "opens", "midnight", "raceFree", "firstRace", "firstJuniorRace"]);
  assert.deepEqual(rows.map((row) => row.when.kind), ["before", "clock", "after", "midnight", "day", "clock", "date"]);
  assert.deepEqual(rows[1].text, { key: "steps.ends", params: { season: "6" } });
  assert.deepEqual(rows[1].bullets, [
    { key: "steps.divisions" }, { key: "steps.contracts" }, { key: "steps.formAndFatigue", params: { form: "50" } },
    { key: "steps.injuries" }, { key: "steps.sponsorAndWages" },
  ]);
  assert.deepEqual(rows[2].text, { key: "steps.opensAuctionsContinue", params: { season: "7" } });
  assert.deepEqual(rows[4].text, { key: "steps.raceFreeYouthReady" });
  assert.deepEqual(rows[5].text, { key: "steps.firstRace", params: { season: "7" } });
});

test("#9785 det, der er slukket eller ukendt, loves ikke", () => {
  const rows = timelineRows(page({}, NOTHING), false);
  assert.deepEqual(rows.map((row) => row.id), ["ends", "opens"]);
  assert.deepEqual(rows[0].bullets, [{ key: "steps.contracts" }, { key: "steps.sponsor" }]);
  assert.deepEqual(rows[1].text, { key: "steps.opensAuctionsAgain", params: { season: "7" } });
});

test("#9785 form og træthed skrives hver for sig, når kun den ene ændres", () => {
  const bullets = (timeline: Partial<SeasonChangeTimeline>) => timelineRows(page(timeline, NOTHING), false)[0].bullets;
  assert.deepEqual(bullets({ form_target: 50 })[1], { key: "steps.form", params: { form: "50" } });
  assert.deepEqual(bullets({ fatigue_reset: true })[1], { key: "steps.fatigue" });
});

test("#9785 en løbsfri dag uden klare ungdomsgrupper siger kun, at der ingen løb er", () => {
  assert.deepEqual(timelineRows(page({ youth_groups_ready: false }), false).find((row) => row.id === "raceFree")?.text, { key: "steps.raceFree" });
});

test("#9785 de første løb står i den rækkefølge, de køres", () => {
  const rows = timelineRows(page({ first_race_at: "2026-12-29T10:00:00Z", first_junior_race_at: "2026-12-28T14:20:00Z" }), false);
  assert.deepEqual(rows.slice(-2).map((row) => row.id), ["firstJuniorRace", "firstRace"]);
});

test("#9785 når skiftet er i gang, er det for sent at træne på den gamle form", () => {
  assert.equal(timelineRows(page(), true).some((row) => row.id === "train"), false);
});

test("#9785 dagen står som i dansk tid på alle fem sprog", () => {
  const rows = timelineRows(page(), false);
  const labels = (language: string) => rows.map((row) => { const w = whenText(row.when, language); return w.key ? `${w.key}:${w.params?.day}|${w.params?.time ?? ""}` : w.text; });
  assert.deepEqual(labels("da"), ["when.before:Lør.|17:00", "Lør. 17:00", "when.after:undefined|", "Lør. 24:00", "Søndag", "Man. 11:00", "Tors. 31. dec."]);
  assert.deepEqual(labels("en").slice(1), ["Sat 17:00", "when.after:undefined|", "Sat 24:00", "Sunday", "Mon 11:00", "Thu 31 Dec"]);
  assert.deepEqual(labels("fr").slice(3, 6), ["Sam. 24:00", "Dimanche", "Lun. 11:00"]);
  assert.deepEqual(labels("es").slice(3, 6), ["Sáb 24:00", "Domingo", "Lun 11:00"]);
  assert.deepEqual(labels("nl").slice(3, 6), ["Za 24:00", "Zondag", "Ma 11:00"]);
  assert.equal(longDate(CHANGE, "da"), "Lørdag 26. december");
  assert.equal(longDate("2026-12-26T23:30:00Z", "en"), "Sunday 27 December", "midnat i København, ikke i UTC");
});

test("#9785 fristen nævner dagen, indtil det er i dag", () => {
  assert.deepEqual(deadlineTitle(CHANGE, at("2026-12-23T12:00:00Z"), "da"), { key: "todo.titleDay", params: { day: "lørdag", time: "17:00" } });
  assert.deepEqual(deadlineTitle(CHANGE, at("2026-12-25T23:30:00Z"), "da"), { key: "todo.titleToday", params: { time: "17:00" } });
});

test("#9785 linjen til siden: før, i dag og i gang", () => {
  const status = page();
  assert.deepEqual(changeLine(status, at("2026-12-23T12:00:00Z"), "en"), { key: "seasonChangeLine.day", params: { day: "Saturday", time: "17:00" } });
  assert.deepEqual(changeLine(status, at("2026-12-26T08:00:00Z"), "en"), { key: "seasonChangeLine.today", params: { time: "17:00" } });
  assert.deepEqual(changeLine(status, at(CHANGE), "en"), { key: "seasonChangeLine.started" });
  assert.equal(changeHasStarted({ ...status, started: true }, at("2026-12-26T15:59:00Z")), true, "serverens svar gælder også, hvis skiftet kører tidligt");
  assert.equal(changeHasStarted(status, at("2026-12-26T15:59:59Z")), false);
});

test("#9785 holdets linjer fører til siden, hvor det kan ordnes", () => {
  const rows = todoRows([
    { key: "contracts", count: 4 }, { key: "youth_riders", squad: "junior", riders: 3, needed: 6 },
    { key: "youth_riders", squad: "u23", riders: 5, needed: 6 }, { key: "youth_train_only", squad: "junior" },
    { key: "youth_train_only", squad: "u23" }, { key: "wages", missing: 291_000, emergency_loan: false, with_bids: false },
  ]);
  assert.deepEqual(rows.map((row) => [row.text.key, row.to, row.link, row.danger]), [
    ["todo.contracts", "/team?tab=contracts", "team:tabs.contracts", false],
    ["todo.juniorRiders", "/squads/junior", "common:nav.item.juniorTeam", false],
    ["todo.u23Riders", "/squads/u23", "common:nav.item.u23Team", false],
    ["todo.juniorTrainOnly", "/squads/junior", "common:nav.item.juniorTeam", false],
    ["todo.u23TrainOnly", "/squads/u23", "common:nav.item.u23Team", false],
    ["todo.wages", "/finance", "common:nav.item.finance", true],
  ]);
  assert.deepEqual(rows[1].text.params, { riders: "3", needed: "6" });
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length);
});

test("#9785 manglende løn rundes op, så ingen tror, at mindre er nok", () => {
  const amount = (missing: number) => todoRows([{ key: "wages", missing, emergency_loan: true, with_bids: false }])[0].amount;
  assert.equal(amount(291_000), 300_000);
  assert.equal(amount(300_000), 300_000);
  assert.equal(amount(100_001), 110_000);
  assert.equal(amount(42_300), 43_000);
  assert.equal(amount(12), 1_000);
});

test("#9785 lønlinjen siger, når buddene er regnet med, og når holdet får et nødlån", () => {
  const key = (emergency_loan: boolean, with_bids: boolean) => todoRows([{ key: "wages", missing: 12, emergency_loan, with_bids }])[0].text.key;
  assert.deepEqual([key(false, false), key(true, false), key(false, true), key(true, true)],
    ["todo.wages", "todo.wagesLoan", "todo.wagesBids", "todo.wagesBidsLoan"]);
});

test("#9785 hver tekst findes på alle fem sprog med de samme værdier", () => {
  const rows = [...timelineRows(page(), false), ...timelineRows(page({ form_target: null }, NOTHING), false),
    ...timelineRows(page({ form_target: 50 }, NOTHING), false), ...timelineRows(page({ fatigue_reset: true, youth_groups_ready: false, race_free_day: "2026-12-27" }, NOTHING), false)];
  const todos = todoRows([{ key: "contracts", count: 2 }, ...(["junior", "u23"] as const).flatMap((squad) => [
    { key: "youth_riders" as const, squad, riders: 3, needed: 6 }, { key: "youth_train_only" as const, squad }]),
    ...[true, false].flatMap((emergency_loan) => [true, false].map((with_bids) => ({ key: "wages" as const, missing: 1, emergency_loan, with_bids })))]);
  const own = [...rows.flatMap((row) => [row.text, ...row.bullets]), ...rows.map((row) => whenText(row.when, "en")).filter((w) => w.key),
    ...todos.map((row) => row.text), deadlineTitle(CHANGE, 0, "en"), deadlineTitle(CHANGE, at(CHANGE), "en")] as { key: string; params?: Record<string, string> }[];
  const lines = [changeLine(page(), 0, "en"), changeLine(page(), at("2026-12-26T08:00:00Z"), "en"), changeLine(page(), at(CHANGE), "en")];
  const lookup = (file: string, key: string) => key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], JSON.parse(readFileSync(file, "utf8")));
  for (const language of ["en", "da", "fr", "es", "nl"]) {
    const file = (ns: string) => new URL(`../../public/locales/${language}/${ns}.json`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
    for (const [ns, parts] of [["seasonChange", own], ["banners", lines]] as const) {
      for (const { key, params } of parts) {
        const text = lookup(decodeURI(file(ns)), key);
        assert.equal(typeof text, "string", `${language}/${ns}: ${key}`);
        for (const name of Object.keys(params ?? {})) assert.match(String(text), new RegExp(`\\{${name}[},]`), `${language}/${ns}: ${key} viser {${name}}`);
      }
    }
    for (const row of todos) {
      const [ns, key] = row.link.split(":");
      assert.equal(typeof lookup(decodeURI(file(ns)), key), "string", `${language}: ${row.link}`);
    }
  }
});

test("#9785 en åben side spørger igen: hvert tiende minut før skiftet, når det begynder, og så hvert andet, til det er færdigt", () => {
  const status = { started: false, changeAt: CHANGE, fromSeason: 6, toSeason: 7 };
  assert.equal(nextStatusCheck(status, at("2026-12-23T12:00:00Z")), 600_000, "flyttes skiftet, må en åben side ikke blive ved med at vise det gamle tidspunkt");
  assert.equal(nextStatusCheck(status, at("2026-12-26T15:55:00Z")), 300_000, "fem minutter før: når skiftet begynder");
  assert.equal(nextStatusCheck(status, at("2026-12-26T15:59:59Z")), 120_000);
  assert.equal(nextStatusCheck(status, at("2026-12-26T16:20:00Z")), 120_000);
  assert.equal(nextStatusCheck(null, at("2026-12-26T16:20:00Z")), false, "er der intet skifte, spørges der ikke");
  assert.equal(nextStatusCheck(status, at("2025-12-26T16:00:00Z")), 600_000, "et ur, der går et år bagud, må ikke løbe over browserens grænse og spørge hele tiden");
});
