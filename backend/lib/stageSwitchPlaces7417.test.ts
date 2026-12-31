// #7417: stederne i "Vælg hvornår" er dem, motoren skifter ved. Hvert sted proeves mod motorens egen etapeplan.
import test from "node:test";
import assert from "node:assert/strict";
import { advanceStagePlan, createStagePlanRuntime, STAGE_PLAN_ORDER_KIND } from "./stagePlanEngine.ts";
import { chooseWhen7417Open, loadSwitchPlaces7417, switchPlaces7417, type SwitchPlace7417 } from "./stageSwitchPlaces7417.ts";
import { splitAtFinalKm7383 } from "./engine/v4/adapters/finalKmBoundary7383.ts";
import type { EngineState, Entrant, RouteV2, Segment } from "./engine/v4/types.ts";

const seg = (kind: string, from_km: number, to_km: number) => ({ kind, from_km, to_km, ...(kind === "climb" ? { category: "2", avg_gradient: 6, top_elevation_m: 900 } : {}) }) as unknown as Segment;
const route = (segments: Segment[], tops: number[], profile_type = "mountain"): RouteV2 => ({
  distance_km: segments[segments.length - 1].to_km, profile_type, finale_type: "descent", segments, weather: { kind: "sun", wind_exposure: 0 },
  waypoints: tops.map((km, index) => ({ kind: "kom", index, km, name: `Top ${index}`, category: "2" })),
}) as unknown as RouteV2;
const from = (place: SwitchPlace7417) => (place.at === "kom" ? { at: place.at, kom_index: place.kom_index } : { at: place.at });

/** Hvor motoren skifter, naar planen skifter opgave ved stedet. null = foerst i finalen eller slet ikke. */
function engineSwitchKm(r: RouteV2, trigger: ReturnType<typeof from>, task: "attack" | "tempo"): number | null {
  const segments = splitAtFinalKm7383(r.segments, r.distance_km);
  const entrants = { r1: { rider_id: "r1", team_id: "t", role: task === "tempo" ? "helper" : "captain", effort: "normal", condition: 1 } } as unknown as Record<string, Entrant>;
  const orders = [{ team_id: "t", kind: STAGE_PLAN_ORDER_KIND, params: { riders: [{ rider_id: "r1", legs: [{ task: "stay_sheltered" }, { task, from: trigger }] }] } }] as never;
  const rt = createStagePlanRuntime(orders, { ...r, segments } as RouteV2, entrants)!;
  const state = { km: 0, groups: [{ id: "g", kind: "peloton", rider_ids: ["r1"], gap_seconds: 0, cohesion: 1 }], riders: { r1: { rider_id: "r1", status: "racing" } }, virtual_gc: {} } as unknown as EngineState;
  for (const [segmentIndex, segment] of segments.entries()) {
    const hit = advanceStagePlan(rt, { state, segment, segmentIndex, isLastSegment: segmentIndex === segments.length - 1, entrants });
    if (hit.length) return hit[0].km;
  }
  return null;
}

const ROUTES: Record<string, RouteV2> = {
  "10 km-graensen inde i nedkoerslen mod maal": route([seg("flat", 0, 150), seg("climb", 150, 165), seg("descent", 165, 180)], [165]),
  "nedkoerslen mod maal er over 20 km": route([seg("flat", 0, 128), seg("climb", 128, 143), seg("descent", 143, 165)], [143]),
  "10 km-graensen sidst i en nedkoersel, der ikke gaar til maal": route([seg("flat", 0, 110), seg("climb", 110, 124), seg("descent", 124, 132.2), seg("flat", 132.2, 140)], [124]),
  "toppe inde i grus": route([seg("flat", 0, 82), seg("cobbles", 82, 93.9), seg("flat", 93.9, 121.5), seg("cobbles", 121.5, 128.5), seg("flat", 128.5, 184)], [92, 123], "gravel"),
  "10 km-graensen paa en stigning": route([seg("flat", 0, 150), seg("climb", 150, 168), seg("flat", 168, 172)], [168]),
  "almindelig etape": route([seg("flat", 0, 60), seg("climb", 60, 66), seg("descent", 66, 75), seg("flat", 75, 170)], [66]),
  "top praecis midt i et stykke": route([seg("flat", 0, 80), seg("cobbles", 80, 90), seg("flat", 90, 160)], [85], "cobbles"),
  "ét stykke": route([seg("flat", 0, 170)], [], "flat"),
};

test("#7417: hvert sted er der, hvor motoren skifter, uanset opgaven", () => {
  let seen = 0;
  for (const [name, r] of Object.entries(ROUTES)) for (const place of switchPlaces7417(r)) for (const task of ["attack", "tempo"] as const) {
    seen += 1;
    if (place.at === "final_km" && place.in_finale) {
      const km = engineSwitchKm(r, from(place), task);
      assert.ok(task === "tempo" ? km === place.work_km && km < place.km : km === null, `${name}: ${task} skifter ved ${km}`);
      continue;
    }
    assert.equal(engineSwitchKm(r, from(place), task), place.km, `${name}: ${JSON.stringify(place)} med ${task}`);
  }
  assert.ok(seen >= 20, String(seen));
});

// En jagt begynder ved stykkets start, naar dens spurt eller top ligger senere i samme stykke (#7855).
test("#7417: en jagt paa point begynder dér, hvor motoren begynder den", () => {
  const base = route([seg("flat", 0, 41.5), seg("cobbles", 41.5, 57), seg("flat", 57, 120)], [50, 54], "cobbles");
  const r = { ...base, waypoints: [...base.waypoints, { kind: "sprint", index: 0, km: 55, name: "S" }] } as unknown as RouteV2;
  const engine = (task: "hunt_points" | "attack", trigger: ReturnType<typeof from>) => {
    const entrants = { r1: { rider_id: "r1", team_id: "t", role: "free_role", effort: "normal", condition: 1 } } as unknown as Record<string, Entrant>;
    const orders = [{ team_id: "t", kind: STAGE_PLAN_ORDER_KIND, params: { riders: [{ rider_id: "r1", legs: [{ task: "stay_sheltered" }, { task, from: trigger }] }] } }] as never;
    const segments = splitAtFinalKm7383(r.segments, r.distance_km), rt = createStagePlanRuntime(orders, { ...r, segments } as RouteV2, entrants, { jerseyHunt7855: true })!;
    const state = { km: 0, groups: [{ id: "g", kind: "peloton", rider_ids: ["r1"], gap_seconds: 0, cohesion: 1 }], riders: { r1: { rider_id: "r1", status: "racing" } }, virtual_gc: {} } as unknown as EngineState;
    for (const [segmentIndex, segment] of segments.entries()) {
      const hit = advanceStagePlan(rt, { state, segment, segmentIndex, isLastSegment: segmentIndex === segments.length - 1, entrants });
      if (hit.length) return hit[0].km;
    }
    return null;
  };
  const [first, second] = switchPlaces7417(r);
  assert.deepEqual([first.km, second.km], [57, 57], "andre opgaver skifter efter stykket");
  assert.deepEqual([first.hunt_km, second.hunt_km], [41.5, 41.5]);
  assert.equal(engine("hunt_points", from(first)), 41.5);
  assert.equal(engine("hunt_points", from(second)), 41.5);
  assert.equal(engine("attack", from(first)), 57);
  assert.ok(Object.values(ROUTES).flatMap(switchPlaces7417).every((p) => p.hunt_km === undefined), "uden en spurt i stykket er der intet saerligt sted");
});

test("#7417: stederne paa de svaere ruter", () => {
  const kms = (name: string) => switchPlaces7417(ROUTES[name]).map((p) => [p.at === "kom" ? `kom:${p.kom_index}` : p.at, p.km]);
  assert.deepEqual(kms("10 km-graensen inde i nedkoerslen mod maal"), [["kom:0", 165], ["final_km", 165]], "samme sted: der kan kun skiftes én gang");
  assert.deepEqual(kms("nedkoerslen mod maal er over 20 km"), [["kom:0", 143], ["final_km", 155]]);
  assert.deepEqual(switchPlaces7417(ROUTES["nedkoerslen mod maal er over 20 km"]).map((p) => p.at === "final_km" && p.in_finale === true), [false, true], "de sidste 10 km skifter foerst i finalen, og det siger stedet");
  assert.deepEqual(kms("10 km-graensen sidst i en nedkoersel, der ikke gaar til maal"), [["kom:0", 124], ["final_km", 132.2]]);
  assert.deepEqual(kms("toppe inde i grus"), [["kom:0", 93.9], ["kom:1", 121.5], ["final_km", 174]]);
  assert.deepEqual(kms("almindelig etape"), [["kom:0", 66], ["final_km", 160]]);
});

test("#7417: siden faar stederne pr. etape, og en fejl giver ingen steder i stedet for ingen side", async () => {
  const row = { stage_number: 2, profile_type: "mountain", finale_type: "descent", distance_km: 180, climbs: [{ name: "Top", crest_km: 165, length_km: 15, category: "2" }], sprints: [], sectors: [], weather: { kind: "sun", wind_exposure: 0 }, segments: ROUTES["10 km-graensen inde i nedkoerslen mod maal"].segments };
  const db = (data: unknown, error: unknown = null) => ({ from: () => ({ select: () => ({ eq: async () => ({ data, error }) }) }) });
  const hills = async () => false;
  assert.deepEqual(await loadSwitchPlaces7417({ supabase: db([row]) as never, race: { id: "r" }, open: async () => true, hills }), { 2: [{ at: "kom", kom_index: 0, km: 165 }, { at: "final_km", km: 165 }] });
  assert.equal(await loadSwitchPlaces7417({ supabase: db([row]) as never, race: { id: "r" }, open: async () => false, hills }), false, "slukket: ingen opslag, intet nyt svar");
  assert.equal(await loadSwitchPlaces7417({ supabase: db(null, { message: "x" }) as never, race: { id: "r" }, open: async () => true, hills }), false);
  const itt = { ...row, stage_number: 3, profile_type: "itt" };
  assert.deepEqual(Object.keys((await loadSwitchPlaces7417({ supabase: db([row, itt]) as never, race: { id: "r" }, open: async () => true, hills })) as object), ["2"]);
});

test("#7417: ruten er den, loebet koeres paa: bakkerne fra hoejdeprofilen saettes paa med loebets revision", async () => {
  const seen: unknown[] = [];
  const row = { stage_number: 1, profile_type: "hilly", finale_type: "sprint", distance_km: 170, climbs: [], sprints: [], sectors: [], weather: { kind: "sun", wind_exposure: 0 }, segments: [seg("flat", 0, 170)] };
  const db = { from: () => ({ select: () => ({ eq: async () => ({ data: [row], error: null }) }) }) };
  const hills = async ({ raceId, stages, rulesRevision }: { raceId: string; stages: Record<string, unknown>[]; rulesRevision: unknown }) => {
    seen.push(raceId, rulesRevision);
    stages[0]["segments"] = [seg("flat", 0, 60), seg("climb", 60, 66), seg("flat", 66, 170)]; // som en profilbakke
    stages[0]["climbs"] = [{ name: "Bakke", crest_km: 66, length_km: 6, category: "4" }];
    return true;
  };
  const places = await loadSwitchPlaces7417({ supabase: db as never, race: { id: "r9" }, rulesRevision: "s5_profiles_v3", open: async () => true, hills: hills as never });
  assert.deepEqual(seen, ["r9", "s5_profiles_v3"]);
  assert.deepEqual(places, { 1: [{ at: "kom", kom_index: 0, km: 66 }, { at: "final_km", km: 160 }] });
});

test("#7417: kontakten er slukket uden vaerdi, aaben for testere i beta og for alle som taendt", async () => {
  const open = (value: unknown, tester: boolean) => {
    const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: value === undefined ? null : { value }, error: null }) };
    return chooseWhen7417Open({ supabase: { from: () => chain }, isBetaTester: async () => tester });
  };
  assert.deepEqual([await open(undefined, true), await open("off", true)], [false, false]);
  assert.deepEqual([await open("beta", false), await open("beta", true)], [false, true]);
  assert.equal(await open("on", false), true);
});
