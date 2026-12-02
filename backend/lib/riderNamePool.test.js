import test from "node:test";
import assert from "node:assert/strict";
import { fetchExistingFoldedRiderNames } from "./riderNamePool.js";

const rider = (id, firstname) => ({ id: id + "-0000-0000-0000-000000000000", firstname, lastname: "Rider" });

test("team bootstrap keeps existing names when a row is deleted before a page boundary", async () => {
  const firstPage = Array.from({ length: 1_000 }, (_, i) =>
    rider(i.toString(16).padStart(8, "0"), "Fixture" + i));
  const tail = rider("1fffffff", "Tail");
  const boundaries = [rider("20000000", "Ægir"), rider("e0000000", "Other"), rider("ffffffff", "Final")];
  const rows = [...firstPage, tail, ...boundaries];
  function read({ lower, upper, after, offset = 0, limit }) {
    if (after || offset) rows.shift();
    const data = rows.filter(({ id }) =>
      (!lower || id >= lower) && (!upper || id < upper) && (!after || id > after));
    return Promise.resolve({ data: data.slice(offset, offset + limit), error: null });
  }
  const supabase = {
    from(table) {
      assert.equal(table, "riders");
      let lower;
      let upper;
      let after;
      const query = {
        select() { return query; },
        order(column) { assert.equal(column, "id"); return query; },
        gte(_column, id) { lower = id; return query; },
        lt(_column, id) { upper = id; return query; },
        gt(_column, id) { after = id; return query; },
        limit(limit) { return read({ lower, upper, after, limit }); },
        range(from, to) { return read({ offset: from, limit: to - from + 1 }); },
      };
      return query;
    },
  };

  const names = await fetchExistingFoldedRiderNames(supabase, { forTeamBootstrap: true });

  assert.ok(names.has("tail rider"), "deletion before cursor must not skip the tail of a partition");
  assert.deepEqual([...names], [
    ...firstPage.map((_, i) => "fixture" + i + " rider"),
    "tail rider",
    "aegir rider",
    "other rider",
    "final rider",
  ]);
});
