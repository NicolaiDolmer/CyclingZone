// #9136 — roadmappets måneder kørt mod den ÆGTE roadmap-DDL med rækkerne i den tilstand,
// prod havde 17/12. Beviser: månedsformatet godtages af CHECK og planvagt, gamle
// horisonter virker stadig, stemmerne er urørte, og anden kørsel ændrer intet.
// Harness: samme opsætning som playerIdeas6923.integration.test.js.

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { createTestDb, readMigration } from "./createTestDb.js";

const MIGRATION = "2026-12-17-9136-roadmap-months.sql";
const SCHEMA_MIGRATIONS = [
  "2026-05-26-backend-message-codes.sql",
  "2026-06-11-roadmap-items-votes.sql",
  "2026-06-13-beta-access.sql",
  "2026-06-20-roadmap-shipped-history.sql",
  "2026-09-04-4753-team-retired-at.sql",
  "2026-09-07-3457-roadmap-anon-read.sql",
  "2026-09-18-5259-beta-access-notification-type.sql",
  "2026-10-05-5387-roadmap-hub.sql",
  "2026-10-06-6221-roadmap-service-rpcs.sql",
  "2026-10-15-6693-roadmap-sync-owner-gate.sql",
  "2026-11-04-7666-roadmap-horizons.sql",
  "2026-11-06-7788-roadmap-dont-know.sql",
  "2026-11-07-7789-roadmap-item-category.sql",
  "2026-11-07-7792-roadmap-delivered-notification-type.sql",
  "2026-11-07-7792-roadmap-delivered-receipts.sql",
  "2026-11-08-7895-roadmap-saesonnumre.sql",
  "2026-11-23-8584-roadmap-model.sql",
  "2026-12-01-8719-roadmap-kategorier.sql",
  "2026-12-03-6923-player-ideas.sql",
];

const SPLIT = "00006149-0000-4000-8000-000000000016";
const DELIVERED = "00009136-0000-4000-8000-000000000001";
// [issue, id, status, horisont før, horisont efter]
const ROWS = [
  [8531, "c0237e8d-9efe-4d8a-9738-0b46fa6243c9", "planned", "2026-W50", "2026-12"],
  [8931, "b2161f31-1acc-4b99-8816-9435194f3b76", "in_progress", "2026-W50", "2026-12"],
  [6350, "185d0434-cb03-448b-b43f-6a64fca3e838", "in_progress", "this_week", "2026-12"],
  [8045, "5cd73cc7-0ec5-466d-8e45-200331487027", "in_progress", "unscheduled", "2026-12"],
  [7884, "f0427fcb-97ec-49f9-b8bd-7f13d29aa956", "in_progress", "unscheduled", "2026-12"],
  [6912, "925aa478-2038-4ef8-8063-e03024501911", "in_progress", "unscheduled", "2026-12"],
  [8419, "a84c7b6b-25b7-4905-a598-6ffc601f1db7", "in_progress", "2026-W50", "2026-12"],
  [8781, "93ee9da6-f31b-49aa-8ca2-7634a150bfb1", "in_progress", "2026-W50", "2026-12"],
  [8939, "d88bc78b-aa11-4d0c-8c20-14dbee1483c0", "planned", "2026-W50", "2026-12"],
  [8084, "41f63d6f-48d8-4162-9b44-f924f09638b0", "planned", "2026-W50", "2026-12"],
  [8449, "f2a8f9e0-a08e-4bce-9c25-5164d74d5b0d", "planned", "2026-W50", "2026-12"],
  [5101, "00006149-0000-4000-8000-000000000010", "planned", "2026-W50", "2027-01"],
  [7988, "94280d92-136e-4e38-af69-fed4ae83efb2", "planned", "2026-W50", "2027-01"],
  [8737, "04462274-c569-409b-90ca-4ae1948b2073", "planned", "2026-W50", "2027-01"],
  [7866, "47ddbb1b-cdb3-4833-b6c9-93ef6ae5e127", "planned", "2026-W50", "2027-01"],
  [6522, "1dd1f0cb-a36d-4a1c-8c44-d9d5a77b56f3", "planned", "2026-W51", "2027-01"],
  [6584, "8db9e66b-4bfa-4a50-9996-82e59629c6b9", "active", "season_6", "2027-01"],
  [6917, SPLIT, "planned", "2026-W50", "2027-01"],
  [8829, "00005387-0000-4000-8000-000000000216", "planned", "q1_2027", "2027-02"],
];
const TO_DECEMBER = [
  [5574, "00006149-0000-4000-8000-000000000011"],
  [7417, "21ebc737-901a-4aa4-afd4-a36cd3de6309"],
  [8024, "745898ee-60fb-43f4-9850-ddcf9d5587b7"],
  [6242, "0e42a15a-2ff5-4ebf-b479-bf9d6350b584"],
  [7331, "6c7d8059-a569-47d5-911e-440ea18151e8"],
];
const LIVE = [
  [7986, "26b68d89-40c5-4dfd-a425-597c63535ceb", "Hoverkortet på andres ryttere viser din spejders bud på potentialet, og hvor mange gange du har spejdet ham."],
  [6992, "2beb03d0-b4e3-481c-9a10-705cf0ebeab7", "Gemte filtre på auktionssiden, ligesom på rytterlisten."],
  [null, "00005387-0000-4000-8000-000000000224", "Akademiet giver flere pladser."],
  [null, "00008719-0000-4000-8000-000000000029", "Junior- og U23-mærke på Mit hold."],
  [null, "00008719-0000-4000-8000-000000000017", "Vælg let træning i stedet for hvile, når en rytter går over din træthedsgrænse."],
];
const BACK_TO_IDEA = "be209aca-1d49-4a42-be8d-92d30d28c48d";
const VOTERS = [randomUUID(), randomUUID()];

let db;

async function insertItem(id, issue, status, horizon, title = `Item ${issue}`) {
  await db.query(
    `INSERT INTO roadmap_items (id, engine, category, sort_order, title_en, title_da, approved, status, horizon, issue_ref)
     VALUES ($1, 'club', 'tech', 230, $2, $2, true, $3, $4, $5)`,
    [id, title, status, horizon, issue],
  );
}

const items = async () => (await db.query("SELECT * FROM roadmap_items ORDER BY id")).rows;
const votes = async () => (await db.query("SELECT * FROM roadmap_votes ORDER BY item_id, user_id")).rows;

before(async () => {
  db = await createTestDb({ files: ["schema.sql", "2026-05-16-app-config.sql"] });
  await db.exec(`
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.role', true), '') $$;
  `);
  for (const file of SCHEMA_MIGRATIONS) {
    await db.exec(readMigration(file).replace(/INDEX CONCURRENTLY/g, "INDEX"));
  }
  await db.exec("DELETE FROM roadmap_votes; DELETE FROM roadmap_items;");
  for (const [i, id] of VOTERS.entries()) {
    await db.query("INSERT INTO auth.users (id) VALUES ($1)", [id]);
    await db.query("INSERT INTO public.users (id, email, username) VALUES ($1, $2, $3)", [id, `v${i}@example.test`, `v${i}`]);
  }
  // this_week er en gammel værdi, som planvagten ikke længere lader nogen indsætte.
  await db.exec("ALTER TABLE roadmap_items DISABLE TRIGGER roadmap_items_check_plan");
  for (const [issue, id, status, horizon] of ROWS) await insertItem(id, issue, status, horizon);
  for (const [issue, id] of TO_DECEMBER) await insertItem(id, issue, "active", "unscheduled");
  for (const [issue, id, title] of LIVE) await insertItem(id, issue, "active", "unscheduled", title);
  await insertItem(BACK_TO_IDEA, 8282, "planned", "2026-W50");
  await db.exec("ALTER TABLE roadmap_items ENABLE TRIGGER roadmap_items_check_plan");
  for (const item of [SPLIT, ROWS[0][1], BACK_TO_IDEA, TO_DECEMBER[0][1], LIVE[0][1]]) {
    for (const user of VOTERS) {
      await db.query("INSERT INTO roadmap_votes (item_id, user_id, importance_score) VALUES ($1, $2, 6)", [item, user]);
    }
  }
});

after(async () => {
  if (db) await db.close();
});

test("før migrationen afvises en måned", async () => {
  await assert.rejects(db.query("UPDATE roadmap_items SET horizon = '2026-12' WHERE id = $1", [SPLIT]), /fixed horizon/);
});

test("punkterne får deres måned, status og stemmer er urørte, og anden kørsel ændrer intet", async () => {
  const votesBefore = await votes();
  await db.exec(readMigration(MIGRATION));
  const first = await items();
  const byId = new Map(first.map((r) => [r.id, r]));
  for (const [issue, id, status, , horizon] of ROWS) {
    assert.deepEqual([byId.get(id).status, byId.get(id).horizon], [status, horizon], `#${issue}`);
    if (id !== SPLIT) assert.equal(byId.get(id).title_en, `Item ${issue}`);
  }
  for (const [issue, id] of TO_DECEMBER) {
    assert.deepEqual([byId.get(id).status, byId.get(id).horizon], ["planned", "2026-12"], `#${issue}`);
  }
  for (const [, id, title] of LIVE) {
    assert.equal(byId.get(id).status, "shipped", title);
    assert.ok(byId.get(id).shipped_at, title);
  }
  assert.deepEqual([byId.get(BACK_TO_IDEA).status, byId.get(BACK_TO_IDEA).horizon], ["active", "unscheduled"]);
  assert.deepEqual(await votes(), votesBefore);

  assert.match(byId.get(SPLIT).title_en, /^I make the slowest pages faster/);
  const delivered = byId.get(DELIVERED);
  assert.deepEqual([delivered.status, delivered.approved, delivered.issue_ref, delivered.category], ["shipped", true, 6917, "tech"]);
  assert.equal(first.length, ROWS.length + TO_DECEMBER.length + LIVE.length + 2);

  await db.exec(readMigration(MIGRATION));
  assert.deepEqual(await items(), first);
  assert.deepEqual(await votes(), votesBefore);
});

test("et punkt, der er leveret inden kørslen, flyttes ikke tilbage", async () => {
  const id = ROWS[0][1];
  await db.query("UPDATE roadmap_items SET status = 'shipped', horizon = '2026-W51' WHERE id = $1", [id]);
  await db.exec(readMigration(MIGRATION));
  const { rows } = await db.query("SELECT status, horizon FROM roadmap_items WHERE id = $1", [id]);
  assert.deepEqual(rows[0], { status: "shipped", horizon: "2026-W51" });
});

test("månedsformatet: kun rigtige måneder, og de gamle faste horisonter virker stadig", async () => {
  const fixed = async (value) => (await db.query("SELECT roadmap_has_fixed_horizon($1) AS ok", [value])).rows[0].ok;
  for (const ok of ["2026-12", "2027-01", "2026-W49", "2026-W53", "2028-02-29", "season_7", "season_7_start", "q1_2027"]) {
    assert.equal(await fixed(ok), true, ok);
  }
  for (const bad of ["2026-00", "2026-13", "2026-1", "1999-12", "2025-W53", "2026-02-29", "unscheduled", "this_week", null]) {
    assert.equal(await fixed(bad), false, String(bad));
  }
  const id = randomUUID();
  await insertItem(id, 9136, "planned", "2027-03");
  await assert.rejects(db.query("UPDATE roadmap_items SET horizon = '2027-13' WHERE id = $1", [id]), /fixed horizon/);
});
