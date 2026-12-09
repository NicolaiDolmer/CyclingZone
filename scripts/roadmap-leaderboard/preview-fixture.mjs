// Synthetic browser dataset derived from the same SQL contract as the PG integration tests.
import assert from "node:assert/strict";
import {
  CONTRACT, PLAYER_IDEAS, U, nextSeason, planAndShip, setup, submitAndOpen, tallies, vote,
} from "./contribution-log.fixture.mjs";

const example = "Preview Cirrus";
const longName = "PreviewNorthwindOverTheMountainsThroughTheValleyAndBeyond";
const totals = ({ rated, shipped, strong, authored }) => [rated, shipped, strong, authored];

export async function makePreview() {
  const db = await setup();
  try {
    assert.equal(Math.floor(Number((await db.query("SHOW server_version_num")).rows[0].server_version_num) / 10000), 17);
    const teamIds = new Map();
    for (const [manager, name] of Object.entries({
      ana: longName, bo: "Preview Boreal", cy: example, di: "Preview Delta",
      eve: "Preview Juniper", fi: "Preview Fen", gus: "Preview Gale", hal: "Preview Hill",
    })) {
      // These handles are unique by construction in the synthetic directory.
      assert.ok(!teamIds.has(name));
      const { rows: [team] } = await db.query(
        "UPDATE public.teams SET manager_name=$1 WHERE user_id=$2 RETURNING id", [name, U[manager]]
      );
      teamIds.set(name, team.id);
    }
    await db.exec(PLAYER_IDEAS);
    await db.exec(`UPDATE public.app_config SET value='"on"' WHERE key='player_ideas_6923';`);
    const old = await submitAndOpen(db, "gus", "Earlier idea");
    await vote(db, "ana", old.item_id, 4, 3);
    await db.exec(CONTRACT);

    const warm = await submitAndOpen(db, "bo", "First fixture idea");
    for (const [who, score] of [["ana", 6], ["di", 4], ["fi", 6], ["gus", 2], ["hal", 5]]) {
      await vote(db, who, warm.item_id, score, 3);
    }
    await planAndShip(db, "bo", warm);
    await nextSeason(db, 8);

    const rated = await submitAndOpen(db, "hal", "A rating without a release");
    for (const who of ["ana", "bo", "cy", "di", "fi", "gus", "hal"]) {
      await vote(db, who, rated.item_id, 3, 3);
    }
    for (const title of ["Extra fixture ideas", "Another fixture rating"]) {
      const idea = await submitAndOpen(db, "gus", title);
      await vote(db, "ana", idea.item_id, 4, 3);
    }
    const before = (await tallies(db, "eve", "season")).find((row) => row.handle === example);
    const delivered = await submitAndOpen(db, "ana", "A delivered idea");
    for (const [who, score] of [["cy", 6], ["di", 4], ["fi", 5]]) {
      await vote(db, who, delivered.item_id, score, 3);
    }
    await planAndShip(db, "ana", delivered);
    const anonymous = await submitAndOpen(db, "cy", "An anonymously submitted idea");
    for (const [who, score] of [["ana", 5], ["bo", 4], ["di", 6], ["hal", 2]]) {
      await vote(db, who, anonymous.item_id, score, 3);
    }
    await planAndShip(db, "cy", anonymous);
    await vote(db, "cy", delivered.item_id, 2, 3);

    const season = await tallies(db, "eve", "season");
    const all = await tallies(db, "eve", "all");
    const after = season.find((row) => row.handle === example);
    assert.deepEqual(totals(before), [1, 0, 0, 0]);
    assert.deepEqual(totals(after), [2, 1, 1, 1]);
    const withProfiles = (rows) => rows.map((row) => {
      const teamId = teamIds.get(row.handle);
      assert.ok(teamId, "A synthetic aggregate must have a matching profile");
      return { ...row, teamId };
    });
    return { season: withProfiles(season), all: withProfiles(all), before, after };
  } finally {
    await db.close();
  }
}
