// Serveren sender kun managerens egne skift i etapeplanen og egne grunde (dayFormVisibility7725.js).
// Filmen, mellemtiderne og "planen mod det der skete" skal vise manageren praecis det samme som foer.
import test from "node:test";
import assert from "node:assert/strict";
import { ownDayFormEvents } from "../../../backend/lib/dayFormVisibility7725.js";
import { withEventPlaces } from "../../../backend/lib/raceTimeline.js";
import { buildRaceStory } from "../../../backend/lib/raceStory.js";
import { SPLIT_RIDERS, SPLIT_TIMELINE, OWN_TEAM_ID } from "../../tests/e2e/6080-split-stage.fixture.js";
import { buildFilmTimeline, describeEvent } from "./stageTimelineFilm.js";
import { planVsActual } from "../components/race/v6/planVsActualModel.ts";

type Event = { km: number; type: string; params?: Record<string, unknown> };
const own = SPLIT_RIDERS.filter((r) => r.teamId === OWN_TEAM_ID).map((r) => r.id);
const rival = SPLIT_RIDERS.filter((r) => r.teamId !== OWN_TEAM_ID).map((r) => r.id);
const names = new Map(SPLIT_RIDERS.map((r) => [r.id, `${r.firstname} ${r.lastname}`]));
const leg = (km: number, rider_id: string, params: object): Event => ({ km, type: "stage_plan_leg", params: { rider_id, exact_km: km, ...params } });

const stored = ([...SPLIT_TIMELINE.events as Event[],
  leg(60, own[0], { leg: 1, task: "ride_in", reason: "dropped" }),
  leg(60, rival[0], { leg: 1, task: "attack", reason: "missed_break" }),
  { km: 70, type: "own_riders_ahead", params: { team_id: OWN_TEAM_ID, group_id: "g", rider_ids: [own[0]], reason: "on_wheel", exact_km: 70 } },
  { km: 70, type: "own_riders_ahead", params: { team_id: "team-b", group_id: "g", rider_ids: [rival[0]], reason: "chase_order", exact_km: 70 } },
]).sort((a, b) => a.km - b.km);

const rows = (ids: string[]) => ({ data: ids.map((rider_id) => ({ rider_id })), error: null });
const supabase = { from: () => { const chain = { select: () => chain, eq: () => chain, limit: () => chain, then: (done: (v: unknown) => void) => done(rows(own)) }; return chain; } };
const sentTo = (teamId: string | null) => ownDayFormEvents(supabase, { events: stored, raceId: "r", stageNumber: 1, teamId }) as Promise<Event[]>;

const orders = { riders: [{ rider_id: own[0], race_role: "helper" }], orders: [{ stage_number: 1, riders: [
  { rider_id: own[0], plan: [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "dropped" } }] }] }] };

const withoutReason = (value: unknown) => JSON.parse(JSON.stringify(value, (key, v) => (key === "reason" ? undefined : v)));

function shown(input: Event[], ownRiderIds: string[]) {
  const events = withEventPlaces(input) as Event[];
  const film = buildFilmTimeline({ events, ownRiderIds, timelineVersion: 2, startlist: SPLIT_RIDERS.map((r) => r.id) });
  const story = buildRaceStory({ events, timelineVersion: 2 }) as { moments: Array<{ type: string }> };
  return {
    // Et skift i planen har ingen tekst i filmen (describeEvent giver null), saa linjen vises aldrig.
    lines: (film.feedEvents as Event[]).map((event) => describeEvent(event, { riderNameById: names, teamNameById: new Map(), ownRiderIds })).filter(Boolean),
    planLines: (film.feedEvents as Event[]).filter((e) => e.type === "stage_plan_leg").map((event) => describeEvent(event, { riderNameById: names })),
    feed: withoutReason((film.feedEvents as Event[]).filter((e) => e.type !== "stage_plan_leg")),
    story: withoutReason({ ...story, moments: story.moments.filter((m) => m.type !== "stage_plan_leg") }),
    planMoments: story.moments.filter((m) => m.type === "stage_plan_leg"),
  };
}

test("manageren ser samme film, linjer og historie som foer", async () => {
  const before = shown(stored, own);
  const after = shown(await sentTo(OWN_TEAM_ID), own);
  assert.deepEqual(after.lines, before.lines);
  assert.ok(before.lines.length > 5, "filmen har linjer at sammenligne");
  assert.ok(before.lines.some((line) => String(line?.key).startsWith("own_riders_ahead")), "linjen om egne ryttere foran er med");
  assert.deepEqual(before.planLines, [null, null]);
  assert.deepEqual(after.feed, before.feed);
  assert.deepEqual(after.story, before.story);
  assert.deepEqual([before.planMoments.length, after.planMoments.length], [2, 1]);
  assert.ok(!JSON.stringify(after.planMoments).includes(`"${rival[0]}"`), "historien baerer ikke andres plan");
});

test("en seer uden hold ser ogsaa samme film", async () => {
  assert.deepEqual(shown(await sentTo(null), []).lines, shown(stored, []).lines);
});

test("planen mod det der skete er uaendret for egne ryttere", async () => {
  const plan = (events: Event[]) => planVsActual({ orders, stageRoles: null, stageNumber: 1, riderIds: own, nameOf: (id: string) => names.get(id) ?? null, timelineVersion: 2, climbs: null, events } as never);
  const before = plan(stored);
  assert.deepEqual(plan(await sentTo(OWN_TEAM_ID)), before);
  assert.ok(JSON.stringify(before).includes("dropped"), "skiftet bruges faktisk");
});
