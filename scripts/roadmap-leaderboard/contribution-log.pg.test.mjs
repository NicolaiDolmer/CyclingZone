// #9108 · Ranglisten paa den faktiske #9051-kontrakt i et isoleret PostgreSQL 17 (PGlite, i processen,
// intet netvaerk, ingen produktionsdata). Koer:
//   CZ_PGLITE17=<sti til @electric-sql/pglite@0.3 dist/index.js> node --test scripts/roadmap-leaderboard/contribution-log.pg.test.mjs
// Uden CZ_PGLITE17 bruges backendens PGlite; testen afviser alt andet end PG17.
import test from "node:test";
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

test("rangliste paa #9051-kontrakten: fire taellere, saesoner, historik og live-graenser", async (t) => {
  const db = await setup();
  t.after(() => db.close());

  // Foer udrulning: legacy-kort og stemmer uden log. Klientens updated_at er bevidst fjollet.
  const [{ id: L1 }] = (await db.query(`INSERT INTO public.roadmap_items(title_en,title_da,approved,status,category)
    VALUES ('Legacy one','Legacy et',true,'active','races') RETURNING id`)).rows;
  const [{ id: L2 }] = (await db.query(`INSERT INTO public.roadmap_items(title_en,title_da,approved,status,category,flag_key)
    VALUES ('Legacy two','Legacy to',true,'active','market','feat_l2') RETURNING id`)).rows;
  await db.exec(`INSERT INTO public.app_config(key,value) VALUES ('feat_l2','"off"');`);
  // Allerede hos spillerne foer loggen (L0), og leveret engang men siden arkiveret (L3).
  const [{ id: L0 }] = (await db.query(`INSERT INTO public.roadmap_items(title_en,title_da,approved,status,category,shipped_at)
    VALUES ('Legacy zero','Legacy nul',true,'shipped','races','2026-10-01') RETURNING id`)).rows;
  const [{ id: L3 }] = (await db.query(`INSERT INTO public.roadmap_items(title_en,title_da,approved,status,category,shipped_at)
    VALUES ('Legacy three','Legacy tre',true,'archived','races','2026-09-15') RETURNING id`)).rows;
  await db.exec(PLAYER_IDEAS);
  await vote(db, "fi", L1, 6, 6);      // historisk 6: findes, men tidspunkt og stoette kan ikke bevises
  await vote(db, "bo", L1, null, null); // Ved ikke
  await vote(db, "cy", L1, null, 6);    // kun vigtighed
  await vote(db, "di", L0, 6, 6);      // historisk bedoemmelse af et kort, der allerede er leveret
  await vote(db, "hal", L3, 5, 5);

  await db.exec(CONTRACT);
  await db.exec(CONTRACT); // idempotent
  assert.equal((await db.query("SELECT count(*)::int n FROM roadmap_contrib.history_rating")).rows[0].n, 3);
  const launches = async () => (await db.query(
    "SELECT item_id, pre_log, season FROM roadmap_contrib.launch ORDER BY item_id")).rows;
  const realLaunches = async () => (await launches()).filter(l => !l.pre_log).length;
  assert.deepEqual((await launches()).map(l => [l.item_id, l.pre_log]).sort(),
    [[L0, true], [L3, true]].sort(), "kun kort, der allerede har vaeret hos spillerne, faar pre_log");

  // B1: redigering af et kort, der allerede er leveret (Growth-formularen sender altid approved/flag_key),
  // og gen-udgivelse af et arkiveret kort giver ingen "foerste levering".
  await db.exec(`UPDATE public.roadmap_items SET title_en='Legacy zero v2', approved=true, flag_key=NULL WHERE id='${L0}'`);
  await db.exec(`UPDATE public.roadmap_items SET status='shipped' WHERE id='${L3}'`);
  assert.equal(await realLaunches(), 0);
  assert.equal((await db.query("SELECT count(*)::int n FROM roadmap_contrib.launch_vote")).rows[0].n, 0);

  await db.exec(`UPDATE public.app_config SET value='"on"' WHERE key='player_ideas_6923';`);
  const card = await submitAndOpen(db, "ana", "Echelon warnings");
  const C = card.item_id;
  assert.ok(C);

  // Saeson 7: stemmer paa spillerkortet.
  await vote(db, "bo", C, 6, 2);       // stoette
  await vote(db, "cy", C, 5, 5);
  await vote(db, "cy", C, 3, 5);       // aendret foer live: ingen stoette, men bedoemt
  await vote(db, "di", C, 2, null);
  await vote(db, "eve", C, null, 6);   // kun vigtighed
  await vote(db, "fi", C, null, null); // Ved ikke
  await vote(db, "bo", L2, 6, 6);

  // Dublet og foelg giver intet ophav.
  const dupReq = crypto.randomUUID();
  await rpc(db, "hal", "submit", { request_id: dupReq, title: "Echelon warning duplicate", explanation: "Same.", category: "tactics" });
  const [dup] = await rpc(db, "hal", "mine", { request_id: dupReq });
  await rpc(db, "admin", "moderate", { id: dup.id, version: dup.version, decision: "duplicate", item_id: C, reason: "Same card" });
  await rpc(db, "hal", "follow", { item_id: C });

  // Planlagt er ikke live.
  await rpc(db, "admin", "moderate", { id: card.id, version: card.version, decision: "planned", issue: 9108, date: "2026-12-20" });
  assert.deepEqual(byName(await tallies(db, "eve", "season")), {
    "Bo Breakaway": [2, 0, 0, 0], "Cy Climber": [1, 0, 0, 0], "Di Domestique": [1, 0, 0, 0] });

  // L2 markeres leveret, mens flaget er slukket (beta): ingen levering endnu.
  await db.exec(`UPDATE public.roadmap_items SET status='shipped', shipped_at='2026-11-20 09:00:00+00' WHERE id='${L2}'`);
  assert.equal(await realLaunches(), 0);

  // Bekraeftet spiller-live via #9051.
  const [planned] = (await rpc(db, "admin", "review")).filter(i => i.id === card.id);
  await rpc(db, "admin", "moderate", { id: planned.id, version: planned.version, decision: "live", player_live: true });
  const afterLive = byName(await tallies(db, "eve", "season"));
  assert.deepEqual(afterLive, { "Ana Arrow": [0, 0, 0, 1], "Bo Breakaway": [2, 1, 1, 0], "Cy Climber": [1, 1, 0, 0], "Di Domestique": [1, 1, 0, 0] });

  // Efter live: aendringer roerer ikke leveringshistorikken; ny bedoemmer faar kun "bedoemt".
  await vote(db, "bo", C, 1, 1);
  await db.query("DELETE FROM public.roadmap_votes WHERE item_id=$1 AND user_id=$2", [C, U.cy]);
  await vote(db, "gus", C, 6, 6);
  const s7 = byName(await tallies(db, "eve", "season"));
  assert.deepEqual(s7, { ...afterLive, "Gus Gruppetto": [1, 0, 0, 0] });

  // En fejlet kvittering vaelter ikke udgivelsen. Bagefter giver hverken et gentaget flaggem eller en
  // redigering en sen "foerste levering" (kun overgangen til live taeller).
  await db.exec(`INSERT INTO public.app_config(key,value) VALUES ('feat_x','"on"');`);
  const [{ id: X }] = (await db.query(`INSERT INTO public.roadmap_items(title_en,title_da,approved,status,category)
    VALUES ('Crosswinds','Sidevind',true,'active','races') RETURNING id`)).rows;
  await vote(db, "di", X, 6, 6);
  await db.exec("ALTER TABLE roadmap_contrib.launch ADD CONSTRAINT test_block CHECK (false) NOT VALID");
  await db.exec(`UPDATE public.roadmap_items SET flag_key='feat_x' WHERE id='${X}'`); // prods sync_flag: shipped
  assert.equal((await db.query(`SELECT status FROM public.roadmap_items WHERE id='${X}'`)).rows[0].status, "shipped");
  await db.exec("ALTER TABLE roadmap_contrib.launch DROP CONSTRAINT test_block");
  await db.exec(`UPDATE public.app_config SET value='"on"' WHERE key='feat_x'`);
  await db.exec(`UPDATE public.roadmap_items SET title_en='Crosswinds v2', approved=true, flag_key='feat_x' WHERE id='${X}'`);
  assert.equal((await db.query(`SELECT count(*)::int n FROM roadmap_contrib.launch WHERE item_id='${X}'`)).rows[0].n, 0);

  // Saesonskifte. Flaget taendes: L2 leveres i saeson 8. L1 leveres i saeson 8 uden flag.
  await nextSeason(db, 8);
  await db.exec(`UPDATE public.app_config SET value='"on"' WHERE key='feat_l2'`);
  await db.exec(`UPDATE public.roadmap_items SET status='shipped', shipped_at='2026-12-02 09:00:00+00' WHERE id='${L1}'`);
  // Gen-udgivelse bevarer foerste levering.
  await db.exec(`UPDATE public.roadmap_items SET status='archived' WHERE id='${L1}'; UPDATE public.roadmap_items SET status='shipped' WHERE id='${L1}'`);
  assert.equal(await realLaunches(), 3);

  const s8 = byName(await tallies(db, "eve", "season"));
  assert.deepEqual(s8, { "Bo Breakaway": [0, 1, 1, 0], "Fi Flahute": [0, 1, 0, 0] },
    "Fi: historisk 6 beviser bedoemt foer live, men ikke stoette. Bo/Cy med Ved ikke/vigtighed paa L1 faar intet.");
  const all = byName(await tallies(db, "eve", "all"));
  assert.deepEqual(all, {
    "Ana Arrow": [0, 0, 0, 1], "Bo Breakaway": [2, 2, 2, 0], "Cy Climber": [1, 1, 0, 0],
    "Di Domestique": [3, 1, 0, 0], "Fi Flahute": [1, 1, 0, 0], "Gus Gruppetto": [1, 0, 0, 0], "Hal Hilltop": [1, 0, 0, 0] },
    "Di: L0 (historik) og X (bedoemt) giver kun 'bedoemt'; ingen leveringer tilskrives kort uden bevis.");
  // Prods hyppigste vej: kort i beta (in_progress), flaget flippes beta -> on, og app_config_sync_roadmap
  // saetter shipped i en indlejret UPDATE. Praecis én levering med saeson.
  await db.exec(`INSERT INTO public.app_config(key,value) VALUES ('feat_b','"beta"');`);
  const [{ id: B }] = (await db.query(`INSERT INTO public.roadmap_items(title_en,title_da,approved,status,category,flag_key)
    VALUES ('Bonus seconds','Bonussekunder',true,'active','races','feat_b') RETURNING id`)).rows;
  assert.equal((await db.query(`SELECT status FROM public.roadmap_items WHERE id='${B}'`)).rows[0].status, "in_progress");
  await vote(db, "bo", B, 5, 5);
  await db.exec(`UPDATE public.app_config SET value='"on"' WHERE key='feat_b'`);
  assert.deepEqual((await db.query(`SELECT l.season, l.pre_log, v.supported_before_live FROM roadmap_contrib.launch l
    JOIN roadmap_contrib.launch_vote v USING (item_id) WHERE l.item_id='${B}'`)).rows, [{ season: 8, pre_log: false, supported_before_live: true }]);

  // publish_on_beta: et leveret, ikke-godkendt kort venter paa sit flag. Flaget taendes (synken roerer
  // ikke leverede kort, og flag_live springer det ikke-godkendte kort over). Ved naeste urelaterede
  // UPDATE (sort_order) godkender BEFORE-triggeren kortet; approved staar ikke i SET-listen.
  await db.exec(`INSERT INTO public.app_config(key,value) VALUES ('feat_p','"off"');`);
  const [{ id: P }] = (await db.query(`INSERT INTO public.roadmap_items(title_en,title_da,approved,status,category,flag_key,publish_on_beta)
    VALUES ('Peloton radio','Feltradio',false,'shipped','races','feat_p',true) RETURNING id`)).rows;
  await vote(db, "fi", P, 6, 6);
  await db.exec(`UPDATE public.app_config SET value='"on"' WHERE key='feat_p'`);
  const pLaunch = async () => (await db.query(`SELECT count(*)::int n FROM roadmap_contrib.launch WHERE item_id='${P}' AND NOT pre_log`)).rows[0].n;
  assert.equal(await pLaunch(), 0, "ikke godkendt endnu: ikke hos spillerne");
  await db.exec(`UPDATE public.roadmap_items SET sort_order=5 WHERE id='${P}'`);
  assert.equal((await db.query(`SELECT approved FROM public.roadmap_items WHERE id='${P}'`)).rows[0].approved, true);
  assert.equal(await pLaunch(), 1);
  assert.equal((await db.query(`SELECT supported_before_live s FROM roadmap_contrib.launch_vote WHERE item_id='${P}' AND user_id=$1`, [U.fi])).rows[0].s, true);

  // Saesonen sidder paa beviset, ikke paa "nu": spillerkortet blev leveret i 7, L1/L2 i 8.
  const seasonOf = Object.fromEntries((await launches()).map(l => [l.item_id, l.season]));
  assert.deepEqual([seasonOf[C], seasonOf[L1], seasonOf[L2]], [7, 8, 8]);

  // Al bevistid kommer fra det styrede ur (fast start, et sekund pr. kald), aldrig fra vaeguret.
  const times = (await db.query(`SELECT min(t) lo, max(t) hi FROM (
    SELECT observed_at t FROM roadmap_contrib.vote_observation UNION ALL
    SELECT live_at FROM roadmap_contrib.launch WHERE NOT pre_log) x`)).rows[0];
  assert.ok(times.lo > new Date("2026-11-15T12:00:00Z") && times.hi < new Date("2026-12-31T00:00:00Z"), JSON.stringify(times));

  // Gen-koersel af migrationen efter logning tilfoejer ingen historik for stemmer, loggen allerede kender.
  const histBefore = (await db.query("SELECT count(*)::int n FROM roadmap_contrib.history_rating")).rows[0].n;
  await db.exec(MIGRATION);
  assert.equal((await db.query("SELECT count(*)::int n FROM roadmap_contrib.history_rating")).rows[0].n, histBefore);

  // Beviser kan ikke aendres.
  await assert.rejects(db.exec(`UPDATE roadmap_contrib.launch_vote SET idea_score=6`), /immutable/);
  await assert.rejects(db.exec(`DELETE FROM roadmap_contrib.launch`), /immutable/);

  // Adgang: almindelig manager ser kun navn + fire tal; ingen private tabeller eller funktioner.
  const cols = Object.keys((await tallies(db, "eve", "all"))[0]).sort();
  assert.deepEqual(cols, ["authored", "handle", "rated", "shipped", "strong"]);
  for (const sql of ["SELECT * FROM roadmap_contrib.launch_author", "SELECT * FROM roadmap_contrib.vote_observation",
    "SELECT * FROM community_ideas.ideas", `SELECT roadmap_contrib.capture_launch('${C}')`]) {
    await assert.rejects(as(db, "eve", () => db.query(sql)), /permission denied/, sql);
  }
  await assert.rejects(as(db, null, () => db.query("SELECT * FROM public.roadmap_contributions('all')")), /permission denied/);
  await assert.rejects(tallies(db, "eve", "forever"), /Invalid period/);
  assert.deepEqual(await mine(db, "ana", "all"), { rated: 0, shipped: 0, strong: 0, authored: 1 });
  assert.deepEqual(await mine(db, "eve", "all"), { rated: 0, shipped: 0, strong: 0, authored: 0 });


  // Kontosletning fjerner managerens beviser uden at vaelte sletningen.
  await db.query("DELETE FROM public.users WHERE id=$1", [U.gus]);
  assert.equal(byName(await tallies(db, "eve", "all"))["Gus Gruppetto"], undefined);
  for (const rel of ["vote_observation", "history_rating", "launch_vote"]) {
    assert.equal((await db.query(`SELECT count(*)::int n FROM roadmap_contrib.${rel} WHERE user_id=$1`, [U.gus])).rows[0].n, 0, rel);
  }
  // Stemmeloggens korte laaseventetid er lokal: kalderens lock_timeout er uaendret bagefter, ogsaa
  // inde i kalderens egen transaktion (hvor en glemt genskabelse ellers ville blive haengende).
  const lockTimeout = async () => (await db.query("SELECT current_setting('lock_timeout') v")).rows[0].v;
  await db.exec("BEGIN; SET LOCAL lock_timeout = '5s'");
  await vote(db, "eve", C, 3, 3);
  assert.equal(await lockTimeout(), "5s");
  await db.query("DELETE FROM public.roadmap_votes WHERE item_id=$1 AND user_id=$2", [C, U.eve]);
  assert.equal(await lockTimeout(), "5s");
  await db.exec("COMMIT");
  // Stemmen bliver gemt (og kan traekkes tilbage), selv om logningen fejler (uventet fejl i triggeren).
  await db.exec("ALTER TABLE roadmap_contrib.vote_observation ADD CONSTRAINT test_block CHECK (false) NOT VALID");
  await vote(db, "eve", C, 4, 4);
  assert.equal((await db.query("SELECT idea_score FROM public.roadmap_votes WHERE item_id=$1 AND user_id=$2", [C, U.eve])).rows[0].idea_score, 4);
  await db.query("DELETE FROM public.roadmap_votes WHERE item_id=$1 AND user_id=$2", [C, U.eve]);
  assert.equal((await db.query("SELECT count(*)::int n FROM public.roadmap_votes WHERE item_id=$1 AND user_id=$2", [C, U.eve])).rows[0].n, 0);
});

test("migrationen alene: ingen klient kan laese bevis eller kalde skemaets funktioner", async (t) => {
  const db = await setup();
  t.after(() => db.close());
  await db.exec(PLAYER_IDEAS);
  await db.exec(MIGRATION);
  const [{ id }] = (await db.query(`INSERT INTO public.roadmap_items(title_en,title_da,approved,status,category)
    VALUES ('Probe','Probe',true,'active','races') RETURNING id`)).rows;
  for (const who of ["eve", null]) {
    for (const sql of ["SELECT roadmap_contrib.current_season()", "SELECT roadmap_contrib.flag_is_on('x')",
      `SELECT roadmap_contrib.capture_launch('${id}')`, "SELECT * FROM roadmap_contrib.vote_observation",
      "SELECT * FROM roadmap_contrib.launch", "SELECT nextval('roadmap_contrib.vote_observation_id_seq')"]) {
      await assert.rejects(as(db, who, () => db.query(sql)), /permission denied/, `${who ?? "anon"}: ${sql}`);
    }
  }
  // Mellem to saesoner (ingen aktiv) krediteres den senest startede, styret af today().
  const season = async () => (await db.query("SELECT roadmap_contrib.current_season() s")).rows[0].s;
  assert.equal(await season(), 7);
  await db.exec(`UPDATE public.seasons SET status='completed' WHERE number=7;
    INSERT INTO public.seasons(number,status,start_date) VALUES (8,'upcoming','2026-12-01');`);
  assert.equal(await season(), 7);
  await db.exec("UPDATE test_clock.now SET d = '2026-12-02'");
  assert.equal(await season(), 8);

  // Funktionerne har ingen PUBLIC EXECUTE, ogsaa uden skema-adgang.
  const exec = (await db.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'roadmap_contrib' AND (has_function_privilege('authenticated', p.oid, 'EXECUTE')
      OR has_function_privilege('anon', p.oid, 'EXECUTE'))`)).rows;
  assert.deepEqual(exec, []);
});

test("privatliv (accepteret af ejer 4/12, #9108): aendrede totaler kan afsloere ophav og hoeje stemmer", async (t) => {
  const db = await setup();
  t.after(() => db.close());
  await db.exec(PLAYER_IDEAS);
  await db.exec(CONTRACT);
  await db.exec(`UPDATE public.app_config SET value='"on"' WHERE key='player_ideas_6923';`);

  // Baggrund: lidt aktivitet, saa listen ikke er tom.
  const warm = await submitAndOpen(db, "bo", "Team radio", true);
  for (const [who, s] of [["di", 4], ["fi", 6], ["gus", 2]]) await vote(db, who, warm.item_id, s, 3);
  await planAndShip(db, "bo", warm);

  // Anonym idé fra Cy. Flere stemmer, en hoej.
  const anon = await submitAndOpen(db, "cy", "Feed zone bottles", false);
  for (const [who, s] of [["di", 6], ["fi", 3], ["gus", 4], ["hal", 5]]) await vote(db, who, anon.item_id, s, 3);

  // Eve (almindelig manager) gemmer listen foer og efter, at den anonyme idé gaar live.
  const before = byName(await tallies(db, "eve", "all"));
  await planAndShip(db, "cy", anon);
  const after = byName(await tallies(db, "eve", "all"));

  const diff = (i) => Object.keys(after).filter(h => (after[h]?.[i] ?? 0) !== (before[h]?.[i] ?? 0)).sort();
  const authoredDelta = diff(3), strongDelta = diff(2), shippedDelta = diff(1);
  // Offentlige kort viser ikke ophavet til en anonym idé ...
  const card = (await as(db, "eve", async () => (await db.query("SELECT public.player_ideas_public() p")).rows[0].p))
    .find(c => c.item_id === anon.item_id);
  assert.equal(card.handle, null);
  // ... men forskellen i "egne idéer leveret" peger entydigt paa Cy.
  assert.deepEqual(authoredDelta, ["Cy Climber"], "FUND: ophavet er udledeligt fra aendrede totaler");
  // Samme mekanisme afsloerer, hvem der stod paa 5-6 (rå stemmeniveau) og hvem der bedoemte idéen.
  assert.deepEqual(strongDelta, ["Di Domestique", "Hal Hilltop"], "FUND: hoeje stemmer er udledelige");
  assert.deepEqual(shippedDelta, ["Di Domestique", "Fi Flahute", "Gus Gruppetto", "Hal Hilltop"]);

  // Managernavne er ikke unikke: to managere med samme navn faar hver sin raekke med egne tal.
  await db.query("UPDATE public.teams SET manager_name=$1 WHERE user_id=$2", [NAME.di, U.fi]);
  const twins = (await tallies(db, "eve", "all")).filter(r => r.handle === NAME.di)
    .map(r => [r.rated, r.shipped, r.strong, r.authored]).sort();
  assert.deepEqual(twins, [after["Di Domestique"], after["Fi Flahute"]].sort());
});
