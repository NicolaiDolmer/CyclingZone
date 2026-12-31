// #8389 / #9392: de opdigtede verdener i en ÆGTE Postgres (PGlite). Hukommelsesudgaven i
// pageReads8389Server.js kan ikke opdage en forkert kolonne, en forkert type eller en
// databasefunktion, der svarer anderledes. Her er kolonner og typer dem, spillets database har
// (pg_attribute, 25/12-2026), og funktionerne læses ordret fra migrationerne.
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const TS = "timestamptz";
/** Tabel → kolonner. Uden type = text. */
const COLUMNS = {
  app_config: `key,value jsonb,description,updated_at ${TS},updated_by uuid`,
  league_divisions: "id integer,tier integer,pool_index integer,label,squad",
  race_entries: `race_id uuid,rider_id uuid,team_id uuid,is_auto_filled boolean,created_at ${TS},race_role,binding_span int4range,auto_filled_at ${TS},auto_filled_source,start_rescue_role`,
  race_entry_clears: `race_id uuid,team_id uuid,cleared_at ${TS}`,
  race_entry_days: "race_id uuid,rider_id uuid,season_id uuid,game_day integer,team_id uuid",
  race_day_participation: "rider_id uuid,season_id uuid,game_day integer,race_id uuid,stage_number integer",
  race_incidents: `id uuid,race_id uuid,stage_number integer,rider_id uuid,kind,outcome,time_loss_seconds integer,injury_days integer,created_at ${TS},severity`,
  race_pool: "id uuid,date_text",
  race_results: "id uuid,race_id uuid,stage_number integer,result_type,rank integer,rider_id uuid,team_id uuid,points_earned integer",
  race_simulation_runs: `id uuid,race_id uuid,stage_number integer,entrant_snapshot jsonb,created_at ${TS}`,
  race_stage_profiles: `id uuid,race_id uuid,stage_number integer,profile_type,finale_type,demand_vector jsonb,generator_version integer,is_manual boolean,generated_at ${TS},distance_km integer,elevation_gain_m integer,climbs jsonb,sprints jsonb,sectors jsonb,segments jsonb,weather jsonb,elevation_profile jsonb`,
  race_stage_schedule: `race_id uuid,stage_number integer,scheduled_at ${TS},created_at ${TS},game_day integer`,
  race_withdrawals: `race_id uuid,team_id uuid,withdrawn_at ${TS},withdrawn_reason`,
  races: `id uuid,season_id uuid,name,race_type,stages integer,status,created_at ${TS},race_class,pool_race_id uuid,stages_completed integer,scheduled_for ${TS},league_division_id integer,game_day_start integer,finalize_state jsonb,squad,engine_rules_revision,time_limit_fatigue_7715 boolean,cancelled_at ${TS},cancel_reason`,
  rider_condition: `rider_id uuid,form smallint,fatigue smallint,injured_until date,injury_cause,updated_at ${TS},injury_end_game_day integer,injury_season_id uuid,injury_race_days_left integer`,
  rider_derived_abilities: `rider_id uuid,formula_version integer,climbing smallint,time_trial smallint,sprint smallint,punch smallint,endurance smallint,cobblestone smallint,acceleration smallint,recovery smallint,tactics smallint,positioning smallint,generated_at ${TS},prolog smallint,flat smallint,tempo smallint,durability smallint,descending smallint,aggression smallint,hidden_potential smallint,ability_caps jsonb,ability_progress jsonb,teamwork smallint,leadership smallint`,
  rider_training_scores: `id uuid,rider_id uuid,team_id uuid,season_id uuid,tick_date date,game_day integer,score smallint,session,day_type,was_race_day boolean,intention,contributions jsonb,created_at ${TS},intensity`,
  rider_peak_plans: `id uuid,rider_id uuid,season_id uuid,target_race_id uuid,window_start date,window_end date,locked_at ${TS},created_at ${TS}`,
  riders: `id uuid,firstname,lastname,birthdate date,nationality_code,team_id uuid,created_at ${TS},pending_team_id uuid,potentiale numeric(3\\,1),is_retired boolean,primary_type,secondary_type,is_academy boolean,squad,peak_suggestions_dismissed_season_id uuid`,
  seasons: `id uuid,number integer,status,start_date date,end_date date,race_days_total integer,race_days_completed integer,created_at ${TS}`,
  season_cutover_readiness: `from_season_id uuid,to_season_id uuid,opened_at ${TS}`,
  season_standings: "season_id uuid,team_id uuid,league_division_id integer",
  staff_derived_abilities: "staff_id uuid,overall smallint,dimensions jsonb,levels jsonb,role_skills jsonb,formula_version smallint",
  team_facilities: "id uuid,team_id uuid,track,tier integer,purchased_season integer",
  team_staff: "id uuid,team_id uuid,role,name,tier integer,salary bigint,hired_season integer,status,fired_season integer,slot integer",
  team_training_rules: "id uuid,team_id uuid,rider_id uuid,fatigue_threshold integer,fallback,recovery_after_stage boolean",
  teams: `id uuid,user_id uuid,name,is_ai boolean,division integer,created_at ${TS},league_division_id integer,parked_at ${TS},u23_league_division_id integer,junior_league_division_id integer`,
  training_condition_settlements: "rider_id uuid,season_id uuid,tick_date date,team_id uuid,status,opening_condition jsonb,applied_condition jsonb,missing_evidence jsonb",
  training_date_work: `team_id uuid,season_id uuid,tick_date date,game_days integer[],expected_rider_ids uuid[],deadline_at ${TS},status,missing_evidence jsonb,created_at ${TS},updated_at ${TS},opening_conditions jsonb,quarantined_rider_ids uuid[],quarantine_evidence jsonb,departure_evidence jsonb,chronological_slots_9248 boolean`,
  training_day_runs: `id uuid,team_id uuid,tick_date date,executed_by,bonus_applied boolean,report jsonb,created_at ${TS},season_id uuid,game_day integer,squad`,
  training_groups: "id uuid,team_id uuid,name,days jsonb,program_key,fatigue_threshold integer,fallback,rotation jsonb,plan_kind",
  training_plans: "id uuid,team_id uuid,rider_id uuid,season_id uuid,focus,intensity",
  training_race_loads: `rider_id uuid,race_id uuid,stage_number integer,season_id uuid,game_day integer,tick_date date,load numeric,consumed_at ${TS},reconciliation_required boolean,duplicate_of_race_id uuid,duplicate_of_stage_number integer`,
  training_rider_ticks: `rider_id uuid,season_id uuid,game_day integer,tick_date date,team_id uuid,report jsonb,created_at ${TS},settled_at ${TS}`,
  training_train_now_locks: `rider_id uuid,tick_date date,season_id uuid,team_id uuid,pressed_at ${TS},whole_day_at ${TS},instant_at ${TS},instant_entry_snapshot jsonb,instant_game_days integer[],train_now_bonus boolean`,
  training_week_plans: "id uuid,team_id uuid,rider_id uuid,days jsonb,program_key,rotation jsonb,plan_kind",
  pending_rider_releases: `id uuid,rider_id uuid,team_id uuid,race_id uuid,fee bigint,ordered_at ${TS},ordered_by uuid,status,executed_at ${TS}`,
  users: "id uuid,role,is_beta_tester boolean",
};
const FK = { races: "race_id", seasons: "season_id", rider_id: "rider_id", pool_race_id: "pool_race_id" };
const RELATION = { rider_id: "riders", pool_race_id: "race_pool" };
const FUNCTIONS = [
  ["training_runs_from_ticks_6490", "2026-11-15-6490-training-history-runs.sql"],
  ["training_history_runs", "2026-11-15-6490-training-history-runs.sql"],
  ["find_spent_race_days", "2026-09-30-5860-spent-race-days.sql"],
  ["training_cutover_state", "2026-12-22-9704-cutover-training-apart.sql"],
];

const ident = (name) => { if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`ukendt navn ${name}`); return `"${name}"`; };
const literal = (text) => `'${String(text).replaceAll("'", "''")}'`;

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

/** Ét PostgREST-filter som SQL. Værdien får kolonnens type af Postgres selv, som i PostgREST. */
function filterSql(column, expr) {
  const dot = expr.indexOf("."); const op = expr.slice(0, dot); const raw = expr.slice(dot + 1);
  if (op === "not") return `NOT (${filterSql(column, raw)})`;
  if (op === "is") { if (!["null", "true", "false"].includes(raw)) throw new Error(`is.${raw}`); return `${column} IS ${raw.toUpperCase()}`; }
  if (op === "in") { const values = splitTop(raw.slice(1, -1)).map(unquote); return values.length ? `${column} IN (${values.map(literal).join(",")})` : "false"; }
  const sign = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", cs: "@>" }[op];
  if (!sign) throw new Error(`ukendt operator ${op}`);
  return `${column} ${sign} ${literal(op === "cs" ? raw : unquote(raw))}`;
}
function groupSql(text, base) {
  const group = /^(and|or)\((.*)\)$/s.exec(text);
  if (group) return `(${splitTop(group[2]).map((part) => groupSql(part, base)).join(group[1] === "and" ? " AND " : " OR ")})`;
  const dot = text.indexOf(".");
  return filterSql(`${base}.${ident(text.slice(0, dot))}`, text.slice(dot + 1));
}

function selectSql(from, params) {
  const columns = []; const joins = []; const where = []; const embeds = new Set();
  for (const part of splitTop(params.get("select") ?? "*")) {
    const embed = /^(?:(\w+):)?(\w+)(!inner)?\((.*)\)$/s.exec(part);
    if (!embed) { columns.push(part === "*" ? "b.*" : `b.${ident(part)}`); continue; }
    const [, alias, table, inner, cols] = embed; const as = ident(alias ?? table);
    embeds.add(alias ?? table);
    const own = [...params].filter(([key]) => key.startsWith(`${alias ?? table}.`)).map(([key, value]) => filterSql(`x.${ident(key.split(".")[1])}`, value));
    joins.push(`LEFT JOIN LATERAL (SELECT row_to_json(y) AS j FROM (SELECT ${splitTop(cols).map((c) => `x.${ident(c)}`).join(",")} FROM public.${ident(RELATION[table] ?? table)} x WHERE ${[`x.id = b.${ident(FK[table])}`, ...own].join(" AND ")}) y) ${as} ON true`);
    columns.push(`${as}.j AS ${as}`);
    if (inner) where.push(`${as}.j IS NOT NULL`);
  }
  for (const [key, value] of params) {
    if (["select", "order", "limit", "offset"].includes(key) || embeds.has(key.split(".")[0])) continue;
    where.push(key === "or" || key === "and" ? groupSql(`${key}${value}`, "b") : filterSql(`b.${ident(key)}`, value));
  }
  const order = (params.get("order") ?? "").split(",").filter(Boolean).map((o) => {
    const [column, ...rest] = o.split(".");
    return `b.${ident(column)} ${rest.includes("desc") ? "DESC" : "ASC"}${rest.includes("nullsfirst") ? " NULLS FIRST" : rest.includes("nullslast") ? " NULLS LAST" : ""}`;
  });
  const limit = Math.min(1000, Number(params.get("limit") ?? 1000)); // PostgREST's loft i spillet
  return `SELECT ${columns.join(",")} FROM ${from} b ${joins.join(" ")}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}${order.length ? ` ORDER BY ${order.join(",")}` : ""} LIMIT ${limit} OFFSET ${Number(params.get("offset") ?? 0)}`;
}

async function functionSql([name, file]) {
  const sql = (await readFile(new URL(`../../../database/${file}`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const start = sql.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${name}\\(`));
  if (start < 0) throw new Error(`${name} findes ikke i ${file}`);
  const tag = /AS (\$\w*\$)/.exec(sql.slice(start));
  const body = start + tag.index + tag[0].length;
  return sql.slice(start, sql.indexOf(";", sql.indexOf(tag[1], body)) + 1);
}

export async function startPagePostgres() {
  const db = new PGlite();
  await db.exec(`CREATE SCHEMA IF NOT EXISTS auth;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role'::text $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;`);
  for (const [table, columns] of Object.entries(COLUMNS)) {
    await db.exec(`CREATE TABLE public.${ident(table)} (${columns.split(/(?<!\\),/).map((c) => c.replace("\\,", ",").split(" ")).map(([n, ...type]) => `${ident(n)} ${type.join(" ") || "text"}`).join(",")})`);
  }
  for (const fn of FUNCTIONS) await db.exec(await functionSql(fn));
  await db.exec("SET TIME ZONE 'UTC'");
  const rows = async (sql, args = []) => (await db.query(`SELECT coalesce(json_agg(row_to_json(t)),'[]'::json)::text AS j FROM (${sql}) t`, args)).rows[0].j;

  return {
    /** Kun til prøver: verdenens rækker lægges i de rigtige tabeller. Ukendte tabeller er en fejl. */
    async load(world) {
      await db.exec(`TRUNCATE ${Object.keys(COLUMNS).map((t) => `public.${ident(t)}`).join(",")}`);
      const cutover = world.rpcs.training_cutover_state();
      const tables = {
        ...world.tables,
        race_day_participation: world.tables.training_race_loads.map(({ rider_id, season_id, game_day, race_id, stage_number }) => ({ rider_id, season_id, game_day, race_id, stage_number })),
        season_cutover_readiness: cutover.to_season_id ? [{ from_season_id: cutover.from_season_id, to_season_id: cutover.to_season_id, opened_at: cutover.opened_at }] : [],
      };
      for (const [table, list] of Object.entries(tables)) {
        if (!COLUMNS[table]) throw new Error(`tabellen ${table} mangler i skemaet`);
        if (list.length) await db.query(`INSERT INTO public.${ident(table)} SELECT * FROM jsonb_populate_recordset(NULL::public.${ident(table)}, $1::text::jsonb)`, [JSON.stringify(list)]);
      }
    },
    async select(table, params) { return JSON.parse(await rows(selectSql(`public.${ident(table)}`, params))); },
    async rpc(name, args, params) {
      if (!FUNCTIONS.some(([known]) => known === name)) return undefined;
      const names = Object.keys(args);
      const list = names.map((n, i) => `${ident(n)} => $${i + 1}`).join(",");
      const call = `public.${ident(name)}(${list})`;
      const values = names.map((n) => args[n]);
      if (name === "training_history_runs" || name === "training_runs_from_ticks_6490") return JSON.parse(await rows(selectSql(call, params), values));
      return (await db.query(`SELECT ${call} AS j`, values)).rows[0].j;
    },
    close: () => db.close(),
  };
}
