// #8389 / #9392: en lille PostgREST i hukommelsen til prøver af hele sider. Den kan de filtre,
// siderne bruger, og svarer med en fast ventetid, så en prøve kan tælle, hvor mange opslag der
// måtte vente på hinanden. Kun invented data; ingen rigtige spillere eller hold.
import http from "node:http";

const FK = { races: "race_id", riders: "rider_id", teams: "team_id", seasons: "season_id" };
const cmp = (a, b) => (a === b ? 0 : a == null ? 1 : b == null ? -1 : typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : 1);

function splitTop(text) {
  const out = []; let depth = 0; let quoted = false; let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "(") depth += 1;
    else if (!quoted && c === ")") depth -= 1;
    else if (!quoted && c === "," && !depth) { out.push(text.slice(start, i)); start = i + 1; }
  }
  if (text.length) out.push(text.slice(start));
  return out.map((s) => s.trim());
}

const unquote = (s) => (s.startsWith('"') ? s.slice(1, -1) : s);
const isTime = (v) => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v);
const compareTo = (value, raw) => {
  if (value == null) return null;
  if (typeof value === "number") return value - Number(raw);
  if (isTime(value) && isTime(raw)) return Date.parse(value) - Date.parse(raw);
  return cmp(String(value), raw);
};

function test(value, expr) {
  const dot = expr.indexOf(".");
  const op = expr.slice(0, dot); const raw = expr.slice(dot + 1);
  if (op === "not") return !test(value, raw);
  if (op === "is") return raw === "null" ? value == null : String(value ?? null) === raw;
  if (op === "in") return value != null && splitTop(raw.slice(1, -1)).map(unquote).includes(String(value));
  if (op === "cs") {
    const wanted = JSON.parse(raw);
    return value != null && Object.entries(wanted).every(([k, v]) => JSON.stringify(value[k]) === JSON.stringify(v));
  }
  const c = compareTo(value, unquote(raw));
  if (c == null) return false;
  if (op === "eq") return typeof value === "boolean" ? String(value) === raw : c === 0;
  if (op === "neq") return typeof value === "boolean" ? String(value) !== raw : c !== 0;
  if (op === "gt") return c > 0;
  if (op === "gte") return c >= 0;
  if (op === "lt") return c < 0;
  if (op === "lte") return c <= 0;
  throw new Error(`fake PostgREST kender ikke operatoren ${op}`);
}

function condition(row, text) {
  const group = /^(and|or)\((.*)\)$/.exec(text);
  if (group) return splitTop(group[2])[group[1] === "and" ? "every" : "some"]((part) => condition(row, part));
  const dot = text.indexOf(".");
  return test(row[text.slice(0, dot)], text.slice(dot + 1));
}

/** `engine` (pageReads8389Pg.js) svarer fra en ægte Postgres i stedet for tabellerne i hukommelsen.
 * @param {{ tables: Record<string, any[]>, rpcs?: Record<string, (args: any, tables: any) => any>, delayMs?: number }} world */
export async function startFakePostgrest(world) {
  const log = [];
  let doneLevel = 0; let open = 0; let peak = 0;
  const state = { world, fail: null };

  function select(table, params) {
    let rows = state.world.tables[table] ?? [];
    const columns = splitTop(params.get("select") ?? "*");
    const embeds = columns.map((c) => /^(?:(\w+):)?(\w+)(?:!\w+)*\((.*)\)$/s.exec(c)).filter(Boolean).map((m) => ({ as: m[1] ?? m[2], table: m[2], columns: splitTop(m[3]), inner: m[0].includes("!inner") }));
    const plain = columns.filter((c) => !c.includes("("));
    const joined = rows.map((row) => {
      const out = { ...row };
      for (const e of embeds) out[e.as] = (state.world.tables[e.table] ?? []).find((r) => r.id === row[FK[e.table]]) ?? null;
      return out;
    }).filter((row) => embeds.every((e) => !e.inner || row[e.as]));
    rows = joined.filter((row) => [...params].every(([key, value]) => {
      if (["select", "order", "limit", "offset", "columns", "on_conflict"].includes(key)) return true;
      if (key === "or") return condition(row, `or${value}`);
      if (key === "and") return condition(row, `and${value}`);
      const [a, b] = key.split(".");
      if (b !== undefined) return row[a] != null && test(row[a][b], value);
      return test(row[a], value);
    }));
    const order = (params.get("order") ?? "").split(",").filter(Boolean).map((o) => o.split("."));
    if (order.length) rows = [...rows].sort((x, y) => { for (const [col, dir] of order) { const c = cmp(x[col], y[col]); if (c) return dir === "desc" ? -c : c; } return 0; });
    const offset = Number(params.get("offset") ?? 0);
    rows = rows.slice(offset, offset + Math.min(1000, Number(params.get("limit") ?? 1000)));
    const pick = (row, cols) => (cols.includes("*") ? { ...row } : Object.fromEntries(cols.map((c) => [c.split(":")[0], row[c.split(":").at(-1)] ?? null])));
    return rows.map((row) => {
      const out = plain.includes("*") ? { ...row } : pick(row, plain);
      for (const e of embeds) out[e.as] = row[e.as] ? pick(row[e.as], e.columns) : null;
      return out;
    });
  }

  const server = http.createServer(async (req, res) => {
    const level = doneLevel + 1;
    open += 1; peak = Math.max(peak, open);
    const url = new URL(req.url, "http://localhost");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const name = url.pathname.replace("/rest/v1/", "");
    const entry = { method: req.method, name, query: decodeURIComponent(url.search), level, rows: 0 };
    log.push(entry);
    let status = 200; let body;
    const wantsObject = String(req.headers.accept ?? "").includes("vnd.pgrst.object");
    try {
      if (state.fail?.(entry)) { status = 500; body = { code: "XX000", message: `boom ${name}` }; }
      else if (name.startsWith("rpc/")) {
        const args = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
        entry.args = JSON.stringify(args);
        const fn = state.world.rpcs?.[name.slice(4)];
        if (state.world.engine) body = await state.world.engine.rpc(name.slice(4), args, url.searchParams);
        else if (!fn) { status = 404; body = { code: "PGRST202", message: `Could not find the function public.${name.slice(4)}`, details: name.slice(4) }; }
        else {
          const result = fn(args, state.world.tables);
          if (Array.isArray(result) && [...url.searchParams].length) {
            const kept = state.world.tables.__rpc; state.world.tables.__rpc = result;
            body = select("__rpc", url.searchParams); state.world.tables.__rpc = kept;
          } else body = result;
        }
      } else if (req.method !== "GET" && req.method !== "HEAD") { status = 403; body = { code: "42501", message: "read only" }; }
      else body = state.world.engine ? await state.world.engine.select(name, url.searchParams) : select(name, url.searchParams);
      if (status === 200 && wantsObject) {
        if (body.length === 1) [body] = body;
        else { status = 406; body = { code: "PGRST116", details: `The result contains ${body.length} rows`, message: "JSON object requested, multiple (or no) rows returned" }; }
      }
    } catch (error) { // best-effort: prøven ser fejlen som et 500-svar og i entry.error.
      status = 500; body = { code: "FAKE", message: error.message }; entry.error = error.message; }
    entry.rows = Array.isArray(body) ? body.length : 1; entry.status = status;
    setTimeout(() => {
      doneLevel = Math.max(doneLevel, level); open -= 1;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    }, state.world.delayMs ?? 0);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    log,
    /** Længste række opslag, der ventede på hinanden, siden reset(). */
    rounds: () => Math.max(0, ...log.map((e) => e.level)),
    /** Flest opslag, der var i gang på samme tid, siden reset(). */
    peak: () => peak,
    reset() { log.length = 0; doneLevel = 0; peak = open; },
    /** Vent, til intet opslag er i gang, og intet nyt er kommet i mellemtiden. */
    async idle() {
      for (let quiet = 0, seen = log.length; quiet < 3;) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        quiet = open === 0 && log.length === seen ? quiet + 1 : 0;
        seen = log.length;
      }
    },
    setWorld(next) { state.world = next; },
    /** @param {((entry: any) => boolean) | null} fn */
    failWhen(fn) { state.fail = fn; },
    async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}
