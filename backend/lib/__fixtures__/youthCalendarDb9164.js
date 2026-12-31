// #9164: saesonkalenderens skrivevej mod en aegte PostgreSQL 17 (PGlite) bygget af de indtjekkede
// migrationer. Klienten oversaetter de supabase-kald, buildSeasonCalendar laver, til rigtig SQL.
import { openPglite, source } from "./trainingRaceSlot9248Schema.js";

const MIGRATIONS = [
  "2026-05-02-prize-payout-control.sql",
  "2026-05-09-race-pool.sql",
  "2026-06-12-race-entries-roles.sql",
  "2026-06-18-board-satisfaction-events.sql",
  "2026-06-28-race-pool-archetype-country.sql",
  "2026-07-12-race-v3-s1-work-cost.sql",
  "2026-07-13-rider-peak-plans.sql",
  "2026-07-16-race-v3-s6-why-moments.sql",
  "2026-07-17-race-entry-clears.sql",
  "2026-07-18-my-result-seen-server-flag.sql",
  "2026-07-21-race-route-model.sql",
  "2026-07-22-race-passages.sql",
  "2026-08-05-3398-maiden-win-engine.sql",
  "2026-08-17-2410-race-stage-timelines.sql",
  "2026-08-17-3546-itt-hilly-profile-type.sql",
  "2026-08-20-3855-race-stage-profiles-segments-weather.sql",
  "2026-08-20-race-stage-claims.sql",
  "2026-08-21-4030-race-team-orders.sql",
  "2026-08-21-4075-race-pool-retired-at.sql",
  "2026-09-05-1099-reputation-system.sql",
  "2026-09-15-4620-race-pool-squad-and-youth-catalog.sql",
  "2026-09-18-3624-race-notify-outbox.sql",
  "2026-10-01-race-engine-rules-revision.sql",
  "2026-10-13-6369-s5-stage-profile-types.sql",
  "2026-10-14-6594-elevation-profile.sql",
  "2026-10-19-6857-race-identity.sql",
  "2026-10-26-1857-engine-input-snapshots.sql",
  "2026-11-11-7864-atomic-stage-tactics.sql",
  "2026-11-16-7859-spoiler-shield.sql",
];
/** Mini-udgaverne laves af seniorkataloget, saa de koeres, efter det er lagt ind. */
export const MINI_EDITION_MIGRATIONS = ["2026-11-26-7471-youth-mini-editions.sql", "2026-11-26-8830-retire-old-youth-catalog.sql"];

export async function openCalendarDb(t, { now }) {
  const db = await openPglite(t, { now });
  for (const name of MIGRATIONS) {
    try { await db.exec(await source(name)); } catch (error) { throw new Error(`${name}: ${error.message}`, { cause: error }); }
  }
  // Tre ting i schema-snapshot.json uden en migration, der kan koeres alene.
  await db.exec(`
    ALTER TABLE public.races ADD COLUMN IF NOT EXISTS game_day_start integer;
    ALTER TABLE public.league_divisions ADD COLUMN IF NOT EXISTS retired_at timestamptz;
    CREATE TABLE IF NOT EXISTS public.pending_race_results (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), race_id uuid REFERENCES public.races(id), submitted_by uuid,
      submitted_at timestamptz DEFAULT now(), status text, admin_note text, reviewed_at timestamptz, reviewed_by uuid);`);
  return db;
}

const ident = (/** @type {string} */ name) => {
  if (!/^[a-z_][a-z_0-9]*$/.test(name)) throw new Error(`ugyldigt navn: ${name}`);
  return `"${name}"`;
};
const columns = (/** @type {string} */ list) => (!list || list === "*" ? "*" : list.split(",").map((c) => ident(c.trim())).join(","));

/**
 * `cutAfterWrite`: forbindelsen doer, lige EFTER at skrivning nummer n er gemt. Undtagelsen gaar
 * uden om { data, error }, som naar processen stopper. `writes` er loggen over gemte skrivninger.
 * @param {{ query: (text: string, values?: any[]) => Promise<{ rows: any[] }> }} db
 * @param {{ cutAfterWrite?: number|null }} [options]
 */
export function calendarClient(db, { cutAfterWrite = null } = {}) {
  /** @type {string[]} */
  const writes = [];
  /** @param {string} table */
  function from(table) {
    /** @type {any[]} */
    const values = [];
    /** @type {string[]} */
    const where = [];
    /** @type {string[]} */
    const order = [];
    /** @type {any} */
    let payload = null;
    /** @type {any} */
    let options = null;
    let kind = "select", fields = "*", returning = false, single = false, page = "";
    const bind = (/** @type {any} */ v) => { values.push(v); return `$${values.length}`; };
    const target = `public.${ident(table)}`;
    const condition = () => (where.length ? ` WHERE ${where.join(" AND ")}` : "");
    const statement = () => {
      const back = returning ? ` RETURNING ${columns(fields)}` : "";
      if (kind === "insert") {
        const rows = Array.isArray(payload) ? payload : [payload];
        const names = [...new Set(rows.flatMap((r) => Object.keys(r)))].map(ident).join(",");
        return `INSERT INTO ${target}(${names}) SELECT ${names} FROM jsonb_populate_recordset(null::${target}, ${bind(JSON.stringify(rows))}::jsonb)${back}`;
      }
      if (kind === "update") return `UPDATE ${target} SET ${Object.entries(payload).map(([c, v]) => `${ident(c)}=${bind(v)}`).join(",")}${condition()}${back}`;
      if (kind === "delete") return `DELETE FROM ${target}${condition()}${back}`;
      return `SELECT ${columns(fields)} FROM ${target}${condition()}${order.length ? ` ORDER BY ${order.join(",")}` : ""}${page}`;
    };
    const run = async () => {
      if (cutAfterWrite != null && writes.length >= cutAfterWrite) throw new Error("afbrudt: forbindelsen er doed");
      const reads = kind === "select";
      let data = null;
      try {
        if (reads && options?.head) {
          const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${target}${condition()}`, values);
          return { data: null, count: rows[0].n, error: null };
        }
        const sql = statement();
        const { rows } = await db.query(reads || returning ? `WITH q AS (${sql}) SELECT row_to_json(q) AS value FROM q` : sql, values);
        if (reads || returning) data = rows.map((r) => r.value);
      } catch (/** @type {any} */ error) {
        if (!error.code) throw error;
        return { data: null, count: null, error };
      }
      if (!reads) {
        writes.push(`${kind} ${table}`);
        if (writes.length === cutAfterWrite) throw new Error(`afbrudt efter ${kind} ${table}`);
      }
      return { data: single ? data?.[0] ?? null : data, error: null };
    };
    /** @type {any} */
    const query = {
      select(/** @type {string} */ list, /** @type {any} */ opts) { fields = list; options = opts ?? null; if (kind !== "select") returning = true; return query; },
      insert(/** @type {any} */ rows) { kind = "insert"; payload = rows; return query; },
      update(/** @type {any} */ patch) { kind = "update"; payload = patch; return query; },
      delete() { kind = "delete"; return query; },
      eq(/** @type {string} */ c, /** @type {any} */ v) { where.push(`${ident(c)} = ${bind(v)}`); return query; },
      lte(/** @type {string} */ c, /** @type {any} */ v) { where.push(`${ident(c)} <= ${bind(v)}`); return query; },
      in(/** @type {string} */ c, /** @type {any[]} */ v) { where.push(`${ident(c)} = ANY(${bind(v)})`); return query; },
      is(/** @type {string} */ c, /** @type {any} */ v) {
        if (v !== null) throw new Error("kun IS NULL er understoettet");
        where.push(`${ident(c)} IS NULL`);
        return query;
      },
      or(/** @type {string} */ list) {
        where.push(`(${list.split(",").map((part) => {
          const [c, op, v] = part.split(".");
          if (op === "is" && v === "null") return `${ident(c)} IS NULL`;
          if (op === "eq") return `${ident(c)} = ${bind(v)}`;
          throw new Error(`uunderstoettet .or(): ${part}`);
        }).join(" OR ")})`);
        return query;
      },
      gt(/** @type {string} */ c, /** @type {any} */ v) { where.push(`${ident(c)} > ${bind(v)}`); return query; },
      order(/** @type {string} */ c) { order.push(ident(c)); return query; },
      limit(/** @type {number} */ n) { page = ` LIMIT ${Number(n)}`; return query; },
      range(/** @type {number} */ a, /** @type {number} */ b) { page = ` LIMIT ${b - a + 1} OFFSET ${a}`; return query; },
      maybeSingle() { single = true; return query; },
      then(/** @type {any} */ done, /** @type {any} */ failed) { return run().then(done, failed); },
    };
    return query;
  }
  return { from, writes };
}
