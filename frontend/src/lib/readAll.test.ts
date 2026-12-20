import test from "node:test";
import assert from "node:assert/strict";
import { readAll, readAllIn, type PagedQuery } from "./readAll.ts";

type Row = { id: number | string | null; group?: string; points?: number };

/** En lille PostgREST-lignende tabel. `afterPage` kører efter hvert sidekald, så en prøve kan
 * indsætte eller slette en række mellem to sider, præcis som i drift. */
function table(initial: Row[], { cap = Infinity, afterPage = (_n: number, _rows: Row[]) => {}, compare = (x: never, y: never): number => (x < y ? -1 : x > y ? 1 : 0) } = {}) {
  const rows = [...initial];
  const calls: string[] = [];
  let pages = 0;
  const build = (): PagedQuery => {
    const filters: Array<(r: Row) => boolean> = [];
    const orders: Array<{ column: keyof Row; ascending: boolean; nullsFirst: boolean }> = [];
    const run = (from: number, to: number) => {
      let out = rows.filter((r) => filters.every((f) => f(r)));
      out.sort((a, b) => {
        for (const { column, ascending, nullsFirst } of orders) {
          // Som Postgres: NULL sidst ved stigende orden, medmindre nullsFirst er sat.
          const an = a[column] === null || a[column] === undefined;
          const bn = b[column] === null || b[column] === undefined;
          if (an || bn) {
            if (an && bn) continue;
            return an === nullsFirst ? -1 : 1;
          }
          const order = compare(a[column] as never, b[column] as never);
          if (order !== 0) return ascending ? order : -order;
        }
        return 0;
      });
      out = out.slice(from, Math.min(to + 1, from + cap));
      pages += 1;
      const snapshot = out.map((r) => ({ ...r }));
      afterPage(pages, rows);
      return Promise.resolve({ data: snapshot, error: null });
    };
    const q: PagedQuery = {
      gt(column, value) { calls.push(`gt:${column}`); filters.push((r) => r[column as keyof Row] !== null && r[column as keyof Row] !== undefined && compare(r[column as keyof Row] as never, value as never) > 0); return q; },
      in(column, values) { filters.push((r) => values.includes(r[column as keyof Row])); return q; },
      order(column, options) { calls.push(`order:${column}`); orders.push({ column: column as keyof Row, ascending: options?.ascending !== false, nullsFirst: options?.nullsFirst ?? options?.ascending === false }); return q; },
      limit(count) { calls.push(`limit:${count}`); return run(0, count - 1); },
    };
    return q;
  };
  return { build, rows, calls, pages: () => pages };
}

const ids = (n: number, start = 1) => Array.from({ length: n }, (_, i) => ({ id: start + i, group: i % 2 ? "b" : "a", points: i % 7 }));

test("keyset reads every row past the 1,000-row cap, ordered by id", async () => {
  const t = table(ids(2500), { cap: 1000 });
  const rows = await readAll<Row>(t.build);
  assert.equal(rows.length, 2500);
  assert.deepEqual(rows.slice(0, 3).map((r) => r.id), [1, 2, 3]);
  assert.ok(t.calls.includes("order:id"));
  assert.equal(t.calls.filter((c) => c === "gt:id").length, 2, "page 2 and 3 start after the last seen id");
});

test("a row inserted in front of the cursor between pages is neither counted twice nor pushes another out", async () => {
  // Offset ville her tælle række 3 to gange (den rykker en plads ned forbi sidegrænsen).
  const t = table(ids(6, 10), { afterPage: (n, rows) => { if (n === 1) rows.push({ id: 1, group: "a" }); } });
  const rows = await readAll<Row>(t.build, { pageSize: 3 });
  const seen = rows.map((r) => r.id);
  assert.equal(new Set(seen).size, seen.length, "no duplicates");
  assert.deepEqual(seen, [10, 11, 12, 13, 14, 15]);
});

test("a row deleted between pages never makes the next row disappear", async () => {
  const t = table(ids(6), { afterPage: (n, rows) => { if (n === 1) rows.splice(0, 1); } });
  const rows = await readAll<Row>(t.build, { pageSize: 3 });
  assert.deepEqual(rows.map((r) => r.id), [1, 2, 3, 4, 5, 6]);
});

test("keyset never compares values in JavaScript: a text key in Danish collation is read completely", async () => {
  // Kontrol-fund 2 (#9547): i dansk kollation kommer "aa" (= å) efter "z", i JavaScript før.
  // En JavaScript-sammenligning af nøglen afbrød før opslaget midt i tabellen.
  const da = new Intl.Collator("da");
  const keys = ["aa1", "aa2", "b1", "b2", "z1", "z2", "æ1", "ø1", "å1"];
  const t = table(keys.map((id) => ({ id })), { cap: 1000, compare: (x, y) => da.compare(String(x), String(y)) });
  const rows = await readAll<Row>(t.build, { pageSize: 2 });
  assert.equal(rows.length, keys.length);
  assert.deepEqual(new Set(rows.map((r) => r.id)), new Set(keys));
  assert.deepEqual(rows.map((r) => r.id), [...keys].sort(da.compare), "the order is the database's own");
});

test("orderBy does not exist: passing it is an error, never a silent JavaScript sort", async () => {
  const t = table(ids(3));
  await assert.rejects(readAll(t.build, { orderBy: [{ column: "points" }] } as never), TypeError);
  await assert.rejects(readAllIn([1], "id", t.build, { orderBy: [{ column: "points" }] } as never), TypeError);
  await assert.rejects(readAllIn([], "id", t.build, { orderBy: [{ column: "points" }] } as never), TypeError, "also for an empty list");
  await assert.rejects(readAllIn([], "id", t.build, { pageSize: 5000 }), RangeError, "also for an empty list");
  assert.equal(t.pages(), 0);
});

test("pageSize must be an integer from 1 to 1,000 and chunkSize a positive integer", async () => {
  // Kontrol-fund (#9547): pageSize 1500 gav kun 1.000 af 1.500 rækker (PostgREST afkorter tavst).
  const t = table(ids(1500), { cap: 1000 });
  for (const pageSize of [1500, 0, -1, 1.5, Number.NaN]) {
    await assert.rejects(readAll(t.build, { pageSize }), RangeError, `pageSize ${pageSize}`);
  }
  for (const chunkSize of [0, -5, 2.5, Number.NaN]) {
    await assert.rejects(readAllIn([1, 2], "id", t.build, { chunkSize }), RangeError, `chunkSize ${chunkSize}`);
  }
  await assert.rejects(readAllIn([1], "id", t.build, { pageSize: 5000 }), RangeError);
  assert.equal(t.pages(), 0, "nothing is read before the options are valid");
  assert.equal((await readAll<Row>(t.build, { pageSize: 1000 })).length, 1500);
});

test("null and non-integer options are rejected, never replaced by the default (kontrol 4)", async () => {
  // Kontrol 4 (#9547): pageSize: null slap gennem valideringen og gav .limit(null), og
  // readAllIn([]) returnerede uden fejl. Kun et udeladt felt får standardværdien.
  const t = table(ids(5));
  for (const pageSize of [null, "10", true, 10.5, Infinity]) {
    const options = { pageSize } as never;
    await assert.rejects(readAll(t.build, options), RangeError, `readAll pageSize ${String(pageSize)}`);
    await assert.rejects(readAllIn([1], "id", t.build, options), RangeError, `readAllIn pageSize ${String(pageSize)}`);
    await assert.rejects(readAllIn([], "id", t.build, options), RangeError, `empty list, pageSize ${String(pageSize)}`);
  }
  for (const chunkSize of [null, "3"]) {
    const options = { chunkSize } as never;
    await assert.rejects(readAllIn([], "id", t.build, options), RangeError, `empty list, chunkSize ${String(chunkSize)}`);
  }
  for (const key of [null, "", 7]) {
    const options = { key } as never;
    await assert.rejects(readAll(t.build, options), TypeError, `key ${String(key)}`);
    await assert.rejects(readAllIn([], "id", t.build, options), TypeError, `empty list, key ${String(key)}`);
  }
  assert.equal(t.pages(), 0, "nothing is read before the options are valid");
  assert.equal((await readAll<Row>(t.build, { pageSize: undefined })).length, 5, "undefined still means the default");
});

test("a bigint key beyond 2^53 is an error, never two rows collapsed into one", async () => {
  // Kontrol-fund 3 (#9547): 9007199254740993 og 9007199254740992 bliver samme JavaScript-tal.
  const t = table([{ id: 9007199254740992 }, { id: Number("9007199254740993") }]);
  await assert.rejects(readAll<Row>(t.build), RangeError);
  await assert.rejects(readAll<Row>(table([{ id: 1.5 }]).build), RangeError, "a fractional key is not a key");
});

test("a bigint key selected as text is read exactly", async () => {
  const big = ["9007199254740992", "9007199254740993", "9007199254740994"];
  const t = table(big.map((id) => ({ id })), { compare: (x, y) => { const d = BigInt(String(x)) - BigInt(String(y)); return d < 0n ? -1 : d > 0n ? 1 : 0; } });
  const rows = await readAll<Row>(t.build, { pageSize: 2 });
  assert.deepEqual(rows.map((r) => r.id), big);
});

test("a row without the key is an error, never a silent duplicate", async () => {
  const t = table([{ id: 1 }, { id: null }]);
  await assert.rejects(readAll<Row>(t.build), /mangler "id"/);
});

test("a full page with no new key stops instead of looping", async () => {
  const fake: PagedQuery = {
    gt() { return fake; }, in() { return fake; }, order() { return fake; },
    limit: () => Promise.resolve({ data: [{ id: 1 }, { id: 1 }], error: null }),
  };
  await assert.rejects(readAll(() => fake, { pageSize: 2 }), /ingen nye/);
});

test("a supabase error is thrown, never an empty or partial list", async () => {
  const failing: PagedQuery = {
    gt() { return failing; }, in() { return failing; }, order() { return failing; },
    limit: () => Promise.resolve({ data: null, error: { message: "permission denied", code: "42501" } }),
  };
  await assert.rejects(readAll(() => failing), /permission denied/);
});

test("readAllIn chunks the id list, skips duplicate ids and counts a row once across chunks", async () => {
  const t = table(ids(250));
  const wanted = [...ids(250).map((r) => r.id), 1, 2, null];
  const rows = await readAllIn<Row>(wanted, "id", t.build, { chunkSize: 100 });
  assert.equal(rows.length, 250);
  assert.equal(new Set(rows.map((r) => r.id)).size, 250);
});

test("an empty id list makes no call", async () => {
  const t = table(ids(3));
  assert.deepEqual(await readAllIn([], "id", t.build), []);
  assert.equal(t.pages(), 0);
});

test("a NULL key is rejected, never dropped silently after the first page (kontrol 5)", async () => {
  // Kontrol 5 (#9547): gt udelukker NULL, så med Postgres' standard (NULL sidst ved stigende orden)
  // forsvandt rækken lydløst efter en fuld første side. NULL sorteres nu først og afvises.
  const t = table([...ids(4), { id: null, group: "a", points: 0 }]);
  await assert.rejects(readAll<Row>(t.build, { pageSize: 2 }), /NULL/);
  assert.equal(t.pages(), 1, "the NULL row is on the first page");
  const big = table([...ids(2500), { id: null }], { cap: 1000 });
  await assert.rejects(readAll<Row>(big.build), /NULL/, "also when the table spans several pages");
  await assert.rejects(readAllIn(["a", "b"], "group", t.build, { pageSize: 2 }), /NULL/, "readAllIn too");
});

test("a non-number chunkSize or pageSize gives a RangeError, not a TypeError from the message (kontrol 5)", async () => {
  const t = table(ids(3));
  await assert.rejects(readAllIn([], "id", t.build, { chunkSize: Symbol("x") } as never), RangeError);
  await assert.rejects(readAllIn([1], "id", t.build, { chunkSize: Symbol("x") } as never), RangeError);
  await assert.rejects(readAll(t.build, { pageSize: Symbol("x") } as never), RangeError);
  await assert.rejects(readAll(t.build, { key: Symbol("x") } as never), TypeError);
  assert.equal(t.pages(), 0);
});
