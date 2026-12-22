// #8931: en lille ungdomsverden på den ægte databasekæde. Grupper på to hold, tre juniorgrupper
// (den sidste lukkes) og to U23-grupper. Bruges af PGlite-prøven og af PostgreSQL 17-prøven.
import { source, transport } from "./trainingRaceSlot9248Schema.js";

export const NOW = "2026-12-26T19:00:00Z";
export const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
export const team = (n) => id(100 + n);
export const junior = (t, i) => id(1000 + t * 10 + i);
export const u23 = (t, i) => id(2000 + t * 10 + i);
export const S6 = id(6), S7 = id(7), RUN = id(9), FREE = id(3001), NEW = id(3002);
export const A = 101, B = 102, C = 103, D = 104, E = 105;
export const RACE = { a: id(501), b: id(502), c: id(503), d: id(504), old: id(505), senior: id(506) };

const SEATS = { [A]: [1, 2], [B]: [3, 4], [C]: [5, 6] };
const U23 = { [D]: [1, 2], [E]: [3, 4] };
const move = (squad, t, from, to) => ({ squad, teamId: team(t), from, to });

export const PLAN = {
  targetSeason: 7, releaseManual: false, groupSize: 2, minStarters: 2,
  groups: [
    { squad: "junior", poolId: A, teamIds: [team(1), team(3)] }, { squad: "junior", poolId: B, teamIds: [team(7), team(8)] },
    { squad: "u23", poolId: D, teamIds: [team(1), team(3)] }, { squad: "u23", poolId: E, teamIds: [team(2), team(4)] },
  ],
  closedPoolIds: [C],
  moves: [
    move("junior", 2, A, null), move("junior", 3, B, A), move("junior", 4, B, null), move("junior", 5, C, null),
    move("junior", 6, C, null), move("junior", 7, null, B), move("junior", 8, null, B), move("u23", 2, D, E), move("u23", 3, E, D),
  ],
  // Hold 8 har ingen juniorer: én ledig og én ny.
  riders: {
    assign: [{ riderId: FREE, teamId: team(8) }],
    create: [{
      id: NEW, teamId: team(8), contractLength: 2, contractEndSeason: 8, expected: { base_value: 100, primary_type: "climber" },
      payload: { id: NEW, team_id: team(8), squad: "junior", is_academy: true, firstname: "Ny", lastname: "Junior", birthdate: "2008-03-03" },
    }],
  },
};

const LATER = [
  "2026-08-18-3582-rider-ownership-audit.sql", "2026-09-15-4619-riders-squad.sql", "2026-09-24-5432-squad-caps-rpc.sql",
  "2026-11-01-7445-race-entries-inflight-guard.sql", "2026-12-23-8931-youth-season-groups.sql",
];

export async function migrate(db) {
  // Kolonner fra migrationer, hvis øvrige indhold (AI-holdenes nedlæggelse, holdskifte) ikke indgår her.
  await db.exec(`ALTER TABLE public.league_divisions ADD COLUMN IF NOT EXISTS retired_at timestamptz;
    ALTER TABLE public.riders ADD COLUMN IF NOT EXISTS pending_team_id uuid, ADD COLUMN IF NOT EXISTS pending_academy_signing boolean DEFAULT false;
    ALTER TABLE public.race_entries ADD COLUMN IF NOT EXISTS race_role text;`);
  for (const file of LATER) await db.exec(await source(file));
}

export async function seed(db) {
  await db.exec(`TRUNCATE public.teams, public.riders, public.races, public.seasons, public.rider_ownership_events, public.youth_season_runs CASCADE;
    DELETE FROM public.league_divisions WHERE id BETWEEN 100 AND 110;
    INSERT INTO public.league_divisions(id,tier,pool_index,label,squad) VALUES (100,1,90,'S','senior'),
      (${A},4,0,'A','junior'),(${B},4,1,'B','junior'),(${C},4,2,'C','junior'),(${D},4,0,'D','u23'),(${E},4,1,'E','u23');
    INSERT INTO public.seasons(id,number,status,start_date,end_date) VALUES
      ('${S6}',6,'completed','2026-12-01','2026-12-26'),('${S7}',7,'active','2026-12-27','2027-01-20');`);
  const seatOf = (seats, t) => Object.keys(seats).find((g) => seats[g].includes(t)) ?? null;
  for (let t = 1; t <= 8; t += 1) {
    await db.query("INSERT INTO public.teams(id,name,is_ai,league_division_id,junior_league_division_id,u23_league_division_id) VALUES ($1,$2,$3,100,$4,$5)",
      [team(t), `Hold ${t}`, t > 6, seatOf(SEATS, t), seatOf(U23, t)]);
  }
  const rider = (riderId, teamId, squad) => db.query(`INSERT INTO public.riders(id,team_id,squad,is_academy,firstname,lastname,birthdate,is_retired)
    VALUES ($1,$2,$3,$4,'Test',$5,'2008-01-03',false)`, [riderId, teamId, squad, squad !== "senior", riderId.slice(-4)]);
  for (let t = 1; t <= 7; t += 1) for (const i of [1, 2]) {
    await rider(junior(t, i), team(t), "junior");
    if (t <= 4) await rider(u23(t, i), team(t), "u23");
  }
  await rider(FREE, null, "senior");
  const race = async (raceId, season, squad, pool, status, at, day) => {
    await db.query("INSERT INTO public.races(id,season_id,name,league_division_id,race_type,squad,status) VALUES ($1,$2,'Løb',$3,'single',$4,$5)", [raceId, season, pool, squad, status]);
    await db.query("INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at) VALUES ($1,1,$2,$3)", [raceId, day, at]);
  };
  await race(RACE.old, S6, "junior", A, "completed", "2026-12-20T12:00:00Z", 60);
  for (const [key, squad, pool] of [["a", "junior", A], ["b", "junior", B], ["c", "junior", C], ["d", "u23", D]]) {
    await race(RACE[key], S7, squad, pool, "scheduled", "2026-12-28T12:00:00Z", 1);
  }
  await race(RACE.senior, S7, "senior", 100, "scheduled", "2026-12-26T12:00:00Z", 2);
  // Hold 1 beholder sine pladser. Holdene 2, 3 og 5 skal flyttes. U23-udtagelsen for hold 1 er manuel.
  for (const [r, who, t, auto] of [
    [RACE.a, junior(1, 1), 1, true], [RACE.a, junior(2, 1), 2, true], [RACE.b, junior(3, 1), 3, true], [RACE.c, junior(5, 1), 5, true],
    [RACE.d, u23(1, 1), 1, false], [RACE.d, u23(2, 1), 2, true], [RACE.senior, u23(3, 2), 3, false],
  ]) await enter(db, r, who, t, auto);
}

export const enter = (db, raceId, riderId, t, auto) => db.query(
  "INSERT INTO public.race_entries(race_id,rider_id,team_id,is_auto_filled,auto_filled_source,auto_filled_at,race_role,created_at) VALUES ($1,$2,$3,$4,$5,$6,'helper','2026-12-22T10:00:00Z')",
  [raceId, riderId, team(t), auto, auto ? "ai_generator" : null, auto ? "2026-12-22T11:00:00Z" : null]);

/** Det, der skal være præcis ens efter en tilbagelægning. */
export async function layout(db) {
  const rows = async (text) => (await db.query(text)).rows.map((r) => JSON.stringify(r.x));
  return {
    seats: await rows("SELECT jsonb_build_object('t',id,'j',junior_league_division_id,'u',u23_league_division_id) x FROM public.teams ORDER BY id"),
    closed: await rows("SELECT jsonb_build_object('g',id,'closed',retired_at IS NOT NULL) x FROM public.league_divisions WHERE id BETWEEN 101 AND 105 ORDER BY id"),
    entries: await rows("SELECT to_jsonb(e) x FROM public.race_entries e ORDER BY race_id, rider_id"),
  };
}

export async function riders(db) {
  return (await db.query(`SELECT id, team_id, squad, is_academy, base_value, primary_type, contract_length, contract_end_season, salary IS NOT NULL AS paid
    FROM public.riders WHERE id IN ('${FREE}','${NEW}') ORDER BY id`)).rows;
}

const ident = (name) => `"${name.replace(/[^a-z_0-9]/gi, "")}"`;

/**
 * Supabase-klient mod den ægte database. `cut` afbryder skrivning nummer n, enten før den når
 * databasen eller efter at den er gemt, så svaret går tabt.
 */
export function client(db, { cut = null } = {}) {
  const base = transport(db);
  const stats = { writes: 0 };
  const write = async (run) => {
    stats.writes += 1;
    const hit = cut?.at === stats.writes;
    if (hit && !cut.saved) throw new Error("afbrudt");
    const out = await run();
    if (hit) throw new Error("afbrudt");
    return out;
  };
  const insert = (table, input, conflict) => write(async () => {
    const list = Array.isArray(input) ? input : [input], cols = Object.keys(list[0]), values = [];
    const tuples = list.map((row) => `(${cols.map((c) => `$${values.push(row[c])}`).join(",")})`);
    try {
      await db.query(`INSERT INTO public.${ident(table)}(${cols.map(ident).join(",")}) VALUES ${tuples.join(",")} ${conflict}`, values);
      return { data: null, error: null };
    } catch (error) { return { data: null, error }; /* best-effort: databasens fejl gives videre som PostgREST gør */ }
  });
  return {
    stats,
    rpc: (name, args) => (name === "assert_youth_groups_movable" ? base.rpc(name, args) : write(() => base.rpc(name, args))),
    from(table) {
      const query = base.from(table), update = query.update;
      query.update = (patch) => {
        const chained = update(patch), then = chained.then;
        chained.then = (ok, fail) => write(() => new Promise((res, rej) => { then(res, rej); })).then(ok, fail);
        return chained;
      };
      return Object.assign(query, {
        insert: (row) => insert(table, row, ""),
        upsert: (list, { onConflict }) => insert(table, list, `ON CONFLICT (${ident(onConflict)}) DO NOTHING`),
      });
    },
  };
}

/** Står i stedet for evne- og værdiberegningen: samme skrivning, faste tal. Må gentages. */
export const derive = async (supabase, ids) => {
  for (const riderId of ids) {
    const { error } = await supabase.from("riders").update({ base_value: 100, primary_type: "climber", current_production_value: 100 }).eq("id", riderId);
    if (error) throw error;
  }
};
export const models = { valuationModel: {}, productionValuationModel: {} };

export const built = (plan = PLAN, over = {}) => ({
  runId: RUN, plan, violations: [], code: "abcdefabcdef",
  state: { activeSeason: 7, targetSeason: 7, seasonNumberById: new Map([[S6, 6], [S7, 7]]) }, ...over,
});
