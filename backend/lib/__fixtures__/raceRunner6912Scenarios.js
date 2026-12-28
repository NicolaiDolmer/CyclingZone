// #6912: faste, syntetiske etaper gennem raceRunner med den rigtige v4-motor: flad, topankomst,
// hoejt bjerg og kuperet, hvor hold har gemt jag, lad gaa og neutral. Delt af
// breakawayHold6912Flag.test.js og generatoren af den frosne fixture (raceRunner6912FlagOff.json).
// Samme fil koeres i merge-basen (foer kontakten) og i den nye kode; kun hashes forlader modulet
// (hard rule 17). Ingen prod-data, ingen rng.

import { createHash } from "node:crypto";
import { buildRaceResults, buildStageRowsAccumulated } from "../raceRunner.js";
import { loadRaceEngineV4 } from "../raceEngineV4Bridge.js";
import { DEMAND_VECTORS } from "../raceStageProfileGenerator.js";
import { buildSnapshotRows, createEngineInputRecorder } from "../engineInputSnapshot1857.js";
import { entrants7236, stages7236 } from "./raceRunner7236Scenarios.js";

export const RACE_6912 = Object.freeze({ id: "race-6912-runner-fixture", race_type: "stage_race", race_class: "ProSeries", season_id: "s1", stages: 4 });

/** Kontakter der er taendt i dag ved siden af; de skal ogsaa vaere uaendrede. */
export const SIDE_FLAGS_6912 = Object.freeze({ dayForm6649: true, queenStageGap7236: true, letGoOrder7557: true, ittNoDayRoll7726: true, teamChase7730: true, hillySelection8799: true });

export function stages6912() {
  const [flat, summit, descent] = stages7236();
  return [
    flat,
    summit,
    { ...descent, profile_type: "high_mountain", finale_type: "long_climb", demand_vector: DEMAND_VECTORS.high_mountain ?? DEMAND_VECTORS.mountain, climbs: [...descent.climbs.slice(0, 2), { name: "Col D", crest_km: 170, category: "HC", summit_finish: true }] },
    { stage_number: 4, profile_type: "hilly", finale_type: "punch", demand_vector: DEMAND_VECTORS.hilly, distance_km: 170, climbs: [{ name: "Cote E", crest_km: 90, category: "2" }, { name: "Cote F", crest_km: 169, category: "3" }], sprints: [{ name: "Sprint", km: 60, kind: "intermediate" }] },
  ].map((s) => ({ ...s, race_id: RACE_6912.id, id: `sp-6912-${s.stage_number}` }));
}

export function entrants6912() {
  return entrants7236(60, 10).map((e, i) => (i % 6 === 4 ? { ...e, race_role: "hunter" } : e));
}

/** Holdenes gemte ordrer: hvert hold skiftevis jag, lad gaa, neutral og ingen raekke. */
export function teamOrderRows6912() {
  const teams = [...new Set(entrants6912().map((e) => String(e.team_id)))].sort();
  const stances = ["chase", "let_go", "neutral", null];
  return stages6912().flatMap((s) => teams.flatMap((team_id, i) => {
    const breakaway_stance = stances[(i + s.stage_number) % stances.length];
    return breakaway_stance ? [{ team_id, race_id: RACE_6912.id, stage_number: s.stage_number, breakaway_stance, riders: [] }] : [];
  }));
}

/** Motoren med en optager af hver etapes output (argumenter og markeringer uroert). */
function capturing(v4Engine) {
  const outputs = [];
  return { outputs, engine: { ...v4Engine, simulateStage: (args) => { const out = v4Engine.simulateStage(args); outputs.push(out); return out; } } };
}

export function wholeRace6912(v4Engine, rulesRevision, teamOrderRows = teamOrderRows6912(), entrants = entrants6912()) {
  const recorder = createEngineInputRecorder({ raceId: RACE_6912.id });
  const cap = capturing(v4Engine);
  const result = buildRaceResults({ race: RACE_6912, stages: stages6912(), entrants, pointsLookup: {}, v3: true, v4Engine: cap.engine, teamOrderRows, rulesRevision, engineInputRecorder: recorder });
  return { result, recorder, outputs: cap.outputs };
}

export function stageByStage6912(v4Engine, rulesRevision, stageIndex, teamOrderRows = teamOrderRows6912(), entrants = entrants6912()) {
  const recorder = createEngineInputRecorder({ raceId: RACE_6912.id });
  const cap = capturing(v4Engine);
  const result = buildStageRowsAccumulated({
    race: RACE_6912, stagesSorted: stages6912(), stageIndex, entrants, pointsLookup: {},
    priorStageRows: [], v3: true, v4Engine: cap.engine, teamOrderRows, rulesRevision, engineInputRecorder: recorder,
  });
  return { result, recorder, outputs: cap.outputs };
}

const sha = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Checksum, motorens argumenter, motorens output (med tidslinje) og loebets raekker. */
export async function digests6912({ result, recorder, outputs }) {
  const rows = await buildSnapshotRows({ raceId: RACE_6912.id, recorder });
  return {
    inputChecksums: result.runs.map((r) => r.input_checksum),
    inputSha256: rows.map((r) => r.input_sha256),
    outputSha256: rows.map((r) => r.output_sha256),
    timelineSha256: outputs.map((o) => sha(o.timeline)),
    resultSha256: sha({ ...result, runs: result.runs.length }),
  };
}

/** Noeglerne i den frosne fixture: revision x sti x kontakter. */
export const OFF_DIGEST_CASES_6912 = Object.freeze([
  { key: "wholeRace:s5_profiles_v3", run: (e) => wholeRace6912(e, "s5_profiles_v3") },
  { key: "wholeRace:s5_profiles_v3:sideFlags", run: (e) => wholeRace6912({ ...e, ...SIDE_FLAGS_6912 }, "s5_profiles_v3") },
  { key: "wholeRace:s5_profiles_v2", run: (e) => wholeRace6912(e, "s5_profiles_v2") },
  { key: "stageByStage:s5_profiles_v3:stage2", run: (e) => stageByStage6912({ ...e, ...SIDE_FLAGS_6912 }, "s5_profiles_v3", 1) },
  { key: "stageByStage:s5_profiles_v3:stage3", run: (e) => stageByStage6912({ ...e, ...SIDE_FLAGS_6912 }, "s5_profiles_v3", 2) },
]);

/** Motoren som raceRunner faar den uden kontakten. `marks` = felter lagt paa motoren (proeven: kontakten sat til false). */
export async function computeOffDigests6912(marks = {}) {
  const v4Engine = { ...(await loadRaceEngineV4()), ...marks };
  const out = {};
  for (const c of OFF_DIGEST_CASES_6912) out[c.key] = await digests6912(c.run(v4Engine));
  return out;
}
