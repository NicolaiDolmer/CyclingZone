// #6923 — spillernes roadmap-idéer koert mod den AEGTE migration
// (database/2026-12-03-6923-player-ideas.sql) oven paa roadmap-skemaet.
// Beviser: migrationen er idempotent, RLS er slaaet til paa alle nye tabeller,
// kontakten player_ideas_6923 styrer indsendelse (off afviser, beta kun for
// betagruppen), admin-godkendelse opretter et offentligt kort, offentligt navn
// er et tilvalg, og kontosletning fjerner private idéer og anonymiserer resten.
//
// Harness: samme opsaetning som roadmapPakke8129.integration.test.js. Kun
// skema-migrationerne loades; indholds-migrationerne kraever prod-raekker.

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { createTestDb, readMigration } from "./createTestDb.js";

const MIGRATION = "2026-12-03-6923-player-ideas.sql";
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
];
const NEW_TABLES = ["ideas", "follows", "receipts", "legacy_milestones", "legacy_live_queue"];

const ADMIN = randomUUID();
const BETA = randomUUID();
const PLAIN = randomUUID();
let db;

before(async () => {
  db = await createTestDb({ files: ["schema.sql", "2026-05-16-app-config.sql"] });
  await db.exec(`
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT coalesce(current_setting('test.is_admin', true), '') = 'true' $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.role', true), '') $$;
  `);
  for (const file of SCHEMA_MIGRATIONS) {
    await db.exec(readMigration(file).replace(/INDEX CONCURRENTLY/g, "INDEX"));
  }
  await db.exec(readMigration(MIGRATION));
  const people = [
    [ADMIN, "admin", false, "Admin Manager"],
    [BETA, "manager", true, "Beta Manager"],
    [PLAIN, "manager", false, "Plain Manager"],
  ];
  for (const [id, role, beta, manager] of people) {
    await db.query("INSERT INTO auth.users (id) VALUES ($1)", [id]);
    await db.query(
      "INSERT INTO public.users (id, email, username, role, is_beta_tester) VALUES ($1, $2, $3, $4, $5)",
      [id, `${id}@example.test`, `u${id.slice(0, 6)}`, role, beta],
    );
    await db.query("INSERT INTO public.teams (user_id, name, manager_name, is_ai) VALUES ($1, $2, $3, false)", [id, `Team ${manager}`, manager]);
  }
});

after(async () => {
  if (db) await db.close();
});

async function setFlag(stage) {
  await db.query("UPDATE app_config SET value = to_jsonb($1::text) WHERE key = 'player_ideas_6923'", [stage]);
}

async function as(userId, action, payload = {}) {
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [userId ?? ""]);
  const { rows } = await db.query("SELECT public.player_ideas($1, $2::jsonb) AS r", [action, JSON.stringify(payload)]);
  return rows[0].r;
}

function submission(extra = {}) {
  return { title: "Team kit colours", explanation: "Let me pick my own jersey colours.", category: "club", request_id: randomUUID(), ...extra };
}

test("migrationen seeder kontakten slukket og kan koeres igen uden at roere en aendret kontakt", async () => {
  const { rows } = await db.query("SELECT value #>> '{}' AS v FROM app_config WHERE key = 'player_ideas_6923'");
  assert.equal(rows[0].v, "off");
  await setFlag("beta");
  await db.exec(readMigration(MIGRATION));
  const again = await db.query("SELECT value #>> '{}' AS v FROM app_config WHERE key = 'player_ideas_6923'");
  assert.equal(again.rows[0].v, "beta");
  await setFlag("off");
});

test("RLS er slaaet til paa alle nye tabeller, og klientroller har ingen tabeladgang", async () => {
  const { rows } = await db.query(
    `SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'community_ideas' AND c.relkind = 'r' ORDER BY 1`,
  );
  assert.deepEqual(rows.map((r) => r.relname).sort(), [...NEW_TABLES].sort());
  for (const row of rows) assert.equal(row.relrowsecurity, true, `${row.relname} mangler RLS`);
  for (const role of ["anon", "authenticated"]) {
    const usage = await db.query("SELECT has_schema_privilege($1, 'community_ideas', 'USAGE') AS ok", [role]);
    assert.equal(usage.rows[0].ok, false, `${role} maa ikke bruge skemaet`);
  }
});

test("slukket kontakt afviser indsendelse, ogsaa for betagruppen", async () => {
  await setFlag("off");
  const gate = await as(BETA, "gate");
  assert.equal(gate.eligible, false);
  await assert.rejects(as(BETA, "submit", submission()), /Beta manager required/);
});

test("beta: kun betagruppen og admin kan indsende; samme forespoergsel to gange giver én idé", async () => {
  await setFlag("beta");
  await assert.rejects(as(PLAIN, "submit", submission()), /Beta manager required/);
  const body = submission();
  assert.deepEqual(await as(BETA, "submit", body), { ok: true });
  assert.deepEqual(await as(BETA, "submit", body), { ok: true });
  const mine = await as(BETA, "mine");
  assert.equal(mine.length, 1);
  assert.equal(mine[0].status, "received");
  assert.equal(mine[0].author, undefined, "forfatter-id forlader aldrig serveren");
  await assert.rejects(as(PLAIN, "review"), /Admin required/);
});

test("admin-godkendelse opretter et offentligt kort; navnet vises kun ved tilvalg", async () => {
  await setFlag("beta");
  await as(BETA, "submit", submission({ title: "Named idea", public_name: true, expected_handle: "Beta Manager" }));
  const review = await as(ADMIN, "review");
  const named = review.find((r) => r.title === "Named idea");
  const anonymous = review.find((r) => r.title === "Team kit colours");
  for (const idea of [named, anonymous]) {
    assert.deepEqual(await as(ADMIN, "moderate", { id: idea.id, version: idea.version, decision: "voting" }), { ok: true });
  }
  const cards = await as(null, "public");
  const byTitle = Object.fromEntries(cards.map((c) => [c.title, c]));
  assert.equal(byTitle["Named idea"].handle, "Beta Manager");
  assert.equal(byTitle["Team kit colours"].handle, null);
  const { rows } = await db.query("SELECT approved, status FROM roadmap_items WHERE id = $1", [byTitle["Named idea"].item_id]);
  assert.deepEqual(rows[0], { approved: true, status: "active" });
  const inbox = await db.query("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1", [BETA]);
  assert.equal(inbox.rows[0].n, 2);
});

test("et offentliggjort kort kan ikke omskrives uden om Community ideas", async () => {
  const cards = await as(null, "public");
  await assert.rejects(
    db.query("UPDATE roadmap_items SET title_en = 'Something else' WHERE id = $1", [cards[0].item_id]),
    /Manage this card through Community ideas/,
  );
});

test("kontosletning fjerner private idéer og anonymiserer offentliggjorte", async () => {
  await setFlag("beta");
  await as(BETA, "submit", submission({ title: "Still private" }));
  await db.query("DELETE FROM public.teams WHERE user_id = $1", [BETA]);
  await db.query("DELETE FROM public.users WHERE id = $1", [BETA]);
  const { rows } = await db.query("SELECT title, author, handle, public_name FROM community_ideas.ideas ORDER BY title");
  assert.equal(rows.some((r) => r.title === "Still private"), false);
  for (const row of rows) {
    assert.equal(row.author, null);
    assert.equal(row.handle, null);
    assert.equal(row.public_name, false);
  }
  const cards = await as(null, "public");
  assert.ok(cards.length >= 2, "offentliggjorte kort bliver staaende");
  for (const card of cards) assert.equal(card.handle, null);
});

test("review-fund 1: en stemmegiver uden public.users-raekke vaelter ikke live-markeringen", async () => {
  await setFlag("beta");
  const orphan = randomUUID();
  await db.query("INSERT INTO auth.users (id) VALUES ($1)", [orphan]);
  await as(ADMIN, "submit", submission({ title: "Orphan voter idea" }));
  let idea = (await as(ADMIN, "review")).find((r) => r.title === "Orphan voter idea");
  await as(ADMIN, "moderate", { id: idea.id, version: idea.version, decision: "voting" });
  idea = (await as(ADMIN, "review")).find((r) => r.id === idea.id);
  await db.query("INSERT INTO roadmap_votes (item_id, user_id, idea_score, importance_score) VALUES ($1, $2, 5, 5)", [idea.item_id, orphan]);
  await as(ADMIN, "moderate", { id: idea.id, version: idea.version, decision: "planned", issue: 6923, date: "2026-12-20" });
  idea = (await as(ADMIN, "review")).find((r) => r.id === idea.id);
  assert.deepEqual(await as(ADMIN, "moderate", { id: idea.id, version: idea.version, decision: "live", player_live: true }), { ok: true });
  const orphanInbox = await db.query("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1", [orphan]);
  assert.equal(orphanInbox.rows[0].n, 0);
});

test("review-fund 5: hoejst fem idéer venter paa gennemgang pr. forfatter", async () => {
  await setFlag("beta");
  const author = randomUUID();
  await db.query("INSERT INTO auth.users (id) VALUES ($1)", [author]);
  await db.query("INSERT INTO public.users (id, email, username, role, is_beta_tester) VALUES ($1, $2, 'capper', 'manager', true)", [author, `${author}@example.test`]);
  await db.query("INSERT INTO public.teams (user_id, name, manager_name, is_ai) VALUES ($1, 'Cap Team', 'Cap Manager', false)", [author]);
  for (let i = 0; i < 5; i++) await as(author, "submit", submission({ title: `Cap idea ${i}` }));
  await assert.rejects(as(author, "submit", submission({ title: "Cap idea 6" })), /Too many ideas waiting for review/);
});

test("Codex P2: forfatter-laasen staar foran loftet, og to indsendelser med forskellige request_id ved loftet giver hoejst fem ventende", async () => {
  await setFlag("beta");
  const author = randomUUID();
  await db.query("INSERT INTO auth.users (id) VALUES ($1)", [author]);
  await db.query("INSERT INTO public.users (id, email, username, role, is_beta_tester) VALUES ($1, $2, 'racer', 'manager', true)", [author, `${author}@example.test`]);
  await db.query("INSERT INTO public.teams (user_id, name, manager_name, is_ai) VALUES ($1, 'Race Team', 'Race Manager', false)", [author]);
  for (let i = 0; i < 4; i++) await as(author, "submit", submission({ title: `Race idea ${i}` }));
  // To kald med hver sin request_id, mens forfatteren har 4 ventende. PGlite koerer dem efter hinanden,
  // saa dette viser kun loftets resultat; kapløbet daekkes af tjekket af laasens placering nedenfor.
  const results = await Promise.allSettled([
    as(author, "submit", submission({ title: "Race idea A" })),
    as(author, "submit", submission({ title: "Race idea B" })),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(String(results.find((r) => r.status === "rejected")?.reason), /Too many ideas waiting for review/);
  const pending = await db.query(
    "SELECT count(*)::int AS n FROM community_ideas.ideas WHERE author = $1 AND status IN ('received','needs_author_approval')", [author]);
  assert.equal(pending.rows[0].n, 5);
  // PGlite har kun én forbindelse og kan ikke vise et ægte kapløb. Derfor tjekkes ogsaa, at
  // funktionen tager forfatter-laasen FØR optaellingen, saa to forbindelser i Postgres serialiseres.
  const { rows } = await db.query("SELECT pg_get_functiondef('public.player_ideas(text,jsonb)'::regprocedure) AS d");
  const body = rows[0].d;
  const lockAt = body.indexOf("'player_idea_author:'");
  const countAt = body.indexOf("Too many ideas waiting for review");
  assert.ok(lockAt > 0 && lockAt < countAt, "forfatter-laasen skal tages foer loftet tjekkes");
});

test("ejer-rettelse: admin kan arkivere et offentligt spillerkort, og kortet kan derefter haandteres som ethvert andet", async () => {
  await setFlag("beta");
  await as(ADMIN, "submit", submission({ title: "Archive me" }));
  let idea = (await as(ADMIN, "review")).find((r) => r.title === "Archive me");
  await as(ADMIN, "moderate", { id: idea.id, version: idea.version, decision: "voting" });
  idea = (await as(ADMIN, "review")).find((r) => r.id === idea.id);
  await assert.rejects(as(ADMIN, "moderate", { id: idea.id, version: idea.version, decision: "archive" }), /Private reason required/);
  await assert.rejects(as(PLAIN, "moderate", { id: idea.id, version: idea.version, decision: "archive", reason: "x" }), /Admin required/);
  assert.deepEqual(await as(ADMIN, "moderate", { id: idea.id, version: idea.version, decision: "archive", reason: "Covered by another plan" }), { ok: true });
  const card = await db.query("SELECT status FROM roadmap_items WHERE id = $1", [idea.item_id]);
  assert.equal(card.rows[0].status, "archived");
  const publicCards = await as(null, "public");
  assert.equal(publicCards.some((c) => c.item_id === idea.item_id), false);
  const after = (await as(ADMIN, "review")).find((r) => r.id === idea.id);
  assert.equal(after.status, "archived");
  assert.equal(after.reason, "Covered by another plan");
  await db.query("UPDATE roadmap_items SET title_en = 'Freed card' WHERE id = $1", [idea.item_id]);
  const inbox = await db.query("SELECT metadata->>'titleCode' AS code FROM notifications WHERE user_id = $1 AND related_id = $2 ORDER BY created_at", [ADMIN, idea.item_id]);
  assert.deepEqual(inbox.rows.map((r) => r.code), ["notif.communityIdea.votingTitle", "notif.communityIdea.archivedTitle"]);
});

test("public roadmap reads and legacy Growth RPCs retain their roles during the backend rollout", async () => {
  const cases = [
    ["public.player_ideas_public()", true],
    ["public.roadmap_vote_counts()", true],
    ["public.player_ideas_legacy_review()", false],
    ["public.player_ideas_legacy_live(uuid,boolean)", false],
  ];
  for (const [signature, anon] of cases) {
    const { rows } = await db.query(
      "SELECT has_function_privilege('anon', $1::text, 'EXECUTE') AS anon, " +
      "has_function_privilege('authenticated', $1::text, 'EXECUTE') AS authenticated",
      [signature],
    );
    assert.deepEqual(rows[0], { anon, authenticated: true }, signature);
  }
});
