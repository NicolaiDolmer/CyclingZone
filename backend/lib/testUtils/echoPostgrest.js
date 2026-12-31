// #10080: lokal PostgREST-efterligning, som kan vise fejlen ved for lange id-lister.
//
// PostgREST sender hele adressen tilbage i Content-Location, og Node afviser et svar med
// over 16 KB headere ("fetch failed"). En efterlignet Supabase-klient kan ikke se det, så
// her bruges den rigtige supabase-js mod en rigtig HTTP-server, der også har rækkeloftet.
//
// Kun det, prøverne bruger: eq, neq, in, is, not, or, gte/gt/lte/lt, order, limit, offset.
// Et ukendt filter på en tabel med rækker giver en fejl i stedet for et forkert svar.
// Indlejrede tabeller (rider:rider_id(...)) slås ikke op: læg dem på rækken selv.
import http from "node:http";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseFetchWithRetry } from "../supabaseFetchRetry.js";

const ROW_CAP = 1000;
const NOT_FILTERS = new Set(["select", "order", "limit", "offset", "columns", "on_conflict"]);

/** Entydigt test-uuid; `prefix` er ét hex-tegn pr. tabel. */
export const testUuid = (prefix, n) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const text = (value) => (value === null || value === undefined ? "null" : String(value));

function matches(row, column, expression) {
  // or=(kolonne.op.værdi,...): kun den flade form, uden indlejrede and()/in().
  if (column === "or") {
    return expression.slice(1, -1).split(",").some((part) => {
      const dot = part.indexOf(".");
      return matches(row, part.slice(0, dot), part.slice(dot + 1));
    });
  }
  if (expression.startsWith("not.")) return !matches(row, column, expression.slice(4));
  const dot = expression.indexOf(".");
  const operator = expression.slice(0, dot);
  const wanted = expression.slice(dot + 1);
  const value = row[column];
  switch (operator) {
    case "eq": return text(value) === wanted;
    case "neq": return value != null && text(value) !== wanted;
    case "is": return text(value) === wanted;
    case "in": return wanted.slice(1, -1).split(",").map((v) => v.replace(/^"|"$/g, "")).includes(text(value));
    case "gte": return value != null && value >= wanted;
    case "gt": return value != null && value > wanted;
    case "lte": return value != null && value <= wanted;
    case "lt": return value != null && value < wanted;
    default: throw new Error(`echoPostgrest: unknown filter ${column}=${expression}`);
  }
}

function compareBy(order) {
  const keys = order.split(",").map((part) => part.split("."));
  return (a, b) => {
    for (const [column, direction] of keys) {
      if (a[column] === b[column]) continue;
      if (a[column] == null) return 1;
      if (b[column] == null) return -1;
      const sign = a[column] < b[column] ? -1 : 1;
      return direction === "desc" ? -sign : sign;
    }
    return 0;
  };
}

/**
 * @param {import("node:test").TestContext} t
 * @param {Record<string, object[]>} tables rækker pr. tabel; en tabel, der mangler, er tom
 * @param {{ echo?: boolean, rpc?: Record<string, (args: any) => any>, fail?: (table: string, query: URLSearchParams) => boolean, afterRead?: (table: string) => void }} [options]
 *   `echo: false` slår Content-Location fra (kun til før/efter-sammenligning).
 *   `fail`: svar 400 på de læsninger, den siger ja til.
 *   `afterRead`: kaldes, når en læsning er besvaret, så en prøve kan ændre rækkerne mellem to sider.
 */
export async function startEchoPostgrest(t, tables, { echo = true, rpc = {}, fail = () => false, afterRead = () => {} } = {}) {
  const log = { longestUrl: 0, reads: [], writes: [] };
  const server = http.createServer({ maxHeaderSize: 1024 * 1024 }, async (req, res) => {
    const reply = (status, body) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname.replace("/rest/v1/", "");
      let raw = "";
      for await (const part of req) raw += part;

      if (path.startsWith("rpc/")) {
        const name = path.slice(4);
        const args = raw ? JSON.parse(raw) : null;
        log.writes.push({ method: "RPC", target: name, args });
        if (!rpc[name]) return reply(404, { code: "PGRST202", message: `no rpc ${name}` });
        return reply(200, rpc[name](args) ?? null);
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        log.writes.push({ method: req.method, target: path + url.search, args: raw ? JSON.parse(raw) : null });
        return reply(req.method === "POST" ? 201 : 200, []);
      }

      log.longestUrl = Math.max(log.longestUrl, req.url.length);
      log.reads.push(path);
      if (fail(path, url.searchParams)) return reply(400, { code: "XX000", message: `test failure on ${path}` });

      let rows = [...(tables[path] ?? [])];
      for (const [column, expression] of url.searchParams) {
        if (!NOT_FILTERS.has(column)) rows = rows.filter((row) => matches(row, column, expression));
      }
      const order = url.searchParams.get("order");
      if (order) rows.sort(compareBy(order));
      const total = rows.length;
      const from = Number(url.searchParams.get("offset") ?? 0);
      rows = rows.slice(from, from + Math.min(ROW_CAP, Number(url.searchParams.get("limit") ?? ROW_CAP)));

      res.setHeader("content-range", `${rows.length ? `${from}-${from + rows.length - 1}` : "*"}/${total}`);
      if (echo) res.setHeader("content-location", req.url);
      if (String(req.headers.accept).includes("vnd.pgrst.object")) {
        return rows.length === 1 ? reply(200, rows[0]) : reply(406, { code: "PGRST116", message: `${rows.length} rows` });
      }
      reply(200, req.method === "HEAD" ? undefined : rows);
      return afterRead(path);
    } catch (error) {
      // best-effort: fejlen sendes til klienten som et 400-svar, så prøven ser den.
      return reply(400, { code: "TEST", message: error.message });
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const supabase = createClient(`http://127.0.0.1:${port}`, "test-key", {
    auth: { persistSession: false },
    global: { fetch: createSupabaseFetchWithRetry() },
  });
  return { supabase, log };
}

/**
 * Til `afterRead`: når første side af ryttere er læst, bytter første og sidste hold alle deres
 * ryttere. Så flytter nogen fra et læst til et ulæst hold og andre den modsatte vej, både
 * ryttere med lave og høje id'er.
 * @param {{ teams: any[], riders: any[] }} db
 */
export function swapTeamsAfterFirstRead({ teams, riders }) {
  const first = teams[0].id;
  const last = teams[teams.length - 1].id;
  let done = false;
  return (/** @type {string} */ table) => {
    if (table !== "riders" || done) return;
    done = true;
    for (const rider of riders) {
      if (rider.team_id === first) rider.team_id = last;
      else if (rider.team_id === last) rider.team_id = first;
    }
  };
}
