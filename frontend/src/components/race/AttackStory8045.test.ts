// #8045 · Angrebets forløb i løbsfilmens referat: tekster i alle fem sprog, navnelister,
// afstand i fulde ord og en tegnet linje (samme harness som V6TacticsAfter.spoiler.test.ts:
// node --test uden jsdom, tsx oversat med rolldown, netværket stubbet).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { transformSync } from "rolldown/utils";
import { ATTACK_STORY_8045_EVENTS, ATTACK_STORY_8045_PROFILE } from "../../preview/attackStory8045PreviewData.ts";
import { buildRaceStory } from "../../../../backend/lib/raceStory.js";
import { asStory, buildReport, curateMoments, lineDisplayKm, replayGroupsAt, wholeStageFrames } from "./stagePageV2/raceStoryModel.ts";
import type { AttackGroupFrame, AttackStoryLine } from "./AttackStory8045.tsx";
import { v6SplitLines, v6VisibleLines, v6WithSplitLines } from "./v6/v6RaceFilmModel.ts";
import { v6FilmClock } from "./v6/v6FilmClock.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { I18nextProvider } from "react-i18next";

const STUB_PREFIX = "cz-stub:";
const STUBS: Array<{ name: string; match: RegExp; source: string }> = [
  { name: "v2ui", match: /\/stagePageV2\/ui\.ts$/, source: "export const SkeletonLines = () => null;" },
  { name: "flags", match: /\/playerFeatureFlags(\.[jt]s)?$/, source: "export const fetchPlayerFeatureFlags = () => new Promise(() => {});" },
];
const loader = registerHooks({
  resolve(specifier, context, nextResolve) {
    const stub = STUBS.find((s) => s.match.test(specifier));
    if (stub) return { url: `${STUB_PREFIX}${stub.name}`, shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith(STUB_PREFIX)) return { format: "module", shortCircuit: true, source: STUBS.find((s) => s.name === url.slice(STUB_PREFIX.length))!.source };
    if (url.startsWith("file:") && /\.(tsx|jsx)$/.test(url)) return {
      format: "module", shortCircuit: true,
      source: transformSync(new URL(url).pathname, readFileSync(new URL(url), "utf8"), {
        lang: url.endsWith(".tsx") ? "tsx" : "jsx", jsx: { runtime: "automatic" }, define: { "import.meta.env.DEV": "false" },
      }).code,
    };
    return nextLoad(url, context);
  },
});
const mod = await import("./AttackStory8045.tsx");
const { RiderWhyLine } = await import("./RiderWhy.tsx");
loader.deregister();
const { default: AttackStoryReportLine, attackStoryCopyKey, attackStoryFilmLines, attackStoryText, gapWords, riderNames, reportLinesWithAttackStory } = mod;

const LANGS = ["en", "da", "fr", "es", "nl"] as const;
const locale = (lng: string, ns: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lng}/${ns}.json`, import.meta.url), "utf8"));

async function i18nFor(lng: string) {
  const i18n = createInstance();
  await i18n.use(ICU).init({
    lng, initAsync: false, fallbackLng: false, interpolation: { escapeValue: false },
    resources: { [lng]: { races: locale(lng, "races"), raceFilm: locale(lng, "raceFilm") } },
  });
  return i18n;
}

const PHASES: Array<Record<string, unknown>> = [
  { phase: "started" }, { phase: "failed", climb_name: "Côte" }, { phase: "failed" }, { phase: "partly" }, { phase: "partly", climb_name: "Côte" }, { phase: "cracked" }, { phase: "cracked", cause: "dropped" }, { phase: "gained" }, { phase: "away" }, { phase: "bridged" }, { phase: "caught" }, { phase: "caught", at: "finish" },
  ...["first", "growing", "shrinking", "steady"].map((trend) => ({ phase: "checkpoint", trend: trend === "first" ? null : trend })),
  ...["cracked", "out_of_strength", "outpaced"].map((cause) => ({ phase: "dropped", cause })),
  ...["top", "finish"].flatMap((at) => [{ phase: "held", at }, { phase: "level", at }]),
];
const GROUPS = ["peloton", "breakaway", "group", "chasers"];

test("#8045: hver tekstnøgle findes i alle fem sprog, for én og for flere ryttere", async () => {
  for (const lng of LANGS) {
    const i18n = await i18nFor(lng);
    for (const p of PHASES) {
      for (const ids of [["a"], ["a", "b"]]) {
        const key = attackStoryCopyKey({ phase: p.phase, cause: p.cause ?? null, at: p.at ?? null, trend: p.trend ?? null, climb_name: p.climb_name ?? null, rider_ids: ids } as never);
        assert.ok(i18n.exists(key), `${lng}: ${key}`);
        const text = i18n.t(key, { rider: "Lozano", riders: "Lozano og Brivio", climb: "Côte", group: "X", gap: "45" });
        assert.doesNotMatch(text, /\{|\}/, `${lng}: ${key} er udfyldt`);
      }
    }
    for (const g of GROUPS) for (const n of ["one", "many"]) assert.ok(i18n.exists(`raceFilm:attackStory.group.${g}.${n}`), `${lng}: gruppe ${g}.${n}`);
    for (const k of ["second", "seconds", "minute", "minutes", "join"]) assert.ok(i18n.exists(`raceFilm:attackStory.gap.${k}`), `${lng}: gap.${k}`);
  }
});

test("#8045: kun svaret true fra kontakten giver den nye film", () => {
  assert.equal(mod.attackStoryAnswer8045({ attack_story_8045: true }), true);
  for (const answer of [undefined, null, {}, "true", { attack_story_8045: false }, { attack_story_8045: null },
    { attack_story_8045: "true" }, { attack_story_8045: 1 }, { attack_story_8045: { on: true } }, { error: true }]) {
    assert.equal(mod.attackStoryAnswer8045(answer), false, JSON.stringify(answer));
  }
});

test("#8045: afstand i fulde ord, aldrig forkortet", async () => {
  const en = (await i18nFor("en")).getFixedT("en");
  const da = (await i18nFor("da")).getFixedT("da");
  assert.equal(gapWords(1, en), "1 second");
  assert.equal(gapWords(48, en), "48 seconds");
  assert.equal(gapWords(60, en), "1 minute");
  assert.equal(gapWords(724, en), "12 minutes 4 seconds");
  assert.equal(gapWords(61, da), "1 minut og 1 sekund");
  assert.equal(gapWords(705, da), "11 minutter og 45 sekunder");
});

test("#8045: linjen om at blive hentet siger grunden, når loggen har den, og dømmer ham aldrig færdig", async () => {
  const line = (over: Record<string, unknown> = {}) => ({ phase: "caught", rider_ids: ["a"], climb_name: null, group: "peloton",
    cause: null, at: null, trend: null, gap_seconds: null, outnumbered: null, ...over }) as never as AttackStoryLine;
  const en = (await i18nFor("en")).getFixedT("en");
  const da = (await i18nFor("da")).getFixedT("da");
  assert.equal(attackStoryText(line(), cast, en), "Whitfield has been caught by the peloton.");
  assert.equal(attackStoryText(line(), cast, da), "Whitfield er hentet af feltet.");
  assert.equal(attackStoryText(line({ outnumbered: 1 }), cast, en), "Whitfield has been caught by the peloton. He was alone against a big group.");
  assert.equal(attackStoryText(line({ outnumbered: 1 }), cast, da), "Whitfield er hentet af feltet. Han var alene mod en stor gruppe.");
  assert.equal(attackStoryText(line({ outnumbered: 3 }), cast, da), "Whitfield er hentet af feltet. Gruppen foran var kun på 3 ryttere mod en stor gruppe.");
  assert.equal(attackStoryText(line({ at: "finish" }), cast, da), "Whitfield bliver hentet af feltet lige før målstregen.");
  for (const lng of LANGS) {
    const t = (await i18nFor(lng)).getFixedT(lng);
    const plain = attackStoryText(line(), cast, t);
    for (const outnumbered of [1, 2, 3]) {
      const text = attackStoryText(line({ outnumbered }), cast, t);
      assert.ok(text.startsWith(`${plain} `) && text.length > plain.length + 10, `${lng}: ${text}`);
      assert.doesNotMatch(text, /attackStory|\{|\}/, lng);
      if (outnumbered > 1) assert.ok(text.includes(String(outnumbered)), `${lng}: ${text}`);
    }
    // En hentet rytter kan stadig vinde etapen.
    assert.doesNotMatch(plain, /slut|over\b|fini|acab|voorbij/, `${lng}: ${plain}`);
  }
});

const cast = {
  nameOf: (id: string) => ({ a: "Whitfield", b: "Ramírez", c: "Pereira", d: "Roussel", e: "Lozano", m: "Maes" } as Record<string, string>)[id] ?? null,
  rankOf: (id: string) => ({ a: 1, b: 2, c: 3, d: 4, e: 5, m: 14 } as Record<string, number>)[id] ?? null,
  mine: new Set(["m"]),
};

test("#8045: gruppens navn passer ind i hver sætning på fransk, spansk og nederlandsk", async () => {
  const wrong = { fr: /\b(?:de|à) les?\b/, es: /\b(?:de|a) el\b/, nl: /(?:groep|vlucht), dat\b/ };
  for (const [lng, pattern] of Object.entries(wrong)) {
    const t = (await i18nFor(lng)).getFixedT(lng);
    for (const p of PHASES) for (const group of GROUPS) for (const rider_ids of [["a"], ["a", "b"]]) {
      const line = { cause: null, at: null, trend: null, climb_name: null, gap_seconds: 45, mineIds: [], ...p, group, rider_ids };
      assert.doesNotMatch(attackStoryText(line as never, cast, t), pattern);
    }
  }
});

test("#8045: jager en gruppe uden eget navn, siger linjen, hvem der sidder i den", async () => {
  const line = (group_rider_ids: string[] | null, group_size: number | null, over: Record<string, unknown> = {}) => ({ phase: "caught", rider_ids: ["a"],
    climb_name: null, group: "group", group_rider_ids, group_size, cause: null, at: null, trend: null, gap_seconds: null, outnumbered: null, ...over }) as never as AttackStoryLine;
  const da = (await i18nFor("da")).getFixedT("da");
  const en = (await i18nFor("en")).getFixedT("en");
  // De to bedst placerede, som i filmens gruppeliste, uanset loggens rækkefølge.
  assert.equal(attackStoryText(line(["e", "c", "b"], 3), cast, da), "Whitfield er hentet af gruppen omkring Ramírez og Pereira.");
  assert.equal(attackStoryText(line(["e", "c", "b"], 3), cast, en), "Whitfield has been caught by the Ramírez and Pereira group.");
  assert.equal(attackStoryText(line(["b", "c"], 2, { phase: "checkpoint", gap_seconds: 48, trend: "growing" }), cast, da),
    "Whitfield er nu 48 sekunder foran gruppen omkring Ramírez og Pereira og vinder stadig tid.");
  // Én rytter alene er ingen gruppe. Kender loggen kun ét navn ud af flere, er det stadig en gruppe.
  assert.equal(attackStoryText(line(["b"], 1), cast, da), "Whitfield er hentet af Ramírez.");
  assert.equal(attackStoryText(line(["b"], 7), cast, da), "Whitfield er hentet af gruppen omkring Ramírez.");
  assert.equal(attackStoryText(line(["b"], 1, { phase: "dropped", cause: "outpaced" }), cast, da), "Whitfield kan ikke følge tempoet i gruppen omkring Ramírez.");
  // Uden navne, eller når det kun er ham selv, er teksten som før.
  for (const ids of [null, [], ["a"], ["ukendt"]]) assert.equal(attackStoryText(line(ids, 7), cast, da), "Whitfield er hentet af sin gruppe.");
  for (const lng of LANGS) {
    const t = (await i18nFor(lng)).getFixedT(lng);
    for (const p of PHASES) {
      const text = attackStoryText(line(["b", "c"], 2, { gap_seconds: 45, climb_name: "X", ...p }), cast, t);
      assert.doesNotMatch(text, /attackStory|\{|\}/, `${lng}: ${text}`);
      if (!["started", "failed", "partly", "cracked", "gained"].includes(p.phase as string)) assert.match(text, /Ramírez \S+ Pereira/, `${lng}: ${text}`);
    }
  }
});

test("#8045: navnelisten følger hændelsen uden at røbe slutstillingen", async () => {
  const da = (await i18nFor("da")).getFixedT("da");
  assert.equal(riderNames(["b", "a"], cast, da), "Ramírez og Whitfield");
  assert.equal(riderNames(["c", "b", "a"], cast, da), "Pereira, Ramírez og Whitfield");
  assert.equal(riderNames(["e", "d", "c", "b", "a", "m"], cast, da), "Maes, Lozano, Roussel, Pereira og 2 andre");
  assert.equal(riderNames(["x"], cast, da), "En rytter");
});

test("#8045: en tegnet linje har km, løbstid, hele sætningen og ingen små versaler", async () => {
  const i18n = await i18nFor("da");
  const line = {
    id: "x", kind: "attackStory", phase: "held", km: 180, kmTo: null, span: false, time: 19064.81, rider_ids: ["a"], mineIds: ["a"],
    climb_name: "Alto de Covadonga", group: "peloton", cause: null, at: "finish", gap_seconds: 724, trend: null,
  } as const;
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n },
    createElement(AttackStoryReportLine, { line: line as never, current: true, cast, kmLabel: "km 180", onJump: () => {} })));
  assert.match(html, /data-film-line="attack-story-held"/);
  assert.match(html, /km 180/);
  assert.match(html, /5:17:45/);
  assert.match(html, /Whitfield holder hele vejen til mål, 12 minutter og 4 sekunder foran feltet!/);
  assert.match(html, /aria-current="step"/);
  assert.doesNotMatch(html, /uppercase|tracking-\[/, "TASTE: ingen små versaler");
  assert.equal(attackStoryText(line as never, cast, i18n.getFixedT("da")), "Whitfield holder hele vejen til mål, 12 minutter og 4 sekunder foran feltet!");
});

test("#8045: filmens linjer fra en afviklet etape, flettet ind i referatet efter km", () => {
  const fx = JSON.parse(readFileSync(new URL("../../../../backend/lib/raceAttackStory8045.fixture.json", import.meta.url), "utf8"))["summit-front-group-splinters"];
  const lines = attackStoryFilmLines(fx.events, { timelineVersion: fx.timeline_version, climbs: fx.climbs, distanceKm: fx.distance_km, mine: new Set(["r38"]) });
  assert.ok(lines.length > 0);
  assert.ok(lines.some((l) => l.phase === "held" && l.mineIds.includes("r38")));
  const story = [{ kind: "formed", km: 12 }, { kind: "finish", km: fx.distance_km }];
  const merged = reportLinesWithAttackStory(story, lines);
  assert.equal(merged[0].kind, "formed");
  assert.equal(merged.at(-1)!.kind, "finish", "målet står sidst på samme km");
  for (let i = 1; i < merged.length; i += 1) assert.ok(merged[i].km >= merged[i - 1].km);
  assert.deepEqual(attackStoryFilmLines(fx.events, { timelineVersion: 1, climbs: fx.climbs }), []);
});

const settings = { timelineVersion: 2, climbs: [{ name: "Hill", crest_km: 90, length_km: 10 }], distanceKm: 90 };
const launch = { type: "finale_attack", km: 90, params: { rider_ids: ["a", "b", "c", "d", "e", "m"], exact_km: 81.5, exact_time: null } };

const early = { type: "attack_story", km: 25, params: { phase: "started", rider_id: "m",
  reference_group_id: "peloton-0", group_id: "solo-1", exact_km: 21, exact_time: 210 } };

test("#8846: tidlig stigning, unavngiven top og flad vej bruger kun eksisterende tekst på alle sprog", async () => {
  const hill = { name: "Ridge", crest_km: 25, length_km: 5 };
  for (const lng of LANGS) {
    const t = (await i18nFor(lng)).getFixedT(lng, "races");
    const named = attackStoryFilmLines([early], { ...settings, climbs: [...settings.climbs, hill] })[0];
    assert.match(attackStoryText(named, cast, t), /Ridge/);
    for (const climbs of [[], [{ ...hill, name: null }], [{ ...hill, crest_km: 20 }]]) {
      for (const count of [1, 2]) {
        const events = [early, { ...early, params: { ...early.params, rider_id: "b" } }].slice(0, count);
        const lines = attackStoryFilmLines(events, { ...settings, climbs });
        assert.equal(lines.length, 1);
        const names = count === 1 ? "Maes" : t("stagePageV2.story.group.riders", { count });
        const text = attackStoryText(lines[0], cast, t);
        assert.equal(text, t("stagePageV2.story.line.attack", { names, count }));
        assert.ok(text.includes(names) && !text.includes("{"));
      }
    }
  }
});

test("#8846: gruppelinjen venter på bevis, følger begge seere og spoler før samlingen", () => {
  const events = [
    { type: "stage_start", km: 0, params: { distance_km: 90, field_count: 7, exact_time: 0 } }, early,
    { type: "gap_update", km: 25, params: { group_id: "solo-1", exact_time: 250, gap_seconds: 0 } },
    { type: "gap_update", km: 25, params: { group_id: "peloton-0", exact_time: 254, gap_seconds: 4 } },
    { type: "group_merged", km: 25, params: { group_id: "solo-1", into_group_id: "peloton-0", rider_ids: ["m"], exact_time: 260 } },
    { type: "finish", km: 90, params: { exact_time: 900, top: [{ rider_id: "b", rank: 1 }] } },
  ];
  const story = asStory(buildRaceStory({ events, timelineVersion: 2 }));
  assert.ok(story);
  const frames = wholeStageFrames(story);
  for (const mine of [new Set(["m"]), new Set(["b"])]) {
    const corrections: AttackGroupFrame[] = [];
    const lines = attackStoryFilmLines(events, { ...settings, mine, onGroups: (f) => corrections.push(f) });
    const at = (km: number, time?: number): ReturnType<typeof replayGroupsAt> => {
      const groups = replayGroupsAt(story, frames, km, { ...cast, mine, finishers: [] });
      return mod.attackGroupsAt(story, groups, corrections, km, time, mine);
    };
    assert.equal(at(20)[0].size, 7);
    assert.deepEqual(at(21), []);
    assert.deepEqual(at(25, 250), []);
    assert.equal(at(25)[0].size, 7);
    const measured = at(25, 254);
    assert.deepEqual(measured.map((g) => [g.groupId, g.size, g.gapS]), [["peloton-0", 6, 4], ["solo-1", 1, 0]]);
    assert.deepEqual(measured[1].mine, mine.has("m") ? ["m"] : []);
    assert.deepEqual(at(21), []);
    assert.deepEqual(at(25, 254), measured);
    assert.deepEqual(lines.map((l) => [l.phase, l.km]), [["started", 21], ["checkpoint", 25], ["caught", 25]]);
    const report = reportLinesWithAttackStory([{ kind: "joined", km: 24, kmTo: 25, time: 259 }], lines);
    assert.deepEqual(mod.atAttackCursor(report, lines[1]), lines.slice(0, 2));
  }
});

test("#8846: tilbagespoling genskaber gruppen ved målingen efter sent angreb eller angrebssplit", () => {
  const params = { source_group_id: "peloton-0", group_id: "solo-1", exact_km: 82, exact_time: 820 };
  for (const event of [
    { type: "finale_attack", km: 82, params: { ...params, kind: "late_attack", rider_id: "m" } },
    { type: "peloton_splits", km: 82, params: { ...params, cause: "attack", gap_seconds: -2, rider_ids: ["m"] } },
  ]) {
    const events = [
      { type: "stage_start", km: 0, params: { distance_km: 90, field_count: 7, exact_time: 0 } }, event,
      { type: "gap_update", km: 85, params: { group_id: "solo-1", exact_time: 850, gap_seconds: 0 } },
      { type: "gap_update", km: 85, params: { group_id: "peloton-0", exact_time: 854, gap_seconds: 4 } },
      { type: "group_merged", km: 85, params: { group_id: "solo-1", into_group_id: "peloton-0", rider_ids: ["m"], exact_time: 860 } },
    ];
    const story = asStory(buildRaceStory({ events, timelineVersion: 2 }));
    assert.ok(story);
    const corrections: AttackGroupFrame[] = [];
    attackStoryFilmLines(events, { ...settings, onGroups: (f) => corrections.push(f) });
    const original = replayGroupsAt(story, wholeStageFrames(story), 85, { ...cast, finishers: [] });
    const measured = mod.attackGroupsAt(story, original, corrections, 85, 854, cast.mine);
    assert.deepEqual(measured.find((g) => g.groupId === "solo-1")?.mine, ["m"]);
    assert.equal(measured.find((g) => g.groupId === "peloton-0")?.gapS, 4);
  }
});

test("#8846: toppen kan ikke placere angriberen bag sin egen passage", () => {
  const events = [
    { type: "stage_start", km: 0, params: { distance_km: 90, field_count: 7, exact_time: 0 } }, early,
    { type: "gap_update", km: 25, params: { group_id: "solo-1", exact_time: 250, gap_seconds: 0 } },
    { type: "gap_update", km: 25, params: { group_id: "peloton-0", exact_time: 254, gap_seconds: 4 } },
    { type: "kom_passage", km: 25, params: { exact_time: 250, top: [{ rider_id: "m" }] } },
  ];
  const story = asStory(buildRaceStory({ events, timelineVersion: 2 }));
  assert.ok(story);
  const corrections: AttackGroupFrame[] = [];
  attackStoryFilmLines(events, { ...settings, onGroups: (f) => corrections.push(f) });
  const [line] = v6SplitLines(mod.attackCheckpoints(story, corrections), cast.mine);
  assert.equal(line.firstId, "m");
  assert.equal(line.myGap, null);
});

test("#8846: en rytter, der er tilbage i sin gruppe, når den passerer toppen, fjerner ikke mellemtiden", () => {
  // "a" er alene foran feltet, da udbruddet passerer. Feltet henter ham på toppen, så dér passer mellemtiden.
  const events = [
    { type: "stage_start", km: 0, params: { distance_km: 90, field_count: 7, exact_time: 0 } },
    { type: "breakaway_formed", km: 10, params: { group_id: "breakaway-0", rider_ids: ["b"], exact_km: 10, exact_time: 100 } },
    { ...early, params: { ...early.params, rider_id: "a" } },
    { type: "group_merged", km: 25, params: { group_id: "solo-1", into_group_id: "peloton-0", rider_ids: ["a"], exact_time: 330 } },
    { type: "gap_update", km: 25, params: { group_id: "breakaway-0", exact_time: 250, gap_seconds: 0 } },
    { type: "gap_update", km: 25, params: { group_id: "peloton-0", exact_time: 330, gap_seconds: 80 } },
    { type: "kom_passage", km: 25, params: { exact_time: 250, top: [{ rider_id: "b" }] } },
  ];
  const story = asStory(buildRaceStory({ events, timelineVersion: 2 }));
  assert.ok(story);
  const corrections: AttackGroupFrame[] = [];
  attackStoryFilmLines(events, { ...settings, onGroups: (f) => corrections.push(f) });
  assert.ok(corrections.some((f) => f.km < 25 && f.riders.some((r) => r.id === "a")), "filmen kender rykket før toppen");
  const [today] = v6SplitLines(story, cast.mine);
  assert.equal(today.myGap?.gapS, 80);
  assert.deepEqual(v6SplitLines(mod.attackCheckpoints(story, corrections), cast.mine)[0], today);
});

test("#8045: på et bjergmål er tiden på toppen resultatlistens, også når et angreb holder hjem", () => {
  const events = [
    { type: "stage_start", km: 0, params: { distance_km: 90, field_count: 3, exact_time: 0 } },
    { type: "attack_story", km: 90, params: { phase: "started", rider_id: "a",
      reference_group_id: "peloton-0", group_id: "solo-1", exact_km: 85, exact_time: 850 } },
    { type: "gap_update", km: 90, params: { group_id: "solo-1", exact_time: 900, gap_seconds: 0 } },
    { type: "gap_update", km: 90, params: { group_id: "peloton-0", exact_time: 920, gap_seconds: 20 } },
    { type: "kom_passage", km: 90, params: { exact_time: 900, top: [{ rider_id: "a" }] } },
    { type: "finish", km: 90, params: { exact_time: 900, top: [{ rider_id: "a", rank: 1, gap: 0 }] } },
  ];
  const results = [{ rider_id: "a", rank: 1, gap_s: 0 }, { rider_id: "b", rank: 2, gap_s: 20 }, { rider_id: "m", rank: 3, gap_s: 20 }];
  const story = asStory(buildRaceStory({ events, timelineVersion: 2, results, startlist: ["a", "b", "m"] }));
  assert.ok(story);
  const frames: AttackGroupFrame[] = [];
  const lines = attackStoryFilmLines(events, { ...settings, onGroups: (f) => frames.push(f) });
  assert.deepEqual(lines.map((l) => [l.phase, l.at, l.gap_seconds]), [["started", null, null], ["held", "finish", 20]]);
  assert.ok(frames.length, "filmen kender angriberens gruppe undervejs");
  const [top] = v6SplitLines(mod.attackCheckpoints(story, frames), cast.mine);
  assert.deepEqual([top.km, top.riderIds, top.myGap?.gapS], [90, ["a"], 20]);
});

test("#8846: spoling frem og tilbage viser samme forsøg, før det afgøres. Seeren ændrer ikke hændelserne", () => {
  const events = [launch, { type: "peloton_splits", km: 90, params: { rider_ids: ["a"], group_id: "g", source_group_id: "peloton-0", gap_seconds: -5, exact_km: 84.5, exact_time: 456 } }];
  const a = attackStoryFilmLines(events, { ...settings, mine: cast.mine });
  const b = attackStoryFilmLines(events, { ...settings, mine: new Set(["b"]) });
  assert.deepEqual(a.map((l) => ({ ...l, mineIds: [] })), b.map((l) => ({ ...l, mineIds: [] })));
  assert.deepEqual(a[0].rider_ids, launch.params.rider_ids);
  assert.deepEqual([81, 81.5, 85, 82, 80].map((km) => v6VisibleLines(a, km).map((l) => l.phase)),
    [[], ["started"], ["started", "away"], ["started"], []]);
  assert.deepEqual(v6VisibleLines(a, 82), attackStoryFilmLines([launch], { ...settings, mine: cast.mine }));
});

test("#6350: på filmens ur flyttes en angriber først, når hans egen tid er nået, også når en anden er længere fremme", () => {
  const row = (groupId: string, riderIds: string[], size: number, extra = {}) => ({ groupId, riderIds, size, km: 91, gapS: 0, front: false, peloton: false, mine: [], ...extra });
  const rows = [row("breakaway-0", ["a", "b"], 2, { front: true }), row("peloton-0", [], 18, { gapS: 60, km: 90, peloton: true, includesRest: true })];
  const a = { id: "a", mine: "solo-1", ref: "breakaway-0" }, p = { id: "p", mine: "solo-2", ref: "peloton-0" };
  // Loggen står i kilometerens rækkefølge: feltets angriber (km 90) kommer før udbruddets (km 91), men er der senere.
  const frames: AttackGroupFrame[] = [
    { km: 90, time: 5000, riders: [p] }, { km: 91, time: 4900, riders: [p, a] },
    { km: 92, time: 4980, riders: [p, { ...a, mineGap: 0 }] }, { km: 92, time: 4990, riders: [p, { ...a, mineGap: 0, refGap: 9 }] },
    { km: 93, time: 5100, riders: [p] },
  ];
  const at = (time: number, mine: string[] = []) => mod.attackGroupsNow(rows, frames, { time, km: 91, mine: new Set(mine) })
    .map((g) => [g.groupId, g.size, g.gapS, g.mine]);
  const together = [["breakaway-0", 2, 0, []], ["peloton-0", 18, 60, []]];
  assert.deepEqual(at(4899), together);
  assert.deepEqual(at(4900), together, "afstanden er ikke målt endnu, så han står stadig i gruppen, og ingen forsvinder fra listen");
  assert.deepEqual(at(4980), together, "kun den ene af de to grupper er målt");
  assert.deepEqual(at(4990, ["a"]), [["breakaway-0", 1, 9, []], ["peloton-0", 18, 60, []], ["solo-1", 1, 0, ["a"]]]);
  assert.deepEqual(at(5000), [["breakaway-0", 1, 9, []], ["peloton-0", 18, 60, []], ["solo-1", 1, 0, []]], "feltets angriber er kørt, men ikke målt");
  assert.deepEqual(at(5100), together, "han er tilbage i gruppen");
  // Uden en tid i loggen gælder hans egen gruppes passage af stedet, ikke frontens.
  const untimed = (km: number, rider: AttackGroupFrame["riders"][number]) => mod.attackGroupsNow(rows, [{ km, time: null, riders: [{ ...rider, mineGap: 50, refGap: 60 }] }], { time: 9999, km: 91, mine: new Set() }).length;
  assert.deepEqual([untimed(90.01, p), untimed(90, p), untimed(91.01, a), untimed(91, a)], [2, 3, 2, 3]);
});

test("#6350: på et rigtigt løb står alle ryttere på listen hele vejen op, også når loggen mangler angriberens tid", () => {
  const fx = JSON.parse(readFileSync(new URL("../../../../backend/lib/raceAttackStory8045.fixture.json", import.meta.url), "utf8"))["summit-eight-orders"];
  const story = asStory(buildRaceStory({ events: fx.events, timelineVersion: fx.timeline_version, results: [], startlist: [] } as never))!;
  const frames: AttackGroupFrame[] = [];
  attackStoryFilmLines(fx.events, { timelineVersion: fx.timeline_version, climbs: fx.climbs, distanceKm: fx.distance_km, onGroups: (frame) => frames.push(frame) });
  assert.ok(frames.some((f) => f.time == null), "to af angrebene har et sted, men ingen tid");
  const clock = v6FilmClock(story, fx.events)!, cast = { nameOf: (id: string) => id, mine: new Set<string>(), rankOf: () => null, finishers: [] };
  const riders = (groups: ReturnType<typeof replayGroupsAt>) => groups.reduce((sum, g) => sum + (g.size ?? 0), 0);
  const times = new Set([...frames.flatMap((f) => [f.time ?? clock.timeAt(f.km)]), ...Array.from({ length: 140 }, (_, i) => clock.timeAt(126 + i / 10))]);
  for (const time of times) {
    const groups = clock.groupsAt(time, cast), told = mod.attackGroupsNow(groups, frames, { time, km: clock.kmAt(time), mine: cast.mine });
    assert.equal(riders(told), riders(groups), `ryttere på listen ved ${time.toFixed(1)}`);
  }
});

test("#8846 #8828: en dokumenteret ny gruppe vises først med afstand ved målingen", () => {
  const start = { type: "attack_story", km: 85, params: { phase: "started", rider_id: "a", attack_id: "try-a",
    source: "long_attack_7884", exact_km: 82, exact_time: 400, reference_group_id: "peloton-0", group_id: "g" } };
  const measurement = [
    { type: "gap_update", km: 85, params: { group_id: "g", exact_time: 460 } },
    { type: "gap_update", km: 85, params: { group_id: "peloton-0", exact_time: 465 } },
  ];
  const contact = { type: "group_merged", km: 90, params: { group_id: "g", into_group_id: "peloton-0",
    rider_ids: ["a"], exact_km: 89, exact_time: 490 } };
  const film = attackStoryFilmLines([start, ...measurement, contact], settings);
  assert.deepEqual([82, 85, 89, 85, 82].map((km) => v6VisibleLines(film, km).map((l) => l.phase)), [
    ["started"], ["started", "checkpoint"], ["started", "checkpoint", "caught"], ["started", "checkpoint"], ["started"],
  ]);
  assert.deepEqual(v6VisibleLines(film, 85), attackStoryFilmLines([start, ...measurement], settings));
  assert.deepEqual(v6VisibleLines(film, 82), attackStoryFilmLines([start], settings));
});

test("#8846: egen plus tre, resten under egen udfoldning uden at flytte filmen", async () => {
  const i18n = await i18nFor("en");
  const [line] = attackStoryFilmLines([launch], { ...settings, mine: cast.mine });
  const noRank = { ...cast, rankOf: () => { throw Error("future rank"); } };
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(AttackStoryReportLine, {
    line, current: true, cast: noRank,
    kmLabel: "km 81.5", onJump() {},
  })));
  const [shown, rest] = html.split("<details");
  assert.match(shown, /Maes.*Whitfield.*Ramírez.*Pereira/);
  assert.doesNotMatch(shown, /Roussel|Lozano|0:00|<summary/);
  assert.match(rest, /<summary.*and 2 others.*Roussel.*Lozano/);
  assert.match(shown, /<\/button>/);
  assert.doesNotMatch(rest, /<button/);
});

test("#8846: ingen lånte hold, gættede navne eller skjulte ryttere uden navn", async () => {
  const teamOf = mod.attackTeams([
    { result_type: "stage", stage_number: 1, rider_id: "a", team_name: "A" },
    { result_type: "stage", stage_number: 2, rider_id: "b", team_name: "B" },
    { result_type: "stage", stage_number: 1, rider_id: "c", team_name: "C" },
    { result_type: "stage", stage_number: 1, rider_id: "c", team_name: "D" },
    { result_type: "stage", stage_number: 1, rider_id: "d", team_id: "h", team: { id: "h", name: "E" } },
    { result_type: "stage", stage_number: 1, rider_id: "e", team_id: "i", rider: { team: { id: "j", name: "F" } } },
  ], 1, true);
  assert.deepEqual(["a", "b", "c", "d", "e"].map(teamOf), ["A", null, null, "E", null]);
  const i18n = await i18nFor("en");
  const [line] = attackStoryFilmLines([{ ...launch, params: { ...launch.params, rider_ids: ["x", "a", "b", "c", "d"] } }], settings);
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(AttackStoryReportLine, {
    line, current: false, cast: { ...cast, teamOf }, kmLabel: "km 81.5", onJump() {},
  })));
  assert.match(html, /5 riders.*A rider.*Whitfield.*Ramírez.*<details.*Pereira.*Roussel/);
  assert.doesNotMatch(html, />x<|>B<|>C<|>D<|>F</);
});

function filmReport(log: Array<{ type: string; km: number; params: Record<string, unknown> }>) {
  const events = [{ type: "stage_start", km: 0, params: { distance_km: settings.distanceKm } }, ...log];
  const story = asStory(buildRaceStory({ events, timelineVersion: settings.timelineVersion }));
  assert.ok(story);
  const frames: AttackGroupFrame[] = [];
  const attack = attackStoryFilmLines(events, { ...settings, onGroups: (f) => frames.push(f) });
  const lines = curateMoments(mod.attackReportSource(story, attack, events), { ...cast, finishers: [] });
  const splits = v6SplitLines(mod.attackCheckpoints(story, frames), cast.mine);
  return reportLinesWithAttackStory(v6WithSplitLines(lines, splits), attack);
}

test("#8846: den faktiske toppassage står før det kendte hul og samlingen på samme kilometer", () => {
  const events = [early,
    { type: "kom_passage", km: 25, params: { exact_time: 250, top: [{ rider_id: "m", rank: 1 }] } },
    { type: "gap_update", km: 25, params: { group_id: "solo-1", exact_time: 250, gap_seconds: 0 } },
    { type: "gap_update", km: 25, params: { group_id: "peloton-0", exact_time: 254, gap_seconds: 4 } },
    { type: "group_merged", km: 25, params: { group_id: "solo-1", into_group_id: "peloton-0", rider_ids: ["m"], exact_time: 260 } },
  ];
  const lines = filmReport(events).filter((l) => l.km === 25);
  assert.deepEqual(lines.map((l) => mod.isAttackStoryLine(l) ? [l.phase, l.known_time] : [l.kind, l.time]),
    [["splitTime", 250], ["checkpoint", 254], ["caught", 260]]);
  const measured = lines.find(mod.isAttackStoryLine);
  assert.ok(measured);
  assert.deepEqual(mod.atAttackCursor(lines, measured), lines.slice(0, 2));
  // Et præcist klik må hverken hente en senere melding eller en uden klokkeslæt.
  const cursor = { km: 35, known_time: 41 };
  const observations = [
    { kind: "early", km: 34 }, { kind: "splitTime", km: 35, time: 41 },
    { kind: "unknown", km: 35 }, { kind: "gap", km: 35, time: 41, known_time: 47 },
  ];
  assert.deepEqual(mod.atAttackCursor(observations, cursor), observations.slice(0, 2));
  assert.deepEqual(mod.atAttackCursor(observations, null), observations);
});

test("#8045: samme kendte tid i mål giver rækkefølge efter rytternes egne tider, og vinderen står sidst", () => {
  const line = (phase: string, time: number) => ({ id: phase + time, kind: "attackStory", phase, km: 90, kmTo: null, time, known_time: 977 });
  const attack = [line("caught", 977), line("held", 966), line("held", 876)] as never as AttackStoryLine[];
  const merged = reportLinesWithAttackStory([{ kind: "splitTime", km: 90, time: 757 }, { kind: "finish", km: 90, time: 757 }], attack);
  assert.deepEqual(merged.map((l) => [l.kind, l.time]), [["splitTime", 757], ["attackStory", 876], ["attackStory", 966], ["attackStory", 977], ["finish", 757]]);
});

test("#8846: det samlede referat gentager ikke afsættet som et split uden ur", () => {
  const change = { type: "peloton_splits", km: 21, params: { cause: "attack", source_group_id: "peloton-0",
    group_id: "solo-1", rider_ids: ["m"], gap_seconds: -3 } };
  const lines = filmReport([change, early]);
  assert.deepEqual(lines.map((l) => [l.kind, l.time]), [["attackStory", 210]]);
});

test("#8846: ved lige store grupper er feltet nærmest fronten i både referat og gruppelinje", () => {
  const events = [
    { type: "stage_start", km: 0, params: { distance_km: 90, field_count: 20, exact_time: 0 } },
    { type: "peloton_splits", km: 20, params: { cause: "other", source_group_id: "peloton-0",
      group_id: "solo-1", rider_ids: Array.from({ length: 9 }, (_, i) => "r" + i), gap_seconds: 0, exact_time: 200 } },
    early,
    { type: "gap_update", km: 25, params: { group_id: "solo-1", exact_time: 250, gap_seconds: 0 } },
    { type: "gap_update", km: 25, params: { group_id: "peloton-0", exact_time: 254, gap_seconds: 4 } },
  ];
  const story = asStory(buildRaceStory({ events, timelineVersion: 2 }));
  assert.ok(story);
  const frames: AttackGroupFrame[] = [];
  const lines = attackStoryFilmLines(events, { ...settings, onGroups: (f) => frames.push(f) });
  const original = replayGroupsAt(story, wholeStageFrames(story), 25, { ...cast, finishers: [] });
  const earlyRows = mod.attackGroupsAt(story, original, [], 25, 250, cast.mine);
  assert.deepEqual(earlyRows.map(g => g.groupId), ["solo-1"]);
  assert.deepEqual(mod.attackGroupsAt(story, original, [], 25, 254, cast.mine), original);
  assert.deepEqual(mod.attackGroupsAt(story, original, [], 25, null, cast.mine), original);
  assert.deepEqual(mod.attackGroupsAt(story, original, [], 26, 250, cast.mine), original);
  const groups = mod.attackGroupsAt(story, original, frames, 25, 254, cast.mine);
  assert.deepEqual(groups.map((g) => g.size), [10, 10]);
  assert.equal(groups.find((g) => g.peloton)?.groupId, "solo-1");
  assert.equal(lines.find((l) => l.phase === "checkpoint")?.group, "group");
});

test("#8846: et sent angreb efter toppen bevares én gang i det samlede referat", () => {
  const log = Array.from({ length: 12 }, (_, i) => ({ type: "finale_attack", km: i + 1,
    params: { rider_id: "a", direction: "descent", exact_time: 10 * (i + 1) } }));
  const late = { type: "finale_attack", km: 88, params: { kind: "late_attack", rider_id: "m",
    source_group_id: "chase", group_id: "solo-1", exact_km: 88, exact_time: 880 } };
  const events = [...log, late];
  const story = asStory(buildRaceStory({ events, timelineVersion: 2 }));
  assert.ok(story);
  const attack = attackStoryFilmLines(events, { ...settings, climbs: [{ name: "Ridge", crest_km: 70, length_km: 5 }] });
  const usual = curateMoments(mod.attackReportSource(story, attack, events), { ...cast, finishers: [] });
  const report = reportLinesWithAttackStory(usual, attack);
  assert.equal(attack.length, 1);
  assert.equal(attack[0].climb_name, null);
  assert.deepEqual(report.filter((line) => line.km === 88), attack);
  const summary = buildReport(story, mod.attackSummaryLines(usual, attack), { ...cast, finishers: [] });
  assert.deepEqual(summary.filter((s) => s.key === "attack").map((s) => s.params.names), ["Maes"]);
});

test("#8045: et angreb på en nedkørsel siger, hvem der angriber, aldrig en gevinst i samme øjeblik", () => {
  const events = [{ type: "finale_attack", km: 88, params: { kind: "descent", direction: "descent", rider_ids: ["a", "b"],
    group_id: "g", exact_km: 86, exact_time: 860, gained_seconds: 10 } }];
  const story = asStory(buildRaceStory({ events, timelineVersion: 2 }));
  assert.ok(story);
  const today = curateMoments(story, { ...cast, finishers: [] });
  assert.deepEqual(today.map((l) => [l.kind, l.km, l.data.gain]), [["attack", 86, 10]], "sådan siger filmen det i dag");
  const usual = curateMoments(mod.attackReportSource(story, [], events), { ...cast, finishers: [] });
  assert.deepEqual(usual, today.map((l) => ({ ...l, data: { ...l.data, gain: null } })), "samme linje uden gevinsten");
  const summary = buildReport(story, mod.attackSummaryLines(usual, []), { ...cast, finishers: [] });
  assert.deepEqual(summary.map((s) => s.key), ["attack"], "teksten under filmen heller ikke");
});

test("#8846: et manglende sted bliver ikke til et angreb ved km nul i det fulde referat", () => {
  const missing = JSON.parse('{"type":"finale_attack","km":null,"params":{"kind":"late_attack","rider_id":"a","exact_km":null,"exact_time":400}}');
  assert.deepEqual(filmReport([missing]), []);
  for (const valid of [{ ...missing, km: 0 }, { ...missing, params: { ...missing.params, exact_km: 0 } }]) {
    const report = filmReport([valid]);
    assert.deepEqual(report.map((l) => [l.kind, l.km, l.time]), [["attack", 0, 400]]);
    assert.deepEqual(filmReport([missing, valid]), report);
  }
  const real = { ...missing, params: { ...missing.params, exact_km: 81 } };
  assert.deepEqual(filmReport([missing, real]).map((l) => [l.kind, l.km]), [["attackStory", 81]]);
});

test("#8846: referatet bruger begge passageure til rækkefølgen og kun rytterens eget på linjen", () => {
  const start = { type: "attack_story", km: 81, params: { phase: "started", rider_id: "a", exact_time: 400,
    reference_group_id: "peloton-0", group_id: "g" } };
  const log = [start,
    { type: "gap_update", km: 85, params: { group_id: "g", exact_time: 500 } },
    { type: "finale_attack", km: 85, params: { rider_id: "b", exact_km: 85, exact_time: 502 } },
    { type: "gap_update", km: 85, params: { group_id: "peloton-0", exact_time: 504 } },
    { type: "group_merged", km: 85, params: { group_id: "g", into_group_id: "peloton-0", rider_ids: ["a"], exact_time: 520 } },
  ];
  const attacks = (events: typeof log) => filmReport(events).filter(mod.isAttackStoryLine);
  const full = attacks(log);
  assert.deepEqual(full.map((l) => [l.phase, l.time, l.known_time]), [
    ["started", 400, 400], ["started", 502, 502], ["checkpoint", 500, 504], ["caught", 520, 520],
  ]);
  for (const n of [1, 2, 3, 4, 5, 4, 3, 2, 1]) {
    assert.deepEqual(attacks(log.slice(0, n)), full.filter((l) => l.known_time! <= log[n - 1].params.exact_time));
  }
  assert.deepEqual(v6VisibleLines(full, 81), attacks([start]));
});

test("#8846: en indhentning uden ur får ingen anden linje med førerens tid", () => {
  const start = { type: "finale_attack", km: 82, params: { kind: "late_attack", rider_id: "a",
    source_group_id: "peloton-0", group_id: "g", exact_km: 82, exact_time: 400, gained_seconds: 4 } };
  const merge = { type: "group_merged", km: 86, params: { group_id: "g", into_group_id: "peloton-0",
    rider_ids: ["a"], exact_km: 86 } };
  const passage = { type: "gap_update", km: 90, params: { group_id: "peloton-0", gap_seconds: 0, exact_time: 510 } };
  const prefix = filmReport([start, merge]);
  assert.deepEqual(prefix.map((l) => [l.kind, l.time]), [["attackStory", 400], ["attackStory", null]]);
  assert.deepEqual(v6VisibleLines(filmReport([start, merge, passage]), 86), prefix);
  const other = { ...merge, params: { ...merge.params, group_id: "h", rider_ids: ["b"] } };
  const joins = filmReport([start, merge, other, passage]).flatMap((l) => l.kind === "joined" ? [l.riderIds] : []);
  assert.deepEqual(joins, [["b"]]);
});

test("#8846: referatet genindsætter ikke udgåede angribere i et samtidigt forsøg", () => {
  for (const end of [{ type: "incident", km: 81, params: { rider_id: "a", outcome: "abandoned" } },
    { type: "outside_time_limit", km: 81, params: { rider_ids: ["a"] } }]) {
    const active = filmReport([end, launch]).filter((l) => l.kind === "attack" || mod.isAttackStoryLine(l));
    assert.equal(active.length, 1);
    assert.ok(mod.isAttackStoryLine(active[0]));
    assert.deepEqual(active[0].rider_ids, launch.params.rider_ids.slice(1));
    const alone = { ...launch, params: { ...launch.params, rider_ids: ["a"] } };
    assert.ok(!filmReport([end, alone]).some((l) => l.kind === "attack" || mod.isAttackStoryLine(l)));
  }
});

test("#8846: en senere førertid må ikke gentage et forsøg uden ur i det fulde referat", () => {
  const passage = { type: "gap_update", km: 87, params: { group_id: "peloton-0", gap_seconds: 0, exact_time: 460 } };
  const split = { type: "peloton_splits", km: 83, params: { cause: "attack", source_group_id: "peloton-0",
    group_id: "g", gap_seconds: -10, rider_ids: ["a"], exact_km: 83 } };
  for (const event of [launch, split]) {
    const prefix = filmReport([event]);
    const full = filmReport([event, passage]);
    assert.deepEqual(prefix.map((line) => [line.kind, line.time]), [["attackStory", null]]);
    assert.deepEqual(v6VisibleLines(full, 84), prefix);
  }
});

test("#8846: referatet skelner et bevaret forspring fra et forsøg, også uden nye angrebslinjer", () => {
  const held = { type: "finale_attack", km: 90, params: { kind: "carried_gap_held", group_id: "g", rider_ids: ["a"] } };
  assert.deepEqual(filmReport([held]), []);
  const elsewhere = { ...launch, params: { rider_id: "a", exact_km: 77 } };
  const other = { ...launch, params: { rider_id: "z", direction: "descent", exact_km: 81.5, exact_time: 420 } };
  const lines = filmReport([elsewhere, launch, other, held]);
  assert.deepEqual(lines.map((line) => [line.kind, line.km]), [["attack", 77], ["attackStory", 81.5], ["attack", 81.5]]);
});

test("#8846: et samlet højdepunkt følger efter angrebet, når slutpunktet ligger senere", () => {
  const split = (km: number, id: string) => ({ type: "peloton_splits", km, params: {
    source_group_id: "peloton-0", group_id: "g-" + id, rider_ids: [id], gap_seconds: 4, exact_km: km,
  } });
  const attack = { ...launch, params: { rider_id: "a", exact_km: 85 } };
  const lines = filmReport([split(84, "b"), attack, split(86, "c")]);
  assert.deepEqual(lines.map((l) => [l.kind, lineDisplayKm(l)]), [["attackStory", 85], ["split", 86]]);
  assert.deepEqual(v6VisibleLines(lines, 85).map((l) => l.kind), ["attackStory"]);
});

test("#8846: den fulde kilde fra #8812 har ikke et offentligt startstempel på sidste stigning", () => {
  const events = ATTACK_STORY_8045_EVENTS;
  assert.ok(events.some((e) => e.type === "finale_attack" && e.params.kind === "stage_decided"));
  const lines = attackStoryFilmLines(events, { timelineVersion: 2, climbs: ATTACK_STORY_8045_PROFILE.climbs, distanceKm: ATTACK_STORY_8045_PROFILE.distance_km });
  // Ingen kom helt fri. De to, der delvist lykkedes, har starten fra opgaven og ingen tid; de andre står som mislykkede forsøg dér, hvor det blev afgjort.
  assert.deepEqual(lines.map((l) => [l.phase, l.cause]), ["started", "started", "failed", "dropped", "failed", "failed", "partly", "partly"].map((phase) => [phase, phase === "dropped" ? "out_of_strength" : null]));
});

test("#8846: det samme dokumenterede split står kun én gang uden at skjule et andet", () => {
  const event = { type: "peloton_splits", km: 83, params: { cause: "attack", source_group_id: "peloton-0", group_id: "g", gap_seconds: -10, rider_ids: ["a"], exact_km: 83, exact_time: 620 } };
  const other = { ...event, params: { ...event.params, source_group_id: "g", group_id: "h", gap_seconds: 3, rider_ids: ["a", "b"] } };
  const lines = filmReport([event, other]);
  assert.deepEqual(lines.map((l) => l.kind), ["split", "attackStory"]);
  assert.equal(lines[0].kind, "split");
  assert.deepEqual(lines[0].riderIds, ["a", "b"]);
});

test("#8045: kom angriberen i mål før gruppen, siger filmen heller ikke, at de blev samlet på stregen", () => {
  const joined = (rider_ids: string[], km: number) => ({ type: "group_merged", key: "story.groups_joined", km, race_time_s: 9000, time_source: "event",
    importance: "detail", data: { group_id: "solo-1", into_group_id: "peloton-0", rider_ids, exact_km: km, exact_time: 9000 } });
  const start = { phase: "started", km: 85, time: 8000, rider_ids: ["a"] } as never as AttackStoryLine;
  const kept = (moment: unknown, attack: AttackStoryLine[]) => mod.attackReportSource({ distance_km: 120, moments: [moment] } as never, attack).moments.length;
  assert.equal(kept(joined(["a"], 120), [start]), 0);
  assert.equal(kept(joined(["a"], 120), []), 1, "uden et angreb er linjen som i dag");
  assert.equal(kept(joined(["a", "b"], 120), [start]), 1, "b har ingen egen linje");
  assert.equal(kept(joined(["a"], 100), [start]), 1, "på vejen er samlingen sand");
});

test("#8045: afstanden undervejs følger kun de tidlige angreb, som filmen selv viser", () => {
  const at = (type: string, km: number, params: Record<string, unknown>) => ({ type, km, params: { ...params, exact_km: km, exact_time: km * 100 } });
  const attack = (km: number, rider: string, group: string) => at("finale_attack", km, { direction: "descent", rider_ids: [rider], group_id: group, gained_seconds: 8 });
  const gaps = (km: number, rows: Record<string, number>) => Object.entries(rows).map(([group_id, gap_seconds]) => ({ type: "gap_update", km, params: { group_id, gap_seconds, exact_km: km, exact_time: km * 100 + gap_seconds } }));
  const events = [at("stage_start", 0, { distance_km: 100, field_count: 20 }), attack(30, "a", "attack-1"), attack(31, "b", "attack-2"),
    ...gaps(40, { "attack-1": 0, "attack-2": 5, "peloton-0": 20 }),
    at("group_merged", 60, { group_id: "attack-1", into_group_id: "peloton-0", rider_ids: ["a"] })];
  const shown = (km: number, id: string, kind = "attack", kmTo: number | null = null) => ({ kind, km, kmTo, riderIds: [id] });
  const opts = { timelineVersion: 2, distanceKm: 100, mine: new Set(["a"]) };
  const lines = mod.earlyAttackFilmLines(events, [shown(30, "a")] as never, opts);
  assert.deepEqual(lines.map((l) => [l.phase, l.km, l.gap_seconds, l.rider_ids.join(), l.mineIds.join()]), [["checkpoint", 40, 20, "a", "a"], ["caught", 60, null, "a", "a"]]);
  assert.deepEqual(mod.earlyAttackFilmLines(events, [], opts), [], "uden linjen om angrebet er der intet at følge");
  assert.deepEqual(mod.earlyAttackFilmLines(events, [shown(30, "a"), shown(59, "a", "caught", 61)] as never, opts).map((l) => l.phase), ["checkpoint"], "indhentningen står der allerede");
  // Står den der kun for en af dem, nævner linjen de andre.
  const both = events.map((e) => ((e.params as { rider_ids?: string[] }).rider_ids?.includes("a") ? { ...e, params: { ...e.params, rider_ids: ["a", "c"] } } : e));
  const pair = { ...shown(30, "a"), riderIds: ["a", "c"] };
  const caught = mod.earlyAttackFilmLines(both, [pair, shown(59, "a", "caught", 61)] as never, opts).filter((l) => l.phase === "caught");
  assert.deepEqual(caught.map((l) => [l.rider_ids.join(), l.mineIds.join()]), [["c", ""]]);
});

test("#8045: er der kun én rytter mere, står der ikke 'og 1 andre'", async () => {
  const more: Record<string, [string, string]> = { en: ["A and 1 other", "A and 2 others"], da: ["A og 1 anden", "A og 2 andre"], es: ["A y 1 más", "A y 2 más"], fr: ["A et 1 autre", "A et 2 autres"], nl: ["A en 1 ander", "A en 2 anderen"] };
  for (const [lng, want] of Object.entries(more)) {
    const t = (await i18nFor(lng)).getFixedT(lng);
    assert.deepEqual([1, 2].map((count) => t("raceFilm:attackStory.names.more", { list: "A", count })), want, lng);
  }
});

test("#8045: et forsøg uden hul står i referatet som mislykket, på alle sprog og aldrig som en ordre", async () => {
  const climbs = [{ name: "Col Test", crest_km: 90, length_km: 10 }];
  const events = [{ type: "stage_start", km: 0, params: { distance_km: 90, field_count: 12 } },
    ...["a", "m"].flatMap((id) => [{ type: "stage_plan_leg", km: 50, params: { rider_id: id, leg: 1, task: "attack", exact_km: 50 } },
      { type: "all_out_gain", km: 90, params: { rider_id: id, exact_km: 90, exact_time: 9000 } }])];
  const lines = attackStoryFilmLines(events, { timelineVersion: 2, climbs, distanceKm: 90, mine: cast.mine });
  assert.deepEqual(lines.map((l) => [l.phase, l.km, l.time, l.rider_ids, l.mineIds]), [["failed", 90, 9000, ["a", "m"], ["m"]]]);
  const da = (await i18nFor("da")).getFixedT("da", "races");
  const one = { ...lines[0], rider_ids: ["a"], mineIds: [] };
  assert.equal(attackStoryText(lines[0], cast, da), "2 ryttere prøver at angribe på Col Test, men kommer ikke fri.");
  assert.equal(attackStoryText(one, cast, da), "Whitfield prøver at angribe på Col Test, men kommer ikke fri.");
  assert.equal(attackStoryText({ ...one, climb_name: null }, cast, da), "Whitfield prøver at angribe, men kommer ikke fri.");
  assert.equal(attackStoryText(one, cast, (await i18nFor("en")).getFixedT("en", "races")), "Whitfield tries to attack on Col Test, but cannot get clear.");
});

test("#8045: et angreb, der kun delvist lykkedes, et knæk og gevinsten på en nedkørsel står i filmen", async () => {
  const da = (await i18nFor("da")).getFixedT("da", "races");
  const at = (type: string, km: number, params: Record<string, unknown>) => ({ type, km, params: { exact_km: km, exact_time: km * 100, ...params } });
  const start = at("stage_start", 0, { distance_km: 100, field_count: 12 });
  const split = (km: number, ids: string[], gap: number) => at("peloton_splits", km, { source_group_id: "peloton-0", group_id: `g-${ids[0]}`, rider_ids: ids, cause: "climb_deficit", gap_seconds: gap });
  const opts = { timelineVersion: 2, climbs: [{ name: "Col Test", crest_km: 90, length_km: 10 }], distanceKm: 100, mine: cast.mine };
  const told = (...log: unknown[]) => attackStoryFilmLines([start, ...log], opts).filter((l) => l.rider_ids.includes("a")).map((l) => [l.km, attackStoryText(l, cast, da)]);
  const ride = at("stage_plan_leg", 50, { rider_id: "a", leg: 1, task: "attack" });
  assert.deepEqual(told(ride, split(83, ["b", "c"], 20), split(87, ["d"], -15), at("all_out_gain", 90, { rider_id: "a" })),
    [[80, "Whitfield angriber på Col Test!"], [90, "Whitfield kører fra de fleste i gruppen på Col Test, men ikke fra alle."]]);
  assert.deepEqual(told(ride, split(83, ["b", "c"], 20), at("all_out_gain", 90, { rider_id: "a" })), [[80, "Whitfield angriber på Col Test!"]], "gevinsten har filmens egen linje ved toppen");
  assert.deepEqual(told(ride, at("all_out_gain", 90, { rider_id: "a" })).length, 1, "et mislykket forsøg står kun som et forsøg");
  assert.deepEqual(told(at("all_out_cracked", 86, { rider_id: "a" }), split(88, ["a"], 20)), [[86, "Whitfield knækker på Col Test og bliver sat."]]);

  const descent = at("finale_attack", 40, { direction: "descent", rider_ids: ["a"], group_id: "g-1", gained_seconds: 12, exact_km: 38, exact_time: 3800 });
  const shown = [{ kind: "attack", km: 38, kmTo: null, riderIds: ["a"] }];
  const early = (...log: unknown[]) => mod.earlyAttackFilmLines([start, descent, ...log], shown as never, opts).map((l) => [l.km, l.mineIds.length, attackStoryText(l, cast, da)]);
  assert.deepEqual(early(), [[40, 0, "Whitfield har taget 12 sekunder på nedkørslen."]]);
  assert.deepEqual(mod.earlyAttackFilmLines([start, descent], [], opts), [], "uden linjen om angrebet er der intet at følge");
  const pair = { ...descent, params: { ...descent.params, rider_ids: ["a", "b"] } };
  assert.deepEqual(mod.earlyAttackFilmLines([start, pair], shown as never, opts).map((l) => l.rider_ids), [["a"]], "b er udgået og nævnes ikke i linjen om angrebet");
  const measured = [at("gap_update", 60, { group_id: "g-1", gap_seconds: 0 }), at("gap_update", 60, { group_id: "peloton-0", gap_seconds: 30, exact_time: 6030 })];
  assert.deepEqual(early(...measured).map(([km]) => km), [60], "den målte afstand siger det allerede");
});

test("#8045: gevinsten på en stigning bliver stående, når rytteren også angriber et andet sted", () => {
  const at = (type: string, km: number, params: Record<string, unknown>) => ({ type, km, params: { exact_km: km, exact_time: km * 100, ...params } });
  const events = [at("stage_start", 0, { distance_km: 100, field_count: 12 }), at("peloton_splits", 45, { source_group_id: "peloton-0", group_id: "g-b", rider_ids: ["b"], gap_seconds: 20 }), at("all_out_gain", 50, { rider_id: "a" })];
  const line = (km: number) => ({ phase: "outcome", held: true, riderIds: ["a"], km });
  const kept = (...story: Array<{ phase: string; km: number }>) => mod.provenGainLines([line(50), line(90)], events, { timelineVersion: 2, distanceKm: 100,
    climbs: [{ name: "Col A", crest_km: 50, length_km: 10 }, { name: "Col B", crest_km: 90, length_km: 10 }], story: story.map((s) => ({ ...s, rider_ids: ["a"] })) as never }).map((l) => l.km);
  assert.deepEqual(kept(), [50], "loggen viser kun gevinsten på den første");
  assert.deepEqual(kept({ phase: "held", km: 95 }), [50], "et senere angreb");
  assert.deepEqual(kept({ phase: "started", km: 42 }), [50], "starten er ikke udfaldet");
  assert.deepEqual(kept({ phase: "held", km: 50 }), [], "angrebets forløb siger det allerede");
});

test("#8045: mærket Dig står lige efter sætningen og kun én gang, også når flere angriber", async () => {
  const i18n = await i18nFor("da");
  const line = { id: "x", kind: "attackStory", phase: "caught", km: 60, kmTo: null, span: false, time: 6000, rider_ids: ["b", "m", "a"], mineIds: ["m"], climb_name: null, group: "peloton", cause: null, at: null, gap_seconds: null, trend: null, outnumbered: null };
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(AttackStoryReportLine, { line: line as never, current: false, cast, kmLabel: "km 60", onJump() {} })));
  assert.match(html, /3 ryttere er hentet af feltet\. <span[^>]*>Dig<\/span><span/);
  assert.equal(html.match(/>Dig</g)?.length, 1);
  assert.match(html, /<span class="font-semibold">Maes<\/span>/);
});

test("#8045 · the new Tactics and Why? sentences live with the film's texts, never in the first download", () => {
  const TACTICS = ["attackOn", "attackOnNamed", "attackPartly", "attackCrackedOnly", "attackFailed", "attackFailedNamed", "attackCaught"];
  for (const lang of ["en", "da", "fr", "es", "nl"]) {
    const read = (ns: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/${ns}.json`, import.meta.url), "utf8"));
    const film = read("raceFilm"), races = read("races");
    for (const key of TACTICS) {
      assert.ok(film.tactics?.[key], `${lang}: raceFilm:tactics.${key}`);
      assert.equal(races.racePageV6.tacticsAfter.line[key], undefined, `${lang}: ${key} must not be in races`);
    }
    for (const key of ["attackFailed", "attackPartly"]) {
      assert.match(film.why?.[key] ?? "", /\{where\}/, `${lang}: raceFilm:why.${key}`);
      assert.equal(races.stagePageV2.why.main[key], undefined, `${lang}: ${key} must not be in races`);
    }
  }
});

test("#8045 · Why? shows the two film answers as sentences in every language, never as a raw key", async () => {
  for (const lng of ["en", "da", "fr", "es", "nl"]) {
    const i18n = await i18nFor(lng);
    for (const main of ["attackFailed", "attackPartly"] as const) {
      const why = { main, where: { kind: "none" }, lead: null, leadWhere: { kind: "none" }, companions: null } as unknown as Parameters<typeof RiderWhyLine>[0]["why"];
      const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(RiderWhyLine, { id: "w", why })));
      // React skriver kun apostroffen om. Sætningen sammenlignes med siden, som den er, så ingen kode skal fjerne tags.
      const text = html.replaceAll("&#x27;", "'");
      const said = locale(lng, "raceFilm").why[main].replace("{where}", "");
      assert.ok(text.includes(said), `${lng} ${main}: ${text}`);
      assert.doesNotMatch(text, /raceFilm|stagePageV2|why\./);
    }
  }
});
