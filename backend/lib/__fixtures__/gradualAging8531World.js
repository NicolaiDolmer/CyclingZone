// #8531: gradvis aldring proevet paa den aegte databasekaede (PostgreSQL 17 eller PGlite). Samme lille
// verden som #9248, plus de migrationer skiftet, sliddet og afregningen kl. 24 bruger.
import { runTeamTrainingDay } from "../dailyTrainingEngine.js";
import { AGING_V2_CONFIG } from "../riderProgression.js";
import { developRidersForSeason, LAUNCH_REFERENCE_YEAR } from "../riderProgressionEngine.js";
import { openPglite, openPgliteDump, openServer, source, transport as trainingTransport } from "./trainingRaceSlot9248Schema.js";

export const AGING_MIGRATION = "2026-12-22-8531-gradual-aging.sql";
const EMPTY_GROUPS_MIGRATION = "2026-12-29-8531-aging-empty-groups.sql";
export const AGING_FLAG = "gradual_aging_8531";
const BASE = [
  "2026-07-20-rider-development-atomic-rpc.sql",
  "2026-09-10-5073-retirement-notice-column.sql",
  "2026-09-15-5268-mental-abilities.sql",
  "2026-09-20-5443-rider-production-value-model.sql",
  "2026-11-20-6110-rider-wear.sql",
  "2026-12-18-9435-training-midnight-from.sql",
];

/** Bygger kaeden videre. `aging: false` er databasen, som den er paa main. */
async function extend(db, { aging }) {
  await db.exec("CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role'::text $$");
  for (const name of aging ? [...BASE, AGING_MIGRATION, EMPTY_GROUPS_MIGRATION] : BASE) {
    try { await db.exec(await source(name)); } catch (error) { throw new Error(`${name}: ${error.message}`, { cause: error }); }
  }
  return db;
}

export const openAgingServer = async (t, port, { now, aging = true }) => extend(await openServer(t, port, { now }), { aging });

const dumps = new Map();
/** Kaeden bygges én gang pr. (now, aging); hver proeve faar sin egen friske kopi. */
export async function openAgingPglite(t, { now, aging = true }) {
  const key = `${now}:${aging}`;
  if (!dumps.has(key)) dumps.set(key, openPglite(t, { now }).then((db) => extend(db, { aging })).then((db) => db.dump()));
  return openPgliteDump(t, await dumps.get(key));
}

/**
 * Motorens klient. `beforeRpc` koerer lige foer et kald, dvs. mellem motorens laesning og dens
 * gemning; det er dér, et samtidigt fald ellers forsvinder.
 */
export function agingTransport(connection, { beforeRpc = null } = {}) {
  const inner = trainingTransport(connection);
  const json = new Set(["p_ability_patch", "p_rider_patch", "p_log", "p_plan"]);
  return {
    from: (table) => Object.assign(inner.from(table), {
      // Historikkens skrivning ved skiftet: INSERT ... ON CONFLICT DO NOTHING.
      async upsert(rows, { onConflict }) {
        const columns = Object.keys(rows[0]).join(",");
        await connection.query(`INSERT INTO public.${table}(${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::public.${table},$1::jsonb) ON CONFLICT(${onConflict}) DO NOTHING`, [JSON.stringify(rows)]);
        return { error: null };
      },
    }),
    async rpc(name, args) {
      await beforeRpc?.(name, args);
      return inner.rpc(name, Object.fromEntries(Object.entries(args).map(([key, value]) => [key, json.has(key) ? JSON.stringify(value) : value])));
    },
  };
}

export const abilitiesOf = async (db, riderId) => (await db.query("SELECT to_jsonb(a) AS row FROM public.rider_derived_abilities a WHERE rider_id=$1", [riderId])).rows[0].row;

/** Ét loebsdagsfelt for holdet, med en valgfri haendelse mellem laesning og gemning. */
export const trainDay = ({ db, date, gameDay, now, teamId, riders, executedBy = "assistant", beforeSave = null, ...rest }) => runTeamTrainingDay({
  supabase: agingTransport(db, { beforeRpc: beforeSave && ((name) => (name === "commit_training_date_tick" ? beforeSave() : null)) }),
  teamId, seasonId: date.season.id, seasonNumber: date.season.number, now, tickDateOverride: date.tickDate,
  gameDay, dateGameDays: date.gameDays, executedBy, eligibleRiderIds: riders, ...rest,
});

/** Opdigtede kurver i procent-formen. Kun form, ingen rigtige tal (hard rule 17). */
export const MADE_UP_PERCENT_AGING = Object.freeze({
  ...AGING_V2_CONFIG,
  percent: { physical: [{ at: 30, value: 0 }, { at: 40, value: 0.2 }], mental: [{ at: 30, value: 0 }, { at: 40, value: 0.1 }] },
});

export const setAging = (db, value) => db.query("UPDATE public.app_config SET value=$1::jsonb WHERE key=$2", [JSON.stringify(value), AGING_FLAG]);

/** En rytter med en bestemt alder i saesonen. Alle 17 evner saettes, saa hvert fald kan ses. */
export async function addAgingRider(db, { id, teamId, age, season, type = "climber", level = 60 }) {
  await db.query(`INSERT INTO public.riders(id,team_id,firstname,lastname,birthdate,primary_type,potentiale,created_at,acquired_at)
    VALUES ($1,$2,'Test',$3,$4,$5,4,'2026-11-01','2026-11-01')`, [id, teamId, id.slice(-4), `${LAUNCH_REFERENCE_YEAR + season - 1 - age}-05-05`, type]);
  const keys = ["climbing", "time_trial", "flat", "tempo", "sprint", "acceleration", "punch", "endurance", "recovery", "durability",
    "descending", "cobblestone", "positioning", "aggression", "tactics", "teamwork", "leadership"];
  await db.query(`INSERT INTO public.rider_derived_abilities(rider_id,${keys.join(",")}) VALUES ($1,${keys.map((_, i) => (typeof level === "function" ? level(i) : level)).join(",")})`, [id]);
  await db.query("INSERT INTO public.rider_condition(rider_id,form,fatigue,updated_at) VALUES ($1,50,20,'2026-12-01T20:00:00Z') ON CONFLICT(rider_id) DO NOTHING", [id]);
}

export const changeSeason = (supabase, season, { now, agingCfg = null, load = new Map() }) => developRidersForSeason({
  supabase, seasonId: season.id, seasonNumber: season.number, now, notify: false,
  loadAgingCfgFn: async () => agingCfg, seasonLoadByRider: load, ridersInActiveStageRaceFn: async () => new Set(),
});
