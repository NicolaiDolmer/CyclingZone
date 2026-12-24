// #9634 · the write path against a real Postgres (PGlite) with the production index:
// uniq_rider_ownership_events_idempotency_key is PARTIAL (WHERE idempotency_key IS NOT NULL).
// A conflict target without that predicate fails there with 42P10.
import assert from "node:assert/strict";
import test from "node:test";
import { insertExitRows } from "./backfill-9634-ownership-exits.mjs";

const { PGlite } = await import(new URL("../backend/node_modules/@electric-sql/pglite/dist/index.js", import.meta.url));

async function freshDb() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE rider_ownership_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      rider_id uuid NOT NULL, rider_firstname text, rider_lastname text,
      from_team_id uuid, to_team_id uuid, reason text NOT NULL,
      related_entity_type text, related_entity_id uuid, actor_type text, actor_id uuid,
      occurred_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
      idempotency_key text, meta jsonb NOT NULL DEFAULT '{}'::jsonb);
    CREATE UNIQUE INDEX uniq_rider_ownership_events_idempotency_key
      ON rider_ownership_events (idempotency_key) WHERE idempotency_key IS NOT NULL;`);
  return db;
}

const COLS = ["rider_id", "rider_firstname", "rider_lastname", "from_team_id", "to_team_id", "reason",
  "related_entity_type", "actor_type", "occurred_at", "idempotency_key", "meta"];

function insertSql(rows, tail) {
  const params = [];
  const values = rows.map((r) => `(${COLS.map((c) => {
    params.push(c === "meta" ? JSON.stringify(r[c] ?? {}) : r[c] ?? null);
    return `$${params.length}`;
  }).join(",")})`);
  return { sql: `INSERT INTO rider_ownership_events (${COLS.join(",")}) VALUES ${values.join(",")} ${tail} RETURNING id`, params };
}

async function exec(db, { sql, params }) {
  try { return { data: (await db.query(sql, params)).rows, error: null }; }
  catch (e) { return { data: null, error: { code: e.code, message: e.message } }; }
}

// The parts of PostgREST the script uses, translated the way PostgREST does it:
// upsert + onConflict becomes ON CONFLICT (<col>) with no index predicate.
function restOver(db, { beforeInsert } = {}) {
  return {
    from() {
      let filter = null;
      const q = {
        select() { return q; },
        in(col, vals) { filter = { col, vals }; return q; },
        then(resolve, reject) {
          return exec(db, { sql: `SELECT ${filter.col} FROM rider_ownership_events WHERE ${filter.col} = ANY($1)`, params: [filter.vals] })
            .then(resolve, reject);
        },
        insert(rows) {
          return { select: async () => { if (beforeInsert) await beforeInsert(); return exec(db, insertSql(rows, "")); } };
        },
        upsert(rows, opts = {}) {
          const action = opts.ignoreDuplicates ? "DO NOTHING" : "DO UPDATE SET reason = EXCLUDED.reason";
          return { select: async () => { if (beforeInsert) await beforeInsert(); return exec(db, insertSql(rows, `ON CONFLICT (${opts.onConflict}) ${action}`)); } };
        },
      };
      return q;
    },
  };
}

const row = (n) => ({
  rider_id: `00000000-0000-0000-0000-00000000000${n}`, rider_firstname: "A", rider_lastname: "B",
  from_team_id: "00000000-0000-0000-0000-0000000000aa", to_team_id: null, reason: "release",
  related_entity_type: "season", actor_type: "migration", occurred_at: "2026-08-23T18:21:45Z",
  idempotency_key: `9634:exit:${n}`, meta: { reconstructed: true },
});

test("#9634 write: works against the partial unique index, and a second run writes nothing", async () => {
  const db = await freshDb();
  const rest = restOver(db);
  assert.equal(await insertExitRows(rest, [row(1), row(2)]), 2);
  assert.equal(await insertExitRows(rest, [row(1), row(2), row(3)]), 1);
  const { rows } = await db.query("SELECT idempotency_key FROM rider_ownership_events ORDER BY 1");
  assert.deepEqual(rows.map((r) => r.idempotency_key), ["9634:exit:1", "9634:exit:2", "9634:exit:3"]);
});

test("#9634 write: a row someone else wrote between our read and our insert is skipped, not fatal", async () => {
  const db = await freshDb();
  let once = false;
  const rest = restOver(db, {
    beforeInsert: async () => {
      if (once) return;
      once = true;
      await db.query("INSERT INTO rider_ownership_events (rider_id, reason, idempotency_key) VALUES ($1, 'release', $2)",
        [row(1).rider_id, row(1).idempotency_key]);
    },
  });
  assert.equal(await insertExitRows(rest, [row(1), row(2)]), 1);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM rider_ownership_events");
  assert.equal(rows[0].n, 2);
});
