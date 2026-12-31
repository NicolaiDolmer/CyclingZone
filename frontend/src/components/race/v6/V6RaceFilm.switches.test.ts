// Løbsfilmens to kontakter, attack_story_8045 (#8045) og film_own_time_6350 (#6350), og hele filmen tegnet
// uden browser. Slukket er filmen den, spillerne har i dag. Etapen er fiktiv og valgt, så hver port i filmen
// ville kunne ses, hvis den faldt væk.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { transformSync } from "rolldown/utils";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { I18nextProvider } from "react-i18next";
import { frozenField, frozenStageOutput, frozenStages } from "../../../../../backend/lib/engine/v4/testUtils/oldRevisionDigests6199.ts";
import { buildRaceStory } from "../../../../../backend/lib/raceStory.js";
import { INACTIVE_SPOILER_STORY, SpoilerStoryContext } from "../../spoiler/spoilerStoryContext.ts";

type Film = { h: typeof createElement; log: unknown; km: number; attack: boolean; ownTime: boolean };
const film = ((globalThis as Record<string, unknown>).__czFilm = { h: createElement, log: null, km: 0, attack: false, ownTime: false } as Film);

// Netværk, kit og links er stubbet. Filmens start og kontaktens svar sættes af prøven; resten er spillets egen kode.
const STUB_PREFIX = "cz-stub:";
const own = (file: string) => new URL(file, import.meta.url).href;
const box = (...names: string[]) => `const { h } = globalThis.__czFilm; const b = (p) => h("div", null, p.title, p.meta, p.action, p.children); ${names.map((n) => `export const ${n} = b;`).join(" ")}`;
const STUBS: Array<{ name: string; match: RegExp; source: string }> = [
  { name: "timeline", match: /\/useStageTimeline(\.[jt]s)?$/, source: "export const useStageTimeline = () => ({ timeline: globalThis.__czFilm.log, loading: false, error: false });" },
  { name: "orders", match: /\/tacticsOrdersAdapter(\.[jt]s)?$/, source: "export const fetchTeamOrders = () => new Promise(() => {});" },
  { name: "flags", match: /\/playerFeatureFlags(\.[jt]s)?$/, source: "export const fetchPlayerFeatureFlags = () => new Promise(() => {});" },
  { name: "gate", match: /\/I18nReadyGate(\.jsx)?$/, source: "export default (p) => p.children;" },
  { name: "supabase", match: /\/supabase(\.[jt]s)?$/, source: "export const supabase = {};" },
  { name: "links", match: /\/(RiderLink|Flag|TerrainTypeGlyph)\.jsx$/, source: `${box("Flag")} export default b;` },
  { name: "kit", match: /\/ui(\/index(\.js)?)?$/, source: `${box("Section", "SectionHeader", "SectionStack", "Button", "Segmented", "SkeletonLines", "Skeleton", "Tabs", "TabList", "Tab", "Toggle", "EmptyState", "PageLoader", "Modal", "HeroStats", "Tooltip", "Card")} const i = () => null; ${["Check", "Info", "Minus", "X", "ChevronDown", "ChevronUp", "ChevronLeft", "ChevronRight", "Flag", "ArrowRight", "Plus", "Lock", "Star", "Play", "Pause"].map((n) => `export const ${n}Icon = i;`).join(" ")}` },
  { name: "model", match: /\/v6StoryExtrasModel\.ts$/, source: `export * from "${own("./v6StoryExtrasModel.ts")}?film"; export const v6FilmStartKm = () => globalThis.__czFilm.km;` },
  { name: "attack", match: /\/AttackStory8045\.tsx$/, source: `export * from "${own("../AttackStory8045.tsx")}?film"; export { default } from "${own("../AttackStory8045.tsx")}?film"; export const useAttackStory8045Enabled = () => globalThis.__czFilm.attack;` },
  { name: "ownTime", match: /\/V6OwnTimeDetails\.tsx$/, source: `export * from "${own("./V6OwnTimeDetails.tsx")}?film"; export { default } from "${own("./V6OwnTimeDetails.tsx")}?film"; export const useFilmOwnTime6350Enabled = () => globalThis.__czFilm.ownTime;` },
];
const loader = registerHooks({
  resolve(specifier, context, nextResolve) {
    const stub = STUBS.find((s) => s.match.test(specifier));
    if (stub) return { url: `${STUB_PREFIX}${stub.name}`, shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith(STUB_PREFIX)) return { format: "module", shortCircuit: true, source: STUBS.find((s) => s.name === url.slice(STUB_PREFIX.length))!.source };
    const file = url.replace(/\?film$/, "");
    if (file.startsWith("file:") && /\.(tsx|jsx)$/.test(file)) return {
      format: "module", shortCircuit: true,
      source: transformSync(new URL(file).pathname, readFileSync(new URL(file), "utf8"), {
        lang: file.endsWith(".tsx") ? "tsx" : "jsx", jsx: { runtime: "automatic" }, define: { "import.meta.env.DEV": "false", "import.meta.env": "({})" },
      }).code,
    };
    return nextLoad(url, context);
  },
});
const { default: V6RaceFilm } = await import("./V6RaceFilm.tsx");
const { FilmStamp } = await import("./V6FilmStamp.tsx");
loader.deregister();

const riders = Array.from({ length: 12 }, (_, i) => `r${i}`);
const at = (km: number, exact_time: number, type: string, params: Record<string, unknown> = {}) => ({ km, type, params: { exact_km: km, exact_time, ...params } });
const events = [
  at(0, 0, "stage_start", { field_count: 12, distance_km: 100, profile_type: "hilly" }),
  at(40, 3600, "breakaway_formed", { group_id: "breakaway-0", rider_ids: ["r0", "r1"] }),
  at(50, 4500, "gc_reaction", { team_id: "t-2", protected_rider_id: "r2", rider_ids: ["r0", "r1"], status: "started", reason: "threat" }),
  at(60, 5400, "gap_update", { group_id: "breakaway-0", gap_seconds: 0 }),
  at(60, 5520, "gap_update", { group_id: "peloton-0", gap_seconds: 120 }),
  { ...at(65, 5970, "peloton_splits", { group_id: "dropped-1", source_group_id: "peloton-0", rider_ids: ["r7", "r8"], gap_seconds: 30, cause: "out_of_strength" }), km: 66 },
  at(66, 6090, "gap_update", { group_id: "dropped-1", gap_seconds: 150 }),
  at(70, 6300, "breakaway_caught", { group_id: "breakaway-1", rider_ids: ["r1"] }),
  at(70, 6300, "group_merged", { group_id: "breakaway-1", into_group_id: "peloton-0", rider_ids: ["r1"] }),
  at(71, 6390, "breakaway_caught", { group_id: "breakaway-0", rider_ids: ["r0"] }),
  at(71, 6390, "group_merged", { group_id: "breakaway-0", into_group_id: "peloton-0", rider_ids: ["r0"] }),
  at(71, 6450, "gap_update", { group_id: "dropped-1", gap_seconds: 60 }),
  at(80, 7200, "finale_attack", { kind: "descent", direction: "descent", group_id: "g-1", rider_ids: ["r3"], gained_seconds: 10 }),
  at(90, 8100, "finale_attack", { kind: "late_attack", source_group_id: "peloton-0", group_id: "solo-1", rider_ids: ["r6"], gained_seconds: 14 }),
  at(99, 9015, "peloton_splits", { group_id: "dropped-2", source_group_id: "peloton-0", rider_ids: ["r11"], gap_seconds: 15, cause: "out_of_strength" }),
  at(100, 9000, "finish", { win_type: "solo_win", top: riders.map((id, i) => ({ rider_id: id, rank: i + 1, gap: i ? 20 : 0 })) }),
];
const rows = riders.map((id, i) => ({ rider_id: id, rider_name: `Rider ${i}`, team_id: `t-${i % 4}`, team_name: `Team ${"ABCD"[i % 4]}`,
  stage_number: 1, result_type: "stage", rank: i + 1, finish_time: i ? "+0:20" : "2:30:00" }));
const logOf = (events: unknown[]) => ({ timeline_version: 2, events, created_at: "2026-12-01T12:00:00Z", story: buildRaceStory({ events, timelineVersion: 2, results: rows, startlist: riders } as never) });
const stage = logOf(events);
const locale = (ns: string) => JSON.parse(readFileSync(new URL(`../../../../public/locales/en/${ns}.json`, import.meta.url), "utf8"));
const i18n = createInstance();
await i18n.use(ICU).init({ lng: "en", initAsync: false, fallbackLng: false, interpolation: { escapeValue: false }, resources: { en: { races: locale("races"), raceFilm: locale("raceFilm") } } });

/** Filmen tegnet, stillet på `km`. */
function markup(attack: boolean, km: number, ownTime = false, log = stage, climbs: unknown[] = [], race: { distance_km?: number; profile_type?: string; results?: unknown[]; shield?: boolean } = {}) {
  Object.assign(film, { log, km, attack, ownTime });
  const spoiler = { ...INACTIVE_SPOILER_STORY, active: !!race.shield };
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(SpoilerStoryContext.Provider, { value: spoiler }, createElement(V6RaceFilm as never, {
    raceId: "race-8045", stageNumber: 1, isStageRace: true, results: race.results ?? rows, myTeamId: race.results ? "team-3" : "t-3", stageRoles: null, onShowResults() {},
    profile: { profile_type: race.profile_type ?? "hilly", distance_km: race.distance_km ?? 100, climbs, sprints: [], sectors: [] },
  }))));
}
const text = (...at: Parameters<typeof markup>) => markup(...at).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const REASON = /Team C chased because/g;

test("#8045: slukket er filmen den, spillerne har i dag", () => {
  const end = text(false, 100);
  assert.match(end, /km 80 2:00:00 3 attacks and gains 0:10 You km 90 2:15:00 6 attacks and gains 0:14 km 99/, "referatet");
  assert.match(end, /6 attacked at km 90 and gained 0:14 on the bunch\./, "teksten under filmen");
  assert.equal(end.match(REASON)?.length, 1, "udbruddet blev hentet i to dele af samme grund: den står én gang (#9850)");
  assert.match(text(false, 20), /Peloton You: 3, 7 \+1 Leads/, "hele feltet er samlet og kan ikke være efter nogen");
});

test("#8045: tændt er det samme løb fortalt med angrebets forløb", () => {
  const end = text(true, 100);
  assert.match(end, /km 80 2:00:00 3 attacks You km 90 2:15:00 6 attacks Team C km 99/);
  assert.match(end, /6 attacked at km 90\. 0 won/);
  assert.equal(end.match(REASON)?.length, 1);
  assert.match(text(true, 20), /Peloton You: 3, 7 \+1 Leads/);
});

// Ordren "Alt ud" på den sidste stigning: r1 blev i feltet, mens andre blev sat. r2 blev selv sat.
test("#8045: tændt beholder filmen kun linjen om vundet tid, når loggen viser den", () => {
  const split = (km: number, ids: string[]) => ({ ...at(km, km * 90, "peloton_splits", { source_group_id: "peloton-0", group_id: `g-${ids[0]}`, rider_ids: ids, cause: "climb_deficit", gap_seconds: 30 }), km: 100 });
  const gain = (id: string) => at(100, 9000, "all_out_gain", { rider_id: id });
  const log = logOf([events[0], split(92, ["r5"]), split(94, ["r2"]), gain("r1"), gain("r2"), events.at(-1)]);
  const climbs = [{ name: "Col Test", crest_km: 100, length_km: 10, category: "1" }];
  for (const ownTime of [false, true]) {
    const off = text(false, 100, ownTime, log, climbs), on = text(true, 100, ownTime, log, climbs);
    assert.match(off, /1 gains time on Col Test\./);
    assert.match(off, /2 gains time on Col Test\./, "slukket er begge der som i dag");
    assert.match(on, /1 gains time on Col Test\./);
    assert.doesNotMatch(on, /2 gains time on Col Test\./);
    assert.doesNotMatch(on, /1 attacks/, "en ordre alene er ikke et angreb");
  }
});

// Ejer 31/12: en linje, der står efter vinderen, siger, at det sker længere tilbage. r0 vinder kl. 2:30:00, feltet er ved toppen to minutter efter.
test("#6350: vinder han tid efter vinderens målgang, siger linjen, at det er længere tilbage i løbet", () => {
  const split = { ...at(92, 92 * 90, "peloton_splits", { source_group_id: "peloton-0", group_id: "g-r5", rider_ids: ["r5"], cause: "climb_deficit", gap_seconds: 30 }), km: 100 };
  const log = logOf([events[0], split, at(100, 9120, "all_out_gain", { rider_id: "r1" }), events.at(-1)]);
  const climbs = [{ name: "Muur", crest_km: 100, length_km: 10, category: "1" }];
  for (const attack of [false, true]) {
    assert.match(text(attack, 100, true, log, climbs), /0 wins .*Further back in the race, 1 gains time on Muur\./);
    assert.match(text(attack, 100, false, log, climbs), /[^,] 1 gains time on Muur\./, "slukket er linjen som i dag");
    assert.doesNotMatch(text(attack, 100, false, log, climbs), /Further back/);
  }
});

// r3 kører i feltet, to minutter bag udbruddet, og prøver at angribe på Col Test uden at komme fri.
test("#8045: et mislykket forsøg står først, når rytteren selv er ved stedet, aldrig når de forreste er der", () => {
  const log = logOf([...events.slice(0, 5), at(62, 5700, "stage_plan_leg", { rider_id: "r3", leg: 1, task: "attack" }), at(68, 6240, "all_out_gain", { rider_id: "r3" }), events.at(-1)]);
  const climbs = [{ name: "Col Test", crest_km: 68, length_km: 6, category: "1" }], failed = /tries to attack on Col Test, but cannot get clear/;
  assert.doesNotMatch(text(true, 68, true, log, climbs), failed, "de forreste er ved toppen, han er to minutter bagved");
  assert.match(text(true, 72, true, log, climbs), failed);
  for (const km of [68, 72, 100]) assert.doesNotMatch(text(true, km, false, log, climbs), failed, "uden filmens ur kan den ikke stå på hans tid");
});

// Feltet deles ved km 65, to minutter efter at udbruddet kørte forbi stedet (1:37:30).
const SPLIT = /km 65 1:39:30 A group splits off You 7/;
// Tændt er både sted og tid løbets: kl. 1:39:30 er udbruddet ved km 66,3, og feltet deles 1,3 km bag det.
const SPLIT_OWN = /km 66\.3 1:39:30 A group splits off You at km 65 · 1\.3 km behind the front of the race 7/;

test("#6350: mellemtider følger filmen også med spoilerskjoldet", () => {
  const top = at(55, 4950, "kom_passage", { name: "Test summit", category: "2", top: [{ rider_id: "r0", points: 5 }] });
  const log = logOf([...events.slice(0, 3), top, ...events.slice(3)]);
  const splitRows = (km: number, shield: boolean, ownTime = true) => markup(false, km, ownTime, log, [], { shield }).match(/data-film-line="split-time"/g)?.length ?? 0;
  assert.equal(splitRows(54, true), 0);
  assert.equal(splitRows(56, true), 1);
  assert.equal(splitRows(56, false), 1);
  assert.equal(splitRows(56, true, false), 0);
  assert.doesNotMatch(markup(false, 56, true, log, [], { profile_type: "itt" }), /data-film-line="split-time"/);
});

test("#6350: slukket kommer meldingen, når fronten passerer stedet, som i dag", () => {
  for (const attack of [false, true]) {
    assert.match(text(attack, 65), SPLIT);
    assert.match(text(attack, 65), /km 65 · 1:37:30/);
    assert.match(text(attack, 65), /8 riders You: 3, 11 \+2:00/, "grupperne vises, som de var, da de selv passerede");
  }
});

test("#6350: tændt kommer den, når gruppen selv er fremme, og grupperne står på samme tid", () => {
  for (const attack of [false, true]) {
    assert.doesNotMatch(text(attack, 65, true), /splits off/);
    assert.match(text(attack, 65, true), /0, 1 Leads 2 riders Peloton \+2:00 You: 3, 7 \+1/);
    assert.match(text(attack, 67, true), SPLIT_OWN);
    assert.match(text(attack, 67, true), /km 67 · 1:40:30/);
    assert.match(text(attack, 67, true), /8 riders \+2:00 You: 3, 11 behind 0, 1 Show the gap to the group just ahead 7, 8 \+2:15 You: 7 behind 0, 1/);
  }
});

test("#6350: i mål er hele løbet fortalt, også det, der skete efter vinderens tid (2:30:00)", () => {
  for (const attack of [false, true]) {
    assert.match(text(attack, 99.9), /km 99 2:30:15 A group splits off You 11/);
    assert.doesNotMatch(text(attack, 99.9, true), /2:30:15/);
    assert.match(text(attack, 100, true), /km 100 2:30:00 0 wins km 100 2:30:15 11 is dropped You/, "vinderen er først i mål, og rytteren er alene, så sætningen nævner ham");
  }
});

test("#6350: tændt siger hver tid, hvem den er målt til, og et tryk viser afstanden til gruppen lige foran", () => {
  const rows = (own: boolean) => [...markup(true, 67, own).matchAll(/<li[^>]*>(?:(?!<\/li>).)*(?:Leads|\+\d+:\d\d)(?:(?!<\/li>).)*<\/li>/gs)].map(([row]) => row).filter((row) => !row.includes("aria-current=\"step\""));
  const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.match(text(true, 67, true), /0, 1 Leads 2 riders 8 riders \+2:00 You: 3, 11 behind 0, 1 Show the gap to the group just ahead 7, 8 \+2:15 You: 7 behind 0, 1/);
  assert.doesNotMatch(text(true, 67, false), /behind 0, 1/, "slukket er listen som i dag");
  const on = rows(true);
  assert.equal(on.length, 3, on.map(plain).join(" | "));
  assert.doesNotMatch(on[0], /<button/, "den, der fører, har ingen foran sig");
  for (const row of on.slice(1)) assert.match(row, /<button type="button" aria-expanded="false"/);
  for (const row of rows(false)) assert.doesNotMatch(row, /<button|aria-expanded/);
});

test("#6350: en jagt kan stadig foldes ud, og linjen om den siger, hvor hullet er målt, og hvornår", () => {
  // r7's gruppe er ved km 66 kl. 1:41:30. Da er de forreste ved km 67,7.
  const chase = { km: 66, type: "valley_chase_8824", params: { role: "chase", group_id: "dropped-1", reference_group_id: "peloton-0", rider_ids: ["r7"], group_size: 2,
    from_gap_seconds: 40, to_gap_seconds: 30, front_gap_seconds: 150, exact_km: 66, known_time: 6090 } };
  const log = logOf([...events.slice(0, 7), chase, ...events.slice(7)]);
  const unfolds = (html: string) => (html.match(/<details data-film-turns/g) ?? []).length;
  assert.equal(unfolds(markup(false, 66, false, log)), 1, "sådan er det i dag");
  assert.equal(unfolds(markup(false, 6090 / 90, true, log)), 1);
  assert.match(text(false, 6090 / 90, true, log), /km 67\.7 1:41:30 7 has taken a turn on the front of the chase group\. The gap .*? measured at km 66/);
  assert.match(text(false, 66, false, log), /km 66 7 has taken a turn/, "slukket er linjen som i dag");
  // Rækken følger filmens ur som de andre rækker og siger, hvem tiden er målt til. Det målte hul står i udfoldningen.
  const measured = logOf([...events.slice(0, 7), { ...chase, params: { ...chase.params, front_gap_seconds: 147 } }, ...events.slice(7)]);
  const row = (own: boolean, km: number, from: unknown) => (markup(false, km, own, from as typeof log).match(/<summary.*?<\/summary>/s)?.[0] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(row(true, 6090 / 90, measured), /\+2:30 .*behind /);
  assert.match(row(false, 66, log), /\+2:30/);
  assert.doesNotMatch(row(false, 66, log), /behind /, "slukket som i dag");
});

test("#6350: navnene i gruppelisten bliver aldrig skåret af, og en række, der kan foldes ud, har en pil", () => {
  const list = (own: boolean) => markup(true, 67, own).match(/<ul class="m-0 mt-3 grid.*?<\/ul>/s)?.[0] ?? "";
  assert.doesNotMatch(list(true), /truncate/);
  assert.match(list(false), /truncate/, "slukket er listen som i dag");
  const rows = list(true).match(/<li.*?<\/li>/gs) ?? [];
  assert.deepEqual(rows.map((row) => [row.includes("<button"), /aria-hidden="true" class="flex-none text-cz-2"/.test(row)]), [[false, false], [true, true], [true, true]]);
});

test("#6350: på en gentaget kilometer er en ukendt tid kun synlig for skærmlæseren", () => {
  const stamp = (race: object, time: string | null) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(FilmStamp, { line: { race }, label: "km 50", time })));
  assert.match(stamp({ km: 50, joined: true }, null), /<span class="sr-only">km 50, Not timed\.<\/span>/);
  assert.doesNotMatch(stamp({ km: 50, joined: false }, null), /Not timed/);
  assert.doesNotMatch(stamp({ km: 50, joined: true }, "1:15:00"), /Not timed/);
  assert.doesNotMatch(stamp({}, null).replace("race", ""), /Not timed/);
});

test("#6350: en række, der kan foldes ud, siger til skærmlæseren, hvad den viser", () => {
  assert.match(markup(true, 67, true), /<button[^>]*aria-expanded="false".*?<span class="sr-only">Show the gap to the group just ahead<\/span>/s);
  assert.doesNotMatch(markup(true, 67), /Show the gap to the group/);
});

test("#6350: et ryk fremad bliver ikke fortalt som en gruppe, der bliver sat", () => {
  // Rytter 5 kører væk fra feltet ved km 95. Loggen skriver det som et split med negativt hul.
  const move = at(95, 8550, "peloton_splits", { group_id: "solo-2", source_group_id: "peloton-0", rider_ids: ["r5"], gap_seconds: -20, cause: "climb_deficit" });
  const log = logOf([...events.slice(0, -2), move, ...events.slice(-2)]);
  assert.match(text(false, 100, false, log), /km 95 2:22:30 A group splits off/, "sådan siger filmen det i dag");
  for (const attack of [false, true]) assert.doesNotMatch(text(attack, 100, true, log), /km 95/);
  // Et løb uden præcise tider vises som i dag, også her.
  const old = logOf((log.events as typeof events).map(({ km, type, params: { exact_km: _km, exact_time: _time, ...params } }) => ({ km, type, params })));
  assert.match(text(false, 100, false, old), /km 95 .{0,12}A group splits off/);
  for (const attack of [false, true]) assert.equal(text(attack, 100, true, old), text(attack, 100, false, old));
});

test("#6350: et angreb uden tid eller målt afstand får ikke feltet til at forsvinde fra grupperne på vejen", () => {
  // Feltet er to minutter efter udbruddet, da rytter 5 kører. Loggen kender stedet, men hverken tiden eller afstanden.
  const start = { km: 68, type: "attack_story", params: { phase: "started", rider_id: "r5", exact_km: 65.5, reference_group_id: "peloton-0", group_id: "solo-2" } };
  const log = logOf([...events.slice(0, 5), start, ...events.slice(5)]);
  const groups = (attack: boolean) => text(attack, 66, true, log).match(/0, 1 Leads 2 riders .*? \+2:00/)?.[0];
  assert.match(text(true, 66, true, log), /5 attacks/, "angrebet er fortalt");
  assert.ok(groups(false));
  assert.equal(groups(true), groups(false));
});

test("#6350: med begge kontakter får en angriber sin egen plads på listen, når hans afstand er målt", () => {
  // Loggen kender hans afsæt og hans afstand, men intet split. Uden angrebsfilmen er han stadig en del af feltet.
  const events68 = [
    at(68, 6000, "attack_story", { exact_km: 65.5, phase: "started", rider_id: "r5", reference_group_id: "peloton-0", group_id: "solo-2" }),
    at(68, 6120, "gap_update", { group_id: "breakaway-0", gap_seconds: 0 }),
    at(68, 6180, "gap_update", { group_id: "solo-2", gap_seconds: 60 }),
    at(68, 6230, "gap_update", { group_id: "peloton-0", gap_seconds: 110 }),
  ];
  const log = logOf([...events.slice(0, 5), ...events68, ...events.slice(5)]);
  // Angrebsfilmen har rettet de to første tider efter loggen. Dem har uret ikke målt til den, der fører, så de siger det ikke.
  assert.match(text(true, 69.5, true, log), /0, 1 Leads 2 riders 5 \+1:00 1 rider 7 riders \+1:50 You: 3, 11 7, 8 \+2:30 You: 7 behind 0, 1/);
  assert.match(text(false, 69.5, true, log), /0, 1 Leads 2 riders 8 riders \S+ You: 3, 11 /);
  assert.match(text(true, 67.5, true, log), /0, 1 Leads 2 riders 8 riders \S+ You: 3, 11 /, "før målingen er han ikke flyttet");
});

test("#6350: så længe dine ordrer ikke er hentet, står årsagen kun, når alle i gruppen er dine", () => {
  // Ordrerne svarer aldrig her. Rytter 7 kører sammen med rytter 8 fra et andet hold; rytter 11 er alene.
  const log = logOf(events.map((e) => (e.type === "peloton_splits" ? { ...e, params: { ...e.params, cause: "climb_deficit" } } : e)));
  const end = text(false, 100, true, log);
  assert.match(end, /km 66\.3 1:39:30 A group splits off You at km 65 · 1\.3 km behind the front of the race 7 /);
  assert.match(end, /km 100 2:30:15 11 is dropped You at km 99 The pace on the climb was too high\. /);
});

test("#6350: loggen sætter en udbryder af feltet, før det har hentet ham; på skærmen kører han i udbruddet så længe", () => {
  const early = { ...at(66, 6090, "peloton_splits", { group_id: "dropped-3", source_group_id: "peloton-0", rider_ids: ["r1", "r9"], gap_seconds: 60, cause: "out_of_strength" }), km: 75 };
  const log = logOf([...events.slice(0, 10), early, ...events.slice(10)]);
  for (const attack of [false, true]) assert.match(text(attack, 69.5, true, log), /0, 1 Leads 2 riders /);
});

test("#6350: har loggen aldrig målt en gruppe, mens den kørte for sig selv, står der ikke et tal ud for den", () => {
  // Rytter 1 slipper udbruddet ved km 61 og er tilbage ved km 64. Loggen måler først grupperne ved km 66.
  const alone = { group_id: "solo-9", rider_ids: ["r1"] };
  const log = logOf([...events.slice(0, 5),
    { ...at(61, 5490, "peloton_splits", { ...alone, source_group_id: "breakaway-0", gap_seconds: 20, cause: "climb_deficit" }), km: 66 },
    at(64, 5760, "group_merged", { ...alone, into_group_id: "breakaway-0" }), ...events.slice(5)]);
  assert.match(text(false, 63, false, log), /0 1 rider Leads 1 1 rider Leads Peloton/, "i dag fører de begge to");
  for (const attack of [false, true]) {
    assert.match(text(attack, 63, true, log), /0 Leads 1 rider 1 Not timed 1 rider Peloton \+2:00 You: 3, 7 \+1/);
    assert.match(text(attack, 65, true, log), /0, 1 Leads 2 riders Peloton \+2:00 You: 3, 7 \+1/);
  }
});

test("#8045: afstanden undervejs ved et tidligt angreb står i filmen, også når meldingen følger gruppens egen tid", () => {
  const i = events.findIndex((e) => e.km === 90);
  const log = logOf([...events.slice(0, i),
    at(84, 7560, "gap_update", { group_id: "g-1", gap_seconds: 0 }), at(84, 7585, "gap_update", { group_id: "peloton-0", gap_seconds: 25 }),
    at(88, 7920, "group_merged", { group_id: "g-1", into_group_id: "peloton-0", rider_ids: ["r3"] }), ...events.slice(i)]);
  assert.match(text(true, 100, false, log), /km 80 2:00:00 3 attacks You km 84 2:06:00 3 has 25 seconds on the 0 and 1 group\. /);
  // Afstanden kendes først, når gruppen bagved er målt, og så er det den tid, der står. Med sted og tid efter de forreste (#6350) er de imens ved km 84,3.
  assert.match(text(true, 100, true, log), /km 80 2:00:00 3 attacks You km 84(?:\.3)? 2:06:25 3 has 25 seconds on the 0 and 1 group\. /);
  assert.doesNotMatch(text(true, 84, true, log), /has 25 seconds/, "fronten er ved km 84, men gruppen bagved er ikke");
  assert.doesNotMatch(text(false, 100, false, log), /has 25 seconds/, "slukket er filmen som i dag");
});

test("#6350: linjen, der samler resten af grupperne, siger, hvor mange loggen ikke har målt", () => {
  // Fire ryttere slipper hver for sig ved km 61 og er tilbage ved km 64, før loggen måler igen.
  const alone = (rider: string, gap: number) => ({ ...at(61, 5490, "peloton_splits", { group_id: `solo-${rider}`, rider_ids: [rider], source_group_id: "peloton-0", gap_seconds: gap, cause: "climb_deficit" }), km: 66 });
  const back = (rider: string) => at(64, 5880, "group_merged", { group_id: `solo-${rider}`, rider_ids: [rider], into_group_id: "peloton-0" });
  const loose = ["r2", "r4", "r5", "r6"];
  const none = logOf([...events.slice(0, 5), ...loose.map((r, i) => alone(r, 20 + i * 10)), ...loose.map(back), ...events.slice(5)]);
  assert.match(text(false, 63, true, none), /2 more groups · 2 riders · Not timed/);
  assert.doesNotMatch(text(false, 63, true, none), /more groups[^+]*\+/, "filmens eget skøn står der ikke");
  // Er en af dem målt imens, står afstanden til den der, og de andre tælles for sig.
  const measured = at(62.5, 5835, "gap_update", { group_id: "solo-r6", gap_seconds: 210 });
  const some = logOf([...events.slice(0, 5), ...loose.map((r, i) => alone(r, 20 + i * 10)), measured, ...loose.map(back), ...events.slice(5)]);
  assert.match(text(false, 63, true, some), /2 more groups · 2 riders · \+\d:\d\d · 1 group not timed/);
  // To målte afstande, der vises ens, står kun én gang.
  const close: Array<[string, number]> = [["r6", 125.2], ["r9", 125.4]];
  const twice = logOf([...events.slice(0, 5),
    ...close.map(([r, gap]) => at(60, 5520, "peloton_splits", { group_id: `solo-${r}`, rider_ids: [r], source_group_id: "peloton-0", gap_seconds: gap - 120, cause: "climb_deficit" })),
    ...close.map(([r, gap]) => at(60.8, 5472 + gap, "gap_update", { group_id: `solo-${r}`, gap_seconds: gap })),
    ...["r2", "r4", "r5"].map((r, i) => alone(r, 20 + i * 10)), ...[...loose, "r9"].map(back), ...events.slice(5)]);
  assert.match(text(false, 63, true, twice), /3 more groups · 3 riders · \+2:04 · 1 group not timed/);
  // Er de alle målt, står en ens afstand også kun én gang. Slukket er linjen som i dag.
  const all = logOf([...events.slice(0, 5),
    ...["r2", "r4", "r5", "r6"].map((r) => at(60, 5520, "peloton_splits", { group_id: `solo-${r}`, rider_ids: [r], source_group_id: "peloton-0", gap_seconds: 5, cause: "climb_deficit" })),
    ...["r2", "r4", "r5", "r6"].map((r) => at(60.8, 5597, "gap_update", { group_id: `solo-${r}`, gap_seconds: 125 })), ...events.slice(5)]);
  assert.match(text(false, 64, true, all), /2 more groups · 2 riders · \+2:05 (?!to|·)/);
  assert.match(text(false, 64, false, all), /2 more groups · 2 riders · \+2:05 to \+2:05/);
});

test("#6350: skærmlæserens svar på et tryk findes kun, når kontakten er tændt, og er tomt, til der er trykket", () => {
  for (const attack of [false, true]) {
    assert.doesNotMatch(markup(attack, 65), /role="status"/);
    assert.match(markup(attack, 65, true), /<p role="status" class="sr-only"><\/p>/);
  }
});

test("#6350: sammen med angrebsfilmen fortæller hver kontakt kun sit eget", () => {
  assert.match(text(false, 100, true), /km 80 2:00:00 3 attacks and gains 0:10 You km 90 2:15:00 6 attacks and gains 0:14 km 100/);
  assert.match(text(true, 100, true), /km 80 2:00:00 3 attacks You km 90 2:15:00 6 attacks Team C km 100/);
});

// Ejeren 27/12: kilometertallet skal passe, og samme kilometer må ikke komme igen med en ny situation. Motoren kører
// rigtige ruter af alle slags med flere frø, og reglen læses af det, der står på skærmen, i mål og undervejs.
const seconds = (clock: string) => clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
/** Referatets linjer: det viste sted og den viste tid. `km` og `time` er null, hvor linjen hører til sættet over den. */
function reportRows(html: string) {
  return [...html.matchAll(/<span data-film-stamp[^>]*>((?:\s*<span[^>]*>[^<]*<\/span>)+)\s*<\/span>/g)].map(([, stamp]) => {
    const cells = [...stamp.matchAll(/<span([^>]*)>([^<]*)<\/span>/g)];
    const [place, clock] = cells.map(([, attrs, value]) => ({ hidden: attrs.includes("sr-only"), value }));
    return { km: Number(place.value.match(/^km ([\d.]+)/)?.[1]), kmShown: !place.hidden, time: clock ? seconds(clock.value) : null };
  });
}

test("#6350: referatet går kun fremad: aldrig en kilometer eller en tid tilbage, og aldrig samme kilometer igen", () => {
  const field = frozenField().map((rider) => rider.rider_id);
  const seen = { stages: 0, rows: 0, joined: 0, behind: 0, near: 0, backToday: 0 };
  for (const row of frozenStages()) for (const seed of ["fremad-a", "fremad-b"]) {
    const D = Number(row.distance_km), engine = frozenStageOutput(row, seed, "s5_profiles_v3").timeline.events;
    const results = field.map((id, i) => ({ rider_id: id, rider_name: id, team_id: `team-${id[1]}`, team_name: `Team ${id[1]}`, stage_number: 1, result_type: "stage", rank: i + 1, finish_time: "+0:00" }));
    const log = { timeline_version: 2, events: engine, created_at: "2026-12-01T12:00:00Z", story: buildRaceStory({ events: engine, timelineVersion: 2, results, startlist: field } as never) };
    const rowsAt = (attack: boolean, km: number, ownTime: boolean) => reportRows(markup(attack, km, ownTime, log as never, (row.climbs ?? []) as unknown[], { distance_km: D, profile_type: row.profile_type, results }));
    seen.stages++;
    for (const attack of [false, true]) for (const km of [D * 0.6, D * 0.9, D]) {
      const rows = rowsAt(attack, km, true), where = `${row.profile_type}#${row.stage_number} ${seed}, angreb ${attack}, km ${km}`;
      assert.ok(rows.length > 0, where);
      seen.rows += rows.length;
      let time = 0;
      rows.forEach((line, i) => {
        const before = rows[i - 1];
        assert.ok(line.km <= km + 0.05, `${where}: km ${line.km} er længere fremme end filmen`);
        if (before) {
          assert.ok(line.km >= before.km, `${where}: km ${before.km} og så km ${line.km}`);
          assert.equal(line.kmShown, line.km !== before.km, `${where}: km ${line.km} står kun på den første linje i sættet`);
          if (!line.kmShown) seen.joined++;
        }
        if (line.time != null) { assert.ok(line.time >= time, `${where}: ${time} s og så ${line.time} s`); time = line.time; }
      });
    }
    for (const [li] of markup(true, D, true, log as never, (row.climbs ?? []) as unknown[], { distance_km: D, profile_type: row.profile_type, results }).matchAll(/<li\b.*?<\/li>/gs)) {
      const place = li.match(/data-film-place[^>]*>([^<]*)</)?.[1];
      if (!place) continue;
      const [stamp] = reportRows(li), [own, behind] = [...place.matchAll(/[\d.]+/g)].map(([n]) => Number(n));
      assert.ok(own < stamp.km, `km ${stamp.km}: "${place}" er et andet sted, og længere tilbage`);
      if (behind !== undefined) {
        assert.equal(Math.round((own + behind) * 10), Math.round(stamp.km * 10), `km ${stamp.km}: tallene i "${place}" passer sammen`);
        assert.ok(/behind the front|from the finish/.test(place) && behind > 1, place);
        seen.behind++;
      } else seen.near++;
    }
    const today = rowsAt(false, D, false).flatMap((line) => line.time ?? []);
    if (today.some((time, i) => i > 0 && time < today[i - 1])) seen.backToday++;
  }
  // Prøven er kun noget værd, hvis løbene har det, reglen handler om.
  assert.ok(seen.joined > 0 && seen.behind > 0 && seen.near > 0 && seen.backToday > 0, JSON.stringify(seen));
});
