import assert from "node:assert/strict";

// Translate the PostgREST operations used by this fixture into actual SQL.
// Unsupported shapes fail rather than returning synthetic data.
export function createPgFixtureClient(db, { calls = [], errors = [], rpcQueries = {} } = {}) {
  function from(table) {
    const where = [];
    const order = [];
    const params = [];
    let columns = "*";
    let operation = "select";
    let payload;
    let limit;
    let offset = 0;
    let cardinality;
    let countOnly = false;
    let returning = false;
    const param = (value) => {
      params.push(value);
      return "$" + params.length;
    };
    const identifier = (name) => {
      assert.match(name, /^[a-z_][a-z_0-9]*$/u);
      return '"' + name + '"';
    };
    const filter = (key, op, value) => {
      const related = /^(team|races)\.(\w+)$/u.exec(key);
      const column = related ? identifier(related[1]) + "." + identifier(related[2]) : "t." + identifier(key);
      where.push(column + op + param(value));
      return query;
    };
    const inner = () => columns.match(/, (team:team_id|races)!inner\(([^()]*)\)$/u);
    function projection() {
      if (columns === "*, board_profiles(*)") {
        assert.equal(table, "teams");
        return "t.*, (SELECT jsonb_agg(b) FROM board_profiles b WHERE b.team_id = t.id) AS board_profiles";
      }
      const joined = inner();
      if (joined) {
        const alias = joined[1] === "races" ? "races" : "team";
        const fields = columns.slice(0, joined.index).split(",").map((k) => "t." + identifier(k.trim()));
        const nested = joined[2].split(",").map((k) => alias + "." + identifier(k.trim()));
        fields.push("(SELECT to_jsonb(d) FROM (SELECT " + nested.join(", ") + ") d) AS " + alias);
        return fields.join(", ");
      }
      if (columns === "*, team:team_id(*)") {
        assert.equal(table, "season_standings");
        return "t.*, (SELECT to_jsonb(team) FROM teams team WHERE team.id = t.team_id) AS team";
      }
      const embed = columns.match(/, (?:([a-z_]+):)?rider_derived_abilities\(([^()]*)\)$/u);
      const fields = (embed ? columns.slice(0, embed.index) : columns)
        .split(",").map((name) => name.trim()).map((name) => name === "*" ? "t.*" : "t." + identifier(name));
      if (embed) {
        assert.equal(table, "riders");
        const abilities = embed[2].split(",").map((name) => "a." + identifier(name.trim())).join(", ");
        fields.push("(SELECT to_jsonb(d) FROM (SELECT " + abilities
          + " FROM rider_derived_abilities a WHERE a.rider_id = t.id) d) AS " + identifier(embed[1] ?? "rider_derived_abilities"));
      }
      return fields.join(", ");
    }
    const query = {
      select(value = "*", options = {}) {
        columns = value;
        returning = true;
        countOnly = options.head === true && options.count === "exact";
        return this;
      },
      eq(key, value) { return filter(key, " = ", value); },
      gt(key, value) { return filter(key, " > ", value); },
      lt(key, value) { return filter(key, " < ", value); },
      neq(key, value) { return filter(key, " <> ", value); },
      ilike(key, value) { return filter(key, " ILIKE ", value); },
      gte(key, value) { return filter(key, " >= ", value); },
      lte(key, value) { return filter(key, " <= ", value); },
      is(key, value) { assert.equal(value, null); where.push("t." + identifier(key) + " IS NULL"); return this; },
      not(key, op, value) {
        if (op === "in") { // PostgREST's "(a,b)"
          where.push("t." + identifier(key) + " <> ALL(" + param(value.slice(1, -1).split(",")) + ")");
          return this;
        }
        assert.equal(op, "is");
        assert.equal(value, null);
        where.push("t." + identifier(key) + " IS NOT NULL");
        return this;
      },
      in(key, values) { where.push("t." + identifier(key) + " = ANY(" + param(values) + ")"); return this; },
      or(value) {
        const nullOrNot = /^(\w+)\.is\.null,\1\.neq\.(.+)$/u.exec(value);
        const seasonLoans = /^status\.eq\.active,last_interest_season_id\.eq\.([\da-f-]+)$/u.exec(value);
        if (table === "loans" && seasonLoans) {
          where.push("(t.status = 'active' OR t.last_interest_season_id = " + param(seasonLoans[1]) + ")");
        } else if (value === "squad.is.null,squad.eq.senior") {
          where.push("(t.squad IS NULL OR t.squad = 'senior')");
        } else if (value === "squad.neq.senior,is_academy.eq.true") {
          where.push("(t.squad <> 'senior' OR t.is_academy IS TRUE)");
        } else if (value === "is_retired.is.null,is_retired.eq.false") {
          where.push("t.is_retired IS NOT TRUE");
        } else if (nullOrNot) {
          // #9543: "<kolonne> er NULL eller forskellig fra <værdi>" (IS DISTINCT FROM).
          where.push("(t." + identifier(nullOrNot[1]) + " IS NULL OR t." + identifier(nullOrNot[1]) + " <> " + param(nullOrNot[2]) + ")");
        } else {
          const match = /^and\(starter_squad_allocated_at\.is\.null,created_at\.lt\.([^,]+)\),and\(smart_signup_bootstrap_pending\.eq\.true,smart_signup_bootstrap_claimed_at\.lt\.([^,]+)\)$/u.exec(value);
          assert.ok(match, "Unsupported OR fixture filter");
          where.push("(t.starter_squad_allocated_at IS NULL AND t.created_at < " + param(match[1])
            + " OR t.smart_signup_bootstrap_pending AND t.smart_signup_bootstrap_claimed_at < " + param(match[2]) + ")");
        }
        return this;
      },
      order(key, { ascending = true } = {}) { order.push("t." + identifier(key) + (ascending ? " ASC" : " DESC")); return this; },
      limit(size) { limit = size; return this; },
      range(first, last) { offset = first; limit = last - first + 1; return this; },
      maybeSingle() { cardinality = "optional"; return this; },
      single() { cardinality = "one"; return this; },
      update(values) { operation = "update"; payload = values; return this; },
      insert(values) { operation = "insert"; payload = values; return this; },
      upsert(values, options) {
        assert.equal(table, "notifications");
        assert.deepEqual(options, { onConflict: "user_id,season_cutover_key", ignoreDuplicates: true });
        operation = "upsert";
        payload = values;
        return this;
      },
      async then(resolve, reject) {
        calls.push({ operation, table, columns, params: [...params] });
        try {
          let tableSql = identifier(table) + " AS t";
          const joined = inner();
          if (joined) {
            assert.equal(operation, "select");
            if (joined[1] === "races") {
              assert.equal(table, "race_entries");
              tableSql += " JOIN races ON races.id = t.race_id";
            } else {
              assert.equal(table, "riders");
              tableSql += " JOIN teams team ON team.id = t.team_id";
            }
          }
          const filters = where.length ? " WHERE " + where.join(" AND ") : "";
          if (countOnly) {
            assert.equal(operation, "select");
            const { rows } = await db.query("SELECT count(*)::int AS count FROM " + tableSql + filters, params);
            return resolve({ data: null, error: null, count: rows[0].count });
          }
          let sql;
          switch (operation) {
            case "upsert":
            case "insert": {
              const records = Array.isArray(payload) ? payload : [payload];
              const fields = Object.keys(records[0]);
              const values = records.map((row) => "(" + fields.map((key) =>
                param(Array.isArray(row[key]) ? JSON.stringify(row[key]) : row[key] ?? null)).join(", ") + ")");
              sql = "INSERT INTO " + tableSql + " (" + fields.map(identifier).join(", ")
                + ") VALUES " + values.join(", ")
                + (operation === "upsert" ? " ON CONFLICT (user_id, season_cutover_key) DO NOTHING" : "")
                + (returning ? " RETURNING " + projection() : "");
              break;
            }
            case "update":
              sql = "UPDATE " + tableSql + " SET "
                + Object.entries(payload).map(([key, value]) => identifier(key) + " = " + param(Array.isArray(value) ? JSON.stringify(value) : value)).join(", ")
                + filters + " RETURNING " + projection();
              break;
            case "select":
              sql = "SELECT " + projection() + " FROM " + tableSql + filters
                + (order.length ? " ORDER BY " + order.join(", ") : "")
                + (limit == null ? "" : " LIMIT " + param(limit)) + (offset ? " OFFSET " + param(offset) : "");
              break;
            default:
              assert.fail("Unsupported PostgREST operation " + operation);
          }
          const { rows } = await db.query(sql, params);
          if (cardinality === "one") assert.equal(rows.length, 1, table);
          if (cardinality === "optional") assert.ok(rows.length <= 1, table);
          return resolve({ data: cardinality ? rows[0] ?? null : rows, error: null });
        } catch (error) {
          // best-effort: surface PostgreSQL errors in the same result shape as PostgREST.
          if (error instanceof assert.AssertionError) return reject(error);
          errors.push({ table, message: error.message });
          return resolve({ data: null, error });
        }
      },
    };
    return query;
  }
  return {
    from,
    async rpc(name, payload) {
      assert.ok(Object.hasOwn(rpcQueries, name), "Unsupported fixture RPC " + name);
      calls.push({ operation: "rpc", table: name });
      try {
        const [sql, params] = rpcQueries[name](payload);
        const { rows } = await db.query(sql, params);
        return { data: rows[0].result, error: null };
      } catch (error) {
        // best-effort: return the RPC error to the application for normal error handling.
        errors.push({ table: name, message: error.message });
        return { data: null, error };
      }
    },
  };
}
