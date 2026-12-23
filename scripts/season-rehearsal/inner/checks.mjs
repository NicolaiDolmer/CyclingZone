// Runs the control queries on a finished cutover, and the resets' own formulas against the
// state before it. --planted=yes also breaks things on purpose in a transaction that is rolled
// back, to prove that the controls would have seen it.
// --auctions=yes: auctions run across the cutover (G12), so an open auction is not a breach by itself.
import { argument, openDatabase, openGame, result, run, S6, S7 } from './lib.mjs';
import { CONTROLS, PLANTS } from './controls.mjs';

const same = (a, b) => String(a instanceof Date ? a.toISOString().slice(0, 10) : a ?? '') === String(b instanceof Date ? b.toISOString().slice(0, 10) : b ?? '');

/** G10: form, fatigue and injuries must be the game's own rule used exactly once on the state before. */
async function resets(db, supabase) {
  const { evaluateFlagStage, readFlagStageStrict } = await import('/app/backend/lib/featureStage.js');
  const { SEASON_FATIGUE_RESET_FLAG_KEY, seasonResetFatigue } = await import('/app/backend/lib/seasonFatigueReset.js');
  const { readSeasonFormResetConfig, seasonResetForm } = await import('/app/backend/lib/seasonFormReset.js');
  const { readSeasonInjuryResetConfig, seasonResetInjury } = await import('/app/backend/lib/seasonInjuryReset.js');
  const fatigueOn = evaluateFlagStage(await readFlagStageStrict(supabase, SEASON_FATIGUE_RESET_FLAG_KEY));
  const form = await readSeasonFormResetConfig(supabase, { strict: true });
  const injury = await readSeasonInjuryResetConfig(supabase, { strict: true });
  // Dates as text, exactly as the game reads them through the API.
  const fields = (alias) => `${alias}.form, ${alias}.fatigue, ${alias}.injured_until::text, ${alias}.injury_cause, ${alias}.injury_end_game_day, ${alias}.injury_season_id, ${alias}.injury_race_days_left`;
  // Computer teams have one more reset of their own (#8614), so their riders are not in the comparison.
  const from = `FROM rehearsal.rider_condition_before b JOIN rider_condition c USING (rider_id) WHERE NOT EXISTS (SELECT 1 FROM teams t WHERE t.is_ai AND t.id IN
    ((SELECT r.team_id FROM riders r WHERE r.id = b.rider_id), (SELECT o.team_id FROM rehearsal.riders_before o WHERE o.id = b.rider_id))) ORDER BY 1`;
  const [before, after] = [await db.query(`SELECT b.rider_id, ${fields('b')} ${from}`), await db.query(`SELECT c.rider_id, ${fields('c')} ${from}`)];
  const wrong = { fatigue: 0, form: 0, injury: 0 };
  before.forEach((was, index) => {
    const now = after[index];
    if (now.fatigue !== (fatigueOn ? seasonResetFatigue({ fatigue: was.fatigue }) : was.fatigue)) wrong.fatigue += 1;
    if (now.form !== (form.mode === 'off' ? was.form : seasonResetForm({ ...form, form: was.form, riderId: was.rider_id, season: 7 }))) wrong.form += 1;
    const change = injury.mode === 'off' ? null : seasonResetInjury({ ...injury, condition: was, seasonStartDate: '2026-12-27', today: '2026-12-26' });
    const wanted = { ...was, ...change };
    if (['injured_until', 'injury_cause', 'injury_end_game_day', 'injury_season_id', 'injury_race_days_left'].some((key) => !same(now[key], wanted[key]))) wrong.injury += 1;
  });
  result('K02', before.length ? wrong.fatigue : 1);
  result('K03', before.length ? wrong.form : 1);
  result('K04', before.length ? wrong.injury : 1);
}

// A contract may have run out only for a rider who is on auction, and nobody on auction may have retired.
const WITH_AUCTIONS = {
  D01: `${CONTROLS.D01} AND NOT EXISTS (SELECT 1 FROM auctions a WHERE a.rider_id = r.id AND a.status IN ('active', 'extended'))`,
  F01: `SELECT count(*) FROM auctions a JOIN riders r ON r.id = a.rider_id WHERE a.status IN ('active', 'extended') AND r.is_retired`,
};

await run(async () => {
  const [db, supabase] = [await openDatabase(), await openGame()];
  const broken = [];
  const controls = argument('auctions') === 'yes' ? { ...CONTROLS, ...WITH_AUCTIONS } : CONTROLS;
  for (const [check, sql] of Object.entries(controls)) {
    try { result(check, await db.count(sql)); } catch (error) { console.error(check, error); broken.push(check); }
  }
  result('X01', broken.length); // a control that cannot run is not a green control
  await resets(db, supabase);

  if (argument('planted') === 'yes') {
    let missed = 0;
    for (const [check, plant] of Object.entries(PLANTS)) {
      const before = await db.count(CONTROLS[check]);
      await db.query('BEGIN');
      try {
        await db.query('SET LOCAL session_replication_role = replica');
        await db.query(plant);
        if (await db.count(CONTROLS[check]) <= before) { console.error('missed', check); missed += 1; }
      } finally { await db.query('ROLLBACK'); }
    }
    result('R05', missed);
  }

  // Training that was open when the season ended may still be, until the night's run. Otherwise none.
  const apart = await db.has('public.training_cutover_state');
  if (!apart) result('K12', await db.count(`SELECT count(*) FROM training_date_work WHERE season_id = '${S6}' AND status <> 'complete'`));
  result('K13', await db.count(`SELECT count(*) FROM training_date_work WHERE season_id = '${S7}'`));
});
