import test from "node:test";
import assert from "node:assert/strict";
import { routeFromStageProfileRow } from "./adapters/routeAdapter.ts";
import { LIVE_MECHANIC_HOOKS, simulateStageV4 } from "./index.ts";
import { runSegmentLoop } from "./segmentLoop.ts";
import { digestOf, frozenField, frozenStages } from "./testUtils/oldRevisionDigests6199.ts";
import { RACE_V4_TUNING } from "./tuning.ts";
import type { StageInput } from "./types.ts";

// Frosset fra det separate checkout af 474c8f7a56f0fcfb372eb142f804e9e7947f5f84 før #8824.
// Hele etapen og den interne løkke, inklusive log, placeringer, belastning og gruppeure.
const frozen = [
  { seed: "8824-a", work: false, stage: "430699bf093a9df155b6378b70301b6ad022a1d77af25d8459812a9a1829e3b1",
    loop: "45398e10c175be016f4ec276485a1e30d81a16c8f6463a2acf8daf6ee3c1ff20" },
  { seed: "8824-b", work: true, stage: "2e724ea2d5e12c5e8f0a6178c781f8f061349fcc0de9b9fb634f070e97dc8689",
    loop: "84adcb4d960fa8640fffd06571112ee285adc0d017f61e8d8031258ffd6252ad" },
];

function race(seed: string): StageInput {
  const row = frozenStages().find(r => r.profile_type === "hilly")!;
  return {
    route: routeFromStageProfileRow(row as Parameters<typeof routeFromStageProfileRow>[0]),
    startlist: frozenField(), orders: [], seed, tuning: RACE_V4_TUNING,
    rules_revision: "s5_profiles_v3", hilly_selection_8799: true,
  };
}

for (const fixture of frozen) {
  test(`#8824: frossen etape ${fixture.seed}, samme log og resultat med og uden lokal observation`, () => {
    const input = race(fixture.seed);
    const off = runSegmentLoop(input, LIVE_MECHANIC_HOOKS);
    assert.ok(!("chaseEvidence8824" in off));
    assert.equal(digestOf(off), fixture.loop);
    assert.equal(digestOf(simulateStageV4(input)), fixture.stage);

    const enabled = { ...input, chase_evidence_8824: true as const };
    const { chaseEvidence8824: observations, ...loop } = runSegmentLoop(enabled, LIVE_MECHANIC_HOOKS);
    assert.equal(digestOf(loop), fixture.loop);
    assert.equal(digestOf(simulateStageV4(enabled)), fixture.stage);
    assert.ok(observations);
    assert.equal(observations.length > 0, fixture.work);
    assert.deepEqual(runSegmentLoop(enabled, LIVE_MECHANIC_HOOKS).chaseEvidence8824, observations);

    const workers = new Set<string>();
    let last = -1;
    for (const observation of observations) {
      const { segment_index: index, turns, gaps } = observation;
      assert.ok(index > last);
      last = index;
      const before = loop.groupSnapshots[index - 1];
      const after = loop.groupSnapshots[index];
      assert.equal(observation.from_km, before.km);
      assert.equal(observation.to_km, after.km);
      assert.ok(turns.length && gaps.length);
      assert.equal(new Set(turns.map(t => t.rider_id)).size, turns.length);
      for (const turn of turns) {
        workers.add(turn.rider_id);
        assert.equal(turn.team_id, input.startlist.find(e => e.rider_id === turn.rider_id)?.team_id);
        assert.ok(before.groups.some(g => g.group_id === turn.group_id && g.rider_ids.includes(turn.rider_id)));
      }
      for (const gap of gaps) {
        for (const [snapshot, measured] of [[before, gap.from_seconds], [after, gap.to_seconds]] as const) {
          if (measured === null) {
            assert.equal(gap.trend, null);
            continue;
          }
          const behind = snapshot.groups.find(g => g.group_id === gap.group_id)!;
          const ahead = snapshot.groups.find(g => g.group_id === gap.ahead_group_id)!;
          assert.equal(measured, Number((behind.gap_seconds - ahead.gap_seconds).toFixed(2)));
        }
      }
    }
    assert.deepEqual([...workers].sort(), Object.keys(loop.state.valley_work_km_7645 ?? {}).sort());
  });
}

test("#8824: kræver udtrykkeligt tilvalg og aktiv dalmekanik", () => {
  const input = race("8824-b");
  for (const value of [false, null, "true", 1]) {
    const disabled = { ...input, chase_evidence_8824: value } as unknown as StageInput;
    assert.equal(digestOf(runSegmentLoop(disabled, LIVE_MECHANIC_HOOKS)), frozen[1].loop);
  }
  for (const other of [{ hilly_selection_8799: null }, { rules_revision: "legacy" as const }]) {
    const loop = runSegmentLoop({ ...input, ...other, chase_evidence_8824: true }, LIVE_MECHANIC_HOOKS);
    assert.ok(!("chaseEvidence8824" in loop));
  }
});
