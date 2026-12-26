// #8389 / #9392: opdigtede spilverdener til prøver af Træning og udtagelsen. Frøet afgør alt, så
// samme frø altid giver samme verden. `kind` vælger særtilfældene (tom trup, parkeret, sæsonskifte ...).
import { copenhagenDateString } from "../copenhagenTime.js";
import { ABILITY_KEYS } from "../raceSimulator.js";

const DAY = 86_400_000;
export const SEASON = "00000000-0000-4000-8000-0000000000a2";
export const OLD_SEASON = "00000000-0000-4000-8000-0000000000a1";
export const TEAM = "00000000-0000-4000-8000-0000000000b1";
export const OTHER_TEAM = "00000000-0000-4000-8000-0000000000b2";
export const USER = "00000000-0000-4000-8000-0000000000c1";
export const DIVISION = 3;

/** Kontakter, der står tændt i spillet i dag, og nogle få slukkede. */
const ON = ["daily_training_enabled", "race_day_development_enabled", "race_day_engine_enabled", "training_score_visible",
  "training_mobile_table", "training_daily_receipt", "training_decision_card", "training_effort_levels", "training_catalog_v3",
  "training_history_from_ticks_6490", "training_tick_per_race_day", "training_condition_per_date", "condition_model_v2",
  "fatigue_now_7801", "training_train_now_instant", "race_engine_v2_enabled", "race_engine_v3_scoring", "condition_v2_race_date_training_day",
  "training_program_cells", "training_week_priority_8577", "training_settle_race_session", "time_limit_fatigue_7715"];

function rng(seed) {
  let a = (seed * 2654435761) >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const uuid = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

/**
 * @param {{ seed: number, now: Date, kind?: string, riders?: number, switches?: "on"|"off"|"mixed", extraFlags?: Record<string, any> }} args
 */
export function buildWorld({ seed, now, kind = "normal", riders: riderCount = 24, switches = "on", extraFlags = {} }) {
  const rand = rng(seed);
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const chance = (p) => rand() < p;
  const pick = (list) => list[int(0, list.length - 1)];
  const today = copenhagenDateString(now);
  const dateAt = (offset) => copenhagenDateString(new Date(Date.parse(`${today}T12:00:00Z`) + offset * DAY));
  const dayIndex = 10; // i dag er sæsonens 11. løbsdato
  const tables = {
    seasons: [{ id: OLD_SEASON, number: 5, status: "completed" }, { id: SEASON, number: 6, status: "active" }],
    users: [{ id: USER, role: kind === "beta" ? "user" : pick(["user", "user", "admin"]), is_beta_tester: kind === "beta" }],
    teams: [], riders: [], rider_condition: [], rider_derived_abilities: [], training_plans: [], training_week_plans: [],
    rider_training_scores: [], training_day_runs: [], training_rider_ticks: [], training_condition_settlements: [], training_race_loads: [],
    training_date_work: [], training_train_now_locks: [], races: [], race_stage_schedule: [], race_stage_profiles: [], race_entries: [],
    race_entry_days: [], race_withdrawals: [], race_entry_clears: [], team_facilities: [], team_staff: [], staff_derived_abilities: [],
    race_results: [], race_simulation_runs: [], app_config: [],
  };
  if (kind === "no_season") for (const s of tables.seasons) s.status = "completed";
  const team = {
    id: TEAM, user_id: USER, name: "Testholdet", league_division_id: kind === "no_division" ? null : DIVISION, division: 3, is_ai: false,
    u23_league_division_id: 23, junior_league_division_id: 33, parked_at: kind === "parked" ? new Date(now.getTime() - 3 * DAY).toISOString() : null,
    created_at: "2026-01-01T00:00:00Z",
  };
  tables.teams.push(team, { ...team, id: OTHER_TEAM, user_id: null, parked_at: null });

  for (const key of ON) if (switches === "on" || (switches === "mixed" && chance(0.6))) tables.app_config.push({ key, value: kind === "beta" && chance(0.4) ? "beta" : "on" });
  for (const [key, value] of Object.entries(extraFlags)) { tables.app_config = tables.app_config.filter((r) => r.key !== key); tables.app_config.push({ key, value }); }

  const count = kind === "empty" ? 0 : riderCount;
  const types = ["climber", "sprinter", "puncheur", "tt", "gc", "rouleur", "cobbles", null];
  const addRider = (n, teamId) => {
    const id = uuid(teamId === TEAM ? 1 : 2, n);
    const youth = n % 7 === 6;
    tables.riders.push({
      id, team_id: teamId, firstname: `F${n}`, lastname: `L${n}`, primary_type: pick(types), secondary_type: pick(types), is_retired: teamId === TEAM && n % 17 === 16,
      pending_team_id: teamId === TEAM && n % 11 === 10 ? OTHER_TEAM : null, birthdate: `${youth ? 2007 : int(1990, 2004)}-0${int(1, 9)}-1${int(0, 9)}`,
      squad: youth ? "u23" : "senior", is_academy: youth, created_at: "2026-01-01T00:00:00Z",
    });
    if (n % 13 !== 12) tables.rider_condition.push({
      rider_id: id, form: int(20, 90), fatigue: chance(0.05) ? null : int(0, 95), injured_until: chance(0.1) ? dateAt(int(-1, 6)) : null,
      injury_cause: chance(0.1) ? "illness" : null, injury_race_days_left: chance(0.1) ? int(1, 9) : null, updated_at: now.toISOString(),
    });
    if (n % 19 !== 18) tables.rider_derived_abilities.push({ rider_id: id, ...Object.fromEntries(ABILITY_KEYS.map((k) => [k, int(20, 85)])), potential_caps: null });
    return id;
  };
  const mine = Array.from({ length: count }, (_, n) => addRider(n + 1, TEAM));
  const others = Array.from({ length: 10 }, (_, n) => addRider(n + 1, OTHER_TEAM));

  // Kalenderen: én division med fem løbsdage pr. dato. Løbene ligger fra for 6 dage siden til om 5 dage.
  let raceNo = 0;
  const addRace = ({ division, squad = "senior", offset, stages, slot, season = SEASON }) => {
    raceNo += 1;
    const id = uuid(3, raceNo);
    let done = 0;
    for (let i = 0; i < stages; i += 1) {
      const d = offset + Math.floor((slot + i * 2) / 5);
      const s = (slot + i * 2) % 5;
      const at = new Date(Date.parse(`${dateAt(d)}T${String(10 + s * 2).padStart(2, "0")}:00:00Z`));
      const gameDay = (dayIndex + d) * 5 + s;
      tables.race_stage_schedule.push({ race_id: id, stage_number: i + 1, scheduled_at: at.toISOString(), game_day: gameDay });
      tables.race_stage_profiles.push({ id: uuid(4, raceNo * 100 + i), race_id: id, stage_number: i + 1, profile_type: pick(["flat", "rolling", "hilly", "mountain", "itt"]), finale_type: null, demand_vector: { climbing: rand(), sprint: rand(), punch: rand(), randomness: 0.1 }, distance_km: int(120, 220), elevation_gain_m: int(200, 4000) });
      if (at < now && !(kind === "awaiting" && d === 0)) done = i + 1;
    }
    const first = tables.race_stage_schedule.find((r) => r.race_id === id);
    tables.races.push({
      id, season_id: season, name: `Løb ${raceNo}`, race_type: stages > 1 ? "stage_race" : "single", race_class: "C1", stages, stages_completed: done,
      status: done >= stages ? "completed" : done ? "active" : "scheduled", scheduled_for: first.scheduled_at, league_division_id: division, squad,
      engine_rules_revision: pick([null, "s5_profiles_v2", "s5_profiles_v3"]), time_limit_fatigue_7715: chance(0.5), cancelled_at: null,
    });
    return id;
  };
  const raceIds = [];
  if (kind !== "no_races") {
    for (let d = -6; d <= 5; d += 1) {
      if (kind === "rest_day" && (d === 0 || d === 1)) continue;
      raceIds.push(addRace({ division: DIVISION, offset: d, stages: d % 3 === 0 ? int(3, 6) : 1, slot: int(0, 4) }));
      if (chance(0.6)) raceIds.push(addRace({ division: DIVISION, offset: d, stages: 1, slot: int(0, 4) }));
    }
    raceIds.push(addRace({ division: 23, squad: "u23", offset: 1, stages: 2, slot: 1 }), addRace({ division: 4, offset: 1, stages: 1, slot: 2 }));
    raceIds.push(addRace({ division: DIVISION, offset: 2, stages: 17, slot: 0 }));
  }
  const oldRace = addRace({ division: DIVISION, offset: 1, stages: 2, slot: 1, season: OLD_SEASON });
  for (const raceId of [...raceIds, oldRace]) {
    const race = tables.races.find((r) => r.id === raceId);
    const roles = ["captain", "sprint_captain", "hunter", "free_role", null, null];
    const entered = chance(0.75) ? mine.filter(() => chance(0.3)).slice(0, 7) : [];
    entered.forEach((rider_id, i) => {
      tables.race_entries.push({ race_id: raceId, rider_id, team_id: TEAM, race_role: roles[i] ?? null, is_auto_filled: chance(0.5) });
      if (race.season_id !== SEASON) return;
      for (const s of tables.race_stage_schedule.filter((r) => r.race_id === raceId)) {
        const key = (r) => r.rider_id === rider_id && r.game_day === s.game_day;
        if (tables.race_entry_days.some(key)) continue;
        tables.race_entry_days.push({ rider_id, race_id: raceId, game_day: s.game_day, season_id: SEASON });
        if (s.stage_number <= race.stages_completed) {
          const tick = copenhagenDateString(new Date(s.scheduled_at));
          tables.training_race_loads.push({ rider_id, race_id: raceId, stage_number: s.stage_number, season_id: SEASON, game_day: s.game_day, tick_date: tick, load: int(5, 30), consumed_at: tick < today ? now.toISOString() : null, duplicate_of_race_id: null, reconciliation_required: false });
        }
      }
    });
    if (chance(0.12)) tables.race_withdrawals.push({ race_id: raceId, team_id: TEAM, withdrawn_reason: chance(0.5) ? "did_not_start" : null });
    if (!entered.length && chance(0.4)) tables.race_entry_clears.push({ race_id: raceId, team_id: TEAM, cleared_at: now.toISOString() });
    for (const rider_id of others.slice(0, 5)) tables.race_entries.push({ race_id: raceId, rider_id, team_id: OTHER_TEAM, race_role: null, is_auto_filled: true });
  }

  // Historik: fem kvitteringer pr. rytter pr. dag, som et rigtigt hold.
  let rowNo = 0;
  const historyDays = kind === "new_team" ? 0 : 31;
  for (let d = -historyDays; d <= 0; d += 1) {
    const date = dateAt(d);
    for (const rider_id of mine) {
      if (d < 0) tables.training_condition_settlements.push({ rider_id, season_id: SEASON, tick_date: date, team_id: TEAM, status: "applied", opening_condition: {}, applied_condition: { fatigue: int(40, 95), form: 50 } });
      for (let s = 0; s < 5; s += 1) {
        if (d === 0 && (s > 2 || kind === "untrained")) continue;
        rowNo += 1;
        tables.rider_training_scores.push({ id: uuid(5, int(1, 9e8) * 100 + (rowNo % 100)), rider_id, team_id: TEAM, season_id: SEASON, tick_date: date, game_day: (dayIndex + d) * 5 + s, score: chance(0.05) ? null : int(1, 99), session: pick(["sprint", "climbing", null]), was_race_day: chance(0.2), contributions: [{ key: "focus", points: int(1, 9), direction: "up" }, { key: "fatigue", points: int(1, 9), direction: "down" }] });
      }
    }
  }
  const runSeason = kind === "cutover" ? OLD_SEASON : SEASON;
  if (!["untrained", "new_team"].includes(kind)) for (let s = 0; s < 3; s += 1) {
    const gameDay = dayIndex * 5 + s;
    tables.training_day_runs.push({ id: uuid(6, s + 1), team_id: TEAM, tick_date: today, season_id: runSeason, squad: "senior", game_day: gameDay, executed_by: "auto", bonus_applied: false, created_at: new Date(now.getTime() - (10 - s) * 60_000).toISOString(), report: { riders: mine.map((rider_id) => ({ rider_id, game_day: gameDay, focus: "sprint" })) } });
    for (const rider_id of mine) tables.training_rider_ticks.push({ rider_id, season_id: runSeason, game_day: gameDay, tick_date: today, team_id: TEAM, settled_at: new Date(now.getTime() - (20 - s) * 60_000).toISOString(), report: { intensity: "normal", recovery_before_date: 50 } });
  }
  const gameDays = [0, 1, 2, 3, 4].map((s) => dayIndex * 5 + s);
  tables.training_date_work.push(
    { team_id: TEAM, season_id: SEASON, tick_date: today, game_days: gameDays, status: "open", expected_rider_ids: mine, quarantined_rider_ids: [], opening_conditions: Object.fromEntries(mine.map((id) => [id, { fatigue: int(10, 80), form: int(30, 80) }])) },
    { team_id: TEAM, season_id: SEASON, tick_date: dateAt(-1), game_days: gameDays.map((g) => g - 5), status: kind === "late_night" ? "open" : "complete", expected_rider_ids: mine, quarantined_rider_ids: [], opening_conditions: {} },
  );
  if (kind === "train_now") for (const rider_id of mine.slice(0, 6)) {
    tables.training_train_now_locks.push({ rider_id, tick_date: today, season_id: SEASON, team_id: TEAM, pressed_at: new Date(now.getTime() - 3_600_000).toISOString(), instant_at: new Date(now.getTime() - 3_600_000).toISOString(),
      instant_entry_snapshot: { slots: tables.race_entry_days.filter((r) => r.rider_id === rider_id && gameDays.includes(r.game_day)).map((r) => ({ gameDay: r.game_day, raceId: r.race_id })) } });
  }

  for (const rider_id of mine) {
    if (chance(0.7)) tables.training_plans.push({ rider_id, team_id: TEAM, season_id: SEASON, focus: pick(["sprint", "climbing", "endurance"]), intensity: pick(["easy", "normal", "hard"]) });
    if (chance(0.3)) tables.training_plans.push({ rider_id, team_id: TEAM, season_id: OLD_SEASON, focus: "sprint", intensity: "normal" });
    if (chance(0.2)) tables.training_week_plans.push({ rider_id, team_id: TEAM, plan_kind: "week", days: { mon: { focus: "sprint", intensity: "hard" }, tue: null } });
  }
  tables.training_week_plans.push({ rider_id: null, team_id: TEAM, plan_kind: "week", days: { mon: { focus: "endurance", intensity: "normal" } } });
  for (const [i, track] of ["training", "medical"].entries()) {
    if (!chance(0.8)) continue;
    tables.team_facilities.push({ team_id: TEAM, track, tier: int(0, 5) });
    const staffId = uuid(7, i + 1);
    tables.team_staff.push({ id: staffId, team_id: TEAM, name: "Kim Prøve", role: track, tier: int(1, 5), status: "active" });
    if (chance(0.7)) tables.staff_derived_abilities.push({ staff_id: staffId, overall: int(20, 90), dimensions: {}, levels: {} });
  }

  const cutover = kind === "cutover"
    ? { supported: true, from_season_id: OLD_SEASON, from_number: 5, to_season_id: SEASON, to_number: 6, opened_at: new Date(now.getTime() - 3_600_000).toISOString(), locked: false }
    : { supported: true };
  const rpcs = {
    training_cutover_state: () => cutover,
    training_history_runs: ({ p_team_id, p_since }) => tables.training_day_runs.filter((r) => r.team_id === p_team_id && r.tick_date >= p_since),
    find_spent_race_days: ({ p_race_id, p_rider_ids }) => {
      const days = new Set(tables.race_stage_schedule.filter((s) => s.race_id === p_race_id).map((s) => s.game_day));
      return tables.training_race_loads.filter((l) => l.race_id !== p_race_id && days.has(l.game_day) && p_rider_ids.includes(l.rider_id)).map(({ rider_id, race_id, game_day }) => ({ rider_id, race_id, game_day }));
    },
  };
  return { tables, rpcs, team, raceIds: [...raceIds, oldRace], riderIds: mine };
}
