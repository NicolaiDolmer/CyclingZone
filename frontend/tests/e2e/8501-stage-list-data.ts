// #8501 · Fælles prøvedata til etaperesultatet: 145 ryttere, 0, 1 eller 8 af dem dine. Alle navne er opdigtede.
import type { Page } from "@playwright/test";
import { installNetworkMocks, json, login, raceResultsRoute, RIVAL_TEAM, stabilizePage, TEST_TEAM } from "./fixtures.js";

export const RACE_ID = "race-e2e-8501";
export const LONG = { firstname: "Maximiliano Alessandro", lastname: "van den Hoogenbergh-Fernández de la Cruz" };

export interface StageListScene {
  oneDay?: boolean;
  /** Dine placeringer blandt dem, der kom i mål. */
  mine?: number[];
  /** Dine udgåede (uden for tidsgrænsen, startede ikke). */
  mineOut?: boolean;
  /** Den første af dine ryttere har et meget langt navn og et langt holdnavn på rivalen. */
  longName?: boolean;
  /** Navne og hold så lange som de længste i spillet, og ikonet til rytterkortet foran navnet. */
  fullNames?: boolean;
  /** Holdkonkurrencen har tider og point. */
  teamPoints?: boolean;
  /** Historie-mærker og dagsform ved din første rytter. */
  tags?: boolean;
  /** Placeringer med udbrudsflag. */
  flags?: number[];
  shield?: boolean;
  /** Endagsløb med klassementsrækker alene (ingen etaperækker). */
  gcOnly?: boolean;
  tab?: string;
  lang?: "da" | "en" | "es" | "fr" | "nl";
  /** Årsagen til, at din første udgåede ikke kom i mål. */
  outKind?: string;
  storyFails?: boolean;
  /** Løbets historie venter på dette løfte. */
  holdStory?: Promise<void>;
  /** Alle kom i mål. */
  noOut?: boolean;
}

const FIRST = ["Ada", "Bo", "Carl", "Dario", "Emil", "Finn", "Gustav", "Hugo", "Ivan", "Jonas", "Karl", "Luca", "Mads", "Nils", "Oskar"];
/** Opdigtede navne på højst 24 og 31 tegn (28/12 er de længste i spillet 23 og 31). */
export const FULL_NAMES = [["Gregory", "Ashworth"], ["Matheo", "Corriveau"], ["Alexander", "Vestergaardsen"], ["Goncalo", "Azevedo"], ["Rok", "Levandovsky"], ["Theo", "Vidalin"], ["Quincy", "McKendrick"], ["Kristian L.", "Van der Bergh"]];
export const FULL_TEAMS = ["Chuchette", "ROCKETEERS Cycling Team", "Sprocketeer Cycling Society 31x", "Volkersen Cycling Team"];
const LAST = ["Lund", "Ricci", "Petit", "Vos", "Holm", "Berg", "Marchand", "Serra", "Novak", "Kildahl"];
const NATIONS = ["dk", "it", "fr", "nl", "es", "be"];
export const FINISHERS = 143;

const mmss = (s: number) => `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function build(scene: StageListScene) {
  const mine = scene.mine ?? [];
  const rider = (n: number, own: boolean) => {
    const team = own ? { ...TEST_TEAM } : n % 3 === 0 ? { ...RIVAL_TEAM, name: scene.longName ? "Konfederationen af Cykelvenner Nordvest" : RIVAL_TEAM.name } : { id: `team-${n % 18}`, name: `Hold ${n % 18}` };
    const names = own && scene.longName && n === mine[0] ? LONG : { firstname: FIRST[n % FIRST.length], lastname: `${LAST[n % LAST.length]}${n > 10 ? ` ${String.fromCharCode(65 + (n % 26))}` : ""}` };
    if (scene.fullNames) {
      const [firstname, lastname] = FULL_NAMES[n % FULL_NAMES.length];
      Object.assign(names, { firstname, lastname });
      if (!own) team.name = FULL_TEAMS[n % FULL_TEAMS.length];
    }
    return { id: `r-${n}`, ...names, nationality_code: NATIONS[n % NATIONS.length], team: { id: team.id, name: team.name } };
  };
  const field = Array.from({ length: FINISHERS }, (_, i) => rider(i + 1, mine.includes(i + 1)));
  const out = [
    { r: rider(144, !!scene.mineOut), kind: scene.outKind ?? "time_limit" },
    { r: rider(145, false), kind: "crash" },
    ...(scene.mineOut ? [{ r: rider(146, true), kind: "injury" }] : []),
  ];
  const row = (type: string, r: ReturnType<typeof rider>, i: number) => ({
    id: `${type}-${r.id}`, race_id: RACE_ID, stage_number: 1, result_type: type, rank: i + 1, rider_id: r.id,
    rider_name: `${r.firstname} ${r.lastname}`, team_id: r.team.id, team_name: r.team.name,
    finish_time: i === 0 ? "4:02:10" : mmss(Math.floor(i / 4) * 9), points_earned: i < 25 ? Math.max(1, 60 - i * 2) : 0,
    prize_money: 0, in_breakaway: !!scene.flags?.includes(i + 1), breakaway_caught: false, rider: r,
  });
  const team = (id: string, name: string, i: number) => ({ id: `team-${id}`, race_id: RACE_ID, stage_number: 1, result_type: "team", rank: i + 1, rider_id: null, rider_name: null, team_id: id, team_name: name, finish_time: scene.teamPoints ? (i ? "+0:12" : "12:06:30") : null, points_earned: scene.teamPoints ? 120 - i : 0, prize_money: 0, rider: null, team: { id, name } });
  const types = scene.gcOnly ? ["gc"] : ["stage", "gc"];
  const results = [
    ...types.flatMap((type) => field.map((r, i) => row(type, r, i))),
    ...["points", "mountain", "young"].flatMap((type) => (scene.oneDay ? [] : field.slice(0, 12).map((r, i) => row(type, r, i)))),
    team(RIVAL_TEAM.id, RIVAL_TEAM.name, 0), team(TEST_TEAM.id, TEST_TEAM.name, 1),
  ];
  const incidents = (scene.noOut ? [] : out).map(({ r, kind }, i) => ({ id: `inc-${i}`, race_id: RACE_ID, stage_number: 1, rider_id: r.id, kind, outcome: "abandon", time_loss_seconds: null, rider: r }));
  const events = [
    { km: 0, type: "stage_start", params: { exact_km: 0, exact_time: 0, distance_km: 178, field_count: 145, profile_type: "hilly" } },
    { km: 178, type: "outside_time_limit", params: { rider_ids: ["r-144"], fatigue_rider_ids: ["r-144"] } },
    { km: 178, type: "finish", params: { exact_km: 178, exact_time: 14530, rider_id: "r-1" } },
  ];
  return { results, incidents, events };
}

const PROFILE = {
  race_id: RACE_ID, stage_number: 1, profile_type: "hilly", finale_type: "reduced_sprint", distance_km: 178, elevation_gain_m: 1900,
  climbs: [{ name: "Højbjerg", category: "3", crest_km: 101, length_km: 5, avg_gradient: 5.2, summit_finish: false }, { name: "Sidste bakke", category: "4", crest_km: 163, length_km: 3, avg_gradient: 6.1, summit_finish: false }],
  sprints: [{ name: "Intermediate Sprint", km: 60, kind: "intermediate" }, { name: "Finish", km: 178, kind: "finish" }], sectors: [],
};

export async function openStageResults(page: Page, scene: StageListScene) {
  const { results, incidents, events } = build(scene);
  const race = {
    id: RACE_ID, name: scene.oneDay ? "Eksempel Klassiker" : "Eksempel Rundt", race_type: scene.oneDay ? "single" : "stage_race", race_class: "Class2",
    stages: scene.oneDay ? 1 : 3, stages_completed: 1, edition_year: 2026, status: scene.oneDay ? "completed" : "scheduled",
    season: { id: "season-e2e", number: 1 }, pool_race: null,
  };
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.clock.setFixedTime(new Date("2026-11-18T16:00:00Z"));
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: true, rider_why_button: true, rider_hover_card: !!scene.fullNames } }));
  await page.route("**/api/me/spoiler-shield?**", (route) => json(route, {
    enabled: true, settings: { shieldAll: false, openFinishedIn: "results" }, race: { shield: !!scene.shield, openedStages: [] },
  }));
  await page.route("**/rest/v1/races**", (route) => json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, Array.from({ length: race.stages }, (_, i) => ({ ...PROFILE, stage_number: i + 1 }))));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  await page.route("**/rest/v1/race_stage_moments**", (route) => json(route, scene.tags
    ? [["tag_helper_sacrifice", {}], ["tag_perfect_peak", {}], ["dayform_line", { band: -3 }]].map(([moment_key, params], i) => ({ id: `m-${i}`, race_id: RACE_ID, stage_number: 1, moment_key, rider_ids: [`r-${scene.mine?.[0]}`], team_ids: [TEST_TEAM.id], params }))
    : []));
  await page.route("**/rest/v1/race_stage_passages**", (route) => json(route, []));
  await page.route("**/rest/v1/race_incidents**", (route) => json(route, incidents));
  await page.route("**/rest/v1/race_results**", raceResultsRoute(results));
  await page.route(`**/api/races/${RACE_ID}/timeline**`, async (route) => { await scene.holdStory; return (scene.storyFails
    ? route.fulfill({ status: 500, headers: { "access-control-allow-origin": "*" }, body: "{}" })
    : json(route, { timeline_version: 1, stage_number: 1, created_at: "2026-11-18T14:00:00Z", events, story: null })); });
  await login(page);
  await page.addInitScript((lang) => localStorage.setItem("cz_lang", lang), scene.lang ?? "da");
  await page.goto(`/races/${RACE_ID}?tab=${scene.tab ?? "results"}&stage=1`);
}
