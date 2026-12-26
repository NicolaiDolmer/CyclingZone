// #2490: rytterens gemte historie prøvet på den ægte databasekæde (PGlite eller PostgreSQL 17).
// Samme kæde som #9248 plus de migrationer, der former de fem levende tabeller. Alle tal er opdigtede.
import { VISIBLE_ABILITIES } from "../abilityDerivation.js";
import { validateDevelopmentXpParams } from "../developmentXp.ts";
import { raiseEstimatesToLowest } from "../potentialEstimateWriter.js";
import { carryTrainingPlans } from "../seasonCarryOver.js";
import { createFakeSupabase } from "../testUtils/fakeSupabase.js";
import { XP_TEST_PARAMS } from "./developmentXpOffScenarios.js";
import { openPglite, openPgliteDump, openServer, source, transport } from "./trainingRaceSlot9248Schema.js";

export type Row = Record<string, any>;
export type Db = {
  exec(ddl: string): Promise<unknown>;
  query(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
};

export const HISTORY_MIGRATIONS = ["2026-12-23-2490-rider-history.sql", "2026-12-25-2490-history-check-one-snapshot.sql"];
export const HISTORY_FLAG = "rider_history_2490";
export const HISTORY_TABLES = ["rider_potential_history", "rider_prognosis_history", "training_choice_history"] as const;

const BASE = [
  "2026-09-26-4629-training-programs.sql",
  "2026-11-26-8592-training-day-overrides.sql",
  "2026-11-27-8604-prognosis-trend.sql",
  "2026-11-28-8604-prognosis-trend-state.sql",
  "2026-12-17-8024-acquired-basis.sql",
  "2026-12-17-9230-prognosis-types.sql",
];

/** Kædens egne triggere fryses på denne dag; historikkens ur stiller prøven selv med `at()`. */
const CHAIN_NOW = "2026-12-28T04:00:00Z";
const TEST_CLOCK = `
  CREATE TABLE public.test_time (at timestamptz NOT NULL);
  INSERT INTO public.test_time VALUES ('${CHAIN_NOW}');
  CREATE FUNCTION public.test_clock() RETURNS timestamptz LANGUAGE sql STABLE SET search_path = '' AS 'SELECT at FROM public.test_time';`;
/**
 * Uret på den rigtige server: hver aflæsning er ét millisekund senere end den forrige, på tværs af alle forbindelser.
 * Som et rigtigt ur går det kun frem, også når flere gemmer på samme tid, men det læser aldrig dagens dato.
 */
const TICKING_CLOCK = `
  CREATE SEQUENCE public.test_ticks;
  CREATE FUNCTION public.test_clock() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path = ''
    AS $$ SELECT '${CHAIN_NOW}'::timestamptz + nextval('public.test_ticks') * interval '1 millisecond' $$;`;

/** Som i driften (læst 23/12): alt nyt i public er åbent for klientrollerne, til migrationen selv lukker det. */
const SUPABASE_DEFAULTS = `
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;`;

/** Migrationerne, som de er. Prøven stiller kun uret (hard rule 16). */
export const historyDdl = async (): Promise<string> =>
  (await Promise.all(HISTORY_MIGRATIONS.map((name) => source(name)))).join("\n").split("clock_timestamp()").join("public.test_clock()");

async function extend(db: Db, { history, clock }: { history: boolean; clock: string }): Promise<Db> {
  for (const name of BASE) {
    try { await db.exec(await source(name)); } catch (error: any) { throw new Error(`${name}: ${error.message}`, { cause: error }); }
  }
  await db.exec(clock);
  await db.exec(SUPABASE_DEFAULTS);
  if (history) await db.exec(await historyDdl());
  return db;
}

const dumps = new Map<boolean, Promise<unknown>>();
/** Kæden bygges én gang pr. fil; hver prøve får sin egen friske kopi. */
export async function openHistoryPglite(t: any, { history = true } = {}): Promise<Db> {
  let dump = dumps.get(history);
  if (!dump) {
    dump = openPglite(t, { now: CHAIN_NOW }).then(async (db: any) => { await extend(db, { history, clock: TEST_CLOCK }); return db.dump(); });
    dumps.set(history, dump);
  }
  return openPgliteDump(t, await dump) as Promise<Db>;
}

/** En rigtig server, til samtidige gemninger. */
export async function openHistoryServer(t: any, port: string): Promise<Db & { connect(): Promise<any> }> {
  const db: any = await openServer(t, port, { now: CHAIN_NOW });
  await extend(db, { history: true, clock: TICKING_CLOCK });
  return db;
}

// ── Den lille verden ─────────────────────────────────────────────

export const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
export const HOME = id(1), AWAY = id(2);
export const S5 = id(50), S6 = id(60), S7 = id(70);
/** ANNA og BO kører for HOME, CARL for AWAY. */
export const ANNA = id(11), BO = id(12), CARL = id(13);
export const MANAGER = id(91);

export async function seedWorld(db: Db, { active = 7 } = {}) {
  const status = (n: number) => (n === active ? "active" : n < active ? "completed" : "upcoming");
  await db.exec(`
    INSERT INTO public.users(id, email, username) VALUES ('${MANAGER}', 'm@example.invalid', 'm2490');
    INSERT INTO public.teams(id, user_id, name) VALUES ('${HOME}', '${MANAGER}', 'Home'), ('${AWAY}', NULL, 'Away');
    INSERT INTO public.seasons(id, number, status, start_date, end_date) VALUES
      ('${S5}', 5, '${status(5)}', '2026-10-28', '2026-11-28'), ('${S6}', 6, '${status(6)}', '2026-11-30', '2026-12-26'),
      ('${S7}', 7, '${status(7)}', '2026-12-27', '2027-01-24');
    INSERT INTO public.riders(id, team_id, firstname, lastname, birthdate, primary_type, potentiale) VALUES
      ('${ANNA}', '${HOME}', 'Anna', 'A', '2004-05-05', 'sprinter', 4),
      ('${BO}', '${HOME}', 'Bo', 'B', '2003-05-05', 'climber', 4),
      ('${CARL}', '${AWAY}', 'Carl', 'C', '2002-05-05', 'rouleur', 4);`);
}

/** Sæsonskiftet: skiftets egen kopi af de faste valg, ord for ord, og derefter den nye aktive sæson. */
export async function changeSeason(db: Db, from: string, to: string) {
  const cutover = await source("2026-12-08-9302-season-cutover.sql");
  const start = cutover.indexOf("INSERT INTO public.training_plans (team_id, rider_id, season_id, focus, intensity)");
  if (start < 0) throw new Error("the season change no longer copies training_plans the way this test knows");
  await db.query(cutover.slice(start, cutover.indexOf(";", start))
    .replace("p_to_season_id", `'${to}'::uuid`).replace("p_from_season_id", `'${from}'::uuid`));
  await startSeason(db, from, to);
}
export const startSeason = (db: Db, from: string, to: string) =>
  db.exec(`UPDATE public.seasons SET status = 'completed' WHERE id = '${from}'; UPDATE public.seasons SET status = 'active' WHERE id = '${to}';`);

/** Skiftets anden vej (seasonCarryOver.js) kopierer valgene, når den nye sæson allerede er i gang. */
export async function carryFixed(db: Db, from: string, to: string) {
  const reads = transport(db);
  const supabase = { from: (table: string) => ({
    select: (columns: string) => reads.from(table).select(columns),
    upsert: (rows: Row[], options: { onConflict: string; ignoreDuplicates?: boolean }) => appClient(db).from(table).upsert(rows, options),
  }) };
  const { rows: ridersByTeam } = await db.query("SELECT id, team_id, is_retired FROM public.riders WHERE team_id IS NOT NULL");
  return carryTrainingPlans({ supabase, fromSeasonId: from, toSeasonId: to, toSeasonNumber: 7, humanTeams: [{ id: HOME }, { id: AWAY }], ridersByTeam } as any);
}

/** Stiller historikkens ur. */
export const at = (db: Db, time: string) => db.query("UPDATE public.test_time SET at = $1", [time]);

/** Samme skrivning som admin-siden (PATCH /admin/stage-flags): en upsert på nøglen. */
export const setHistory = (db: Db, value: unknown) =>
  appClient(db).from("app_config").upsert({ key: HISTORY_FLAG, value }, { onConflict: "key" });

/**
 * Appens gemninger, som PostgREST sender dem: én skrivning inde i en WITH. En upsert er
 * INSERT ... ON CONFLICT DO UPDATE og udløser derfor både insert- og update-triggere.
 */
export function appClient(db: Db) {
  return {
    from(table: string) {
      const where: string[] = [];
      const values: unknown[] = [];
      const p = (value: unknown) => { values.push(value); return `$${values.length}`; };
      const columnsOf = (rows: Row[]) => Object.keys(rows[0]).map((key) => `"${key}"`);
      const insert = (input: Row | Row[]) => {
        const rows = Array.isArray(input) ? input : [input];
        const columns = columnsOf(rows).join(", ");
        return `INSERT INTO public.${table}(${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::public.${table}, ${p(JSON.stringify(rows))}::jsonb)`;
      };
      let write: () => string = () => { throw new Error("no write"); };
      let returning = "1";
      const query = {
        insert(rows: Row | Row[]) { write = () => insert(rows); return query; },
        upsert(rows: Row | Row[], { onConflict, ignoreDuplicates = false }: { onConflict: string; ignoreDuplicates?: boolean }) {
          write = () => {
            const set = columnsOf(Array.isArray(rows) ? rows : [rows]).map((column) => `${column} = EXCLUDED.${column}`).join(", ");
            return `${insert(rows)} ON CONFLICT (${onConflict}) DO ${ignoreDuplicates ? "NOTHING" : `UPDATE SET ${set}`}`;
          };
          return query;
        },
        update(patch: Row) {
          write = () => {
            const columns = Object.keys(patch).map((key) => `"${key}"`);
            return `UPDATE public.${table} t SET ${columns.map((column) => `${column} = b.${column}`).join(", ")}
              FROM (SELECT * FROM jsonb_populate_record(NULL::public.${table}, ${p(JSON.stringify(patch))}::jsonb)) b`;
          };
          return query;
        },
        delete() { write = () => `DELETE FROM public.${table} t`; return query; },
        eq(column: string, value: unknown) { where.push(`t."${column}" = ${p(value)}`); return query; },
        in(column: string, list: unknown[]) { where.push(`t."${column}" = ANY(${p(list)})`); return query; },
        is(column: string, value: null) { where.push(`t."${column}" IS ${value === null ? "NULL" : "NOT NULL"}`); return query; },
        select(columns: string) { returning = columns; return query; },
        then(done: (result: { data: Row[]; error: null }) => unknown, failed?: (error: unknown) => unknown) {
          const body = write() + (where.length ? ` WHERE ${where.join(" AND ")}` : "");
          return db.query(`WITH pgrst_source AS (${body} RETURNING ${returning}) SELECT * FROM pgrst_source`, values)
            .then(({ rows }) => ({ data: rows, error: null as null })).then(done, failed);
        },
      };
      return query;
    },
  };
}

// ── Træningsvalg, gemt som ruterne gør det ───────────────────────

const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const weekOf = (intensity: string) => Object.fromEntries(WEEK.map((day) => [day, { intensity }]));

/** POST /training/:riderId og /training/bulk. */
export const chooseFixed = (db: Db, riders: string[], focus: string, intensity: string, { team = HOME, season = S7, savedAt = "2026-12-28T04:00:00Z" } = {}) =>
  appClient(db).from("training_plans").upsert(
    riders.map((rider_id) => ({ team_id: team, rider_id, season_id: season, focus, intensity, updated_at: savedAt })),
    { onConflict: "team_id,rider_id,season_id" });

/** DELETE /training/:riderId. */
export const clearFixed = (db: Db, rider: string, { team = HOME, season = S7 } = {}) =>
  appClient(db).from("training_plans").delete().eq("team_id", team).eq("rider_id", rider).eq("season_id", season);

/** Uge, program og rotation: ruterne opdaterer rækken, hvis den findes, og opretter den ellers. */
export async function saveWeek(db: Db, rider: string | null, patch: Row, { team = HOME, savedAt = "2026-12-28T04:00:00Z" } = {}) {
  const { rows } = await db.query("SELECT id FROM public.training_week_plans WHERE team_id = $1 AND rider_id IS NOT DISTINCT FROM $2", [team, rider]);
  const table = appClient(db).from("training_week_plans");
  if (rows.length) await table.update({ ...patch, updated_at: savedAt }).eq("id", rows[0].id);
  else await table.insert({ team_id: team, rider_id: rider, days: weekOf("normal"), ...patch, updated_at: savedAt });
}

/** DELETE /training/week-plan[/:riderId]. */
export const clearWeek = (db: Db, rider: string | null, { team = HOME } = {}) => {
  const query = appClient(db).from("training_week_plans").delete().eq("team_id", team);
  return rider ? query.eq("rider_id", rider) : query.is("rider_id", null);
};

/** PUT /training/day-overrides. */
export const chooseDay = (db: Db, rider: string, date: string, session: string, { team = HOME, savedAt = "2026-12-28T04:00:00Z" } = {}) =>
  appClient(db).from("training_day_overrides").upsert(
    [{ team_id: team, rider_id: rider, override_date: date, session, beats_fatigue_rule: false, updated_at: savedAt }],
    { onConflict: "team_id,rider_id,override_date" });

/** DELETE /training/day-overrides ("Tilbage til planen") og oprydningen efter afregnede datoer. */
export const clearDays = (db: Db, dates: string[], { team = HOME } = {}) =>
  appClient(db).from("training_day_overrides").delete().eq("team_id", team).in("override_date", dates);

// ── Prognose og potentiale ───────────────────────────────────────

const TYPES = ["baroudeur", "brostensrytter", "climber", "gc", "puncheur", "rouleur", "sprinter", "tt"];
/** En række, som prognosens batch skriver den. Det store tal er altid den højeste type. */
export function prognosis(rider: string, value: number, computedAt: string, { team = HOME, types = {}, model = "test-v1", horizon = "top", learning = false }: Row = {}): Row {
  return {
    rider_id: rider, team_id: team, value, learning, horizon, own_dates: 12, career_dates: 12, model_version: model, input_hash: `h-${value}-${computedAt}`,
    types: { ...Object.fromEntries(TYPES.map((type, i) => [type, value - 10 - i])), sprinter: value, ...types }, computed_at: computedAt,
  };
}

/** Skjulte tal, der aldrig må stå i historikken. Værdierne er lette at genkende i en søgning. */
export const HIDDEN = { uncertainty: 7.7773, knowledge_key: "skjult", ceiling_at_write: 97 };

export function potential(rider: string, value: number, computedAt: string, { team = HOME, certainty = "fair", reason = "sunday", method = "test-p1", ...rest }: Row = {}): Row {
  return {
    rider_id: rider, team_id: team, value, certainty, ...HIDDEN, params_version: method, write_reason: reason, computed_at: computedAt, ...rest,
  };
}

/** Oprettelsen: ON CONFLICT DO NOTHING, præcis som persistRows. */
export const createPotential = (db: Db, rows: Row[]) =>
  appClient(db).from("rider_potential_estimates").upsert(rows, { onConflict: "rider_id,team_id", ignoreDuplicates: true });

/** Ændringen: én betinget update pr. rytter, som persistRows. */
export const updatePotential = (db: Db, row: Row) =>
  appClient(db).from("rider_potential_estimates").update(row).eq("rider_id", row.rider_id).eq("team_id", row.team_id);

/** Den daglige kontrol af bunden (potentialEstimateWriter.js): løfter hvert skøn under rytterens lavest mulige top, her 55. */
export async function raisePotential(db: Db, now: string) {
  await appClient(db).from("app_config").upsert({ key: "potential_estimate_writes", value: "on" }, { onConflict: "key" });
  const { rows } = await db.query("SELECT id FROM public.riders");
  const abilities = createFakeSupabase({
    rider_derived_abilities: rows.map((row) => ({ rider_id: row.id, ...Object.fromEntries(VISIBLE_ABILITIES.map((ability) => [ability, 45])) })),
  });
  const supabase = { from: (table: string) => (table === "rider_derived_abilities" ? abilities : transport(db)).from(table) };
  return raiseEstimatesToLowest({ supabase, developmentXp: validateDevelopmentXpParams(XP_TEST_PARAMS), seasonNumber: 7, now: new Date(now) } as any);
}

// ── Aflæsning ────────────────────────────────────────────────────

const stamp = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'MM-DD HH24:MI') AS ${column}`;

export const potentialStory = async (db: Db, rider: string, team = HOME) => (await db.query(
  `SELECT ${stamp("valid_from")}, ${stamp("previous_measured_at")}, season_number, value, certainty, reason, method, found
   FROM public.rider_potential_history WHERE rider_id = $1 AND team_id = $2 ORDER BY rider_potential_history.valid_from, id`, [rider, team])).rows;

export const prognosisStory = async (db: Db, rider: string, team = HOME) => (await db.query(
  `SELECT ${stamp("valid_from")}, ${stamp("previous_measured_at")}, season_number, value, types, learning, horizon, method, found
   FROM public.rider_prognosis_history WHERE rider_id = $1 AND team_id = $2 ORDER BY rider_prognosis_history.valid_from, id`, [rider, team])).rows;

export const choiceStory = async (db: Db, rider: string | null, team = HOME) => (await db.query(
  `SELECT ${stamp("valid_from")}, season_number, kind, for_date::text AS for_date, choice, found
   FROM public.training_choice_history WHERE rider_id IS NOT DISTINCT FROM $1 AND team_id = $2 ORDER BY training_choice_history.valid_from, id`, [rider, team])).rows;

export const historyCounts = async (db: Db) => Object.fromEntries(await Promise.all(HISTORY_TABLES.map(async (table) =>
  [table, (await db.query(`SELECT count(*)::int AS n FROM public.${table}`)).rows[0].n])));

export const NOTHING = { rider_potential_history: 0, rider_prognosis_history: 0, training_choice_history: 0 };

/** Den daglige kontrol, kaldt som serveren kalder den. */
export const check = async (db: Db) => (await db.query("SELECT public.check_rider_history_2490() AS result")).rows[0].result;
