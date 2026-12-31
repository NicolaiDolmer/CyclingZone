// CYCLINGZONE-CC (#10056): sammenligningen med division 4 fejlede hver gang.
// PostgREST sender hele adressen tilbage i Content-Location, og Node afviser et svar med over
// ca. 16 KB headere ("fetch failed"). Prøven kører derfor ruten med den rigtige Supabase-klient
// mod en lokal server, der gør det samme. En efterligning af klienten kan ikke se fejlen.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createClient } from "@supabase/supabase-js";
import { BENCHMARK_FIELDS, meanPhysiology } from "../lib/physiologyBenchmark.js";
import { fetchAllRows, fetchAllRowsChunkedIn } from "../lib/supabasePagination.js";

const uuid = (prefix, n) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const idsIn = (value) => value.slice("in.(".length, -1).split(",");

async function fakeDatabase(t, teamCount) {
  const longest = { url: 0 };
  const server = http.createServer({ maxHeaderSize: 256 * 1024 }, (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const { searchParams: q } = url;
    longest.url = Math.max(longest.url, req.url.length);
    let rows;
    if (url.pathname.endsWith("/teams")) {
      assert.equal(q.get("division"), "eq.4");
      rows = Array.from({ length: teamCount }, (_, i) => ({ id: uuid("a", i) }));
    } else if (url.pathname.endsWith("/riders")) {
      assert.equal(q.get("or"), "(is_retired.is.null,is_retired.eq.false)");
      // Tre ryttere pr. hold.
      rows = idsIn(q.get("team_id")).flatMap((id) => [0, 1, 2].map((k) => ({ id: uuid("b", Number(id.slice(-12)) * 3 + k) })));
      const from = Number(q.get("offset") ?? 0);
      rows = rows.slice(from, from + Number(q.get("limit")));
    } else {
      // Rytter n har n som værdi, så både en manglende og en dobbelt rytter flytter snittet.
      rows = idsIn(q.get("rider_id")).map((id) => ({ ftp_watts: Number(id.slice(-12)) }));
    }
    res.setHeader("content-type", "application/json");
    res.setHeader("content-location", req.url);
    res.end(JSON.stringify(rows));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const supabase = createClient(`http://127.0.0.1:${server.address().port}`, "test-key", { auth: { persistSession: false } });
  return { supabase, longest };
}

function loadRoute(supabase) {
  const api = readFileSync(new URL("./api.js", import.meta.url), "utf8");
  const start = api.indexOf('router.get("/physiology/division-benchmark"');
  const end = api.indexOf("\n}));", start);
  assert.ok(start > 0 && end > start, "ruten findes i api.js");
  let handler;
  runInNewContext(api.slice(start, end + "\n}));".length), {
    router: { get: (_path, _auth, route) => { handler = route; } },
    requireAuth() {},
    cached: (_options, route) => route,
    CACHE_TTL: { physiologyBenchmark: 1 },
    captureApiRouteError(error) { throw error; },
    supabase, fetchAllRows, fetchAllRowsChunkedIn, BENCHMARK_FIELDS, meanPhysiology,
  });
  return handler;
}

test("division 4 med 500 hold får sit snit, med hver rytter talt én gang", async (t) => {
  const { supabase, longest } = await fakeDatabase(t, 500);
  let body;
  await loadRoute(supabase)({ query: { division: "4" } }, { json(payload) { body = payload; }, status() { return this; } });

  assert.equal(body.sampleSize, 1500);
  assert.equal(body.mean.ftp_watts, 1499 / 2);
  assert.ok(longest.url < 12_000, `længste adresse er ${longest.url} tegn`);
});
