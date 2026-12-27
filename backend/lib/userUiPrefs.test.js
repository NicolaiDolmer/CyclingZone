// #7778 · Visningsvalg paa brugeren: allowlist, type-tjek og flet.
import test from "node:test";
import assert from "node:assert/strict";
import { UI_PREF_KEYS, UI_PREF_STRING_MAX, isMissingUiPrefsTable, publicUiPrefs, readUiPrefs, sanitizeUiPrefsPatch, writeUiPrefs } from "./userUiPrefs.js";
import { TABLE_IDS, TABLE_PREF_KEYS, tableHiddenPrefKey, tableOrderPrefKey, tablePhoneHiddenPrefKey, tablePhoneOrderPrefKey } from "./tableRegistry.js";

// rpc: svaret fra merge_user_ui_prefs; standard = funktionen er ikke migreret endnu (PGRST202).
function fakeSupabase({ row = null, readError = null, writeError = null, rpc = { data: null, error: { code: "PGRST202" } } } = {}) {
  const calls = { upserts: [], rpcs: [] };
  return {
    calls,
    async rpc(name, args) {
      calls.rpcs.push({ name, args });
      return rpc;
    },
    from(table) {
      assert.equal(table, "user_ui_prefs");
      return {
        select() { return this; },
        eq() { return this; },
        limit: async () => ({ data: readError ? null : (row ? [row] : []), error: readError }),
        upsert: async (value, opts) => {
          calls.upserts.push({ value, opts });
          return { error: writeError };
        },
      };
    },
  };
}

test("allowlisten har ruten, Løbscenterets divisioner og tabellernes kolonnevalg og intet andet", () => {
  assert.deepEqual([...UI_PREF_KEYS], ["race_route_hidden", "race_results_all", "race_centre_divisions", ...TABLE_PREF_KEYS]);
});

test("#9466: skjulte kolonner og rækkefølge kan gemmes for alle tabeller", () => {
  for (const id of TABLE_IDS) {
    const prefs = {
      [tableHiddenPrefKey(id)]: "salary,+jersey_days", [tableOrderPrefKey(id)]: "value,rating,age",
      // #9329: telefonens eget valg ved siden af computerens.
      [tablePhoneHiddenPrefKey(id)]: "age", [tablePhoneOrderPrefKey(id)]: "age,rating",
    };
    assert.deepEqual(sanitizeUiPrefsPatch({ prefs }), { ok: true, patch: prefs }, id);
    assert.deepEqual(publicUiPrefs(prefs), prefs, id);
    const reset = { [tableHiddenPrefKey(id)]: "", [tableOrderPrefKey(id)]: "" };
    assert.deepEqual(sanitizeUiPrefsPatch({ prefs: reset }), { ok: true, patch: reset }, id);
  }
});

test("#9723: Løbscenterets divisioner gemmes som kommaseparerede id'er, og valget kan tømmes", () => {
  for (const value of ["2,24,31", ""]) {
    const prefs = { race_centre_divisions: value };
    assert.deepEqual(sanitizeUiPrefsPatch({ prefs }), { ok: true, patch: prefs });
    assert.deepEqual(publicUiPrefs(prefs), prefs);
  }
  assert.equal(sanitizeUiPrefsPatch({ prefs: { race_centre_divisions: [2] } }).errorCode, "ui_prefs_invalid_value");
});

test("#9466: kun kolonnenøgler er gyldig tekst", () => {
  const bad = ["a b", "a,,b", ",a", "a,", "<b>", "++a", "{\"a\":1}", "x".repeat(61), "a\n"];
  for (const value of bad) {
    assert.equal(sanitizeUiPrefsPatch({ prefs: { table_column_order_team: value } }).errorCode, "ui_prefs_invalid_value", value);
    assert.deepEqual(publicUiPrefs({ table_column_order_team: value }), {}, value);
  }
});

test("#9466: serveren kender ikke kolonnerne, så en fjernet eller ny kolonne afvises ikke", () => {
  const prefs = { table_column_order_rider_database: "column_that_never_existed,rating" };
  assert.deepEqual(sanitizeUiPrefsPatch({ prefs }), { ok: true, patch: prefs });
});

test("sanitize: kendt noegle med rigtig type gaar igennem", () => {
  assert.deepEqual(sanitizeUiPrefsPatch({ prefs: { race_route_hidden: true } }), { ok: true, patch: { race_route_hidden: true } });
});

test("sanitize: ukendt noegle, forkert type og tomt/forkert body afvises", () => {
  assert.equal(sanitizeUiPrefsPatch({ prefs: { theme: "dark" } }).errorCode, "ui_prefs_unknown_keys");
  assert.equal(sanitizeUiPrefsPatch({ prefs: { race_route_hidden: "yes" } }).errorCode, "ui_prefs_invalid_value");
  assert.equal(sanitizeUiPrefsPatch({ prefs: {} }).errorCode, "ui_prefs_invalid_payload");
  assert.equal(sanitizeUiPrefsPatch({ prefs: [true] }).errorCode, "ui_prefs_invalid_payload");
  assert.equal(sanitizeUiPrefsPatch(null).errorCode, "ui_prefs_invalid_payload");
});

test("#9074: kolonnevalget er en tekst med loft", () => {
  const ok = sanitizeUiPrefsPatch({ prefs: { table_hidden_columns_rider_database: "CLM,TT" } });
  assert.deepEqual(ok, { ok: true, patch: { table_hidden_columns_rider_database: "CLM,TT" } });
  assert.equal(sanitizeUiPrefsPatch({ prefs: { table_hidden_columns_rider_database: true } }).errorCode, "ui_prefs_invalid_value");
  assert.equal(
    sanitizeUiPrefsPatch({ prefs: { table_hidden_columns_rider_database: "x".repeat(UI_PREF_STRING_MAX + 1) } }).errorCode,
    "ui_prefs_invalid_value",
  );
  assert.deepEqual(publicUiPrefs({ table_hidden_columns_rider_database: "x".repeat(UI_PREF_STRING_MAX + 1) }), {});
});

test("publicUiPrefs: kun kendte noegler med rigtig type", () => {
  assert.deepEqual(publicUiPrefs({ race_route_hidden: false, old_key: 1 }), { race_route_hidden: false });
  assert.deepEqual(publicUiPrefs({ race_route_hidden: "x" }), {});
  assert.deepEqual(publicUiPrefs(null), {});
});

test("read: ingen raekke = tomt objekt", async () => {
  assert.deepEqual(await readUiPrefs(fakeSupabase(), "u1"), { prefs: {}, available: true });
});

test("read: manglende tabel giver available=false, anden fejl kastes", async () => {
  assert.deepEqual(await readUiPrefs(fakeSupabase({ readError: { code: "PGRST205" } }), "u1"), { prefs: {}, available: false });
  await assert.rejects(() => readUiPrefs(fakeSupabase({ readError: { code: "XX000", message: "boom" } }), "u1"));
});

test("#9516 write: kun de sendte nøgler går til databasens fletning, i ét kald", async () => {
  const sb = fakeSupabase({ rpc: { data: { applied: true, prefs: { race_route_hidden: true, other: 1 } }, error: null } });
  const out = await writeUiPrefs(sb, "u1", { race_route_hidden: true });
  assert.deepEqual(out, { prefs: { race_route_hidden: true }, available: true });
  assert.deepEqual(sb.calls.rpcs, [{ name: "merge_user_ui_prefs", args: { p_user_id: "u1", p_patch: { race_route_hidden: true }, p_expected: null } }]);
  assert.equal(sb.calls.upserts.length, 0, "ingen læs-flet-skriv af hele rækken");
});

test("#9516 write: en afvist forventning giver conflict med kontoens aktuelle valg", async () => {
  const sb = fakeSupabase({ rpc: { data: { applied: false, prefs: { table_hidden_columns_team: "age" } }, error: null } });
  const out = await writeUiPrefs(sb, "u1", { table_hidden_columns_team: "sprint" }, { table_hidden_columns_team: null });
  assert.deepEqual(out, { prefs: { table_hidden_columns_team: "age" }, available: true, conflict: true });
  assert.deepEqual(sb.calls.rpcs[0].args.p_expected, { table_hidden_columns_team: null });
});

test("#9516 write: en anden databasefejl kastes", async () => {
  const sb = fakeSupabase({ rpc: { data: null, error: { code: "XX000", message: "boom" } } });
  await assert.rejects(() => writeUiPrefs(sb, "u1", { race_route_hidden: true }));
});

test("write før migrationen: fletter med den gemte raekke og upserter paa user_id", async () => {
  const sb = fakeSupabase({ row: { prefs: { race_route_hidden: false } } });
  const out = await writeUiPrefs(sb, "u1", { race_route_hidden: true });
  assert.deepEqual(out, { prefs: { race_route_hidden: true }, available: true });
  assert.equal(sb.calls.upserts.length, 1);
  assert.deepEqual(sb.calls.upserts[0].value.prefs, { race_route_hidden: true });
  assert.deepEqual(sb.calls.upserts[0].opts, { onConflict: "user_id" });
});

test("#9466 write: en gemt nøgle serveren ikke kender bliver stående, men sendes ikke ud", async () => {
  const stored = { race_route_hidden: true, table_column_order_future_table: "a,b" };
  const sb = fakeSupabase({ row: { prefs: stored } });
  const out = await writeUiPrefs(sb, "u1", { table_column_order_team: "age,rating" });
  assert.deepEqual(sb.calls.upserts[0].value.prefs, { ...stored, table_column_order_team: "age,rating" });
  assert.deepEqual(out.prefs, { race_route_hidden: true, table_column_order_team: "age,rating" });
});

test("write: manglende tabel skriver intet", async () => {
  const sb = fakeSupabase({ readError: { code: "42P01" } });
  assert.deepEqual(await writeUiPrefs(sb, "u1", { race_route_hidden: true }), { prefs: {}, available: false });
  assert.equal(sb.calls.upserts.length, 0);
});

test("#9516 sanitize: forventede værdier kun for nøgler, der skrives, og kun gyldige eller null", () => {
  const prefs = { table_hidden_columns_team: "age" };
  assert.deepEqual(sanitizeUiPrefsPatch({ prefs, expected: { table_hidden_columns_team: null } }), { ok: true, patch: prefs, expected: { table_hidden_columns_team: null } });
  assert.deepEqual(sanitizeUiPrefsPatch({ prefs, expected: { table_hidden_columns_team: "salary" } }).expected, { table_hidden_columns_team: "salary" });
  assert.equal(sanitizeUiPrefsPatch({ prefs, expected: { race_route_hidden: true } }).errorCode, "ui_prefs_invalid_value");
  assert.equal(sanitizeUiPrefsPatch({ prefs, expected: { table_hidden_columns_team: "a b" } }).errorCode, "ui_prefs_invalid_value");
  assert.equal(sanitizeUiPrefsPatch({ prefs, expected: [] }).errorCode, "ui_prefs_invalid_payload");
  assert.equal(sanitizeUiPrefsPatch({ prefs, expected: null }).errorCode, "ui_prefs_invalid_payload");
});

test("isMissingUiPrefsTable", () => {
  assert.equal(isMissingUiPrefsTable({ code: "42P01" }), true);
  assert.equal(isMissingUiPrefsTable({ message: 'relation "public.user_ui_prefs" does not exist' }), true);
  assert.equal(isMissingUiPrefsTable({ code: "23505" }), false);
  assert.equal(isMissingUiPrefsTable(null), false);
});
