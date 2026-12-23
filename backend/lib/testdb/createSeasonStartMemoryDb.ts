// Hukommelses-database til prøver af sæsonskiftets penge (#8966). Kan netop de
// opslag, som expireAndRenewContracts, releaseExpiredContractRiders og
// processSeasonStart bruger, og afviser resten, så en ny forespørgsel ikke
// tavst får et tomt svar.

type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;

const EMBEDS: Record<string, (db: Tables, row: Row) => Row> = {
  "board_profiles(*)": (db, row) => ({
    board_profiles: (db.board_profiles ?? []).filter((b) => b.team_id === row.id),
  }),
  "team:team_id!inner": (db, row) => ({ team: (db.teams ?? []).find((t) => t.id === row.team_id) ?? null }),
  "rider_derived_abilities(": (db, row) => ({
    rider_derived_abilities: (db.rider_derived_abilities ?? []).find((a) => a.rider_id === row.id) ?? null,
  }),
};

function read(row: Row, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (value as Row | null)?.[key], row) ?? null;
}

const OR_FILTERS: Record<string, (row: Row) => boolean> = {
  "is_retired.is.null,is_retired.eq.false": (r) => r.is_retired == null || r.is_retired === false,
  "squad.is.null,squad.eq.senior": (r) => r.squad == null || r.squad === "senior",
  "squad.neq.senior,is_academy.eq.true": (r) => (r.squad != null && r.squad !== "senior") || r.is_academy === true,
};

export function createSeasonStartMemoryDb(db: Tables) {
  let nextId = 1;

  function from(table: string) {
    if (!db[table]) throw new Error(`Memory db: unknown table ${table}`);
    const filters: Array<(row: Row) => boolean> = [];
    const sorts: Array<[string, boolean]> = [];
    let columns = "*";
    let action: "select" | "insert" | "update" = "select";
    let payload: Row | Row[] = {};
    let window: [number, number] | null = null;
    let cardinality: "one" | "optional" | null = null;
    let countOnly = false;

    const where = (test: (row: Row) => boolean) => { filters.push(test); return query; };
    const num = (v: unknown) => (v == null ? Number.NaN : Number(v));
    const query = {
      select(value = "*", options: { count?: string; head?: boolean } = {}) {
        columns = value;
        countOnly = options.head === true;
        return query;
      },
      eq: (k: string, v: unknown) => where((r) => read(r, k) === v),
      neq: (k: string, v: unknown) => where((r) => read(r, k) != null && read(r, k) !== v),
      is: (k: string, v: unknown) => where((r) => read(r, k) === v),
      in: (k: string, v: unknown[]) => where((r) => v.includes(read(r, k))),
      lt: (k: string, v: number) => where((r) => num(read(r, k)) < v),
      lte: (k: string, v: number) => where((r) => num(read(r, k)) <= v),
      gte: (k: string, v: number | string) => where((r) => String(read(r, k) ?? "") >= String(v)),
      gt: (k: string, v: number) => where((r) => num(read(r, k)) > v),
      not(k: string, op: string, v: unknown) {
        if (op !== "is" || v !== null) throw new Error(`Memory db: unsupported not(${k}, ${op})`);
        return where((r) => read(r, k) !== null);
      },
      or(expression: string) {
        const interest = /^last_interest_season_id\.is\.null,last_interest_season_id\.neq\.(.+)$/.exec(expression);
        const seasonLoans = /^status\.eq\.active,last_interest_season_id\.eq\.(.+)$/.exec(expression);
        const test = interest
          ? (r: Row) => r.last_interest_season_id == null || r.last_interest_season_id !== interest[1]
          : seasonLoans
            ? (r: Row) => r.status === "active" || r.last_interest_season_id === seasonLoans[1]
            : OR_FILTERS[expression];
        if (!test) throw new Error(`Memory db: unsupported or(${expression})`);
        return where(test);
      },
      order(k: string, { ascending = true } = {}) { sorts.push([k, ascending]); return query; },
      range(a: number, b: number) { window = [a, b]; return query; },
      limit(n: number) { window = [0, n - 1]; return query; },
      single() { cardinality = "one"; return query; },
      maybeSingle() { cardinality = "optional"; return query; },
      insert(values: Row | Row[]) { action = "insert"; payload = values; return query; },
      update(values: Row) { action = "update"; payload = values; return query; },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        return Promise.resolve().then(run).then(resolve, reject);
      },
    };

    function withEmbeds(row: Row): Row {
      const out = { ...row };
      for (const [needle, embed] of Object.entries(EMBEDS)) if (columns.includes(needle)) Object.assign(out, embed(db, row));
      return out;
    }

    function run() {
      let rows: Row[];
      if (action === "insert") {
        rows = (Array.isArray(payload) ? payload : [payload]).map((row) => ({ id: `${table}-${nextId++}`, ...row }));
        db[table].push(...rows);
      } else {
        rows = db[table].filter((row) => { const seen = withEmbeds(row); return filters.every((test) => test(seen)); });
        if (action === "update") for (const row of rows) Object.assign(row, payload);
      }
      if (countOnly) return { data: null, error: null, count: rows.length };
      for (const [k, ascending] of [...sorts].reverse()) {
        rows = [...rows].sort((a, b) => {
          const [x, y] = [read(a, k) as string, read(b, k) as string];
          return (x < y ? -1 : x > y ? 1 : 0) * (ascending ? 1 : -1);
        });
      }
      if (window) rows = rows.slice(window[0], window[1] + 1);
      const data = rows.map((row) => structuredClone(withEmbeds(row)));
      if (cardinality && (data.length > 1 || (cardinality === "one" && data.length === 0))) {
        return { data: null, error: { message: `Memory db: ${data.length} rows in ${table}` } };
      }
      return { data: cardinality ? data[0] ?? null : data, error: null };
    }
    return query;
  }

  function rpc(name: string, args: Record<string, unknown>) {
    if (name === "increment_balance_with_audit") {
      const entry = args.p_finance_payload as Row;
      if (entry.idempotency_key && db.finance_transactions.some((t) => t.idempotency_key === entry.idempotency_key)) {
        return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate key" } });
      }
      const team = db.teams.find((t) => t.id === args.p_team_id)!;
      team.balance = Number(team.balance) + Number(args.p_delta);
      db.finance_transactions.push({ ...entry, team_id: args.p_team_id, after_balance: team.balance });
      return Promise.resolve({ data: team.balance, error: null });
    }
    if (name === "create_emergency_loan_atomic") {
      // Samme regnestykke som database/2026-07-10-emergency-loan-idempotency.sql, i hele tal.
      const debt = db.loans
        .filter((l) => l.team_id === args.p_team_id && l.status === "active")
        .reduce((sum, l) => sum + Number(l.amount_remaining), 0);
      const pct = Math.round(Number(args.p_origination_fee_pct) * 10_000);
      const headroom = Math.max(0, Number(args.p_debt_ceiling) - debt);
      const principal = Math.min(Number(args.p_amount_needed), Math.floor((headroom * 10_000) / (10_000 + pct)));
      if (principal <= 0) return Promise.resolve({ data: null, error: null });
      const fee = Math.round((principal * pct) / 10_000);
      const loan = {
        id: `loan-${nextId++}`, team_id: args.p_team_id, loan_type: "emergency", principal, origination_fee: fee,
        interest_rate: args.p_interest_rate, amount_remaining: principal + fee, seasons_remaining: 1,
        status: "active", season_id: args.p_season_id,
      };
      db.loans.push(loan);
      return Promise.resolve({ data: { ...loan }, error: null });
    }
    if (name === "defer_system_release_9258") {
      db.pending_rider_releases.push({
        id: `release-${nextId++}`, rider_id: args.p_rider_id, team_id: args.p_team_id, status: "pending",
      });
      return Promise.resolve({ data: { status: "pending" }, error: null });
    }
    if (name === "release_expired_rider_8875") {
      const rider = db.riders.find((r) => r.id === args.p_rider_id && r.team_id === args.p_team_id && !r.pending_team_id
        && r.contract_end_season != null && Number(r.contract_end_season) <= Number(args.p_season_number));
      if (!rider) return Promise.resolve({ data: "changed", error: null });
      if ((db.auctions ?? []).some((a) => a.rider_id === rider.id && ["active", "extended"].includes(String(a.status)))) {
        return Promise.resolve({ data: "on_auction", error: null });
      }
      Object.assign(rider, { team_id: null, pending_team_id: null, salary: null, contract_length: null,
        contract_end_season: null, acquired_at: null, ...(rider.is_academy === true ? { is_academy: false } : {}) });
      return Promise.resolve({ data: "released", error: null });
    }
    throw new Error(`Memory db: unsupported rpc ${name}`);
  }

  return { from, rpc, db };
}
