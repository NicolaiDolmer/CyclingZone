// #9954: the annual meeting through the real season change, on prod's tables. The message links to a page
// that only shows the active season's proposal, so the season must be open when the message is written.
import assert from "node:assert/strict";
import test from "node:test";
import { CHANGE, S6, S7, quietly, world } from "./__fixtures__/seasonCutoverWorld.js";
import { AUTO_ACCEPT_THRESHOLDS, DAY_MS } from "./boardNegotiationThresholds.js";

const { advanceSeasonCutover } = await import("./seasonTransition.js");
const { processMandateAutoAcceptCron } = await import("./boardMandateAutoAccept.js");
const OPENED = "notif.boardMandateOpened.title";

test("#9954: the meeting opens once, after the season is open, also when the change is cut off and resumed", async (t) => {
  const w = await world(t);
  const { supabase, db, insert } = w;
  await insert("app_config", { key: "board_mandate_model_enabled", value: "on" });
  const teamId = await w.team("Meeting");
  for (let i = 0; i < 8; i++) await w.rider({ team_id: teamId });
  await insert("board_relations", { team_id: teamId, confidence: 60 });
  // The three stamps are newer than the generated types the schema is built from.
  await db.exec(`ALTER TABLE board_mandates ADD COLUMN IF NOT EXISTS opened_notified_at timestamptz,
      ADD COLUMN IF NOT EXISTS t3_notified_at timestamptz, ADD COLUMN IF NOT EXISTS t1_notified_at timestamptz;
    CREATE TABLE seen(title_code text, season_status text);
    CREATE FUNCTION note_message() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      INSERT INTO seen SELECT NEW.metadata->>'titleCode', status FROM seasons WHERE id = '${S7}'; RETURN NEW; END $$;
    CREATE TRIGGER note_message AFTER INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION note_message();`);
  const messages = async () => (await db.query("SELECT season_status FROM seen WHERE title_code=$1", [OPENED])).rows;
  const mandate = async () => (await db.query("SELECT status, proposed_at, auto_accept_deadline, opened_notified_at FROM board_mandates WHERE season_id=$1 AND team_id=$2", [S7, teamId])).rows[0];

  let clock = Date.parse(CHANGE);
  const advance = (client) => quietly(() => advanceSeasonCutover({ supabase: client, fromSeasonId: S6, now: new Date(CHANGE), clock: () => new Date(clock += 1000) }));
  const cutOffAt = (phase) => Object.assign(Object.create(supabase), {
    from: (...args) => supabase.from(...args),
    rpc: async (name, args) => {
      if (name === "record_season_cutover_progress" && args.p_phase === phase) throw new Error(`cut off at ${phase}`);
      return supabase.rpc(name, args);
    },
  });

  // Cut off just before the season opens: the proposal is written, but nobody is told and nothing is signed.
  await assert.rejects(advance(cutOffAt("season_start")), /cut off/);
  assert.equal((await mandate()).status, "proposed");
  assert.equal((await mandate()).proposed_at, null);
  await quietly(() => processMandateAutoAcceptCron({ supabase, notifyUser: async () => assert.fail("too early"), now: new Date("2100-02-01T12:00:00Z") }));
  assert.equal((await mandate()).status, "proposed");
  assert.deepEqual(await messages(), []);

  // Cut off again after the meeting opened, and resumed.
  await assert.rejects(advance(cutOffAt("finalization")), /cut off/);
  const opened = await mandate();
  assert.ok(opened.proposed_at && opened.opened_notified_at);
  // The start and the deadline follow the change's own clock, not the machine's.
  const start = new Date(opened.proposed_at).getTime();
  assert.ok(start > Date.parse(CHANGE) && start <= clock, `opened at ${new Date(start).toISOString()}`);
  assert.equal(new Date(opened.auto_accept_deadline).getTime() - start, AUTO_ACCEPT_THRESHOLDS.AUTO_ACCEPT * DAY_MS);
  assert.deepEqual(await messages(), [{ season_status: "active" }]);
  const finished = async () => (await db.query("SELECT finalization_completed_at AS at FROM season_cutover_readiness WHERE to_season_id=$1", [S7])).rows[0].at;
  assert.equal(await finished(), null);
  await advance(supabase);
  assert.ok(await finished(), "the resumed change ran its last part again");
  await advance(supabase);
  assert.deepEqual(await messages(), [{ season_status: "active" }]);
  assert.deepEqual(await mandate(), opened);
});
