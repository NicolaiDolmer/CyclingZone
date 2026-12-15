import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const pgliteUrl = process.env.CZ_PGLITE17
  ? pathToFileURL(process.env.CZ_PGLITE17).href
  : new URL("../../backend/node_modules/@electric-sql/pglite/dist/index.js", import.meta.url).href;
const { PGlite } = await import(pgliteUrl);
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const PLAYER_IDEAS = read("../../database/2026-12-03-6923-player-ideas.sql");
const PROD_TRIGGERS = read("./prod-roadmap-triggers.sql");
// Styret ur (AGENTS 16): migrationens eneste tidskilder, roadmap_contrib.clock() og today(), faar en
// testkrop. Hvert clock()-kald gaar praecis et sekund frem fra et fast tidspunkt; today() er en fast dato,
// som kun testen flytter. Migrationens logik laeser aldrig vaeguret (shim-standarder og #9051's
// egne tidsstempler goer, men ingen assertion afhaenger af dem).
const withTestClock = (sql) => {
  const swaps = [
    ["$$ SELECT clock_timestamp() $$", "$$ UPDATE test_clock.now SET t = t + interval '1 second' RETURNING t $$"],
    ["$$ SELECT current_date $$", "$$ SELECT d FROM test_clock.now $$"],
  ];
  for (const [from, to] of swaps) {
    assert.equal(sql.split(from).length, 2, `migrationen skal have netop eet ${from}`);
    sql = sql.replace(from, () => to);
  }
  assert.doesNotMatch(sql, /clock_timestamp|current_date|now\(\)/, "migrationen maa kun faa tid via clock()/today()");
  return sql;
};
const MIGRATION = withTestClock(read("../../database/2026-12-04-9108-roadmap-contribution-log.sql"));
const CONTRACT = MIGRATION + read("../../database/proposals/roadmap-leaderboard/readers.sql");

// Syntetiske managere. Kun disse kunstige navne findes i testen.
const U = Object.fromEntries(["admin", "ana", "bo", "cy", "di", "eve", "fi", "gus", "hal"].map((k, i) =>
  [k, `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`]));
const NAME = { admin: "Owner", ana: "Ana Arrow", bo: "Bo Breakaway", cy: "Cy Climber", di: "Di Domestique",
  eve: "Eve Echelon", fi: "Fi Flahute", gus: "Gus Gruppetto", hal: "Hal Hilltop" };

// Minimal Supabase-skal: kun de kolonner #9051 og ranglisten bruger (navne fra database/schema-snapshot.json).
const SHIM = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true),'')::uuid $$;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;
CREATE TABLE public.users(id uuid PRIMARY KEY REFERENCES auth.users, role text NOT NULL DEFAULT 'manager', is_beta_tester boolean DEFAULT false);
CREATE TABLE public.teams(id serial PRIMARY KEY, user_id uuid REFERENCES public.users ON DELETE CASCADE, manager_name text,
  is_ai boolean NOT NULL DEFAULT false, is_bank boolean DEFAULT false, retired_at timestamptz);
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT FROM public.users WHERE id=auth.uid() AND role='admin') $$;
CREATE TABLE public.app_config(key text PRIMARY KEY, value jsonb, description text, updated_at timestamptz DEFAULT now(), updated_by uuid);
CREATE TABLE public.seasons(id serial PRIMARY KEY, number integer NOT NULL, status text NOT NULL, start_date date, end_date date);
CREATE TABLE public.roadmap_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), engine text, sort_order int DEFAULT 0,
  title_en text, title_da text, approved boolean NOT NULL DEFAULT false, status text NOT NULL DEFAULT 'active',
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), shipped_at timestamptz, horizon text DEFAULT 'unscheduled',
  issue_ref integer, flag_key text, beta_since timestamptz, beta_soon boolean, live_soon boolean, category text, delivery_notified_at timestamptz,
  publish_on_beta boolean NOT NULL DEFAULT false);
CREATE TABLE public.roadmap_votes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), item_id uuid NOT NULL REFERENCES public.roadmap_items ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users ON DELETE CASCADE, idea_score smallint CHECK (idea_score BETWEEN 1 AND 6),
  importance_score smallint CHECK (importance_score BETWEEN 1 AND 6), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
  UNIQUE(user_id,item_id));
CREATE TABLE public.notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, type text, title text, message text,
  is_read boolean DEFAULT false, related_id uuid, created_at timestamptz DEFAULT now(), metadata jsonb);
CREATE TABLE public.roadmap_delivery_receipts(item_id uuid NOT NULL REFERENCES public.roadmap_items ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users ON DELETE CASCADE, sent_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(item_id,user_id));
`;

async function setup() {
  const db = new PGlite();
  const version = (await db.query("SHOW server_version_num")).rows[0].server_version_num;
  // Prod er PG17; koer med CZ_PGLITE17 for det autoritative bevis. Backendens PGlite (PG18) accepteres som roeg-test.
  assert.ok(Math.floor(Number(version) / 10000) >= 17, `PostgreSQL 17+ kraeves, fik ${version}`);
  await db.exec(SHIM);
  await db.exec(`CREATE SCHEMA test_clock;
    CREATE TABLE test_clock.now(t timestamptz NOT NULL, d date NOT NULL);
    INSERT INTO test_clock.now VALUES ('2026-11-15 12:00:00+00', '2026-11-15');`);
  await db.exec(PROD_TRIGGERS); // prods egne roadmap-triggere (flagsynk, publish_on_beta, planvagt)
  for (const [k, id] of Object.entries(U)) {
    await db.query("INSERT INTO auth.users VALUES ($1)", [id]);
    await db.query("INSERT INTO public.users(id,role) VALUES ($1,$2)", [id, k === "admin" ? "admin" : "manager"]);
    await db.query("INSERT INTO public.teams(user_id,manager_name) VALUES ($1,$2)", [id, NAME[k]]);
  }
  await db.exec(`INSERT INTO public.seasons(number,status,start_date) VALUES (6,'completed','2026-09-01'),(7,'active','2026-11-01');`);
  return db;
}

const as = async (db, who, fn) => {
  await db.query("SELECT set_config('test.uid',$1,false)", [who ? U[who] : ""]);
  if (who) await db.exec("SET ROLE authenticated"); else await db.exec("SET ROLE anon");
  try { return await fn(); } finally { await db.exec("RESET ROLE"); }
};
const rpc = (db, who, action, payload = {}) =>
  as(db, who, async () => (await db.query("SELECT public.player_ideas($1,$2::jsonb) AS r", [action, JSON.stringify(payload)])).rows[0].r);
const tallies = (db, who, period) =>
  as(db, who, async () => (await db.query("SELECT * FROM public.roadmap_contributions($1)", [period])).rows);
const mine = (db, who, period) =>
  as(db, who, async () => (await db.query("SELECT * FROM public.roadmap_my_contributions($1)", [period])).rows[0]);
// Stemmer skrives som owner (RLS-politikkerne for roadmap_votes er ikke en del af denne kontrakt); triggeren er det, der testes.
const vote = (db, who, item, idea, importance) => db.query(
  `INSERT INTO public.roadmap_votes(item_id,user_id,idea_score,importance_score,updated_at) VALUES ($1,$2,$3,$4,'1999-01-01')
   ON CONFLICT (user_id,item_id) DO UPDATE SET idea_score=EXCLUDED.idea_score, importance_score=EXCLUDED.importance_score, updated_at='1999-01-01'`,
  [item, U[who], idea, importance]);
const byName = (rows) => Object.fromEntries(rows.map(r => [r.handle, [r.rated, r.shipped, r.strong, r.authored]]));
const nextSeason = (db, n) => db.exec(`UPDATE test_clock.now SET d = d + 14, t = t + interval '14 days';
  UPDATE public.seasons SET status='completed' WHERE status='active';
  INSERT INTO public.seasons(number,status,start_date) SELECT ${n},'active',d FROM test_clock.now;`);

async function submitAndOpen(db, who, title, publicName = false) {
  const request_id = crypto.randomUUID();
  await rpc(db, who, "submit", { request_id, title, explanation: `${title}, explained.`, category: "tactics", public_name: publicName,
    ...(publicName ? { expected_handle: NAME[who] } : {}) });
  const [idea] = await rpc(db, who, "mine", { request_id });
  await rpc(db, "admin", "moderate", { id: idea.id, version: idea.version, decision: "voting" });
  const [opened] = await rpc(db, who, "mine", { request_id });
  return opened;
}
async function planAndShip(db, who, opened) {
  await rpc(db, "admin", "moderate", { id: opened.id, version: opened.version, decision: "planned", issue: 9108, date: "2026-12-20" });
  const [planned] = (await rpc(db, "admin", "review")).filter(i => i.id === opened.id);
  await rpc(db, "admin", "moderate", { id: planned.id, version: planned.version, decision: "live", player_live: true });
}

export { PLAYER_IDEAS, CONTRACT, MIGRATION, U, NAME, setup, as, rpc, tallies, mine, vote, byName, nextSeason, submitAndOpen, planAndShip };
