// Skrivbar falsk supabase til proever af kalenderens skrive-sti (#8830, #9164).
/** Skrivbar falsk supabase (samme filter-grammatik som makeFixtureSupabase). @param {Record<string, any[]>} state */
export function writableCalendarSupabase(state) {
  let seq = 1;
  /** @param {string} table */
  function from(table) {
    if (!state[table]) state[table] = [];
    /** @type {any[]} */
    const filters = [];
    /** @param {any} row */
    const matches = (row) => filters.every((f) =>
      f.t === "eq" ? row[f.c] === f.v : f.t === "in" ? f.v.includes(row[f.c])
        : f.t === "is" ? (row[f.c] ?? null) === f.v
          : f.t === "or" ? f.conds.some((/** @type {string} */ c) => {
            const [col, op, ...rest] = c.split(".");
            const raw = rest.join(".");
            if (op === "is") return (row[col] ?? null) === (raw === "null" ? null : raw);
            if (op === "eq") return row[col] === raw;
            throw new Error(`uunderstoettet .or()-operator ${op}`);
          }) : true);
    /** @type {any} */
    let opts = null;
    /** @type {any} */
    const b = {
      select(/** @type {any} */ _c, /** @type {any} */ o) { opts = o || null; return b; },
      eq(/** @type {string} */ c, /** @type {any} */ v) { filters.push({ t: "eq", c, v }); return b; },
      in(/** @type {string} */ c, /** @type {any[]} */ v) { filters.push({ t: "in", c, v }); return b; },
      is(/** @type {string} */ c, /** @type {any} */ v) { filters.push({ t: "is", c, v }); return b; },
      or(/** @type {string} */ e) { filters.push({ t: "or", conds: String(e).split(",") }); return b; },
      order() { return b; },
      limit() { return b; },
      range(/** @type {number} */ x, /** @type {number} */ y) { return Promise.resolve({ data: state[table].filter(matches).slice(x, y + 1), error: null }); },
      maybeSingle() { return Promise.resolve({ data: state[table].filter(matches)[0] ?? null, error: null }); },
      insert(/** @type {any} */ payload) {
        const rows = (Array.isArray(payload) ? payload : [payload]).map((r) => ({ id: `${table}-${seq++}`, ...r }));
        state[table].push(...rows.map((r) => JSON.parse(JSON.stringify(r))));
        return {
          select() { return Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null }); },
          then(/** @type {any} */ res, /** @type {any} */ rej) { return Promise.resolve({ data: null, error: null }).then(res, rej); },
        };
      },
      update(/** @type {any} */ patch) {
        const chain = {
          eq(/** @type {string} */ c, /** @type {any} */ v) { filters.push({ t: "eq", c, v }); return chain; },
          in(/** @type {string} */ c, /** @type {any[]} */ v) { filters.push({ t: "in", c, v }); return chain; },
          then(/** @type {any} */ res, /** @type {any} */ rej) {
            for (const row of state[table]) if (matches(row)) Object.assign(row, patch);
            return Promise.resolve({ data: null, error: null }).then(res, rej);
          },
        };
        return chain;
      },
      then(/** @type {any} */ res, /** @type {any} */ rej) {
        if (opts?.head) return Promise.resolve({ count: state[table].filter(matches).length, data: null, error: null }).then(res, rej);
        return Promise.resolve({ data: state[table].filter(matches), error: null }).then(res, rej);
      },
    };
    return b;
  }
  return { from, state };
}
