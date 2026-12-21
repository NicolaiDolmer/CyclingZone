import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { routeFromStageProfileRow } from "./adapters/routeAdapter.ts";
import { LIVE_MECHANIC_HOOKS, simulateStageV4 } from "./index.ts";
import { runSegmentLoop } from "./segmentLoop.ts";
import { digestOf, frozenField, frozenStages } from "./testUtils/oldRevisionDigests6199.ts";
import { RACE_V4_TUNING } from "./tuning.ts";
import type { StageInput } from "./types.ts";

// Løkken genkøres fra etapeinput. Ingen produktionslagring eller checkpoint midt på etapen.
test("#8824: lokal PGlite, afbryd efter første arbejde og genkør hele etapen fra samme startliste", async () => {
  const db = new PGlite();
  try {
    const row = frozenStages().find(r => r.profile_type === "hilly")!;
    const startlist = JSON.stringify(frozenField());
    async function readInput(): Promise<StageInput> {
      const field = await db.query<{ rider: StageInput["startlist"][number] }>(
        "SELECT rider FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS field(rider, pos) ORDER BY pos",
        [startlist],
      );
      return {
        route: routeFromStageProfileRow(row as Parameters<typeof routeFromStageProfileRow>[0]),
        startlist: field.rows.map(r => r.rider), orders: [], seed: "8824-0", tuning: RACE_V4_TUNING,
        rules_revision: "s5_profiles_v3", hilly_selection_8799: true, chase_evidence_8824: true,
      };
    }

    const initial = await readInput();
    const complete = runSegmentLoop(initial, LIVE_MECHANIC_HOOKS);
    const first = complete.chaseEvidence8824?.[0];
    assert.ok(first && first.turns.length > 0);
    const interrupted = await readInput();
    assert.throws(() => runSegmentLoop(interrupted, {
      ...LIVE_MECHANIC_HOOKS,
      teamPlay(state, context) {
        if (context.segmentIndex === first.segment_index + 1) {
          assert.ok(state.valley_work_km_7645);
          throw new Error("afbrudt efter føring");
        }
        return LIVE_MECHANIC_HOOKS.teamPlay!(state, context);
      },
    }), /afbrudt efter føring/);

    const retry = await readInput();
    const replay = runSegmentLoop(retry, LIVE_MECHANIC_HOOKS);
    assert.equal(digestOf(replay), digestOf(complete));
    assert.equal(digestOf(simulateStageV4(retry)), digestOf(simulateStageV4({ ...retry, chase_evidence_8824: null })));

    const film = (input: StageInput) => simulateStageV4({ ...input, chase_film_8824: true }).timeline.events
      .filter(e => e.type === "valley_chase_8824");
    const emitted = film(retry);
    assert.ok(emitted.length > 0);
    const persisted = await db.query<{ events: unknown }>("SELECT $1::jsonb AS events", [JSON.stringify(emitted)]);
    assert.deepEqual(persisted.rows[0].events, film(initial));
    for (const event of emitted) {
      const expected = replay.chaseEvidence8824?.find(r => r.to_km === event.km);
      assert.ok(expected);
      assert.deepEqual(event.params.rider_ids,
        expected.turns.filter(t => t.group_id === event.params.group_id).map(t => t.rider_id));
    }

    // Uafhængig kontrol af medlemskab ved indgangen og én føring pr. rytter på stykket.
    const check = await db.query<{ valid: boolean }>(`
      WITH turns AS (
        SELECT (piece->>'segment_index')::int AS idx, turn->>'rider_id' AS rider, turn->>'group_id' AS grp
        FROM jsonb_array_elements($1::jsonb) piece, jsonb_array_elements(piece->'turns') turn
      )
      SELECT count(*) > 0 AND count(*) = count(DISTINCT (idx, rider))
        AND bool_and(EXISTS (
          SELECT FROM jsonb_array_elements($2::jsonb -> (idx - 1) -> 'groups') g
          WHERE g->>'group_id' = grp AND g->'rider_ids' ? rider
        )) AS valid FROM turns
    `, [JSON.stringify(replay.chaseEvidence8824), JSON.stringify(replay.groupSnapshots)]);
    assert.equal(check.rows[0].valid, true);
  } finally {
    await db.close();
  }
});
