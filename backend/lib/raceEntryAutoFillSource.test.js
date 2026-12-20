import test from "node:test";
import assert from "node:assert/strict";

import {
  AUTO_FILL_SOURCES,
  isMissingAutoFillSourceColumn,
  stripAutoFillSource,
  writeRaceEntriesWithSource,
  replaceTeamRaceEntries,
  isMissingReplaceTeamRaceEntriesRpc,
  sortRowsByRider,
  startListDateErrorCode,
  START_LIST_DATE_SETTLED_ERROR,
  startListRejectedRiderId,
} from "./raceEntryAutoFillSource.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const PGRST204 = {
  code: "PGRST204",
  message: "Could not find the 'auto_filled_source' column of 'race_entries' in the schema cache",
};
const PG_42703 = { code: "42703", message: 'column "auto_filled_source" of relation "race_entries" does not exist' };

// Minimal race_entries-mock: `missingColumn` afviser enhver skrivning der sender feltet
// (vinduet mellem backend-deploy og migrationen); `nextError` er en anden fejl.
function makeSupabase({ missingColumn = false, nextError = null } = {}) {
  const writes = [];
  const respond = (method, rows, opts) => {
    writes.push({ method, rows, opts });
    if (missingColumn && rows.some((r) => "auto_filled_source" in r)) return Promise.resolve({ error: PGRST204 });
    return Promise.resolve({ error: nextError });
  };
  return {
    writes,
    from(table) {
      assert.equal(table, "race_entries");
      return {
        insert: (rows) => respond("insert", rows),
        upsert: (rows, opts) => respond("upsert", rows, opts),
      };
    },
  };
}

const ROWS = [
  { race_id: "r1", rider_id: "a", team_id: "t1", race_role: "captain", is_auto_filled: true, auto_filled_source: "start_rescue" },
  { race_id: "r1", rider_id: "b", team_id: "t1", race_role: "helper", is_auto_filled: true, auto_filled_source: "start_rescue" },
];

test("kilderne matcher CHECK-constrainten i migrationen (ingen default-kilde, ingen stavefejl)", () => {
  const sql = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "..", "database", "2026-09-23-5246-late-fill-log.sql"),
    "utf8",
  );
  const check = sql.match(/race_entries_auto_filled_source_check\s+CHECK \(auto_filled_source IS NULL OR auto_filled_source IN \(([^)]*)\)/);
  assert.ok(check, "CHECK-constrainten findes i migrationen");
  const inSql = [...check[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(inSql, Object.values(AUTO_FILL_SOURCES).sort());
});

test("isMissingAutoFillSourceColumn: PGRST204 og 42703 paa NETOP auto_filled_source", () => {
  assert.equal(isMissingAutoFillSourceColumn(PGRST204), true);
  assert.equal(isMissingAutoFillSourceColumn(PG_42703), true);
});

test("isMissingAutoFillSourceColumn: andre fejl sluges aldrig", () => {
  assert.equal(isMissingAutoFillSourceColumn(null), false);
  assert.equal(isMissingAutoFillSourceColumn({ code: "PGRST204", message: "Could not find the 'other' column" }), false);
  assert.equal(isMissingAutoFillSourceColumn({ code: "23505", message: "auto_filled_source duplicate" }), false);
  assert.equal(isMissingAutoFillSourceColumn({ code: "23P01", message: "no_rider_double_booking" }), false);
});

test("stripAutoFillSource fjerner kun kilde-feltet og muterer ikke input", () => {
  const out = stripAutoFillSource(ROWS);
  assert.ok(out.every((r) => !("auto_filled_source" in r)));
  assert.equal(out[0].race_role, "captain");
  assert.equal(ROWS[0].auto_filled_source, "start_rescue", "input uroert");
});

test("writeRaceEntriesWithSource: kolonnen findes → een skrivning med kilden", async () => {
  const supabase = makeSupabase();
  const res = await writeRaceEntriesWithSource({ supabase, rows: ROWS });
  assert.equal(res.error, null);
  assert.equal(res.sourceDropped, false);
  assert.equal(supabase.writes.length, 1);
  assert.equal(supabase.writes[0].rows[0].auto_filled_source, "start_rescue");
});

test("writeRaceEntriesWithSource (a): kolonnen mangler (deploy-vinduet) → proever EEN gang igen uden kilden", async () => {
  const supabase = makeSupabase({ missingColumn: true });
  const res = await writeRaceEntriesWithSource({ supabase, rows: ROWS });
  assert.equal(res.error, null);
  assert.equal(res.sourceDropped, true);
  assert.equal(supabase.writes.length, 2);
  assert.ok(supabase.writes[1].rows.every((r) => !("auto_filled_source" in r)));
  assert.equal(supabase.writes[1].rows.length, 2, "alle raekker skrives stadig");
});

test("writeRaceEntriesWithSource: upsertOptions bevares paa begge forsoeg", async () => {
  const supabase = makeSupabase({ missingColumn: true });
  const opts = { onConflict: "race_id,rider_id", ignoreDuplicates: true };
  await writeRaceEntriesWithSource({ supabase, rows: ROWS, upsertOptions: opts });
  assert.deepEqual(supabase.writes.map((w) => [w.method, w.opts]), [["upsert", opts], ["upsert", opts]]);
});

test("writeRaceEntriesWithSource: en anden fejl returneres uaendret uden nyt forsoeg (kalderen klassificerer)", async () => {
  const other = { code: "23P01", message: "conflicting key value violates exclusion constraint" };
  const supabase = makeSupabase({ nextError: other });
  const res = await writeRaceEntriesWithSource({ supabase, rows: ROWS });
  assert.equal(res.error, other);
  assert.equal(supabase.writes.length, 1);
});

// #9231 fund 3: startliste-triggeren laaser (rytter, dato) pr. raekke; alle skrivere sender
// derfor raekkerne i samme rytterorden, og triggerens to fejl faar navngivne koder.
test("writeRaceEntriesWithSource: raekkerne skrives i fast (rytter, loeb)-orden uden at roere input", async () => {
  const supabase = makeSupabase();
  const rows = [
    { race_id: "r2", rider_id: "b", team_id: "t1" },
    { race_id: "r1", rider_id: "b", team_id: "t1" },
    { race_id: "r9", rider_id: "a", team_id: "t1" },
  ];
  await writeRaceEntriesWithSource({ supabase, rows });
  assert.deepEqual(supabase.writes[0].rows.map((r) => `${r.rider_id}${r.race_id}`), ["ar9", "br1", "br2"]);
  assert.deepEqual(rows.map((r) => `${r.rider_id}${r.race_id}`), ["br2", "br1", "ar9"]);
  assert.deepEqual(sortRowsByRider([]), []);
});

test("startListDateErrorCode: afregnet dato og dato under afregning; alt andet er null", () => {
  assert.equal(startListDateErrorCode({ code: "23514", message: "selection_rider_date_settled: rider x already trained" }), START_LIST_DATE_SETTLED_ERROR);
  assert.equal(startListDateErrorCode({ code: "55P03", message: "selection_save_busy: training date 2026-11-09 is settling" }), "selection_save_busy");
  assert.equal(startListDateErrorCode({ code: "23505", message: "no_rider_double_booking_day" }), null);
  assert.equal(startListDateErrorCode(null), null);
});

// Mock med en kø af svar: hver skrivning tager det næste svar (null = ok).
function scriptedSupabase(responses) {
  const writes = [];
  return {
    writes,
    from: () => ({ insert: (rows) => { writes.push(rows); return Promise.resolve({ error: responses.shift() ?? null }); } }),
  };
}
const A = "00000000-0000-0000-0000-00000000000a", B = "00000000-0000-0000-0000-00000000000b";
const BUSY = { code: "55P03", message: "selection_save_busy: training date 2026-11-09 is settling" };
const settled = (rider) => ({ code: "23514", message: `selection_rider_date_settled: rider ${rider} already trained on a stage date of race r1` });
const noSleep = async () => {};

test("writeRaceEntriesWithSource: 'optaget' proeves igen, og lykkes naar datoen er afregnet", async () => {
  const supabase = scriptedSupabase([BUSY, BUSY, null]);
  const res = await writeRaceEntriesWithSource({ supabase, rows: [{ race_id: "r1", rider_id: A }], sleep: noSleep });
  assert.equal(res.error, null);
  assert.equal(supabase.writes.length, 3);
});

test("writeRaceEntriesWithSource: 'optaget' efter alle genforsoeg returneres som fejl", async () => {
  const supabase = scriptedSupabase([BUSY, BUSY, BUSY, BUSY]);
  const res = await writeRaceEntriesWithSource({ supabase, rows: [{ race_id: "r1", rider_id: A }], sleep: noSleep });
  assert.equal(startListDateErrorCode(res.error), "selection_save_busy");
  assert.equal(supabase.writes.length, 4);
});

test("writeRaceEntriesWithSource: systemskrivere tager den afviste rytter ud og skriver resten", async () => {
  const supabase = scriptedSupabase([settled(A), null]);
  const rows = [{ race_id: "r1", rider_id: B }, { race_id: "r1", rider_id: A }];
  const res = await writeRaceEntriesWithSource({ supabase, rows, dropRejectedRiders: true, sleep: noSleep });
  assert.equal(res.error, null);
  assert.deepEqual(res.droppedRiderIds, [A]);
  assert.deepEqual(res.writtenRows.map((r) => r.rider_id), [B]);
  assert.deepEqual(supabase.writes[1].map((r) => r.rider_id), [B]);
});

test("writeRaceEntriesWithSource: spillerens gem faar afvisningen som fejl, intet tages ud", async () => {
  const supabase = scriptedSupabase([settled(A)]);
  const res = await writeRaceEntriesWithSource({ supabase, rows: [{ race_id: "r1", rider_id: A }, { race_id: "r1", rider_id: B }], sleep: noSleep });
  assert.equal(startListDateErrorCode(res.error), START_LIST_DATE_SETTLED_ERROR);
  assert.deepEqual(res.writtenRows, []);
  assert.equal(supabase.writes.length, 1);
  assert.equal(startListRejectedRiderId(settled(A)), A);
  assert.equal(startListRejectedRiderId(BUSY), null);
  // #9248: the race-day guard's text names the rider the same way.
  assert.equal(startListRejectedRiderId({ code: "23514", message: `selection_rider_date_settled: rider ${A} already trained on race day 43` }), A);
});

// #9231 (Codex P1 paa #9247): atomisk erstatning af et holds startliste for eet loeb.
function rpcClient(results) {
  const calls = [];
  const legacy = [];
  return {
    calls, legacy,
    async rpc(name, args) { calls.push({ name, args }); return { error: results.shift() ?? null }; },
    from(table) {
      assert.equal(table, "race_entries");
      const b = { eq() { return b; }, then(res, rej) { legacy.push("delete"); return Promise.resolve({ error: null }).then(res, rej); } };
      return { delete: () => b, insert: async (rows) => { legacy.push(["insert", rows.map((r) => r.rider_id)]); return { error: null }; } };
    },
  };
}
const NO_SLEEP = async () => {};
const MISSING_RPC = { code: "PGRST202", message: "Could not find the function public.replace_team_race_entries(p_race_id, p_rows, p_team_id) in the schema cache" };

test("#9231: replaceTeamRaceEntries kalder RPC'en med raekker i rytterorden og kun loebets felter", async () => {
  const supabase = rpcClient([null]);
  const res = await replaceTeamRaceEntries({ supabase, teamId: "T", raceId: "R", sleep: NO_SLEEP, rows: [
    { race_id: "R", team_id: "T", rider_id: B, race_role: "helper", is_auto_filled: true, auto_filled_source: "manager_auto" },
    { race_id: "R", team_id: "T", rider_id: A, race_role: "captain", is_auto_filled: true, auto_filled_source: "manager_auto" },
  ] });
  assert.deepEqual(res, { error: null, stage: null, oldRowsDeleted: true });
  assert.equal(supabase.calls.length, 1);
  assert.equal(supabase.calls[0].name, "replace_team_race_entries");
  assert.equal(supabase.calls[0].args.p_team_id, "T");
  assert.equal(supabase.calls[0].args.p_race_id, "R");
  assert.deepEqual(supabase.calls[0].args.p_rows.map((r) => r.rider_id), [A, B].sort());
  assert.deepEqual(Object.keys(supabase.calls[0].args.p_rows[0]).sort(), ["auto_filled_source", "is_auto_filled", "race_role", "rider_id"]);
  assert.deepEqual(supabase.legacy, []);
});

test("#9231: replaceTeamRaceEntries: afvist rytter ruller tilbage; de gamle raekker er ikke slettet", async () => {
  const supabase = rpcClient([settled(A)]);
  const res = await replaceTeamRaceEntries({ supabase, teamId: "T", raceId: "R", rows: [{ rider_id: A }], sleep: NO_SLEEP });
  assert.equal(res.stage, "replace");
  assert.equal(res.oldRowsDeleted, false);
  assert.equal(startListDateErrorCode(res.error), START_LIST_DATE_SETTLED_ERROR);
  assert.equal(supabase.calls.length, 1);
});

test("#9231: replaceTeamRaceEntries proever 'optaget' igen og giver op efter busyRetries", async () => {
  const ok = rpcClient([BUSY, BUSY, null]);
  assert.equal((await replaceTeamRaceEntries({ supabase: ok, teamId: "T", raceId: "R", rows: [{ rider_id: A }], sleep: NO_SLEEP })).error, null);
  assert.equal(ok.calls.length, 3);
  const stuck = rpcClient([BUSY, BUSY, BUSY, BUSY, BUSY]);
  const res = await replaceTeamRaceEntries({ supabase: stuck, teamId: "T", raceId: "R", rows: [{ rider_id: A }], sleep: NO_SLEEP, busyRetries: 3 });
  assert.equal(stuck.calls.length, 4);
  assert.equal(res.oldRowsDeleted, false);
});

test("#9231: replaceTeamRaceEntries falder tilbage til slet-og-indsaet, naar RPC'en ikke findes endnu", async () => {
  const supabase = rpcClient([MISSING_RPC]);
  const res = await replaceTeamRaceEntries({ supabase, teamId: "T", raceId: "R", rows: [{ race_id: "R", rider_id: A }], sleep: NO_SLEEP });
  assert.deepEqual(res, { error: null, stage: null, oldRowsDeleted: true });
  assert.deepEqual(supabase.legacy, ["delete", ["insert", [A]]]);
  assert.equal(isMissingReplaceTeamRaceEntriesRpc(MISSING_RPC), true);
  assert.equal(isMissingReplaceTeamRaceEntriesRpc({ code: "PGRST202", message: "Could not find the function public.other_fn" }), false);
  assert.equal(isMissingReplaceTeamRaceEntriesRpc(BUSY), false);
});
