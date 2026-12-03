// #3199/#3201 — Forum v1: opslag, svar, ejer-polls, rapportering.
import test from "node:test";
import assert from "node:assert/strict";
import { createFakeSupabase } from "./testUtils/fakeSupabase.js";
import {
  FORUM_CATEGORIES,
  FORUM_ARCHIVE_FILTER,
  FORUM_ARCHIVE_AFTER_DAYS,
  FORUM_LIST_DEFAULT_LIMIT,
  FORUM_LIST_MAX_LIMIT,
  parseForumLimit,
  parseForumCursor,
  parseForumActivityCursor,
  isValidForumCategory,
  isValidForumListFilter,
  listForumPosts,
  getForumPost,
  createForumPost,
  createForumReply,
  forumCategoryPostRole,
  canCreateForumThread,
  voteForumPoll,
  reportForumContent,
  listForumReports,
  resolveForumReport,
  setForumPostPinned,
  moveForumPost,
  deleteForumPost,
  deleteForumReply,
  getForumReportCounts,
  markForumThreadRead,
  markAllForumThreadsRead,
  getForumUnreadStatus,
  resolveAccountCreatedAt,
  toggleForumReaction,
  normalizeForumImages,
  shapeForumImages,
  deleteForumImage,
  FORUM_IMAGE_MAX_PER_POST,
  recordForumThreadView,
  getForumAuthorStats,
  resolveMutedCategories,
  listForumCategoryMutes,
  setForumCategoryMute,
} from "./forum.js";

function post(overrides = {}) {
  return {
    id: "p1",
    seq: 1,
    created_at: "2026-08-01T10:00:00Z",
    user_id: "u1",
    team_id: "t1",
    category: "general",
    title: "First post",
    body: "Hello everyone",
    is_pinned: false,
    reply_count: 0,
    last_reply_at: null,
    // #5000: samme defaults som migrationen giver kolonnerne i prod.
    view_count: 0,
    last_reply_user_id: null,
    last_reply_team_id: null,
    deleted_at: null,
    deleted_by: null,
    ...overrides,
  };
}

function seedState(overrides = {}) {
  return {
    forum_posts: [],
    forum_replies: [],
    forum_reports: [],
    forum_poll_options: [],
    forum_poll_votes: [],
    forum_thread_reads: [],
    forum_reactions: [],
    // #5013: opt-out-tabel — tom = spilleren følger ALLE kategorier.
    forum_category_mutes: [],
    users: [
      { id: "u1", username: "alice", email: "alice@example.com", role: "manager" },
      { id: "u2", username: "bob", email: "bob@example.com", role: "manager" },
      { id: "admin1", username: "dolmer", email: "owner@example.com", role: "admin" },
    ],
    teams: [
      { id: "t1", name: "Team Alpha", division: 1, balance: 500000 },
      { id: "t2", name: "Team Beta", division: 3, balance: 250000 },
    ],
    ...overrides,
  };
}

// #4827 — CI kører testene også mod en klokke skubbet langt frem i tiden
// (CZ_TEST_CLOCK_OFFSET_DAYS, se scripts/fake-clock-preload.mjs) for at fange
// klokke-afhængige antagelser før de rammer prod (#3385-mekanismen). listForumPosts
// har et FORUM_ARCHIVE_AFTER_DAYS-vindue relativt til `now` (default: den ægte
// vægur-tid) — et listForumPosts-kald uden et eksplicit `now` ville derfor filtrere
// ALLE nedenstående fixtures væk som "arkiverede", så snart uret rykkes forbi
// FORUM_ARCHIVE_AFTER_DAYS. Denne konstant ligger et par uger efter fixturenes
// seneste tidsstempel (2026-08-20) og sendes eksplicit til hvert listForumPosts-kald
// der ellers ikke selv angiver `now` — akkurat den faste "nu"-værdi produktionskoden
// ville have brugt, hvis testen var kørt dagen den blev skrevet.
const LIST_NOW = new Date("2026-08-25T12:00:00Z");

// ── Input-klemning ──────────────────────────────────────────────────────────

test("parseForumLimit klemmer til [1, MAX] og falder tilbage til default", () => {
  assert.equal(parseForumLimit(undefined), FORUM_LIST_DEFAULT_LIMIT);
  assert.equal(parseForumLimit("abc"), FORUM_LIST_DEFAULT_LIMIT);
  assert.equal(parseForumLimit("0"), FORUM_LIST_DEFAULT_LIMIT);
  assert.equal(parseForumLimit("10"), 10);
  assert.equal(parseForumLimit("100000"), FORUM_LIST_MAX_LIMIT);
});

test("parseForumCursor accepterer kun positive heltal, ellers null (ingen 500)", () => {
  assert.equal(parseForumCursor(undefined), null);
  assert.equal(parseForumCursor(""), null);
  assert.equal(parseForumCursor("0"), null);
  assert.equal(parseForumCursor("' OR 1=1"), null);
  assert.equal(parseForumCursor("42"), 42);
});

test("isValidForumCategory matcher DB-CHECK'en (#4492: 6 kategorier, #4818: + roadmap øverst)", () => {
  // Rækkefølgen er visningsrækkefølgen — roadmap SKAL ligge først (#4818).
  assert.deepEqual(FORUM_CATEGORIES, ["roadmap", "general", "feedback_ideas", "questions", "tactics", "transfers", "off_topic"]);
  for (const category of FORUM_CATEGORIES) assert.ok(isValidForumCategory(category), category);
  assert.ok(!isValidForumCategory("random"));
  // #4492: "archive" er et visnings-filter, ALDRIG en gyldig category-værdi
  // (et opslag kan hverken oprettes eller stå permanent i den).
  assert.ok(!isValidForumCategory(FORUM_ARCHIVE_FILTER));
});

test("isValidForumListFilter accepterer kategorierne + archive-filteret", () => {
  for (const category of FORUM_CATEGORIES) assert.ok(isValidForumListFilter(category), category);
  assert.ok(isValidForumListFilter(FORUM_ARCHIVE_FILTER));
  assert.ok(!isValidForumListFilter("random"));
  assert.ok(!isValidForumListFilter(""));
});

// ── Liste ───────────────────────────────────────────────────────────────────

test("listForumPosts: pinned i egen blok på side 1, hovedliste nyeste først, forfattere opløst", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "p1", seq: 1, title: "Old", user_id: "u1", team_id: "t1" }),
      post({ id: "p2", seq: 2, title: "New", user_id: "u2", team_id: "t2", category: "feedback_ideas" }),
      post({ id: "p3", seq: 3, title: "Pinned announcement", user_id: "admin1", team_id: null, is_pinned: true }),
    ],
    forum_poll_options: [{ id: "o1", post_id: "p3", idx: 0, label: "Yes" }],
  }));

  const result = await listForumPosts({ supabase: fake, now: LIST_NOW });
  assert.equal(result.pinned.length, 1);
  assert.equal(result.pinned[0].id, "p3");
  assert.equal(result.pinned[0].has_poll, true);
  assert.equal(result.pinned[0].author.username, "dolmer");
  assert.deepEqual(result.items.map((p) => p.id), ["p2", "p1"]);
  assert.equal(result.items[0].author.username, "bob");
  assert.equal(result.items[0].author.team_name, "Team Beta");
  assert.equal(result.items[0].has_poll, false);
  assert.equal(result.next_cursor, null);
});

// #4751 — profil-identitet i forummet: forfatterlinjen skal bære det fronten
// bruger til at linke til /managers/:teamId + tegne auto-signaturen (holdnavn +
// division), og INTET andet. Testen er både en kontrakt-test (feltet findes) og
// en lækage-vagt (email/user_id/balance må aldrig nå spiller-fladen).
const ALLOWED_AUTHOR_KEYS = ["username", "team_name", "team_id", "division"];

function assertAuthorShape(author) {
  assert.deepEqual(Object.keys(author).sort(), [...ALLOWED_AUTHOR_KEYS].sort());
}

test("forfatter-shape: username + holdnavn + team_id + division, aldrig email/user_id/balance", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", seq: 1, user_id: "u1", team_id: "t1" })],
    forum_replies: [
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u2", team_id: "t2", body: "Reply", quoted_reply_id: null, deleted_at: null },
    ],
  }));

  const list = await listForumPosts({ supabase: fake, userId: "u1", now: LIST_NOW });
  assertAuthorShape(list.items[0].author);
  assert.equal(list.items[0].author.division, 1);
  assert.equal(list.items[0].author.team_name, "Team Alpha");

  const detail = await getForumPost({ supabase: fake, id: "p1", userId: "u1" });
  assertAuthorShape(detail.body.post.author);
  assert.equal(detail.body.post.author.division, 1);
  assertAuthorShape(detail.body.replies[0].author);
  assert.equal(detail.body.replies[0].author.division, 3);
  assert.equal(detail.body.replies[0].author.team_name, "Team Beta");

  const serialized = JSON.stringify(detail.body);
  assert.ok(!serialized.includes("@example.com"), "email må aldrig nå spiller-fladen");
  assert.ok(!serialized.includes("balance"), "team-økonomi må aldrig nå forfatterlinjen");
});

test("forfatter-shape: division er null når opslaget ikke har et hold (admin-opslag)", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p9", seq: 9, user_id: "admin1", team_id: null })],
  }));

  const detail = await getForumPost({ supabase: fake, id: "p9", userId: "admin1" });
  assert.equal(detail.body.post.author.username, "dolmer");
  assert.equal(detail.body.post.author.team_name, null);
  assert.equal(detail.body.post.author.division, null);
});

test("listForumPosts: kategori-filter + keyset-cursor (sammensat aktivitet+seq), pinned kun på side 1", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "p1", seq: 1, category: "general" }),
      post({ id: "p2", seq: 2, category: "feedback_ideas" }),
      post({ id: "p3", seq: 3, category: "general" }),
      post({ id: "p4", seq: 4, category: "general", is_pinned: true }),
    ],
  }));

  const page1 = await listForumPosts({ supabase: fake, category: "general", limit: "1", now: LIST_NOW });
  assert.deepEqual(page1.items.map((p) => p.id), ["p3"]);
  assert.equal(page1.pinned.length, 1);
  assert.ok(page1.next_cursor); // sammensat streng, ikke længere et rå seq-tal
  assert.deepEqual(parseForumActivityCursor(page1.next_cursor), { ts: Date.parse("2026-08-01T10:00:00Z"), seq: 3 });

  const page2 = await listForumPosts({ supabase: fake, category: "general", limit: "1", cursor: page1.next_cursor, now: LIST_NOW });
  assert.deepEqual(page2.items.map((p) => p.id), ["p1"]);
  assert.equal(page2.pinned.length, 0);
  assert.equal(page2.next_cursor, null);
});

// #4118: kernen i sorterings-skiftet — en NY tråd uden svar overhales af en
// GAMMEL tråd der lige har fået et FRISKT svar, men en tråd med et svar der
// stadig er ældre end en helt ny tråd forbliver under den.
test("listForumPosts: sorterer efter seneste aktivitet, ikke oprettelse", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      // Gammel tråd, men svar for 5 minutter siden — skal ligge ØVERST.
      post({ id: "old-fresh-reply", seq: 1, created_at: "2026-08-01T08:00:00Z", last_reply_at: "2026-08-20T11:55:00Z" }),
      // Helt ny tråd, ingen svar endnu — skal ligge i MIDTEN (nyere end den
      // stille tråd, men ældre end trådens friske svar ovenfor).
      post({ id: "new-no-reply", seq: 2, created_at: "2026-08-20T12:00:00Z", last_reply_at: null }),
      // Gammel tråd, gammelt svar — skal ligge NEDERST.
      post({ id: "old-stale-reply", seq: 3, created_at: "2026-08-02T09:00:00Z", last_reply_at: "2026-08-05T10:00:00Z" }),
    ],
  }));

  const result = await listForumPosts({ supabase: fake, now: LIST_NOW });
  assert.deepEqual(result.items.map((p) => p.id), ["new-no-reply", "old-fresh-reply", "old-stale-reply"]);
});

// Delt aktivitets-tidsstempel (fx to opslag oprettet samme sekund, ingen svar)
// skal stadig give en stabil, ikke-gentagende/ikke-tabende side 2 — seq er
// tiebreak'et.
test("listForumPosts: side 2 gentager eller taber aldrig rækker ved delt aktivitets-tidsstempel", async () => {
  const shared = "2026-08-10T10:00:00Z";
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "p1", seq: 1, created_at: shared }),
      post({ id: "p2", seq: 2, created_at: shared }),
      post({ id: "p3", seq: 3, created_at: shared }),
    ],
  }));

  const page1 = await listForumPosts({ supabase: fake, limit: "2", now: LIST_NOW });
  assert.deepEqual(page1.items.map((p) => p.id), ["p3", "p2"]);
  const page2 = await listForumPosts({ supabase: fake, limit: "2", cursor: page1.next_cursor, now: LIST_NOW });
  assert.deepEqual(page2.items.map((p) => p.id), ["p1"]);
  assert.equal(page2.next_cursor, null);
});

test("listForumPosts: slettede opslag vises aldrig", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "p1", seq: 1 }),
      post({ id: "p2", seq: 2, deleted_at: "2026-08-02T10:00:00Z" }),
    ],
  }));
  const result = await listForumPosts({ supabase: fake, now: LIST_NOW });
  assert.deepEqual(result.items.map((p) => p.id), ["p1"]);
});

// ── Arkiv-filter (#4492: 60 dage uden aktivitet) ────────────────────────────

test("listForumPosts: en tråd uden aktivitet i FORUM_ARCHIVE_AFTER_DAYS er væk fra 'all'/en kategori, men vises under category=archive", async () => {
  const now = new Date("2026-09-04T12:00:00Z");
  const staleDays = FORUM_ARCHIVE_AFTER_DAYS + 1;
  const staleCreatedAt = new Date(now.getTime() - staleDays * 24 * 60 * 60 * 1000).toISOString();
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "fresh", seq: 1, created_at: "2026-09-01T10:00:00Z" }),
      post({ id: "stale", seq: 2, created_at: staleCreatedAt }),
    ],
  }));

  const allList = await listForumPosts({ supabase: fake, now });
  assert.deepEqual(allList.items.map((p) => p.id), ["fresh"]);

  const archiveList = await listForumPosts({ supabase: fake, category: "archive", now });
  assert.deepEqual(archiveList.items.map((p) => p.id), ["stale"]);
});

test("listForumPosts: et nyt svar tager tråden ud af arkivet igen (aktivitets-nøgle = last_reply_at)", async () => {
  const now = new Date("2026-09-04T12:00:00Z");
  const staleDays = FORUM_ARCHIVE_AFTER_DAYS + 1;
  const staleCreatedAt = new Date(now.getTime() - staleDays * 24 * 60 * 60 * 1000).toISOString();
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      // Oprettet for længst, men fik et svar for nylig — IKKE arkiveret.
      post({ id: "revived", seq: 1, created_at: staleCreatedAt, last_reply_at: "2026-09-03T10:00:00Z" }),
    ],
  }));

  const allList = await listForumPosts({ supabase: fake, now });
  assert.deepEqual(allList.items.map((p) => p.id), ["revived"]);

  const archiveList = await listForumPosts({ supabase: fake, category: "archive", now });
  assert.deepEqual(archiveList.items, []);
});

test("listForumPosts: pinned-blokken springes over under category=archive (pins er ikke arkiv-materiale)", async () => {
  const now = new Date("2026-09-04T12:00:00Z");
  const staleCreatedAt = new Date(now.getTime() - (FORUM_ARCHIVE_AFTER_DAYS + 5) * 24 * 60 * 60 * 1000).toISOString();
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "old-pin", seq: 1, created_at: staleCreatedAt, is_pinned: true }),
      post({ id: "stale", seq: 2, created_at: staleCreatedAt }),
    ],
  }));

  const archiveList = await listForumPosts({ supabase: fake, category: "archive", now });
  assert.deepEqual(archiveList.pinned, []);
  assert.deepEqual(archiveList.items.map((p) => p.id), ["stale"]);
});

test("listForumPosts: category=archive kombinerer med en almindelig kategori-værdi ignoreres ikke stille — archive vinder", async () => {
  const now = new Date("2026-09-04T12:00:00Z");
  const staleCreatedAt = new Date(now.getTime() - (FORUM_ARCHIVE_AFTER_DAYS + 1) * 24 * 60 * 60 * 1000).toISOString();
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "stale-general", seq: 1, category: "general", created_at: staleCreatedAt }),
      post({ id: "stale-questions", seq: 2, category: "questions", created_at: staleCreatedAt }),
    ],
  }));

  // "archive" er selve category-parameteren (ikke et ekstra filter oveni en
  // kategori) — arkivet er kategori-uafhængigt, matcher UI'ets egen fane.
  const archiveList = await listForumPosts({ supabase: fake, category: "archive", now });
  assert.deepEqual(archiveList.items.map((p) => p.id).sort(), ["stale-general", "stale-questions"]);
});

// ── Ulæst-status pr. tråd (#3451) ───────────────────────────────────────────

test("listForumPosts: is_unread pr. tråd — ingen læse-række, nyere aktivitet end last_read_at, eller læst", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "never-read", seq: 1, created_at: "2026-08-20T10:00:00Z" }),
      post({ id: "read-then-replied", seq: 2, created_at: "2026-08-20T09:00:00Z", last_reply_at: "2026-08-21T10:00:00Z" }),
      post({ id: "fully-read", seq: 3, created_at: "2026-08-19T10:00:00Z" }),
    ],
    forum_thread_reads: [
      { user_id: "u1", post_id: "read-then-replied", last_read_at: "2026-08-20T09:30:00Z" }, // før svaret
      { user_id: "u1", post_id: "fully-read", last_read_at: "2026-08-19T12:00:00Z" }, // efter oprettelse
    ],
  }));

  const result = await listForumPosts({ supabase: fake, userId: "u1", now: LIST_NOW });
  const byId = Object.fromEntries(result.items.map((p) => [p.id, p.is_unread]));
  assert.equal(byId["never-read"], true); // ingen forum_thread_reads-række
  assert.equal(byId["read-then-replied"], true); // svaret kom EFTER last_read_at
  assert.equal(byId["fully-read"], false);
});

test("#8968: ny konto — tråde fra før kontoens oprettelse er læst, tråde efter er ulæst", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "before", seq: 1, created_at: "2026-08-20T10:00:00Z" }),
      post({ id: "replied-after", seq: 2, created_at: "2026-08-20T09:00:00Z", last_reply_at: "2026-09-02T10:00:00Z" }),
      post({ id: "after", seq: 3, created_at: "2026-09-03T10:00:00Z" }),
    ],
  }));
  const accountCreatedAt = "2026-09-01T00:00:00Z";
  const result = await listForumPosts({ supabase: fake, userId: "u1", accountCreatedAt, now: LIST_NOW });
  const byId = Object.fromEntries(result.items.map((p) => [p.id, p.is_unread]));
  assert.equal(byId.before, false);
  assert.equal(byId["replied-after"], true);
  assert.equal(byId.after, true);
});

test("#8968: nav-prikken er slukket for ny konto uden nyere tråde, tændt når en tråd kommer efter oprettelsen", async () => {
  const accountCreatedAt = "2026-09-01T00:00:00Z";
  const old = createFakeSupabase(seedState({ forum_posts: [post({ id: "old", seq: 1, created_at: "2026-08-20T10:00:00Z" })] }));
  assert.equal((await getForumUnreadStatus({ supabase: old, userId: "u1", accountCreatedAt })).has_unread, false);
  assert.equal((await getForumUnreadStatus({ supabase: old, userId: "u1" })).has_unread, true); // eksisterende adfærd uden gulv
  const fresh = createFakeSupabase(seedState({ forum_posts: [post({ id: "new", seq: 1, created_at: "2026-09-02T10:00:00Z" })] }));
  assert.equal((await getForumUnreadStatus({ supabase: fresh, userId: "u1", accountCreatedAt })).has_unread, true);
});

test("#8968: resolveAccountCreatedAt slår oprettelsestiden op på users når req.user ikke har den", async () => {
  const fake = createFakeSupabase(seedState({ users: [{ id: "u-new", created_at: "2026-09-01T00:00:00Z" }] }));
  assert.equal(await resolveAccountCreatedAt({ supabase: fake, userId: "u-new" }), "2026-09-01T00:00:00Z");
  assert.equal(await resolveAccountCreatedAt({ supabase: fake, userId: "u-x", userCreatedAt: "2026-01-01T00:00:00Z" }), "2026-01-01T00:00:00Z");
  assert.equal(await resolveAccountCreatedAt({ supabase: fake, userId: "ukendt" }), null);
  assert.equal(await resolveAccountCreatedAt({ supabase: fake, userId: null }), null);
});

test("listForumPosts: uden userId (fx tests) er intet markeret ulæst", async () => {
  const fake = createFakeSupabase(seedState({ forum_posts: [post({ id: "p1" })] }));
  const result = await listForumPosts({ supabase: fake, now: LIST_NOW });
  assert.equal(result.items[0].is_unread, false);
});

test("markForumThreadRead: upserter last_read_at pr. (bruger, tråd)", async () => {
  const fake = createFakeSupabase(seedState({ forum_posts: [post({ id: "p1" })] }));
  const first = new Date("2026-08-20T10:00:00Z");
  await markForumThreadRead({ supabase: fake, userId: "u1", postId: "p1", now: first });
  assert.equal(fake.state.forum_thread_reads.length, 1);
  assert.equal(fake.state.forum_thread_reads[0].last_read_at, first.toISOString());

  const second = new Date("2026-08-21T10:00:00Z");
  await markForumThreadRead({ supabase: fake, userId: "u1", postId: "p1", now: second });
  assert.equal(fake.state.forum_thread_reads.length, 1); // upsert, ingen dublet
  assert.equal(fake.state.forum_thread_reads[0].last_read_at, second.toISOString());
});

test("getForumUnreadStatus: has_unread er false uden brugte tråde/manglende userId, true ved mindst én ulæst tråd", async () => {
  const fake = createFakeSupabase(seedState());
  assert.deepEqual(await getForumUnreadStatus({ supabase: fake, userId: null }), { has_unread: false });
  assert.deepEqual(await getForumUnreadStatus({ supabase: fake, userId: "u1" }), { has_unread: false });

  const withPosts = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", seq: 1, created_at: "2026-08-20T10:00:00Z" })],
    forum_thread_reads: [{ user_id: "u1", post_id: "p1", last_read_at: "2026-08-21T10:00:00Z" }],
  }));
  assert.deepEqual(await getForumUnreadStatus({ supabase: withPosts, userId: "u1" }), { has_unread: false });
  assert.deepEqual(await getForumUnreadStatus({ supabase: withPosts, userId: "u2" }), { has_unread: true }); // u2 har aldrig læst p1
});

// ── #5013 · Abonnement pr. kategori (opt-out) ───────────────────────────────

test("resolveMutedCategories: tom tabel = følger alt, ingen userId = tomt sæt", async () => {
  const fake = createFakeSupabase(seedState());
  assert.equal((await resolveMutedCategories({ supabase: fake, userId: "u1" })).size, 0);
  assert.equal((await resolveMutedCategories({ supabase: fake, userId: null })).size, 0);

  const muted = createFakeSupabase(seedState({
    forum_category_mutes: [
      { user_id: "u1", category_id: "off_topic", created_at: "2026-09-08T10:00:00Z" },
      { user_id: "u2", category_id: "general", created_at: "2026-09-08T10:00:00Z" },
    ],
  }));
  const forU1 = await resolveMutedCategories({ supabase: muted, userId: "u1" });
  assert.deepEqual([...forU1], ["off_topic"]); // u2's række må aldrig lække ind
});

test("listForumCategoryMutes: hele kategori-listen med muted-flag, default false overalt", async () => {
  const fake = createFakeSupabase(seedState({
    forum_category_mutes: [{ user_id: "u1", category_id: "transfers", created_at: "2026-09-08T10:00:00Z" }],
  }));
  const { categories } = await listForumCategoryMutes({ supabase: fake, userId: "u1" });
  assert.deepEqual(categories.map((c) => c.category), FORUM_CATEGORIES);
  assert.deepEqual(
    categories.filter((c) => c.muted).map((c) => c.category),
    ["transfers"]
  );

  // Ny bruger uden rækker følger ALT — det er hele pointen med opt-out.
  const fresh = await listForumCategoryMutes({ supabase: fake, userId: "u2" });
  assert.ok(fresh.categories.every((c) => c.muted === false));
});

test("setForumCategoryMute: validerer input, er idempotent begge veje, arkiv-filteret afvises", async () => {
  const fake = createFakeSupabase(seedState());

  assert.equal((await setForumCategoryMute({ supabase: fake, userId: null, category: "general", muted: true })).status, 401);
  assert.equal((await setForumCategoryMute({ supabase: fake, userId: "u1", category: "random", muted: true })).status, 400);
  // #4492: "archive" er et visnings-filter, ikke noget man kan abonnere på.
  assert.equal((await setForumCategoryMute({ supabase: fake, userId: "u1", category: FORUM_ARCHIVE_FILTER, muted: true })).status, 400);
  assert.equal((await setForumCategoryMute({ supabase: fake, userId: "u1", category: "general", muted: "yes" })).status, 400);

  const off = await setForumCategoryMute({ supabase: fake, userId: "u1", category: "off_topic", muted: true });
  assert.equal(off.status, 200);
  assert.deepEqual(off.body, { ok: true, category: "off_topic", muted: true });
  assert.equal(fake.state.forum_category_mutes.length, 1);

  // Samme kald igen: upsert på (user_id, category_id) — ingen dublet.
  await setForumCategoryMute({ supabase: fake, userId: "u1", category: "off_topic", muted: true });
  assert.equal(fake.state.forum_category_mutes.length, 1);

  await setForumCategoryMute({ supabase: fake, userId: "u1", category: "off_topic", muted: false });
  assert.equal(fake.state.forum_category_mutes.length, 0);
  // Slå til igen på noget der aldrig var slået fra: no-op, ikke en fejl.
  const again = await setForumCategoryMute({ supabase: fake, userId: "u1", category: "tactics", muted: false });
  assert.equal(again.status, 200);
  assert.equal(fake.state.forum_category_mutes.length, 0);
});

test("listForumPosts: tråde i en dæmpet kategori er aldrig is_unread, andre kategorier upåvirket (#5013)", async () => {
  const state = seedState({
    forum_posts: [
      post({ id: "p-general", seq: 1, category: "general", created_at: "2026-09-01T10:00:00Z" }),
      post({ id: "p-offtopic", seq: 2, category: "off_topic", created_at: "2026-09-02T10:00:00Z" }),
    ],
  });
  const following = createFakeSupabase(state);
  const before = await listForumPosts({ supabase: following, userId: "u1", now: new Date("2026-09-08T10:00:00Z") });
  assert.deepEqual(
    Object.fromEntries(before.items.map((p) => [p.id, p.is_unread])),
    { "p-general": true, "p-offtopic": true }
  );

  const muted = createFakeSupabase(seedState({
    forum_posts: state.forum_posts,
    forum_category_mutes: [{ user_id: "u1", category_id: "off_topic", created_at: "2026-09-08T10:00:00Z" }],
  }));
  const after = await listForumPosts({ supabase: muted, userId: "u1", now: new Date("2026-09-08T10:00:00Z") });
  assert.deepEqual(
    Object.fromEntries(after.items.map((p) => [p.id, p.is_unread])),
    { "p-general": true, "p-offtopic": false }
  );
  // Tråden er stadig i listen — kun signalet er væk, ikke indholdet.
  assert.equal(after.items.length, 2);
});

test("getForumUnreadStatus: nav-prikken ignorerer dæmpede kategorier (#5013)", async () => {
  const posts = [post({ id: "p-offtopic", seq: 1, category: "off_topic", created_at: "2026-09-02T10:00:00Z" })];
  const following = createFakeSupabase(seedState({ forum_posts: posts }));
  assert.deepEqual(await getForumUnreadStatus({ supabase: following, userId: "u1" }), { has_unread: true });

  const muted = createFakeSupabase(seedState({
    forum_posts: posts,
    forum_category_mutes: [{ user_id: "u1", category_id: "off_topic", created_at: "2026-09-08T10:00:00Z" }],
  }));
  assert.deepEqual(await getForumUnreadStatus({ supabase: muted, userId: "u1" }), { has_unread: false });
  // En anden bruger har sit eget valg — u2 følger stadig kategorien.
  assert.deepEqual(await getForumUnreadStatus({ supabase: muted, userId: "u2" }), { has_unread: true });
});

test("markAllForumThreadsRead: upserter last_read_at for ALLE ikke-slettede tråde, idempotent, kræver userId", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "p1", seq: 1 }),
      post({ id: "p2", seq: 2 }),
      post({ id: "p3", seq: 3, deleted_at: "2026-08-01T00:00:00Z" }), // slettet — springes over
    ],
    // p1 har allerede en (ældre) læst-række — den skal rykkes frem, ikke duplikeres.
    forum_thread_reads: [{ user_id: "u1", post_id: "p1", last_read_at: "2026-08-01T10:00:00Z" }],
  }));

  const missingUser = await markAllForumThreadsRead({ supabase: fake, userId: null });
  assert.equal(missingUser.status, 401);

  const now = new Date("2026-08-22T10:00:00Z");
  const result = await markAllForumThreadsRead({ supabase: fake, userId: "u1", now });
  assert.deepEqual(result, { status: 200, body: { ok: true, marked: 2 } });
  assert.equal(fake.state.forum_thread_reads.length, 2); // p1 (opdateret) + p2 (ny) — p3 er udeladt
  const byPostId = new Map(fake.state.forum_thread_reads.map((r) => [r.post_id, r.last_read_at]));
  assert.equal(byPostId.get("p1"), now.toISOString());
  assert.equal(byPostId.get("p2"), now.toISOString());
  assert.equal(byPostId.has("p3"), false);

  // Idempotent: en gentagelse dubler ikke rækkerne.
  await markAllForumThreadsRead({ supabase: fake, userId: "u1", now: new Date("2026-08-23T10:00:00Z") });
  assert.equal(fake.state.forum_thread_reads.length, 2);

  // has_unread bliver false for u1 efter mark-all-read.
  assert.deepEqual(await getForumUnreadStatus({ supabase: fake, userId: "u1" }), { has_unread: false });
});

// ── Detalje + poll ──────────────────────────────────────────────────────────

test("getForumPost: 404 på ukendt og på slettet opslag", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", deleted_at: "2026-08-02T10:00:00Z" })],
  }));
  assert.equal((await getForumPost({ supabase: fake, id: "nope", userId: "u1" })).status, 404);
  assert.equal((await getForumPost({ supabase: fake, id: "p1", userId: "u1" })).status, 404);
});

test("getForumPost: svar i seq-orden, slettede svar udeladt, poll aggregeret uden stemme-identiteter", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", user_id: "admin1", team_id: null, reply_count: 2 })],
    forum_replies: [
      { id: "r2", seq: 2, created_at: "2026-08-01T12:00:00Z", post_id: "p1", user_id: "u2", team_id: "t2", body: "Second", deleted_at: null },
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "First", deleted_at: null },
      { id: "r3", seq: 3, created_at: "2026-08-01T13:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "Removed", deleted_at: "2026-08-02T10:00:00Z" },
    ],
    forum_poll_options: [
      { id: "o1", post_id: "p1", idx: 0, label: "Yes" },
      { id: "o2", post_id: "p1", idx: 1, label: "No" },
    ],
    forum_poll_votes: [
      { post_id: "p1", option_id: "o1", user_id: "u1", created_at: "2026-08-01T11:00:00Z" },
      { post_id: "p1", option_id: "o1", user_id: "u2", created_at: "2026-08-01T11:05:00Z" },
      { post_id: "p1", option_id: "o2", user_id: "admin1", created_at: "2026-08-01T11:10:00Z" },
    ],
  }));

  const result = await getForumPost({ supabase: fake, id: "p1", userId: "u2" });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.replies.map((r) => r.id), ["r1", "r2"]);
  assert.equal(result.body.replies[0].author.username, "alice");

  const poll = result.body.poll;
  assert.equal(poll.total_votes, 3);
  assert.equal(poll.my_option_id, "o1");
  assert.deepEqual(poll.options.map((o) => [o.label, o.votes]), [["Yes", 2], ["No", 1]]);
  // Individuelle stemmer må aldrig forlade backend — kun aggregater + egen stemme.
  assert.equal(JSON.stringify(result.body).includes("admin1"), false);
});

// #3517 · getForumPost: opbaknings-tal på post + svar, opløst i det eksisterende
// trådkald (ingen separate N+1-kald pr. indlæg).
test("getForumPost: support_count/supported_by_me på post og svar", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", user_id: "admin1", team_id: null })],
    forum_replies: [
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "First", deleted_at: null, quoted_reply_id: null },
    ],
    forum_reactions: [
      { target_type: "post", target_id: "p1", user_id: "u1", created_at: "2026-08-01T10:00:00Z" },
      { target_type: "post", target_id: "p1", user_id: "u2", created_at: "2026-08-01T10:01:00Z" },
      { target_type: "reply", target_id: "r1", user_id: "u2", created_at: "2026-08-01T11:05:00Z" },
    ],
  }));

  const asU1 = await getForumPost({ supabase: fake, id: "p1", userId: "u1" });
  assert.equal(asU1.body.post.support_count, 2);
  assert.equal(asU1.body.post.supported_by_me, true);
  assert.equal(asU1.body.replies[0].support_count, 1);
  assert.equal(asU1.body.replies[0].supported_by_me, false);

  const asU2 = await getForumPost({ supabase: fake, id: "p1", userId: "u2" });
  assert.equal(asU2.body.post.supported_by_me, true);
  assert.equal(asU2.body.replies[0].supported_by_me, true);
});

// #3451 · getForumPost: viewer_last_read_at er brugerens FORRIGE besøg —
// upåvirket af selve dette kald (routen sætter det nye tidspunkt separat,
// EFTER at have afventet getForumPost, se routes/api.js). Klienten bruger
// feltet til at beregne fold/scroll FØR den (visuelt) betragter tråden som
// læst.
test("getForumPost: viewer_last_read_at er null ved første besøg, ellers FORRIGE last_read_at", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1" })],
  }));

  const first = await getForumPost({ supabase: fake, id: "p1", userId: "u1" });
  assert.equal(first.body.viewer_last_read_at, null);

  await markForumThreadRead({ supabase: fake, userId: "u1", postId: "p1", now: new Date("2026-08-20T10:00:00Z") });
  const second = await getForumPost({ supabase: fake, id: "p1", userId: "u1" });
  assert.equal(second.body.viewer_last_read_at, "2026-08-20T10:00:00.000Z");

  // Endnu et besøg (ny markForumThreadRead simulerer routens side-effekt)
  // viser den NYE forrige værdi — getForumPost selv rykker aldrig tidspunktet.
  await markForumThreadRead({ supabase: fake, userId: "u1", postId: "p1", now: new Date("2026-08-21T10:00:00Z") });
  const third = await getForumPost({ supabase: fake, id: "p1", userId: "u1" });
  assert.equal(third.body.viewer_last_read_at, "2026-08-21T10:00:00.000Z");

  // En anden bruger, der aldrig har læst tråden, får stadig null.
  const asU2 = await getForumPost({ supabase: fake, id: "p1", userId: "u2" });
  assert.equal(asU2.body.viewer_last_read_at, null);
});

// #3517 · citér-svar: kompakt uddrag med forfatter, ALDRIG indhold fra et slettet svar.
test("getForumPost: citeret svar giver uddrag+forfatter, citeret SLETTET svar lækker aldrig indhold", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", user_id: "admin1", team_id: null })],
    forum_replies: [
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "Original point", deleted_at: null, quoted_reply_id: null },
      { id: "r2", seq: 2, created_at: "2026-08-01T12:00:00Z", post_id: "p1", user_id: "u2", team_id: "t2", body: "Agreed", deleted_at: null, quoted_reply_id: "r1" },
      { id: "r3", seq: 3, created_at: "2026-08-01T13:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "Secret", deleted_at: "2026-08-02T09:00:00Z", quoted_reply_id: null },
      { id: "r4", seq: 4, created_at: "2026-08-01T14:00:00Z", post_id: "p1", user_id: "u2", team_id: "t2", body: "Quoting removed", deleted_at: null, quoted_reply_id: "r3" },
    ],
  }));

  const result = await getForumPost({ supabase: fake, id: "p1", userId: "u1" });
  const [r1, r2, r4] = ["r1", "r2", "r4"].map((id) => result.body.replies.find((r) => r.id === id));
  assert.equal(r1.quoted, null);

  assert.equal(r2.quoted.id, "r1");
  assert.equal(r2.quoted.removed, false);
  assert.equal(r2.quoted.target, "reply");
  assert.equal(r2.quoted.excerpt, "Original point");
  assert.equal(r2.quoted.author.username, "alice");

  // r3 (den citerede kilde) er soft-deleted og er derfor slet ikke i replies-listen —
  // klienten kan ikke selv rekonstruere citatet, derfor SKAL backend shape det.
  assert.equal(result.body.replies.some((r) => r.id === "r3"), false);
  assert.deepEqual(r4.quoted, { id: "r3", removed: true, target: "reply" });
  assert.equal(JSON.stringify(r4).includes("Secret"), false);
});

// #5386 · citér aabningsindlaegget: samme uddrag+forfatter-shape som et
// svar-citat, men target: "post" (frontend hopper til traadens top, ikke til
// et svar) — og kan ALDRIG blive "removed": er post.deleted_at sat, 404'er
// hele getForumPost-kaldet, før nogen replies overhovedet shapes (se testen
// "getForumPost: 404 på ukendt og på slettet opslag" ovenfor).
test("getForumPost: citat af aabningsindlaegget shapes med target 'post', svar-citater target 'reply'", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", user_id: "admin1", team_id: null, body: "Opening statement" })],
    forum_replies: [
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "Original point", deleted_at: null, quoted_reply_id: null, quotes_post: false },
      { id: "r2", seq: 2, created_at: "2026-08-01T12:00:00Z", post_id: "p1", user_id: "u2", team_id: "t2", body: "Quoting the opener", deleted_at: null, quoted_reply_id: null, quotes_post: true },
    ],
  }));

  const result = await getForumPost({ supabase: fake, id: "p1", userId: "u1" });
  const [r1, r2] = ["r1", "r2"].map((id) => result.body.replies.find((r) => r.id === id));

  assert.equal(r1.quoted, null);

  assert.equal(r2.quoted.id, "p1");
  assert.equal(r2.quoted.removed, false);
  assert.equal(r2.quoted.target, "post");
  assert.equal(r2.quoted.excerpt, "Opening statement");
  assert.equal(r2.quoted.author.username, "dolmer");
});

// ── Opret opslag ────────────────────────────────────────────────────────────

test("createForumPost: validering af kategori/titel/body", async () => {
  const fake = createFakeSupabase(seedState());
  const base = { supabase: fake, userId: "u1", teamId: "t1" };
  assert.equal((await createForumPost({ ...base, category: "nope", title: "T", body: "B" })).body.errorCode, "forum_invalid_category");
  // #4492: "archive" er et visnings-filter, aldrig en gyldig kategori at poste i.
  assert.equal((await createForumPost({ ...base, category: "archive", title: "T", body: "B" })).body.errorCode, "forum_invalid_category");
  assert.equal((await createForumPost({ ...base, category: "general", title: "  ", body: "B" })).body.errorCode, "forum_title_required");
  assert.equal((await createForumPost({ ...base, category: "general", title: "x".repeat(121), body: "B" })).body.errorCode, "forum_title_too_long");
  assert.equal((await createForumPost({ ...base, category: "general", title: "T", body: "" })).body.errorCode, "forum_body_required");
  assert.equal((await createForumPost({ ...base, category: "general", title: "T", body: "x".repeat(4001) })).body.errorCode, "forum_body_too_long");
  assert.equal(fake.state.forum_posts.length, 0);
});

test("createForumPost: alle kategorier accepteres (#4492 + #4818: admin når roadmap er med)", async () => {
  const fake = createFakeSupabase(seedState());
  for (const category of FORUM_CATEGORIES) {
    const result = await createForumPost({
      supabase: fake, userId: "u1", teamId: "t1", isAdmin: true, category, title: `Post in ${category}`, body: "Body",
    });
    assert.equal(result.status, 200, category);
  }
  assert.equal(fake.state.forum_posts.length, FORUM_CATEGORIES.length);
});

// #4818 (ejer-direktiv 4/9 + afklaring 8/9): roadmap-kategorien tager kun
// tråde fra ejeren; alle andre kategorier er uændret åbne, og SVAR er aldrig
// begrænset ("kun jeg opretter, alle svarer").
test("forumCategoryPostRole/canCreateForumThread: generel regel, ikke et bruger-id", () => {
  assert.equal(forumCategoryPostRole("roadmap"), "admin");
  assert.equal(forumCategoryPostRole("general"), "everyone");
  assert.equal(forumCategoryPostRole("archive"), "everyone");
  assert.equal(canCreateForumThread("roadmap", { isAdmin: true }), true);
  assert.equal(canCreateForumThread("roadmap", { isAdmin: false }), false);
  // Fail closed: alt der ikke er eksplicit true tæller som ikke-admin.
  assert.equal(canCreateForumThread("roadmap"), false);
  assert.equal(canCreateForumThread("roadmap", { isAdmin: "admin" }), false);
  assert.equal(canCreateForumThread("general", { isAdmin: false }), true);
});

test("createForumPost: #4818 roadmap er admin-only (403, intet opslag), resten uændret", async () => {
  const fake = createFakeSupabase(seedState());
  const base = { supabase: fake, userId: "u1", teamId: "t1", title: "Where the game is going", body: "Body" };

  const denied = await createForumPost({ ...base, isAdmin: false, category: "roadmap" });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errorCode, "forum_category_admin_only");
  assert.equal(fake.state.forum_posts.length, 0);

  // Rollen mangler helt (fx fejlet rolle-opslag i ruten) → stadig afvist.
  const missingRole = await createForumPost({ ...base, category: "roadmap" });
  assert.equal(missingRole.status, 403);
  assert.equal(fake.state.forum_posts.length, 0);

  // Gaten rammer FØR indholdsvalideringen, så grunden er den rigtige.
  const emptyTitle = await createForumPost({ ...base, isAdmin: false, category: "roadmap", title: "  " });
  assert.equal(emptyTitle.body.errorCode, "forum_category_admin_only");

  const allowed = await createForumPost({ ...base, isAdmin: true, category: "roadmap" });
  assert.equal(allowed.status, 200);
  assert.equal(fake.state.forum_posts[0].category, "roadmap");

  // Ingen anden kategori er blevet låst som sidegevinst.
  const stillOpen = await createForumPost({ ...base, isAdmin: false, category: "general" });
  assert.equal(stillOpen.status, 200);
});

test("createForumReply: #4818 alle må svare i roadmap-tråde", async () => {
  const state = seedState();
  state.forum_posts.push(post({ id: "roadmap-1", category: "roadmap", user_id: "admin-1" }));
  const fake = createFakeSupabase(state);
  const result = await createForumReply({
    supabase: fake, postId: "roadmap-1", userId: "u1", teamId: "t1", body: "Looking forward to this",
  });
  assert.equal(result.status, 200);
  assert.equal(fake.state.forum_replies.filter((r) => r.post_id === "roadmap-1").length, 1);
});

test("createForumPost: almindelig spiller kan oprette; poll kræver admin (403, intet opslag)", async () => {
  const fake = createFakeSupabase(seedState());
  const ok = await createForumPost({
    supabase: fake, userId: "u1", teamId: "t1", category: "feedback_ideas", title: " My idea ", body: " Body ",
  });
  assert.equal(ok.status, 200);
  assert.equal(fake.state.forum_posts.length, 1);
  assert.equal(fake.state.forum_posts[0].title, "My idea");
  assert.equal(fake.state.forum_posts[0].user_id, "u1");

  const denied = await createForumPost({
    supabase: fake, userId: "u1", teamId: "t1", isAdmin: false,
    category: "general", title: "Sneaky poll", body: "B", pollOptions: ["A", "B"],
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errorCode, "forum_poll_admin_only");
  // Stille scope-klip (opslag uden poll) ville skjule fejlen — intet opslag oprettes.
  assert.equal(fake.state.forum_posts.length, 1);
});

test("createForumPost: admin-poll oprettes med options i rækkefølge; ugyldige options afvises", async () => {
  const fake = createFakeSupabase(seedState());
  const invalid = await createForumPost({
    supabase: fake, userId: "admin1", isAdmin: true,
    category: "general", title: "Poll", body: "Vote!", pollOptions: ["Only one"],
  });
  assert.equal(invalid.body.errorCode, "forum_poll_invalid_options");

  const ok = await createForumPost({
    supabase: fake, userId: "admin1", isAdmin: true,
    category: "general", title: "Poll", body: "Vote!", pollOptions: [" Yes ", "No", ""],
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(fake.state.forum_poll_options.map((o) => [o.idx, o.label]), [[0, "Yes"], [1, "No"]]);
});

test("createForumPost: fejlet options-insert rydder opslaget op (intet halvt opslag)", async () => {
  const fake = createFakeSupabase(seedState(), { errors: { forum_poll_options: { insert: "boom" } } });
  await assert.rejects(() => createForumPost({
    supabase: fake, userId: "admin1", isAdmin: true,
    category: "general", title: "Poll", body: "Vote!", pollOptions: ["A", "B"],
  }));
  assert.equal(fake.state.forum_posts.length, 0);
});

// ── Svar ────────────────────────────────────────────────────────────────────

test("createForumReply: 404 på slettet opslag; ellers indsætter + genberegner reply_count/last_reply_at", async () => {
  const now = new Date("2026-08-03T10:00:00Z");
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "p1" }),
      post({ id: "p2", seq: 2, deleted_at: "2026-08-02T10:00:00Z" }),
    ],
  }));

  const gone = await createForumReply({ supabase: fake, postId: "p2", userId: "u1", body: "Hi" });
  assert.equal(gone.status, 404);

  const ok = await createForumReply({ supabase: fake, postId: "p1", userId: "u2", teamId: "t2", body: " Hi there ", now });
  assert.equal(ok.status, 200);
  assert.equal(ok.post.title, "First post");
  assert.equal(fake.state.forum_replies.length, 1);
  assert.equal(fake.state.forum_replies[0].body, "Hi there");
  assert.equal(fake.state.forum_posts[0].reply_count, 1);
  assert.equal(fake.state.forum_posts[0].last_reply_at, now.toISOString());
});

// #3517 · citér-svar: kun tilladt inden for SAMME tråd; returnerer forfatter-id
// til routens notifikation (aldrig selve UUID'en lækket til klienten — kun brugt
// server-side i api.js).
test("createForumReply: quotedReplyId skal høre til samme tråd, ellers 400; ellers gemmes den + quotedUserId returneres", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1" }), post({ id: "p2", seq: 2 })],
    forum_replies: [
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "Original", deleted_at: null, quoted_reply_id: null },
      { id: "r-other-thread", seq: 2, created_at: "2026-08-01T11:00:00Z", post_id: "p2", user_id: "u2", team_id: "t2", body: "Elsewhere", deleted_at: null, quoted_reply_id: null },
    ],
  }));

  const unknown = await createForumReply({ supabase: fake, postId: "p1", userId: "u2", body: "Hi", quotedReplyId: "nope" });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.errorCode, "forum_invalid_quote");

  const crossThread = await createForumReply({ supabase: fake, postId: "p1", userId: "u2", body: "Hi", quotedReplyId: "r-other-thread" });
  assert.equal(crossThread.status, 400);
  assert.equal(crossThread.body.errorCode, "forum_invalid_quote");
  assert.equal(fake.state.forum_replies.length, 2, "ingen af de afviste citater må have indsat et svar");

  const ok = await createForumReply({ supabase: fake, postId: "p1", userId: "u2", body: "I agree", quotedReplyId: "r1" });
  assert.equal(ok.status, 200);
  assert.equal(ok.quotedUserId, "u1");
  const insertedReply = fake.state.forum_replies.find((r) => r.body === "I agree");
  assert.equal(insertedReply.quoted_reply_id, "r1");
});

// #5386 · citér aabningsindlaegget: quoteOp erstatter quotedReplyId — mutex
// haandhaevet (begge sat = 400, intet svar indsat), og INGEN quotedUserId
// (ingen ekstra notifikation — trådejeren får allerede forum_thread_reply
// via routens almindelige svar-notifikation, se routes/api.js).
test("createForumReply: quoteOp citerer aabningsindlaegget, mutex med quotedReplyId (400), ingen quotedUserId", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", user_id: "u1" })],
    forum_replies: [
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "Original", deleted_at: null, quoted_reply_id: null },
    ],
  }));

  const both = await createForumReply({ supabase: fake, postId: "p1", userId: "u2", body: "Hi", quotedReplyId: "r1", quoteOp: true });
  assert.equal(both.status, 400);
  assert.equal(both.body.errorCode, "forum_invalid_quote");
  assert.equal(fake.state.forum_replies.length, 1, "det afviste dobbelt-citat må ikke have indsat et svar");

  const ok = await createForumReply({ supabase: fake, postId: "p1", userId: "u2", body: "Agreed with the opener", quoteOp: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.quotedUserId, null, "ingen ekstra notifikation — trådejeren får allerede forum_thread_reply");
  const inserted = fake.state.forum_replies.find((r) => r.body === "Agreed with the opener");
  assert.equal(inserted.quotes_post, true);
  assert.equal(inserted.quoted_reply_id, null);
});

// ── Poll-afstemning ─────────────────────────────────────────────────────────

test("voteForumPoll: option skal høre til opslaget; genafstemning overskriver (én stemme pr. bruger)", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1" }), post({ id: "p2", seq: 2 })],
    forum_poll_options: [
      { id: "o1", post_id: "p1", idx: 0, label: "Yes" },
      { id: "o2", post_id: "p1", idx: 1, label: "No" },
      { id: "oX", post_id: "p2", idx: 0, label: "Other poll" },
    ],
  }));

  const wrongPost = await voteForumPoll({ supabase: fake, postId: "p1", userId: "u1", optionId: "oX" });
  assert.equal(wrongPost.status, 404);
  assert.equal(wrongPost.body.errorCode, "forum_poll_option_not_found");

  assert.equal((await voteForumPoll({ supabase: fake, postId: "p1", userId: "u1", optionId: "o1" })).status, 200);
  assert.equal((await voteForumPoll({ supabase: fake, postId: "p1", userId: "u1", optionId: "o2" })).status, 200);
  assert.equal(fake.state.forum_poll_votes.length, 1);
  assert.equal(fake.state.forum_poll_votes[0].option_id, "o2");
});

// ── Rapportering ────────────────────────────────────────────────────────────

test("reportForumContent: validering + 404 på slettet target", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", deleted_at: "2026-08-02T10:00:00Z" })],
  }));
  assert.equal((await reportForumContent({ supabase: fake, reporterUserId: "u1", targetType: "meme", targetId: "p1" })).body.errorCode, "forum_invalid_target_type");
  assert.equal((await reportForumContent({ supabase: fake, reporterUserId: "u1", targetType: "post", targetId: "" })).body.errorCode, "forum_missing_id");
  assert.equal((await reportForumContent({ supabase: fake, reporterUserId: "u1", targetType: "post", targetId: "p1", reason: "Looks like spam" })).status, 404);
});

// #3452 (ejer-direktiv 6/8): rapport uden begrundelse — påkrævet, min. 10 tegn.
test("reportForumContent: begrundelse er påkrævet (min. 10 tegn)", async () => {
  const fake = createFakeSupabase(seedState({ forum_posts: [post({ id: "p1" })] }));
  const base = { supabase: fake, reporterUserId: "u1", targetType: "post", targetId: "p1" };
  assert.equal((await reportForumContent({ ...base })).body.errorCode, "forum_reason_required");
  assert.equal((await reportForumContent({ ...base, reason: "   " })).body.errorCode, "forum_reason_required");
  assert.equal((await reportForumContent({ ...base, reason: "too short" })).body.errorCode, "forum_reason_too_short");
  assert.equal((await reportForumContent({ ...base, reason: "x".repeat(501) })).body.errorCode, "forum_reason_too_long");
  assert.equal(fake.state.forum_reports.length, 0);
  const ok = await reportForumContent({ ...base, reason: "Spam links in every post" });
  assert.equal(ok.status, 200);
});

test("reportForumContent: idempotent pr. (reporter, target) — already=true anden gang, ingen dublet", async () => {
  const fake = createFakeSupabase(seedState({ forum_posts: [post({ id: "p1" })] }));
  const first = await reportForumContent({ supabase: fake, reporterUserId: "u1", targetType: "post", targetId: "p1", reason: "Spam links" });
  assert.equal(first.status, 200);
  assert.equal(first.body.already, false);

  const second = await reportForumContent({ supabase: fake, reporterUserId: "u1", targetType: "post", targetId: "p1", reason: "Still spam links" });
  assert.equal(second.body.already, true);
  assert.equal(fake.state.forum_reports.length, 1);
  assert.equal(fake.state.forum_reports[0].reason, "Still spam links");
});

// ── Opbakning (#3517: ÉN tæller, ingen emoji-palet) ─────────────────────────

test("toggleForumReaction: validering + 404 på ukendt/slettet mål", async () => {
  const fake = createFakeSupabase(seedState({ forum_posts: [post({ id: "p1" }), post({ id: "p2", seq: 2, deleted_at: "2026-08-02T10:00:00Z" })] }));
  assert.equal((await toggleForumReaction({ supabase: fake, targetType: "nope", targetId: "p1", userId: "u1" })).body.errorCode, "forum_invalid_reaction_target_type");
  assert.equal((await toggleForumReaction({ supabase: fake, targetType: "post", targetId: "", userId: "u1" })).body.errorCode, "forum_missing_id");
  assert.equal((await toggleForumReaction({ supabase: fake, targetType: "post", targetId: "unknown", userId: "u1" })).status, 404);
  assert.equal((await toggleForumReaction({ supabase: fake, targetType: "post", targetId: "p2", userId: "u1" })).status, 404);
});

// Kernekrav: toggle er idempotent — samme bruger/mål skifter mellem
// "bakket op" og "ikke bakket op", giver ALDRIG en dublet-række.
test("toggleForumReaction: toggle-idempotens — til, fra, til igen ændrer aldrig antal ud over 0/1", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1" })],
    forum_replies: [{ id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u2", team_id: "t2", body: "Reply", deleted_at: null, quoted_reply_id: null }],
  }));

  const on = await toggleForumReaction({ supabase: fake, targetType: "post", targetId: "p1", userId: "u1" });
  assert.equal(on.body.active, true);
  assert.equal(on.body.support_count, 1);
  assert.equal(fake.state.forum_reactions.length, 1);

  const off = await toggleForumReaction({ supabase: fake, targetType: "post", targetId: "p1", userId: "u1" });
  assert.equal(off.body.active, false);
  assert.equal(off.body.support_count, 0);
  assert.equal(fake.state.forum_reactions.length, 0);

  const onAgain = await toggleForumReaction({ supabase: fake, targetType: "post", targetId: "p1", userId: "u1" });
  assert.equal(onAgain.body.active, true);
  assert.equal(onAgain.body.support_count, 1);
  assert.equal(fake.state.forum_reactions.length, 1, "toggle må aldrig efterlade dubletter for samme (bruger, mål)");

  // Reaktion på et SVAR bruger samme kode-sti — target_type-adskillelsen holder.
  const replyOn = await toggleForumReaction({ supabase: fake, targetType: "reply", targetId: "r1", userId: "u1" });
  assert.equal(replyOn.body.active, true);
  assert.equal(replyOn.body.support_count, 1);
  assert.equal(fake.state.forum_reactions.length, 2, "post- og reply-opbakning fra samme bruger er to uafhængige rækker");
});

test("toggleForumReaction: to brugere der bakker op tæller uafhængigt af hinanden", async () => {
  const fake = createFakeSupabase(seedState({ forum_posts: [post({ id: "p1" })] }));
  await toggleForumReaction({ supabase: fake, targetType: "post", targetId: "p1", userId: "u1" });
  const secondUser = await toggleForumReaction({ supabase: fake, targetType: "post", targetId: "p1", userId: "u2" });
  assert.equal(secondUser.body.support_count, 2);
  assert.equal(fake.state.forum_reactions.length, 2);
});

// ── Admin: rapport-indbakke + moderation ────────────────────────────────────

test("listForumReports: opløser target-uddrag + rapportør, keyset-cursor", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", title: "Offensive title" })],
    forum_replies: [
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u2", team_id: null, body: "Rude reply", deleted_at: null },
    ],
    forum_reports: [
      { id: "rep1", seq: 1, created_at: "2026-08-03T10:00:00Z", reporter_user_id: "u1", target_type: "post", target_id: "p1", reason: "spam", status: "new", resolved_at: null },
      { id: "rep2", seq: 2, created_at: "2026-08-03T11:00:00Z", reporter_user_id: "u2", target_type: "reply", target_id: "r1", reason: null, status: "new", resolved_at: null },
    ],
  }));

  const result = await listForumReports({ supabase: fake });
  assert.deepEqual(result.items.map((r) => r.id), ["rep2", "rep1"]);
  assert.equal(result.items[0].reporter_username, "bob");
  assert.equal(result.items[0].target.excerpt, "Rude reply");
  assert.equal(result.items[0].target.post_id, "p1");
  assert.equal(result.items[1].target.excerpt, "Offensive title");

  const page1 = await listForumReports({ supabase: fake, limit: "1" });
  assert.equal(page1.next_cursor, 2);
});

test("resolveForumReport + setForumPostPinned: 404 på ukendt id, ellers opdateret", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1" })],
    forum_reports: [
      { id: "rep1", seq: 1, created_at: "2026-08-03T10:00:00Z", reporter_user_id: "u1", target_type: "post", target_id: "p1", reason: null, status: "new", resolved_at: null },
    ],
  }));

  assert.equal((await resolveForumReport({ supabase: fake, id: "nope", adminUserId: "admin1" })).status, 404);
  const resolved = await resolveForumReport({ supabase: fake, id: "rep1", adminUserId: "admin1" });
  assert.equal(resolved.status, 200);
  assert.equal(fake.state.forum_reports[0].status, "resolved");
  assert.equal(fake.state.forum_reports[0].resolved_by, "admin1");

  assert.equal((await setForumPostPinned({ supabase: fake, id: "p1", pinned: "yes" })).body.errorCode, "forum_invalid_pinned");
  const pinned = await setForumPostPinned({ supabase: fake, id: "p1", pinned: true });
  assert.equal(pinned.body.is_pinned, true);
  assert.equal(fake.state.forum_posts[0].is_pinned, true);
});

test("moveForumPost: 400 ved ukendt/archive-kategori, 404 på ukendt id, ellers flyttet", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", category: "general" })],
  }));

  assert.equal((await moveForumPost({ supabase: fake, id: "p1", category: "nope" })).body.errorCode, "forum_invalid_category");
  assert.equal((await moveForumPost({ supabase: fake, id: "p1", category: FORUM_ARCHIVE_FILTER })).body.errorCode, "forum_invalid_category");
  assert.equal((await moveForumPost({ supabase: fake, id: "nope", category: "transfers" })).status, 404);

  const moved = await moveForumPost({ supabase: fake, id: "p1", category: "transfers" });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.category, "transfers");
  assert.equal(fake.state.forum_posts[0].category, "transfers");
});

test("deleteForumPost: soft delete, idempotent 404 anden gang, auto-resolver åbne rapporter", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1" })],
    forum_reports: [
      { id: "rep1", seq: 1, created_at: "2026-08-03T10:00:00Z", reporter_user_id: "u1", target_type: "post", target_id: "p1", reason: null, status: "new", resolved_at: null },
    ],
  }));

  const ok = await deleteForumPost({ supabase: fake, id: "p1", adminUserId: "admin1" });
  assert.equal(ok.status, 200);
  assert.ok(fake.state.forum_posts[0].deleted_at);
  assert.equal(fake.state.forum_posts[0].deleted_by, "admin1");
  assert.equal(fake.state.forum_reports[0].status, "resolved");

  assert.equal((await deleteForumPost({ supabase: fake, id: "p1", adminUserId: "admin1" })).status, 404);
});

test("deleteForumReply: soft delete + genberegner postens reply_count", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", reply_count: 2 })],
    forum_replies: [
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u1", team_id: null, body: "One", deleted_at: null },
      { id: "r2", seq: 2, created_at: "2026-08-01T12:00:00Z", post_id: "p1", user_id: "u2", team_id: null, body: "Two", deleted_at: null },
    ],
  }));

  const ok = await deleteForumReply({ supabase: fake, id: "r1", adminUserId: "admin1" });
  assert.equal(ok.status, 200);
  assert.ok(fake.state.forum_replies[0].deleted_at);
  assert.equal(fake.state.forum_posts[0].reply_count, 1);
});

test("getForumReportCounts: tæller kun åbne rapporter", async () => {
  const fake = createFakeSupabase(seedState({
    forum_reports: [
      { id: "rep1", seq: 1, created_at: "2026-08-03T10:00:00Z", reporter_user_id: "u1", target_type: "post", target_id: "p1", reason: null, status: "new", resolved_at: null },
      { id: "rep2", seq: 2, created_at: "2026-08-03T11:00:00Z", reporter_user_id: "u2", target_type: "post", target_id: "p1", reason: null, status: "resolved", resolved_at: "2026-08-04T10:00:00Z" },
    ],
  }));
  assert.deepEqual(await getForumReportCounts({ supabase: fake }), { new: 1 });
});

// ── #4819 · billeder i indlæg ────────────────────────────────────────────────

const IMG = (path, extra = {}) => ({ path, width: 1600, height: 900, ...extra });

test("normalizeForumImages: tomt/udeladt felt bliver til et tomt array", () => {
  assert.deepEqual(normalizeForumImages(null, "u1"), { ok: true, images: [] });
  assert.deepEqual(normalizeForumImages(undefined, "u1"), { ok: true, images: [] });
  assert.deepEqual(normalizeForumImages([], "u1"), { ok: true, images: [] });
});

test("normalizeForumImages: accepterer op til 3 billeder i brugerens egen mappe", () => {
  const result = normalizeForumImages(
    [IMG("u1/a.webp"), IMG("u1/b.png"), IMG("u1/c.jpg")],
    "u1"
  );
  assert.equal(result.ok, true);
  assert.equal(result.images.length, FORUM_IMAGE_MAX_PER_POST);
  assert.deepEqual(result.images[0], { path: "u1/a.webp", width: 1600, height: 900 });
});

test("normalizeForumImages: afviser billede nummer fire", () => {
  const result = normalizeForumImages(
    [IMG("u1/a.webp"), IMG("u1/b.webp"), IMG("u1/c.webp"), IMG("u1/d.webp")],
    "u1"
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.equal(result.body.errorCode, "forum_too_many_images");
});

test("normalizeForumImages: en sti i en ANDEN brugers mappe afvises med 403", () => {
  const result = normalizeForumImages([IMG("u2/a.webp")], "u1");
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.equal(result.body.errorCode, "forum_image_not_owned");
});

test("normalizeForumImages: afviser fulde URL'er, traversal og forkerte filtyper", () => {
  for (const path of [
    "https://evil.example/x.png",
    "u1/../u2/a.webp",
    "u1/a.svg",
    "u1/a.html",
    "u1/",
    "/u1/a.webp",
    "a.webp",
  ]) {
    const result = normalizeForumImages([IMG(path)], "u1");
    assert.equal(result.ok, false, `burde afvise ${path}`);
  }
});

test("normalizeForumImages: afviser dubletter og ugyldige dimensioner", () => {
  assert.equal(normalizeForumImages([IMG("u1/a.webp"), IMG("u1/a.webp")], "u1").ok, false);
  assert.equal(normalizeForumImages([IMG("u1/a.webp", { width: 0 })], "u1").ok, false);
  assert.equal(normalizeForumImages([IMG("u1/a.webp", { height: -5 })], "u1").ok, false);
  assert.equal(normalizeForumImages([IMG("u1/a.webp", { width: 1.5 })], "u1").ok, false);
  assert.equal(normalizeForumImages([IMG("u1/a.webp", { width: 99999 })], "u1").ok, false);
  assert.equal(normalizeForumImages(["u1/a.webp"], "u1").ok, false);
  assert.equal(normalizeForumImages("u1/a.webp", "u1").ok, false);
});

test("shapeForumImages: null-kolonne (rækker fra før migrationen) bliver til []", () => {
  assert.deepEqual(shapeForumImages(null), []);
  assert.deepEqual(shapeForumImages(undefined), []);
  assert.deepEqual(shapeForumImages([{ path: "u1/a.webp", width: 800, height: 600 }]), [
    { path: "u1/a.webp", width: 800, height: 600 },
  ]);
});

test("createForumPost gemmer billederne, og en fremmed sti bliver til 403 uden indlæg", async () => {
  const fake = createFakeSupabase(seedState());
  const ok = await createForumPost({
    supabase: fake,
    userId: "u1",
    teamId: "t1",
    category: "general",
    title: "With images",
    body: "Look at this",
    images: [IMG("u1/a.webp")],
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(fake.state.forum_posts[0].images, [{ path: "u1/a.webp", width: 1600, height: 900 }]);

  const denied = await createForumPost({
    supabase: fake,
    userId: "u1",
    teamId: "t1",
    category: "general",
    title: "Stolen",
    body: "Not mine",
    images: [IMG("u2/a.webp")],
  });
  assert.equal(denied.status, 403);
  assert.equal(fake.state.forum_posts.length, 1);
});

test("createForumReply gemmer billederne paa svaret", async () => {
  const fake = createFakeSupabase(seedState({ forum_posts: [post({ id: "p1" })] }));
  const ok = await createForumReply({
    supabase: fake,
    postId: "p1",
    userId: "u2",
    body: "My screenshot",
    images: [IMG("u2/shot.png")],
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(fake.state.forum_replies[0].images, [{ path: "u2/shot.png", width: 1600, height: 900 }]);
});

test("getForumPost sender billederne med baade opslag og svar", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", images: [{ path: "u1/a.webp", width: 800, height: 600 }] })],
    forum_replies: [{
      id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u2",
      team_id: null, body: "Reply", deleted_at: null, quoted_reply_id: null,
      images: [{ path: "u2/b.webp", width: 400, height: 300 }],
    }],
  }));
  const res = await getForumPost({ supabase: fake, id: "p1", userId: "u1" });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.post.images, [{ path: "u1/a.webp", width: 800, height: 600 }]);
  assert.deepEqual(res.body.replies[0].images, [{ path: "u2/b.webp", width: 400, height: 300 }]);
});

/** fakeSupabase har ingen Storage-flade — den stubbes her. */
function withStorage(fake, removed) {
  return Object.assign(Object.create(Object.getPrototypeOf(fake)), fake, {
    storage: { from: () => ({ remove: async (paths) => { removed.push(...paths); return { error: null }; } }) },
  });
}

test("deleteForumImage fjerner billedet fra indlaegget og sletter filen", async () => {
  const removed = [];
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", images: [{ path: "u1/a.webp", width: 800, height: 600 }, { path: "u1/b.webp", width: 800, height: 600 }] })],
  }));
  const res = await deleteForumImage({
    supabase: withStorage(fake, removed),
    targetType: "post",
    targetId: "p1",
    path: "u1/a.webp",
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.images, [{ path: "u1/b.webp", width: 800, height: 600 }]);
  assert.deepEqual(fake.state.forum_posts[0].images, [{ path: "u1/b.webp", width: 800, height: 600 }]);
  assert.deepEqual(removed, ["u1/a.webp"]);
});

test("deleteForumImage: ukendt sti giver 404 og roerer ikke raekken", async () => {
  const removed = [];
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", images: [{ path: "u1/a.webp", width: 800, height: 600 }] })],
  }));
  const res = await deleteForumImage({
    supabase: withStorage(fake, removed),
    targetType: "post",
    targetId: "p1",
    path: "u1/nope.webp",
  });
  assert.equal(res.status, 404);
  assert.equal(res.body.errorCode, "forum_image_not_found");
  assert.equal(fake.state.forum_posts[0].images.length, 1);
  assert.deepEqual(removed, []);
});

test("deleteForumImage afviser ugyldigt maal", async () => {
  const fake = createFakeSupabase(seedState());
  assert.equal((await deleteForumImage({ supabase: fake, targetType: "team", targetId: "p1", path: "u1/a.webp" })).status, 400);
  assert.equal((await deleteForumImage({ supabase: fake, targetType: "post", targetId: "", path: "u1/a.webp" })).status, 400);
  assert.equal((await deleteForumImage({ supabase: fake, targetType: "post", targetId: "p1", path: "" })).status, 400);
});

// ── #5000 · Visningstal, seneste svars forfatter, indlaegstal på profilen ────

test("#5000 listForumPosts: view_count og seneste svars forfatter følger med trådlisten", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({
        id: "p1", seq: 1, user_id: "u1", team_id: "t1",
        reply_count: 2, view_count: 17,
        last_reply_at: "2026-08-02T09:00:00Z",
        last_reply_user_id: "u2", last_reply_team_id: "t2",
      }),
      // Tråd uden svar: last_reply_author skal være null, ikke trådens egen
      // forfatter gentaget.
      post({ id: "p2", seq: 2, user_id: "u1", team_id: "t1", view_count: 0 }),
    ],
  }));

  const result = await listForumPosts({ supabase: fake, userId: "u1", now: LIST_NOW });
  const p1 = result.items.find((i) => i.id === "p1");
  const p2 = result.items.find((i) => i.id === "p2");

  assert.equal(p1.view_count, 17);
  assert.deepEqual(p1.last_reply_author, {
    username: "bob", team_name: "Team Beta", team_id: "t2", division: 3,
  });
  assert.equal(p2.view_count, 0);
  assert.equal(p2.last_reply_author, null);
});

test("#5000 listForumPosts: manglende view_count falder til 0 (rækker fra før migrationen)", async () => {
  const withoutColumn = post({ id: "p1" });
  delete withoutColumn.view_count;
  const fake = createFakeSupabase(seedState({ forum_posts: [withoutColumn] }));
  const result = await listForumPosts({ supabase: fake, userId: "u1", now: LIST_NOW });
  assert.equal(result.items[0].view_count, 0);
  assert.equal(result.items[0].last_reply_author, null);
});

test("#5000 getForumPost: view_count er med i trådhovedet", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", view_count: 42 })],
  }));
  const result = await getForumPost({ supabase: fake, id: "p1", userId: "u1" });
  assert.equal(result.status, 200);
  assert.equal(result.body.post.view_count, 42);
});

test("#5000 createForumReply: sætter seneste svars forfatter/hold på tråden", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1" })],
  }));
  const result = await createForumReply({
    supabase: fake, postId: "p1", userId: "u2", teamId: "t2", body: "Første svar",
    now: new Date("2026-08-02T09:00:00Z"),
  });
  assert.equal(result.status, 200);
  assert.equal(fake.state.forum_posts[0].last_reply_user_id, "u2");
  assert.equal(fake.state.forum_posts[0].last_reply_team_id, "t2");
  assert.equal(fake.state.forum_posts[0].last_reply_at, "2026-08-02T09:00:00.000Z");
});

test("#5000 deleteForumReply: seneste svars forfatter heler tilbage til forrige svar, og til null når tråden tømmes", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [post({ id: "p1", reply_count: 2, last_reply_user_id: "u2", last_reply_team_id: "t2" })],
    forum_replies: [
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "One", deleted_at: null },
      { id: "r2", seq: 2, created_at: "2026-08-01T12:00:00Z", post_id: "p1", user_id: "u2", team_id: "t2", body: "Two", deleted_at: null },
    ],
  }));

  assert.equal((await deleteForumReply({ supabase: fake, id: "r2", adminUserId: "admin1" })).status, 200);
  assert.equal(fake.state.forum_posts[0].last_reply_user_id, "u1");
  assert.equal(fake.state.forum_posts[0].last_reply_team_id, "t1");
  // Tidsstemplet skal hele MED forfatteren: står det på det slettede svar,
  // viser trådlisten den rigtige forfatter ved siden af det forkerte tidspunkt.
  assert.equal(fake.state.forum_posts[0].last_reply_at, "2026-08-01T11:00:00Z");

  assert.equal((await deleteForumReply({ supabase: fake, id: "r1", adminUserId: "admin1" })).status, 200);
  assert.equal(fake.state.forum_posts[0].reply_count, 0);
  assert.equal(fake.state.forum_posts[0].last_reply_user_id, null);
  assert.equal(fake.state.forum_posts[0].last_reply_team_id, null);
  assert.equal(fake.state.forum_posts[0].last_reply_at, null);
});

test("#5000 recordForumThreadView: kalder RPC'en med post+bruger og returnerer det nye tal", async () => {
  const calls = [];
  const stub = {
    rpc(fn, args) {
      calls.push([fn, args]);
      return Promise.resolve({ data: 8, error: null });
    },
  };
  assert.equal(await recordForumThreadView({ supabase: stub, postId: "p1", userId: "u1" }), 8);
  assert.deepEqual(calls, [["record_forum_thread_view", { p_post_id: "p1", p_user_id: "u1" }]]);
});

test("#5000 recordForumThreadView: springer RPC'en over uden bruger/tråd og kaster ved DB-fejl", async () => {
  let called = 0;
  const stub = {
    rpc() {
      called += 1;
      return Promise.resolve({ data: null, error: { message: "boom" } });
    },
  };
  assert.equal(await recordForumThreadView({ supabase: stub, postId: "p1", userId: null }), null);
  assert.equal(await recordForumThreadView({ supabase: stub, postId: null, userId: "u1" }), null);
  assert.equal(called, 0);
  await assert.rejects(
    () => recordForumThreadView({ supabase: stub, postId: "p1", userId: "u1" }),
    /could not record thread view for p1: boom/
  );
});

test("#5000 getForumAuthorStats: tæller egne tråde + svar, ignorerer slettede og fremmede", async () => {
  const fake = createFakeSupabase(seedState({
    forum_posts: [
      post({ id: "p1", user_id: "u1" }),
      post({ id: "p2", user_id: "u1", deleted_at: "2026-08-05T10:00:00Z" }),
      post({ id: "p3", user_id: "u2" }),
    ],
    forum_replies: [
      { id: "r1", seq: 1, created_at: "2026-08-01T11:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "A", deleted_at: null },
      { id: "r2", seq: 2, created_at: "2026-08-01T12:00:00Z", post_id: "p1", user_id: "u1", team_id: "t1", body: "B", deleted_at: "2026-08-06T10:00:00Z" },
      { id: "r3", seq: 3, created_at: "2026-08-01T13:00:00Z", post_id: "p1", user_id: "u2", team_id: "t2", body: "C", deleted_at: null },
    ],
  }));

  assert.deepEqual(await getForumAuthorStats({ supabase: fake, userId: "u1" }), { posts: 1, replies: 1, total: 2 });
  assert.deepEqual(await getForumAuthorStats({ supabase: fake, userId: "u2" }), { posts: 1, replies: 1, total: 2 });
  // AI-hold har ingen brugerkonto — nul-objekt uden DB-opslag.
  assert.deepEqual(await getForumAuthorStats({ supabase: fake, userId: null }), { posts: 0, replies: 0, total: 0 });
});

// Ejer 4/10: en afstemning må have op til 10 svarmuligheder (fx 10 bud på minimumstid, #4714).
test("createForumPost: 10 svarmuligheder accepteres, 11 afvises", async () => {
  const ten = Array.from({ length: 10 }, (_, i) => `Option ${i + 1}`);
  const fake = createFakeSupabase(seedState());
  const ok = await createForumPost({
    supabase: fake, userId: "admin1", isAdmin: true,
    category: "general", title: "Poll", body: "Vote!", pollOptions: ten,
  });
  assert.equal(ok.status, 200);
  assert.equal(fake.state.forum_poll_options.length, 10);

  const tooMany = await createForumPost({
    supabase: createFakeSupabase(seedState()), userId: "admin1", isAdmin: true,
    category: "general", title: "Poll", body: "Vote!", pollOptions: [...ten, "Option 11"],
  });
  assert.equal(tooMany.body.errorCode, "forum_poll_invalid_options");
});
