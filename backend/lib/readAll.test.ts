import test from "node:test";
import assert from "node:assert/strict";
import { readAll, readAllIn, type PagedQuery } from "./readAll.ts";

type Row = { id: number | string | null; group?: string; points?: number };

/** En lille PostgREST-lignende tabel. `afterPage` kører efter hvert sidekald, så en prøve kan
 * indsætte eller slette en række mellem to sider, præcis som i drift. */
function table(initial: Row[], { cap = Infinity, afterPage = (_n: number, _rows: Row[]) => {} } = {}) {
  const rows = [...initial];
  const calls: string[] = [];
  let pages = 0;
  const build = (): PagedQuery => {
    const filters: Array<(r: Row) => boolean> = [];
    const orders: Array<{ column: keyof Row; ascending: boolean }> = [];
    const run = (from: number, to: number) => {
      let out = rows.filter((r) => filters.every((f) => f(r)));
      out.sort((a, b) => {
        for (const { column, ascending } of orders) {
          const x = a[column] as never; const y = b[column] as never;
          if (x < y) return ascending ? -1 : 1;
          if (x > y) return ascending ? 1 : -1;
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
      gt(column, value) { calls.push(`gt:${column}`); filters.push((r) => (r[column as keyof Row] as never) > (value as never)); return q; },
      in(column, values) { filters.push((r) => values.includes(r[column as keyof Row])); return q; },
      order(column, options) { calls.push(`order:${column}`); orders.push({ column: column as keyof Row, ascending: options?.ascending !== false }); return q; },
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

test("custom sort reads with keyset and sorts afterwards, id as tiebreak", async () => {
  const t = table(ids(7), { cap: 1000 });
  const rows = await readAll<Row>(t.build, { orderBy: [{ column: "points", ascending: false }], pageSize: 3 });
  assert.deepEqual(rows.map((r) => r.points), [6, 5, 4, 3, 2, 1, 0]);
  assert.ok(!t.calls.some((c) => c.startsWith("range:")), "offset is never used");
  assert.ok(!t.calls.includes("order:points"), "pages are read in key order, the sort happens afterwards");
  const tie = await readAll<Row>(table([{ id: 3, points: 1 }, { id: 1, points: 1 }, { id: 2, points: 2 }]).build,
    { orderBy: [{ column: "points" }] });
  assert.deepEqual(tie.map((r) => r.id), [1, 3, 2]);
});

test("with orderBy, a row deleted between pages never makes an existing row disappear", async () => {
  // Kontrol-fund (#9547): offset + sletning skubbede en eksisterende række forbi sidegrænsen.
  const t = table(ids(6), { afterPage: (n, rows) => { if (n === 1) rows.splice(0, 1); } });
  const rows = await readAll<Row>(t.build, { orderBy: [{ column: "points", ascending: false }], pageSize: 3 });
  assert.deepEqual(rows.map((r) => r.id).sort((a, b) => Number(a) - Number(b)), [1, 2, 3, 4, 5, 6]);
});

test("with orderBy, a row inserted between pages is counted once", async () => {
  const t = table(ids(6, 10), { afterPage: (n, rows) => { if (n === 1) rows.push({ id: 1, group: "a", points: 99 }); } });
  const rows = await readAll<Row>(t.build, { orderBy: [{ column: "points", ascending: false }], pageSize: 3 });
  const seen = rows.map((r) => r.id);
  assert.equal(new Set(seen).size, seen.length);
});

test("NULL sorts like Postgres: last ascending, first descending", async () => {
  const data = [{ id: 1, points: 2 }, { id: 2 } as Row, { id: 3, points: 1 }];
  const asc = await readAll<Row>(table(data).build, { orderBy: [{ column: "points" }] });
  assert.deepEqual(asc.map((r) => r.id), [3, 1, 2]);
  const desc = await readAll<Row>(table(data).build, { orderBy: [{ column: "points", ascending: false }] });
  assert.deepEqual(desc.map((r) => r.id), [2, 1, 3]);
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

test("a row without the key is an error, never a silent duplicate", async () => {
  const t = table([{ id: 1 }, { id: null }]);
  await assert.rejects(readAll<Row>(t.build), /mangler "id"/);
});

test("a key that does not increase between pages stops instead of looping", async () => {
  const fake: PagedQuery = {
    gt() { return fake; }, in() { return fake; }, order() { return fake; },
    limit: () => Promise.resolve({ data: [{ id: 1 }, { id: 1 }], error: null }),
  };
  await assert.rejects(readAll(() => fake, { pageSize: 2 }), /steg ikke/);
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
