// #8737 trin 1: positionssporet. Beviser at sporet er ren observation (motorens output og
// run-identiteten er byte-identiske med og uden), at sporet passer med motorens egne tider,
// og at udfoldningen til hver 100 m er sammenhaengende.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRaceEngineV4Adapter, loadRaceEngineV4, riderTrackOf } from "./raceEngineV4Bridge.js";
import { hashEngineOutput } from "./engineInputSnapshot1857.js";
import { ABILITY_KEYS } from "./raceSimulator.js";
import { buildRiderTrack, frontKmAt, frontTimeAt, riderPositionsAt, riderTrackSamples } from "./riderTrack8737.ts";
import { evaluateRiderTrack8737Flag, isMissingRiderTrackColumn, isRiderTrack8737Enabled } from "./riderTrack8737Flag.js";

function abilities(seed) {
  const a = {};
  ABILITY_KEYS.forEach((k, i) => { a[k] = 35 + ((seed * 13 + i * 7) % 55); });
  return a;
}
const entrants = (size) => Array.from({ length: size }, (_, i) => ({
  rider_id: `r${String(i).padStart(3, "0")}`, team_id: `team${Math.floor(i / 8)}`, abilities: abilities(i), race_role: "free_role", effort: "normal", fatigue: (i * 3) % 40,
}));
const PROFILES = [
  { race_id: "rt-8737", id: "sp-m", stage_number: 1, profile_type: "mountain", finale_type: "long_climb", distance_km: 178, climbs: [{ name: "Col A", crest_km: 92, category: "2" }, { name: "Col B", crest_km: 168, category: "1", summit_finish: true }], sprints: [{ name: "Sprint", km: 60, kind: "intermediate" }] },
  { race_id: "rt-8737", id: "sp-f", stage_number: 2, profile_type: "flat", finale_type: "sprint", distance_km: 182, climbs: [], sprints: [{ name: "Sprint", km: 90, kind: "intermediate" }] },
  { race_id: "rt-8737", id: "sp-h", stage_number: 3, profile_type: "hilly", finale_type: "punch", distance_km: 160, climbs: [{ name: "Mur", crest_km: 158, category: "3" }], sprints: [] },
];

async function runs() {
  const engine = await loadRaceEngineV4();
  return PROFILES.flatMap((stageProfile) => ["a", "b"].map((seed) => {
    const args = { entrants: entrants(64), stageProfile, seedString: `rt-8737:${seed}:${stageProfile.stage_number}`, stageNumber: stageProfile.stage_number, teamOrderRows: [] };
    return { args, result: engine.simulateStage(args) };
  }));
}

test("#8737 bit-identitet: motorens resultat og run-hashen er ens med og uden positionssporet", async () => {
  const engine = await loadRaceEngineV4();
  // Samme kerne, men uden spor-modulet: saadan saa broen ud foer #8737.
  const { simulateStageV4WithTrace } = await import("./engine/v4/index.ts");
  const modules = {
    core: await import("./engine/v4/index.ts"), tuning: await import("./engine/v4/tuning.ts"), entrants: await import("./engine/v4/adapters/entrantAdapter.ts"),
    route: await import("./engine/v4/adapters/routeAdapter.ts"), orders: await import("./engine/v4/orders/teamOrdersAdapter.ts"), timeline: await import("./engine/v4/timeline.ts"),
  };
  assert.equal(typeof simulateStageV4WithTrace, "function");
  const without = createRaceEngineV4Adapter(modules);
  for (const stageProfile of PROFILES) {
    const args = { entrants: entrants(64), stageProfile, seedString: `rt-8737:id:${stageProfile.stage_number}`, stageNumber: stageProfile.stage_number, teamOrderRows: [] };
    const a = engine.simulateStage(args);
    const b = without.simulateStage(args);
    assert.equal(hashEngineOutput(a), hashEngineOutput(b), `${stageProfile.profile_type}: run-hashen (#1857) maa ikke aendre sig`);
    assert.equal(JSON.stringify(a.ranked), JSON.stringify(b.ranked), `${stageProfile.profile_type}: resultatet maa ikke aendre sig`);
    assert.ok(riderTrackOf(a), "med modulet: et spor");
    assert.equal(riderTrackOf(b), null, "uden modulet: intet spor");
    assert.equal(Object.keys(a).includes("riderTrack"), false, "sporet ligger aldrig i det hashede resultat");
  }
});

test("#8737 sporet: hver rytter én gang pr. graense, km og tid stiger, og slutningen er motorens egne tider", async () => {
  for (const { args, result } of await runs()) {
    const track = riderTrackOf(result);
    const label = args.stageProfile.profile_type;
    assert.ok(track, `${label}: spor`);
    assert.equal(track.version, 1);
    assert.equal(track.frames.length, result.v4Output.groupSnapshots.length + 1, `${label}: startframe + én frame pr. segmentgraense`);
    assert.equal(track.frames.at(-1).km, track.distance_km, `${label}: sidste frame er maalstregen`);
    for (let i = 1; i < track.frames.length; i++) {
      assert.ok(track.frames[i].km >= track.frames[i - 1].km, `${label}: km stiger`);
      assert.ok(track.frames[i].t >= track.frames[i - 1].t, `${label}: tid stiger`);
      const seen = track.frames[i].groups.flatMap((g) => g.r);
      assert.equal(new Set(seen).size, seen.length, `${label}: ingen rytter i to grupper`);
    }
    // Motorens sluttid = frontens tid ved maal + gruppens hul (applyGroupTimes).
    const last = track.frames.at(-1);
    const gapOf = new Map(last.groups.flatMap((g) => g.r.map((r) => [track.riders[r], g.gap])));
    const finished = result.v4Output.results.filter((r) => r.status === "finished" && gapOf.has(r.rider_id));
    assert.ok(finished.length > 30, `${label}: ryttere i maal`);
    for (const r of finished) assert.ok(Math.abs(last.t + gapOf.get(r.rider_id) - r.time_seconds) <= 0.15, `${label}: ${r.rider_id} sluttid ${r.time_seconds} != ${last.t} + ${gapOf.get(r.rider_id)}`);
  }
});

test("#8737 udfoldning: 101 punkter de sidste 10 km, ingen rytter foran fronten, ingen bakker baglaens", async () => {
  for (const { args, result } of await runs()) {
    const track = riderTrackOf(result);
    const samples = riderTrackSamples(track, { windowKm: 10, stepKm: 0.1 });
    assert.equal(samples.length, 101);
    assert.equal(samples.at(-1).front_km, track.distance_km);
    const lastKm = new Map();
    for (const s of samples) {
      for (const p of s.riders) {
        assert.ok(p.km <= s.front_km + 1e-6, `${args.stageProfile.profile_type}: ${p.rider_id} foran fronten`);
        assert.ok(p.km >= (lastKm.get(p.rider_id) ?? -Infinity) - 1e-6, `${args.stageProfile.profile_type}: ${p.rider_id} koerer baglaens ved ${s.front_km}`);
        lastKm.set(p.rider_id, p.km);
      }
    }
    // Fronten er sig selv: hul 0 ved maal er fronten paa maalstregen.
    const atLine = riderPositionsAt(track, track.distance_km);
    assert.equal(atLine[0].gap_s, 0);
    assert.equal(atLine[0].km, track.distance_km);
    // frontKmAt og frontTimeAt er hinandens omvendte.
    for (const km of [0, 33.3, track.distance_km - 5, track.distance_km]) assert.ok(Math.abs(frontKmAt(track, frontTimeAt(track, km)) - km) < 1e-6);
  }
});

test("#8737 buildRiderTrack: hellere intet spor end et forkert", () => {
  const snap = (km, ids, gap = 0) => ({ km, groups: [{ group_id: "g", kind: "peloton", rider_ids: ids, gap_seconds: gap }] });
  const ok = { riderIds: ["a", "b"], distanceKm: 10, groupSnapshots: [snap(5, ["a", "b"]), snap(10, ["a", "b"])], snapshotFrontSeconds: [600, 1200] };
  assert.ok(buildRiderTrack(ok));
  assert.equal(buildRiderTrack({ ...ok, snapshotFrontSeconds: [600] }), null, "laengder matcher ikke");
  assert.equal(buildRiderTrack({ ...ok, snapshotFrontSeconds: null }), null, "ingen fronttider (tidskoersel)");
  assert.equal(buildRiderTrack({ ...ok, snapshotFrontSeconds: [600, Number.NaN] }), null, "ikke-endeligt tal");
  assert.equal(buildRiderTrack({ ...ok, snapshotFrontSeconds: [1200, 600] }), null, "tiden gaar baglaens");
  assert.equal(buildRiderTrack({ ...ok, groupSnapshots: [snap(5, ["a", "x"]), snap(10, ["a", "b"])] }), null, "rytter uden for startlisten");
  assert.equal(buildRiderTrack({ ...ok, riderIds: ["a", "a"] }), null, "dobbelt rytter");
  // En udgaaet rytter (mangler ved naeste graense) vises ikke efter sin sidste kendte graense.
  const out = buildRiderTrack({ ...ok, groupSnapshots: [snap(5, ["a", "b"]), snap(10, ["a"])] });
  assert.deepEqual(riderPositionsAt(out, 7).map((p) => p.rider_id), ["a"]);
  assert.deepEqual(riderPositionsAt(out, 2).map((p) => p.rider_id).sort(), ["a", "b"]);
});

test("#8737 kontakten: kun den eksakte streng \"on\" taender, og en fejl slukker", async () => {
  assert.equal(evaluateRiderTrack8737Flag("on"), true);
  for (const v of ["off", "beta", true, null, undefined, "ON"]) assert.equal(evaluateRiderTrack8737Flag(v), false);
  assert.equal(await isRiderTrack8737Enabled({}, { readStage: async () => "on" }), true);
  assert.equal(await isRiderTrack8737Enabled({}, { readStage: async () => { throw new Error("db"); } }), false);
  assert.equal(isMissingRiderTrackColumn({ code: "PGRST204", message: "Could not find the 'rider_track' column of 'race_stage_timelines' in the schema cache" }), true);
  assert.equal(isMissingRiderTrackColumn({ code: "42703", message: "column \"rider_track\" of relation \"race_stage_timelines\" does not exist" }), true);
  assert.equal(isMissingRiderTrackColumn({ code: "23505", message: "duplicate key" }), false);
});

const snapG = (km, groups) => ({ km, groups: groups.map(([id, ids, gap]) => ({ group_id: id, kind: "peloton", rider_ids: ids, gap_seconds: gap })) });

test("#8737 udfoldning foelger rytterens egen ankomstlinje (Codex P2 paa #9613)", () => {
  // Fronten: km 10 ved 1.000 s, km 20 ved 2.000 s. Rytter b: hul 0 ved km 10, 2.000 s ved km 20.
  const track = buildRiderTrack({
    riderIds: ["a", "b"], distanceKm: 20,
    groupSnapshots: [snapG(10, [["g", ["a", "b"], 0]]), snapG(20, [["f", ["a"], 0], ["s", ["b"], 2000]])],
    snapshotFrontSeconds: [1000, 2000],
  });
  const b = riderPositionsAt(track, 15).find((p) => p.rider_id === "b");
  // b koerer km 10 -> 20 fra 1.000 s til 4.000 s; ved 1.500 s er han ved km 11,67.
  assert.equal(b.km, 11.67);
  assert.ok(Math.abs(b.gap_s - 333.3) <= 0.1, `hul ${b.gap_s}`);
  // Aldrig baglaens, og i maal med sit hul.
  let last = -1;
  for (let km = 0; km <= 20; km += 0.5) { const p = riderPositionsAt(track, km).find((x) => x.rider_id === "b"); assert.ok(p.km >= last - 1e-9); last = p.km; }
  // Naar fronten er i maal (2.000 s), er b ved km 13,33 (han er i maal ved 4.000 s).
  assert.equal(riderPositionsAt(track, 20).find((p) => p.rider_id === "b").km, 13.33);
});

test("#8737 udgaaet rytter (#7639) vises ikke efter udgaaelsen", () => {
  const track = buildRiderTrack({
    riderIds: ["a", "b"], distanceKm: 20,
    groupSnapshots: [snapG(10, [["g", ["a", "b"], 0]]), snapG(20, [["f", ["a"], 0], ["ghost", ["b"], 0]])],
    snapshotFrontSeconds: [1000, 2000],
    timeline: [{ km: 12.5, type: "incident", params: { rider_id: "b", outcome: "abandoned" } }, { km: 3, type: "incident", params: { rider_id: "a", outcome: "time_loss" } }],
  });
  assert.deepEqual(track.out, [{ r: 1, km: 12.5 }]);
  assert.ok(riderPositionsAt(track, 12).some((p) => p.rider_id === "b"), "foer udgaaelsen er han med");
  assert.ok(!riderPositionsAt(track, 13).some((p) => p.rider_id === "b"), "efter udgaaelsen er han vaek");
  assert.ok(riderPositionsAt(track, 20).some((p) => p.rider_id === "a"));
  const none = buildRiderTrack({ riderIds: ["a"], distanceKm: 20, groupSnapshots: [snapG(20, [["f", ["a"], 0]])], snapshotFrontSeconds: [2000] });
  assert.equal("out" in none, false, "ingen udgaaelser: feltet udelades");
});

test("#8737 udgaaet rytter med motorens kunstige hul (3600 s) staar ikke bagud foer uheldet og forsvinder efter", () => {
  // Opus-kontrol P1 paa a810a4233: segmenter paa 10 km, udgaaelse ved km 18, motoren parkerer ham med +3600 s.
  const track = buildRiderTrack({
    riderIds: ["a", "b"], distanceKm: 30,
    groupSnapshots: [
      snapG(10, [["g", ["a", "b"], 0]]),
      snapG(20, [["f", ["a"], 0], ["ghost", ["b"], 3600]]),
      snapG(30, [["f", ["a"], 0], ["ghost", ["b"], 3600]]),
    ],
    snapshotFrontSeconds: [1000, 2000, 3000],
    timeline: [{ km: 18, type: "incident", params: { rider_id: "b", outcome: "abandoned" } }],
  });
  const b15 = riderPositionsAt(track, 15).find((p) => p.rider_id === "b");
  assert.equal(b15.km, 15, "foer uheldet koerer han med sin gruppe");
  assert.equal(b15.gap_s, 0, "intet hul foer uheldet");
  const b179 = riderPositionsAt(track, 17.9).find((p) => p.rider_id === "b");
  assert.ok(b179 && b179.gap_s === 0 && Math.abs(b179.km - 17.9) < 1e-6, "lige foer uheldet er han stadig i gruppen");
  for (const km of [18.5, 20, 25, 30]) assert.ok(!riderPositionsAt(track, km).some((p) => p.rider_id === "b"), `vaek ved front-km ${km}`);
});
