import test from "node:test";
import assert from "node:assert/strict";
import { getTeamOrdersContext, loadStageRoleByRider } from "./raceTeamOrdersApi.js";
import { loadRaceDayRoleByRider } from "./raceDayRoleYield5950.js";

function fixture(snapshot, overrides = [], stage = 1, missing = null) {
  const entries = [
    { rider_id: "original", race_role: "captain" },
    { rider_id: "starter", race_role: "helper", start_rescue_role: "captain" },
    { rider_id: "other", race_role: "helper" },
  ].map(e => ({ ...e, race_id: "r", team_id: "t" }));
  const tables = {
    race_entries: entries,
    race_simulation_runs: snapshot ? [{ race_id: "r", stage_number: stage, entrant_snapshot: snapshot }] : [],
    race_stage_roles: overrides,
  };
  const supabase = { from(table) {
    let rows = tables[table] ?? [];
    return { select(columns) {
      if (missing && table === "race_entries" && columns.includes("start_rescue_role")) this.error = missing;
      return this;
    }, eq(key, value) { return this.in(key, [value]); },
      in(key, values) { rows = rows.filter(row => values.includes(row[key])); return this; },
      then(resolve) { resolve(this.error ? { error: this.error } : { data: rows }); } };
  } };
  return { supabase, entries };
}

const stageByRider = new Map(["starter", "other"].map(id => [id, { raceId: "r", stageNumber: 2 }]));
const context = supabase => getTeamOrdersContext({ supabase, race: { id: "r", stages: 2, stages_completed: 1 }, teamId: "t" });
const snapshot = [{ rider_id: "starter" }, "other"];
const overrides = [{ race_id: "r", stage_number: 2, rider_id: "other", race_role: "captain" }];

test("#9667 orders use only actual starters and the explicit stage leader wins", async () => {
  const { supabase, entries } = fixture(snapshot);
  const { baseRoleByRider } = await context(supabase);
  assert.equal(baseRoleByRider.get("starter"), "captain");
  assert.equal(baseRoleByRider.has("original"), false);
  const roles = await loadStageRoleByRider({ supabase, raceId: "r", stageNumber: 2, baseRoleByRider, overrideRows: overrides });
  assert.equal(roles.get("other"), "captain");
  assert.equal(roles.get("starter"), "helper");
  assert.equal(entries[0].race_role, "captain");
});

test("#9667 race day reads the actual replacement before stage overrides", async () => {
  for (const stageRows of [[], overrides]) {
    const { supabase } = fixture(snapshot, stageRows);
    const roles = await loadRaceDayRoleByRider({ supabase, stageByRider });
    assert.equal(roles.get("starter"), stageRows.length ? "helper" : "captain");
    assert.equal(roles.get("other"), stageRows.length ? "captain" : "helper");
    assert.equal(roles.has("original"), false);
  }
});

test("#9667 an original captain who also started still holds the role after leaving the race", async () => {
  const { supabase } = fixture([...snapshot, "original"]);
  const roles = await loadRaceDayRoleByRider({ supabase, stageByRider });
  assert.equal(roles.get("starter"), "helper");
  assert.equal(roles.has("original"), false);
});

test("#9667 stage two alone is no proof of the original field", async () => {
  const { supabase } = fixture(snapshot, [], 2);
  assert.equal((await context(supabase)).baseRoleByRider.get("starter"), "helper");
  assert.equal((await loadRaceDayRoleByRider({ supabase, stageByRider })).get("starter"), "helper");
});

test("#9667 a missing optional role column retains base reads but unrelated failures stay visible", async () => {
  const { supabase } = fixture(null, [], 1, { code: "42703", message: "missing start_rescue_role" });
  assert.equal((await context(supabase)).baseRoleByRider.get("original"), "captain");
  assert.equal((await loadRaceDayRoleByRider({ supabase, stageByRider })).get("starter"), "helper");
  await assert.rejects(context(fixture(null, [], 1, { code: "42501", message: "denied" }).supabase), /denied/);
});

test("#9667 no first-stage snapshot means no inferred swap", async () => {
  const { supabase } = fixture(null);
  const { baseRoleByRider } = await context(supabase);
  assert.equal(baseRoleByRider.get("original"), "captain");
  assert.equal(baseRoleByRider.get("starter"), "helper");
  assert.equal((await loadRaceDayRoleByRider({ supabase, stageByRider })).get("starter"), "helper");
});
