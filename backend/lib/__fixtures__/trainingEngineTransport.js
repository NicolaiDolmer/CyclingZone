import assert from "node:assert/strict";

// #9248 -> #9339: the engine's supabase calls run as real SQL against PostgreSQL 17
// (CI shard 2) or PGlite. Moved here from trainingRaceSlot9248.pg17.test.js unchanged
// so both tests drive runTeamTrainingDay through the same bridge. #9339 adds one
// shape: an inner many-to-one embed (`races!inner(cols)` with `races.col` filters),
// which the forecast's date lookup (resolveDayCloseStatus) uses.
// Translate the query shapes used by the engine to PostgreSQL, including
// the real named-argument RPC calls. No canned table rows or RPC results.
export function identifier(name) {
  assert.match(name, /^[a-z_][a-z_0-9]*$/i);
  return '"' + name + '"';
}

// Top-level comma split; an embed's own column list stays whole.
function splitColumns(list) {
  const out = []; let depth = 0, current = '';
  for (const ch of list) {
    if (ch === ',' && depth === 0) { out.push(current); current = ''; continue; }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    current += ch;
  }
  return [...out, current].map(col => col.trim()).filter(Boolean);
}

const EMBED = /^([a-z_][a-z_0-9]*)!inner\(([^)]*)\)$/i;

// Column reference: `table.col` (an embedded table) or a base column, qualified
// with the base table only when the query joins.
function column(name, base) {
  const parts = name.split('.');
  if (parts.length === 2) return identifier(parts[0]) + '.' + identifier(parts[1]);
  return (base ? identifier(base) + '.' : '') + identifier(name);
}

function projection(name, base = null) {
  if (name === '*') return base ? identifier(base) + '.*' : name;
  return splitColumns(name).map(col => {
    const embed = col.match(EMBED);
    if (embed) {
      const pairs = splitColumns(embed[2]).map(c => "'" + identifier(c).slice(1, -1) + "'," + identifier(embed[1]) + '.' + identifier(c));
      return 'json_build_object(' + pairs.join(',') + ') AS ' + identifier(embed[1]);
    }
    const [alias, expression] = col.split(':');
    if (!expression && !alias.includes('->')) return column(alias, base);
    const [jsonColumn, op, jsonKey] = (expression ?? alias).split(/(->>?)/);
    return column(jsonColumn, base) + op + "'" + identifier(jsonKey).slice(1,-1) + "' AS " + identifier(expression ? alias : jsonKey);
  }).join(',');
}

// Many-to-one embed: `races` joins on base.race_id = races.id (PostgREST's FK).
function joins(fields, table) {
  if (fields === '*') return [];
  return splitColumns(fields).flatMap(col => {
    const embed = col.match(EMBED);
    if (!embed) return [];
    const fk = embed[1].replace(/s$/, '') + '_id';
    return [' JOIN public.' + identifier(embed[1]) + ' ON ' + identifier(embed[1]) + '."id" = ' + identifier(table) + '.' + identifier(fk)];
  });
}

export function transport(connection) {
  const sql = (text, values = []) => connection.query(text, values);
  const apiResult = async callback => {
    try { return { data: await callback(), error: null }; }
    catch (error) {
      if (!error.code) throw error;
      return { data: null, error };
    }
  };
  return {
    rpc(name, args) {
      return apiResult(async () => {
        const params = Object.entries(args);
        const asJson = key => ['p_report','p_abilities','p_conditions','p_history','p_race_history','p_scores','p_race_loads'].includes(key);
        const argsSql = params.map(([key], i) => identifier(key) + ' => $' + (i + 1)).join(',');
        const values = params.map(([key, val]) => asJson(key) ? JSON.stringify(val) : val);
        const { rows } = await sql('SELECT public.' + identifier(name) + '(' + argsSql + ') AS value', values);
        return rows[0].value;
      });
    },
    from(table) {
      const qualified = 'public.' + identifier(table);
      let fields = '*', single = false, patch = null, offset = null, limit = null;
      const where = [], order = [], values = [];
      const value = input => { values.push(input); return '$' + values.length; };
      const ref = col => column(col, joined() ? table : null);
      const joined = () => joins(fields, table).length > 0;
      const filter = (col, op, rhs) => where.push(ref(col) + ' ' + op + ' ' + value(rhs));
      const query = {
        select(cols) { fields = cols; return query; },
        update(next) { patch = next; return query; },
        eq(col, rhs) { filter(col, '=', rhs); return query; },
        neq(col, rhs) { filter(col, '<>', rhs); return query; },
        gte(col, rhs) { filter(col, '>=', rhs); return query; },
        lte(col, rhs) { filter(col, '<=', rhs); return query; },
        lt(col, rhs) { filter(col, '<', rhs); return query; },
        gt(col, rhs) { filter(col, '>', rhs); return query; },
        in(col, rhs) { where.push(ref(col) + ' = ANY(' + value(rhs) + ')'); return query; },
        is(col, rhs) { assert.equal(rhs, null); where.push(ref(col) + ' IS NULL'); return query; },
        not(col, op, rhs) { assert.equal(op, 'is'); assert.equal(rhs, null); where.push(ref(col) + ' IS NOT NULL'); return query; },
        order(col, { ascending = true } = {}) { order.push(ref(col) + (ascending ? ' ASC' : ' DESC')); return query; },
        range(from, to) { offset = from; limit = to - from + 1; return query; },
        limit(count) { limit = count; return query; },
        maybeSingle() { single = true; return query; },
        then(done, failed) {
          return apiResult(async () => {
            const predicate = where.length ? ' WHERE ' + where.join(' AND ') : '';
            const orderBy = order.length ? ' ORDER BY ' + order.join(',') : '';
            const pagination = (limit === null ? '' : ' LIMIT ' + value(limit)) + (offset === null ? '' : ' OFFSET ' + value(offset));
            const join = joins(fields, table);
            assert.ok(!patch || !join.length, 'an update never embeds');
            const returning = projection(fields, join.length ? table : null);
            const statement = patch ? 'UPDATE ' + qualified + ' SET ' + Object.entries(patch).map(([key, input]) => identifier(key) + '=' + value(input)).join(',')
              + predicate + ' RETURNING ' + returning : 'SELECT ' + returning + ' FROM ' + qualified + join.join('') + predicate + orderBy + pagination;
            const wrapped = patch ? 'WITH q AS (' + statement + ') SELECT row_to_json(q) AS value FROM q'
              : 'SELECT row_to_json(q) AS value FROM (' + statement + ') q';
            const { rows } = await sql(wrapped, values);
            if (single) assert.ok(rows.length <= 1, 'maybeSingle must not discard extra rows');
            return single ? rows[0]?.value ?? null : rows.map(row => row.value);
          }).then(done, failed);
        }
      };
      return query;
    }
  };
}
