// #8931: omlægningen af ungdomsgrupperne på den ægte databasekæde (PGlite): afbrydelse i hvert
// trin, genoptagelse, tilbagelægning til præcis samme tilstand, og alt det, der skal stoppe den.
import test from "node:test";
import assert from "node:assert/strict";
import { openPglite } from "../lib/__fixtures__/trainingRaceSlot9248Schema.js";
import {
  A, B, NEW, NEW2, NOW, PLAN, RACE, RUN, S6, S7, built, client, enter, junior, layout, migrate, models, riders, seed, team, u23,
} from "../lib/__fixtures__/youthSeasonRun8931World.js";
import { abandonRun, approvalCode, continueRun, groupsWithoutRaces, parseArgs, restoreRun, seatMoves, startRun } from "./applyYouthSeason8931.mjs";

/** Står i stedet for evne- og værdiberegningen: samme skrivning, faste tal. Må gentages. */
const derive = async (supabase, ids) => {
  for (const riderId of ids) {
    const { error } = await supabase.from("riders").update({ base_value: 100, primary_type: "climber", current_production_value: 100 }).eq("id", riderId);
    if (error) throw error;
  }
};

const now = new Date(NOW), clock = () => now;
const start = (supabase, b = built()) => startRun({ supabase, built: b, approve: "abcdefabcdef", now });
const go = (supabase) => continueRun({ supabase, targetSeason: 7, models, derive, clock });

async function world(t) {
  const db = await openPglite(t, { now: NOW });
  await migrate(db);
  await seed(db);
  return db;
}

test("en hel kørsel giver den godkendte plan, og en gentagelse ændrer intet", async (t) => {
  const db = await world(t), before = await layout(db);
  const supabase = client(db);
  await start(supabase);
  assert.deepEqual(await go(supabase), { applied: true, moved: 9, closedGroups: 1, removedEntries: 4 });

  const { rows } = await db.query("SELECT id, junior_league_division_id::int j, u23_league_division_id::int u FROM public.teams ORDER BY id");
  assert.deepEqual(rows.map((r) => [r.j, r.u]), [[A, 104], [null, 105], [A, 104], [null, 105], [null, null], [null, null], [B, null], [B, null]]);
  const after = await layout(db);
  assert.equal(after.entries.length, before.entries.length - 4);
  assert.ok(after.entries.every((e) => before.entries.includes(e)), "de urørte udtagelser, også manuelle og senior, er uændrede");
  assert.deepEqual(await riders(db), [NEW, NEW2].map((id) => (
    { id, team_id: team(8), squad: "junior", is_academy: true, base_value: 100, primary_type: "climber", contract_length: 2, contract_end_season: 8, paid: true })));

  assert.deepEqual(await go(client(db)), { applied: false, already: true });
  assert.deepEqual(await layout(db), after);
});

test("afbrudt ved hver eneste skrivning, før eller efter at den er gemt: genoptaget giver det samme", async (t) => {
  const db = await world(t);
  const clean = client(db);
  await start(clean);
  await go(clean);
  const want = [await layout(db), await riders(db)];
  const steps = clean.stats.writes;
  assert.ok(steps >= 8, `kun ${steps} skrivninger`);
  for (const saved of [false, true]) for (let at = 1; at <= steps; at += 1) {
    await seed(db);
    const broken = client(db, { cut: { at, saved } });
    await assert.rejects((async () => { await start(broken); await go(broken); })(), /afbrudt/, `skrivning ${at}`);
    const again = client(db);
    if (at === 1 && !saved) await start(again); // planen nåede ikke at blive gemt
    await go(again);
    assert.deepEqual([await layout(db), await riders(db)], want, `skrivning ${at}, gemt=${saved}`);
  }
});

test("tilbagelægning giver præcis den gamle tilstand, rører ikke juniorerne og kan følges af en ny kørsel", async (t) => {
  const db = await world(t), before = await layout(db);
  const supabase = client(db);
  await start(supabase);
  await go(supabase);
  // Assistenten udtager i de nye grupper, efter at de er lagt om.
  await enter(db, RACE.a, junior(3, 1), 3, true);
  assert.deepEqual(await restoreRun({ supabase, targetSeason: 7, now }), { restored: true, moved: 9, entries: 4 });
  assert.deepEqual(await layout(db), before);
  assert.deepEqual((await riders(db)).map((r) => r.team_id), [team(8), team(8)]);
  await assert.rejects(restoreRun({ supabase, targetSeason: 7, now }), /ingen kørsel/);
  await start(supabase, built(PLAN, { runId: S6 }));
  assert.equal((await go(supabase)).applied, true);
});

test("det, der skal stoppe kørslen, stopper den uden at flytte et eneste hold", async (t) => {
  const db = await world(t);
  const cases = [
    ["sæsonen er ikke aktiv", `UPDATE public.seasons SET status='upcoming' WHERE id='${S7}'`, /season_not_active/],
    ["sidste sæson har et løb tilbage", `UPDATE public.races SET status='scheduled' WHERE id='${RACE.old}'`, /previous_youth_races_unfinished/],
    ["første ungdomsløb er begyndt", `UPDATE public.races SET stages_completed=1 WHERE id='${RACE.d}'`, /youth_season_started/],
    ["starttiden er passeret", `UPDATE public.race_stage_schedule SET scheduled_at='${NOW}' WHERE race_id='${RACE.d}'`, /youth_season_started/],
    ["en plads er ændret siden planen", `UPDATE public.teams SET junior_league_division_id=NULL WHERE id='${team(2)}'`, /seat_changed/],
    ["et hold uden for planen har fået en plads", `UPDATE public.teams SET u23_league_division_id=105 WHERE id='${team(6)}'`, /groups_differ_from_plan/],
    ["en manager har selv udtaget", `UPDATE public.race_entries SET is_auto_filled=false WHERE rider_id='${junior(2, 1)}'`, /manual_entries/],
    ["et hold kan ikke længere starte", `UPDATE public.riders SET is_retired=true WHERE id='${junior(1, 2)}'`, /team_cannot_start/],
    ["en rytter er kun halvt færdig", `UPDATE public.riders SET contract_end_season=NULL WHERE id='${junior(1, 2)}'`, /team_cannot_start/],
    ["en valgt gruppe har ingen løb", `DELETE FROM public.races WHERE id='${RACE.e}'`, /group_without_races: 1/],
    ["gruppen er lukket af en anden", `UPDATE public.league_divisions SET retired_at='${NOW}' WHERE id=103`, /closed_group_changed/],
  ];
  for (const [name, change, error] of cases) {
    await seed(db);
    const supabase = client(db);
    await start(supabase);
    await db.query("UPDATE public.youth_season_runs SET status='riders'");
    await db.query("INSERT INTO public.riders(id,team_id,squad,firstname,lastname,is_retired,contract_end_season) VALUES ($1,$3,'junior','x','y',false,8),($2,$3,'junior','x','z',false,8)", [NEW, NEW2, team(8)]);
    await db.exec(change);
    const before = await layout(db);
    await assert.rejects(go(supabase), error, name);
    assert.deepEqual(await layout(db), before, name);
  }
});

test("er en plads givet efter omlægningen, stopper tilbagelægningen uden at røre noget", async (t) => {
  const db = await world(t), supabase = client(db);
  await start(supabase);
  await go(supabase);
  // Et hold uden for planens flytninger får en plads ("Deltag").
  await db.query("UPDATE public.teams SET u23_league_division_id=105 WHERE id=$1", [team(6)]);
  const after = await layout(db);
  await assert.rejects(restoreRun({ supabase, targetSeason: 7, now }), /groups_differ_from_plan: 1/);
  assert.deepEqual(await layout(db), after);
});

test("manuelle udtagelser frigives kun med det udtrykkelige valg, og kommer tilbage ved fortrydelse", async (t) => {
  const db = await world(t);
  await db.query("UPDATE public.race_entries SET is_auto_filled=false WHERE rider_id=$1", [junior(2, 1)]);
  const before = await layout(db), supabase = client(db);
  await start(supabase, built({ ...PLAN, releaseManual: true }));
  assert.equal((await go(supabase)).removedEntries, 4);
  await restoreRun({ supabase, targetSeason: 7, now });
  assert.deepEqual(await layout(db), before);
});

test("kan et hold alligevel ikke starte, stopper kørslen før grupperne og kan opgives, også for U23", async (t) => {
  const db = await world(t);
  for (const gone of [junior(1, 1), u23(1, 1)]) {
    await seed(db);
    const before = await layout(db), supabase = client(db);
    await start(supabase);
    await db.query("UPDATE public.riders SET is_retired=true WHERE id=$1", [gone]);
    await assert.rejects(go(supabase), /1 hold i grupperne kan ikke starte/, gone);
    assert.deepEqual(await layout(db), before);
    await abandonRun({ supabase, targetSeason: 7 });
    await start(supabase, built(PLAN, { runId: S6 }));
  }
});

test("får en ny junior en anden værdi end planen, skrives hverken kontrakt eller grupper", async (t) => {
  const db = await world(t), before = await layout(db), supabase = client(db);
  await start(supabase);
  const other = (s, ids) => derive(s, ids).then(() => db.query("UPDATE public.riders SET base_value=101 WHERE id=$1", [NEW]));
  await assert.rejects(continueRun({ supabase, targetSeason: 7, models, derive: other, clock }), /en anden værdi eller type/);
  assert.equal((await riders(db))[0].contract_end_season, null);
  assert.deepEqual(await layout(db), before);
  assert.equal((await go(supabase)).applied, true, "en genoptagelse med den rigtige beregning gør ham færdig");
});

test("en kørsel starter kun med ejerens kode, i den rigtige sæson, uden brud og kun én ad gangen", async (t) => {
  const db = await world(t), supabase = client(db);
  await assert.rejects(startRun({ supabase, built: built(), approve: "000000000000", now }), /Tallene er ændret/);
  await assert.rejects(start(supabase, built(PLAN, { violations: ["23 hold"] })), /bryder ejerens krav/);
  await assert.rejects(start(supabase, built(PLAN, { state: { ...built().state, activeSeason: 6 } })), /ikke aktiv endnu/);
  assert.equal(await start(supabase), RUN);
  await assert.rejects(start(supabase, built(PLAN, { runId: S6 })), /allerede en kørsel/);
});

test("spillere kan hverken læse kørslen eller kalde funktionerne", async (t) => {
  const db = await world(t);
  for (const role of ["anon", "authenticated"]) {
    const { rows } = await db.query(`SELECT has_table_privilege($1,'public.youth_season_runs','SELECT') r,
      has_function_privilege($1,'public.apply_youth_season_groups(uuid,timestamptz)','EXECUTE') a,
      has_function_privilege($1,'public.restore_youth_season_groups(uuid,timestamptz,boolean)','EXECUTE') b,
      has_function_privilege($1,'public.move_youth_seats(uuid,jsonb,boolean)','EXECUTE') c`, [role]);
    assert.deepEqual(rows[0], { r: false, a: false, b: false, c: false }, role);
  }
});

test("argumenter: standard er prøvekørsel, og alt der skriver kræver ejerens ja", () => {
  assert.deepEqual(parseArgs([]), { mode: "dry-run", season: 7, approve: null, releaseManual: false });
  assert.equal(parseArgs(["--apply", "--owner-go", "--approve=0123456789ab"]).mode, "apply");
  for (const mode of ["apply", "resume", "restore", "abandon"]) assert.throws(() => parseArgs([`--${mode}`]), /ejerens ja/);
  assert.throws(() => parseArgs(["--apply", "--owner-go"]), /--approve/);
  assert.throws(() => parseArgs(["--resume", "--restore", "--owner-go"]), /kun én/);
  assert.throws(() => parseArgs(["--aply"]), /Ukendt/);
});

test("koden skifter med hold, grupper, trup og antal ryttere, men ikke med rækkefølge eller rytter-id", () => {
  const code = approvalCode(PLAN), swap = (g) => ({ ...g, teamIds: [...g.teamIds].reverse() });
  assert.equal(approvalCode({ ...PLAN, groups: [...PLAN.groups].reverse().map(swap), moves: [...PLAN.moves].reverse() }), code);
  assert.equal(approvalCode({ ...PLAN, riders: { create: PLAN.riders.create.map((c) => ({ ...c, id: "en-anden" })) } }), code);
  assert.notEqual(approvalCode({ ...PLAN, riders: { create: PLAN.riders.create.slice(1) } }), code);
  assert.notEqual(approvalCode({ ...PLAN, riders: { create: PLAN.riders.create.map((c) => ({ ...c, squad: "u23" })) } }), code);
  assert.notEqual(approvalCode({ ...PLAN, closedPoolIds: [] }), code);
  assert.notEqual(approvalCode({ ...PLAN, releaseManual: true }), code);
});

test("en valgt gruppe uden løb i sæsonen er et stop, også når den anden trup har samme gruppenummer", () => {
  const groups = [{ squad: "junior", poolId: 1 }, { squad: "u23", poolId: 2 }];
  assert.deepEqual(groupsWithoutRaces(groups, [{ squad: "junior", league_division_id: 1 }, { squad: "junior", league_division_id: 2 }]), ["u23: gruppe 2 har ingen løb i sæsonen"]);
  assert.deepEqual(groupsWithoutRaces(groups, [{ squad: "junior", league_division_id: 1 }, { squad: "u23", league_division_id: 2 }]), []);
});

test("seatMoves tager hvert hold med, hvis plads ændrer sig, også uden for de valgte grupper", () => {
  const teams = [{ id: "a", junior_league_division_id: 1 }, { id: "b", junior_league_division_id: 9 }, { id: "c", junior_league_division_id: null }];
  assert.deepEqual(seatMoves(teams, [{ squad: "junior", groups: [{ poolId: 1, teamIds: ["a", "c"] }] }]), [
    { squad: "junior", teamId: "b", from: 9, to: null }, { squad: "junior", teamId: "c", from: null, to: 1 },
  ]);
});
