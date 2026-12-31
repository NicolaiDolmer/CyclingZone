// #9723 · Fælles testdata til Løbscenteret: browserprøven, målingen og billederne.
// Alle navne er opdigtede. Løbshistorien er den samme som løbssidens forhåndsvisning bruger.
import type { Page, Route } from "@playwright/test";
import { FILM_7861_ELEVATION_PROFILE, FILM_7861_TIMELINE } from "../../src/preview/raceFilm7861PreviewMock.ts";
import { TEST_TEAM, corsHeaders, json } from "./fixtures.js";

/** 16.30 i København. Et løb med start 14.15Z er da halvvejs i afspilningen. */
export const FROZEN_NOW = new Date("2026-08-17T14:30:00Z");
export const FLAG = "race_centre_v2_9723";
const TEAM = TEST_TEAM.id;
const uuid = (n: string | number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
/** Holdets fire ryttere i løbshistorien: én i udbruddet, tre i feltet. */
export const MINE = [97, 95, 96, 1].map(uuid);
const TIMELINE = JSON.parse(JSON.stringify(FILM_7861_TIMELINE).replace(/rider-(\d+)/g, (_, n: string) => uuid(n)));
const RIDERS = [[97, "Théo", "Journal"], [95, "Ruben", "Halvorsen"], [96, "Eskil", "Damgaard"], [1, "Ada", "Pedersen"], [705, "Félix", "Morel"], [710, "Sean", "Brady"]]
  .map(([n, firstname, lastname]) => ({ id: uuid(n), firstname, lastname }));

const DIVISIONS = [
  { id: 2, tier: 2, pool_index: 0, label: "Division 2 — A", squad: "senior" },
  { id: 3, tier: 3, pool_index: 1, label: "Division 3 — B", squad: "senior" },
  { id: 4, tier: 3, pool_index: 2, label: "Division 3 — C", squad: "senior" },
  { id: 21, tier: 1, pool_index: 0, label: "U23 Division 1", squad: "u23" },
  { id: 22, tier: 2, pool_index: 0, label: "U23 Division 2", squad: "u23" },
  { id: 31, tier: 1, pool_index: 0, label: "Junior Division 1", squad: "junior" },
  { id: 32, tier: 2, pool_index: 0, label: "Junior Division 2", squad: "junior" },
].map((d) => ({ ...d, retired_at: null }));

const race = (id: string, name: string, division: number, squad: string, stages = 1, done = 0) => ({
  id, name, stages, stages_completed: done, status: "scheduled", race_type: stages > 1 ? "stage_race" : "single", league_division_id: division, squad,
});
type Race = ReturnType<typeof race> & { division?: { retired_at: string | null } };
interface Slot { race_id: string; stage_number: number; scheduled_at: string }
const slot = (race_id: string, scheduled_at: string, stage_number = 1): Slot => ({ race_id, stage_number, scheduled_at });

interface Placing { race_id: string; stage_number: number; result_type: "stage" | "gc"; rank: number; rider_id: string; rider_name: string; team_id: string }
/** Placeringer i en kørt etape: [plads, navn, egen rytter]. */
const placings = (race_id: string, result_type: "stage" | "gc", rows: Array<[number, string, string?]>, stage_number = 1): Placing[] =>
  rows.map(([rank, rider_name, mine]) => ({ race_id, stage_number, result_type, rank, rider_id: mine ?? `anden-${race_id}-${stage_number}-${rank}`, rider_name, team_id: mine ? TEAM : "andet-hold" }));

export interface Scene {
  races: Race[]; slots: Slot[]; entries: Record<string, string[]>; results?: Placing[]; withdrawn?: string[]; injured?: string[]; firstStage?: string[]; firstStageType?: "stage" | "gc"; abandoned?: Array<{ rider_id: string; stage_number: number; kind: string }>; timeline: boolean; prefs: string;
}
const LIVE = race("race-live", "Tour de Zone", 2, "senior", 8, 5);
const U23 = race("race-u23", "Coppa Giovani", 21, "u23");
const JUNIOR = race("race-junior", "Grand Prix Juniores", 31, "junior", 3, 1);
const OTHER = race("race-other", "Vuelta Iberica", 3, "senior", 12, 7);
const OTHER_U23 = race("race-other-u23", "Rundt om Fjorden", 22, "u23");
const LATER = race("race-later", "Ronde van Vlaanderen", 2, "senior");
const own = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, MINE]));

const LIVE_SCENE: Scene = {
  races: [LIVE, U23, JUNIOR, OTHER, OTHER_U23],
  slots: [
    slot("race-junior", "2026-08-17T10:00:00Z"), slot("race-other", "2026-08-17T14:20:00Z", 7), slot("race-live", "2026-08-17T14:15:00Z", 5),
    slot("race-u23", "2026-08-17T17:00:00Z"), slot("race-other-u23", "2026-08-17T18:00:00Z"),
  ],
  entries: own("race-live", "race-junior", "race-u23"), timeline: true, prefs: "",
  // Egen rytter er ikke i top 3. "gc" er løbets samlede stilling og må aldrig vises som etapens.
  results: [
    ...placings("race-junior", "stage", [[1, "Marco Testa"], [2, "Sean Brady"], [3, "Louis Prøve"], [14, "Ruben Halvorsen", MINE[1]], [22, "Théo Journal", MINE[0]]]),
    ...placings("race-junior", "gc", [[1, "Samlet Fører"]]),
  ],
};
/** #10002: et U23-løb, hvis start er passeret, i en gruppe, der er lukket eller åbnet igen. */
const youthGroup = (retired_at: string | null): Scene => ({
  ...LIVE_SCENE,
  races: [...LIVE_SCENE.races, { ...race("race-closed", "Giro Senza Squadre", retired_at ? 23 : 22, "u23"), division: { retired_at } }],
  slots: [...LIVE_SCENE.slots, slot("race-closed", "2026-08-17T13:20:00Z")],
});
/** To etapeløb à to etaper. Kun den sidste etape kører endnu, og dens resultat er ikke skrevet. */
const TWO_TOURS: Scene = {
  races: [race("race-tour-a", "Tour Alfa", 2, "senior", 2, 2), race("race-tour-b", "Tour Beta", 2, "senior", 2, 1)],
  slots: [slot("race-tour-a", "2026-08-17T07:00:00Z", 1), slot("race-tour-b", "2026-08-17T08:00:00Z", 1), slot("race-tour-a", "2026-08-17T10:00:00Z", 2), slot("race-tour-b", "2026-08-17T14:10:00Z", 2)],
  entries: {}, timeline: false, prefs: "",
  results: [
    ...placings("race-tour-a", "stage", [[1, "Alfa Første"]]), ...placings("race-tour-b", "stage", [[1, "Beta Første"]]),
    ...placings("race-tour-a", "stage", [[1, "Alfa Anden"]], 2),
  ],
};
export const SCENES = {
  "lukket-gruppe": youthGroup("2026-08-10T10:00:00Z"),
  "gruppe-aabnet": youthGroup(null),
  "to-etapeloeb": TWO_TOURS,
  /** Samme dag, efter motoren har skrevet den sidste etape. */
  "to-etapeloeb-faerdige": {
    ...TWO_TOURS, races: TWO_TOURS.races.map((r) => ({ ...r, stages_completed: 2 })),
    results: [...TWO_TOURS.results ?? [], ...placings("race-tour-b", "stage", [[1, "Beta Anden"]], 2)],
  },
  live: LIVE_SCENE,
  /** Etapen er i gang, men motoren har ikke skrevet den endnu. */
  "live-uden-historie": { ...LIVE_SCENE, races: [{ ...LIVE, stages_completed: 4 }, U23, JUNIOR, OTHER, OTHER_U23], timeline: false },
  /** Pedersen udgik på 2. etape; udtagelsen står der stadig. */
  "udgaaet-tidligere": { ...LIVE_SCENE, abandoned: [{ rider_id: MINE[3], stage_number: 2, kind: "crash" }] },
  /** Løbets 1. etape kører nu, og Pedersen var skadet ved starten. */
  "skadet-ved-start": {
    ...LIVE_SCENE, races: [{ ...LIVE, stages_completed: 1 }], slots: [slot("race-live", "2026-08-17T14:15:00Z", 1)], timeline: false,
    injured: [MINE[3]],
  },
  /** Løbets 1. etape kørte i dag med Pedersen; træningen bagefter gav ham en skade. */
  "skadet-efter-start": {
    ...LIVE_SCENE, races: [{ ...LIVE, stages_completed: 1 }], slots: [slot("race-live", "2026-08-17T14:15:00Z", 1)], timeline: false,
    injured: [MINE[3]], firstStage: MINE,
  },
  /** Det samme i et endagsløb, som kun gemmer det samlede resultat ("gc"). */
  "endagsloeb-skadet-efter-start": {
    ...LIVE_SCENE, races: [{ ...LIVE, stages: 1, race_type: "single", stages_completed: 1 }], slots: [slot("race-live", "2026-08-17T14:15:00Z", 1)], timeline: false,
    injured: [MINE[3]], firstStage: MINE, firstStageType: "gc",
  },
  /** Samme rytter på 5. etape: ingen udgåelse er skrevet, men han har intet resultat fra 1. etape. */
  "startede-aldrig": { ...LIVE_SCENE, firstStage: MINE.slice(0, 3) },
  "intet-live": {
    races: [LATER, U23, JUNIOR, OTHER_U23],
    slots: [slot("race-junior", "2026-08-17T10:00:00Z"), slot("race-later", "2026-08-17T17:00:00Z"), slot("race-u23", "2026-08-17T18:00:00Z"), slot("race-other-u23", "2026-08-17T18:30:00Z")],
    entries: own("race-junior", "race-later"), timeline: false, prefs: "",
  },
  "ingen-loeb-i-dag": {
    races: [{ ...LATER, id: "race-withdrawn", name: "Trofeo Afmeldt" }, LATER, OTHER],
    slots: [slot("race-other", "2026-08-17T17:00:00Z", 8), slot("race-withdrawn", "2026-08-18T10:00:00Z"), slot("race-later", "2026-08-20T10:00:00Z")],
    entries: own("race-withdrawn", "race-later"), withdrawn: ["race-withdrawn"], timeline: false, prefs: "",
  },
  /** Tre kørte løb, to live og et kommende i holdets divisioner; holdet har kun ryttere i det ene live-løb. */
  "blandet-dag": {
    races: [LIVE, race("race-early", "Omloop Vroeg", 2, "senior", 1, 1), race("race-noon", "GP Middag", 2, "senior", 1, 1), race("race-unridden", "Tour Sans Nous", 2, "senior", 1, 1), LATER, OTHER, OTHER_U23],
    slots: [slot("race-early", "2026-08-17T08:00:00Z"), slot("race-noon", "2026-08-17T10:00:00Z"), slot("race-live", "2026-08-17T14:15:00Z", 5), slot("race-unridden", "2026-08-17T14:10:00Z"), slot("race-other", "2026-08-17T14:20:00Z", 7), slot("race-later", "2026-08-17T17:00:00Z"), slot("race-other-u23", "2026-08-17T18:00:00Z")],
    entries: own("race-live", "race-early", "race-later"), timeline: true, prefs: "",
    results: [
      ...placings("race-early", "gc", [[1, "Sean Brady"], [2, "Ruben Halvorsen", MINE[1]], [3, "Félix Morel"], [31, "Théo Journal", MINE[0]]]),
      ...placings("race-noon", "gc", [[1, "Marco Testa"], [2, "Sean Brady"], [3, "Louis Prøve"], [4, "Nummer Fire"]]),
    ],
  },
  /** Et løb i holdets division er kørt i dag, men holdet kørte ikke med; næste eget løb er om tre dage. */
  "holdet-koerer-ikke-i-dag": {
    races: [race("race-noon", "GP Middag", 2, "senior", 1, 1), LATER],
    slots: [slot("race-noon", "2026-08-17T10:00:00Z"), slot("race-later", "2026-08-20T10:00:00Z")],
    entries: own("race-later"), timeline: false, prefs: "",
    results: placings("race-noon", "gc", [[1, "Marco Testa"], [2, "Sean Brady"], [3, "Louis Prøve"]]),
  },
  /** Sæsonens sidste løb er kørt: intet næste løb. */
  "ikke-flere-loeb": {
    races: [race("race-noon", "GP Middag", 2, "senior", 1, 1)], slots: [slot("race-noon", "2026-08-17T10:00:00Z")],
    entries: own("race-noon"), timeline: false, prefs: "",
    results: placings("race-noon", "gc", [[1, "Marco Testa"], [2, "Sean Brady"], [3, "Louis Prøve"]]),
  },
  /** Fase to af et løb uden holdet, et løb hvor alle holdets ryttere er udgået, og så holdets eget. */
  "laaste-loeb": {
    races: [race("race-started", "Tour Startet", 2, "senior", 8, 4), LIVE, { ...LATER }],
    slots: [slot("race-started", "2026-08-17T16:00:00Z", 5), slot("race-live", "2026-08-17T16:30:00Z", 6), slot("race-later", "2026-08-17T18:00:00Z")],
    entries: own("race-live", "race-later"), timeline: false, prefs: "", abandoned: MINE.map((rider_id) => ({ rider_id, stage_number: 5, kind: "crash" })),
  },
  /** To løb kører, og deres resultater er skrevet. Navnene må ikke stå på siden før afslutningen. */
  "resultat-under-afspilning": {
    ...LIVE_SCENE,
    results: [
      ...LIVE_SCENE.results ?? [],
      ...[["race-live", 5], ["race-other", 7]].flatMap(([id, stage_number]) => [1, 2, 3].map((rank) => ({
        race_id: String(id), stage_number: Number(stage_number), result_type: "stage" as const, rank, rider_id: `hemmelig-${id}-${rank}`, rider_name: `Hemmelig ${rank}`, team_id: "andet-hold",
      }))),
    ],
  },
  /** Både et etapeløb og et endagsløb er kørt. */
  "begge-slags": {
    ...LIVE_SCENE,
    races: [...LIVE_SCENE.races, race("race-early", "Omloop Vroeg", 2, "senior", 1, 1)],
    slots: [...LIVE_SCENE.slots, slot("race-early", "2026-08-17T08:00:00Z")],
    results: [...LIVE_SCENE.results ?? [], ...placings("race-early", "gc", [[1, "Endags Vinder"]])],
  },
  /** Ingen løb i dag, og 60 låste etaper før holdets eget næste løb. */
  "langt-til-naeste": {
    races: [race("race-started", "Tour Startet", 2, "senior", 80, 4), LATER],
    slots: [...Array.from({ length: 60 }, (_, i) => slot("race-started", new Date(Date.UTC(2026, 7, 18, 8 + i)).toISOString(), 5 + i)), slot("race-later", "2026-08-22T10:00:00Z")],
    entries: own("race-later"), timeline: false, prefs: "",
  },
  /** Den eneste gemte division er nu holdets egen (fx efter en oprykning). */
  "fulgt-er-nu-egen": { ...LIVE_SCENE, prefs: "2" },
  "valgte-divisioner": { ...LIVE_SCENE, prefs: "3,22" },
} satisfies Record<string, Scene>;
export type SceneName = keyof typeof SCENES;

/** PostgREST i det små: kun de filtre, siden bruger. Et ukendt filter skal fejle, ikke tie. */
export function filtered(rows: Array<Record<string, unknown>>, url: string): Array<Record<string, unknown>> {
  let out = rows;
  let limit = Infinity;
  let offset = 0;
  for (const [key, raw] of new URL(url).searchParams) {
    if (key === "select" || key === "order") continue;
    if (key === "limit") { limit = Number(raw); continue; }
    if (key === "offset") { offset = Number(raw); continue; }
    if (key === "or" && raw.includes("rank.lte.3")) { out = out.filter((r) => Number(r.rank) <= 3 || raw.includes(`team_id.eq.${r.team_id}`)); continue; }
    if (key === "or") { out = out.filter((r) => r.squad == null || r.squad === "senior"); continue; }
    const read = (r: Record<string, unknown>) => key.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown>)?.[k], r);
    const [, op, value] = raw.match(/^(\w+)\.(.*)$/s) ?? [];
    const list = value?.replace(/^\(|\)$/g, "").split(",").map((v) => v.replace(/^"|"$/g, ""));
    if (op === "eq") out = out.filter((r) => String(read(r)) === value);
    else if (op === "in") out = out.filter((r) => list?.includes(String(read(r))));
    else if (op === "is") out = out.filter((r) => read(r) == null);
    else if (["gt", "gte", "lt", "lte"].includes(op ?? "")) {
      out = out.filter((r) => {
        const cell = read(r);
        const diff = typeof cell === "number" ? cell - Number(value) : Date.parse(String(cell)) - Date.parse(String(value));
        return op === "gt" ? diff > 0 : op === "gte" ? diff >= 0 : op === "lt" ? diff < 0 : diff <= 0;
      });
    } else throw new Error(`Ukendt filter i testdata: ${key}=${raw}`);
  }
  return out.slice(offset, offset + limit);
}

export interface InstallOptions { on: boolean; failSave?: boolean; lateTimeline?: boolean; delayMs?: number; failTables?: string[]; failPrefs?: boolean; tooLong?: boolean; failSelection?: boolean }
export interface Installed { saved: string[]; setScene(name: SceneName): void; allowTables(): void; allowPrefs(): void; releaseTimeline(): void; allowSave(): void }

export async function installRaceCentre(page: Page, name: SceneName, { on, failSave = false, lateTimeline = false, delayMs = 0, failTables = [], failPrefs = false, tooLong = false, failSelection = false }: InstallOptions): Promise<Installed> {
  let scene: Scene = SCENES[name];
  let prefs: Record<string, unknown> = { race_centre_divisions: tooLong ? Array.from({ length: 200 }, (_, i) => 1000 + i).join(",") : scene.prefs };
  const saved: string[] = [];
  let failing = failSave;
  let down = failTables;
  let prefsDown = failPrefs;
  const wait = () => (delayMs ? new Promise((done) => setTimeout(done, delayMs)) : null);
  const table = (table: string, rows: () => Array<Record<string, unknown>>) =>
    page.route(`**/rest/v1/${table}?**`, async (route) => { await wait();
      // 400 og ikke 5xx: et svar, klienten ikke selv prøver igen.
      if (down.includes(table)) return json(route, { message: "nede" }, 400);
      const out = filtered(rows(), route.request().url());
      // .single()/.maybeSingle() beder om ét objekt og ikke en liste (løbssiden).
      const one = (route.request().headers().accept ?? "").includes("vnd.pgrst.object");
      return json(route, one ? (out[0] ?? null) : out);
    });
  const api = (glob: string, answer: (route: Route) => unknown) => page.route(glob, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    await wait();
    return answer(route);
  });

  await page.route("**/rest/v1/teams?**", async (route) => {
    await wait();
    if (!route.request().url().includes("user_id=eq.")) return route.fallback();
    return json(route, { ...TEST_TEAM, league_division_id: 2, u23_league_division_id: 21, junior_league_division_id: 31 });
  });
  await table("team_youth_race_opt_outs", () => []);
  await table("race_stage_schedule", () => scene.slots.map((s) => ({ ...s, race: scene.races.find((r) => r.id === s.race_id) })));
  await table("races", () => scene.races);
  await table("league_divisions", () => DIVISIONS);
  await table("race_entries", () => Object.entries(scene.entries).flatMap(([race_id, ids]) => ids.map((rider_id) => ({
    race_id, rider_id, team_id: TEAM, rider: { rider_condition: { injured_until: scene.injured?.includes(rider_id) ? "2026-08-20" : null } },
  }))));
  await table("race_incidents", () => (scene.abandoned ?? []).map((a) => ({ ...a, race_id: "race-live", outcome: "abandon" })));
  await table("race_withdrawals", () => (scene.withdrawn ?? []).map((race_id) => ({ race_id, team_id: TEAM, withdrawn_reason: null })));
  await table("race_results", () => [...(scene.results ?? []), ...(scene.firstStage ?? []).map((rider_id) => ({ race_id: "race-live", rider_id, stage_number: 1, result_type: scene.firstStageType ?? "stage" }))].map((r, i) => ({ id: `resultat-${i}`, ...r })));
  await table("race_stage_profiles", () => ["race-live", "race-later", "race-withdrawn"].flatMap((race_id) => [1, 5].map((stage_number) => ({
    race_id, stage_number, profile_type: "hilly", finale_type: "reduced_sprint", distance_km: 168, elevation_gain_m: 1980,
    climbs: [{ name: "Colle di Anteprima", category: "2", crest_km: 121, length_km: 6.4, avg_gradient: 6.1, summit_finish: false }],
    sprints: [{ name: "Finish", km: 168, kind: "finish" }], sectors: [], demand_vector: {}, elevation_profile: FILM_7861_ELEVATION_PROFILE,
  }))));
  await page.route("**/rest/v1/riders?**", (route) =>
    (route.request().url().includes("0000-4000-9000") ? json(route, filtered(RIDERS, route.request().url())) : route.fallback()));

  // lateTimeline: 404, indtil prøven selv kalder releaseTimeline().
  let timelineReady = !lateTimeline;
  await api("**/api/races/*/timeline**", (route) => (scene.timeline && timelineReady && route.request().url().includes("race-live")
    ? json(route, { ...TIMELINE, stage_number: 5 }) : json(route, {}, 404)));
  await api("**/api/races/*/selection", (route) => {
    if (failSelection) return json(route, { error: "nede" }, 400);
    const chosen = scene.entries[route.request().url().match(/races\/([^/]+)\/selection/)?.[1] ?? ""] ?? [];
    return json(route, { enabled: true, size: { min: 3, max: 4 }, selection: { rider_ids: chosen } });
  });
  await api("**/api/feature-flags**", (route) => json(route, { flags: { [FLAG]: on } }));
  await api("**/api/me/ui-prefs**", (route) => {
    if (route.request().method() === "PUT") {
      if (failing) return json(route, { error: "nede" }, 500);
      prefs = { ...prefs, ...JSON.parse(route.request().postData() ?? "{}").prefs };
      saved.push(String(prefs.race_centre_divisions));
    }
    if (prefsDown) return json(route, { error: "nede" }, 400);
    return json(route, { ok: true, prefs, available: true });
  });
  return { saved, allowTables: () => { down = []; }, setScene: (next) => { scene = SCENES[next]; }, releaseTimeline: () => { timelineReady = true; }, allowPrefs: () => { prefsDown = false; }, allowSave: () => { failing = false; } };
}
