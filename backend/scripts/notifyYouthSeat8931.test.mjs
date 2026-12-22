import test from "node:test";
import assert from "node:assert/strict";
import { openPglite, source } from "../lib/__fixtures__/trainingRaceSlot9248Schema.js";
import { deadlineProblem, formatRecipients, parseArgs, sendNotices } from "./notifyYouthSeat8931.mjs";

const user = (n) => `00000000-0000-0000-0000-0000000000${String(n).padStart(2, "0")}`;
const recipient = (n, extra = {}) => ({ teamId: `team-${n}`, teamName: `Hold ${n}`, userId: user(n), title: "T", message: "a\n\nlinje\n\nb", squads: [{ squad: "junior" }], ...extra });

test("uden --send sker der intet, og --send kræver ejerens antal", () => {
  assert.deepEqual(parseArgs([]), { send: false, max: null });
  assert.deepEqual(parseArgs(["--send", "--max=12"]), { send: true, max: 12 });
  assert.throws(() => parseArgs(["--send"]), /kræver --max=N/);
  assert.throws(() => parseArgs(["--sned"]), /Brug:/);
});

test("beskeden sendes ikke, hvis skiftet er flyttet, ukendt eller fristen er overskredet", () => {
  const now = new Date("2026-12-23T18:00:00Z");
  assert.equal(deadlineProblem({ plannedAt: new Date("2026-12-26T16:00:00Z"), now }), null);
  assert.match(deadlineProblem({ plannedAt: "2026-12-26T18:00:00Z", now }), /sæsonskiftet er sat til/);
  assert.match(deadlineProblem({ plannedAt: null, now }), /ukendt/);
  assert.match(deadlineProblem({ plannedAt: "2026-12-26T16:00:00Z", now: new Date("2026-12-26T16:00:00Z") }), /overskredet/);
});

test("flere modtagere, end ejeren har sagt ja til: intet sendes", async () => {
  let calls = 0;
  await assert.rejects(sendNotices({ supabase: {}, recipients: [recipient(1), recipient(2)], max: 1, notify: async () => { calls += 1; } }), /2 modtagere, men ejeren har sagt ja til 1/);
  assert.equal(calls, 0);
});

test("højst én besked pr. hold, også når afsendelsen fejler midtvejs, og tallene ændrer sig før næste kørsel", async (t) => {
  const db = await openPglite(t);
  await db.exec(`CREATE TABLE IF NOT EXISTS public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, type text NOT NULL,
    title text NOT NULL, message text NOT NULL, related_id uuid, metadata jsonb, created_at timestamptz DEFAULT now());
    ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS season_cutover_key text;`);
  // Driftens egen liste over beskedtyper og driftens egen nøgle, læst fra migrationerne.
  const types = (await source("2026-11-07-7792-roadmap-delivered-notification-type.sql")).match(/ALTER TABLE[^;]*ADD CONSTRAINT\s+notifications_type_check[^;]*;/i)[0];
  await db.exec(`ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check; ${types}`);
  const index = (await source("2026-12-08-9302-season-transition-indexes.sql")).match(/CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS notifications_season_cutover_once[\s\S]*?;/)[0];
  await db.exec(index.replace("CONCURRENTLY ", ""));
  for (const n of [1, 2, 3]) await db.query("INSERT INTO public.users(id, email, username) VALUES ($1, $2, $2)", [user(n), `hold${n}@example.test`]);
  let failFor = user(2);
  const supabase = { from: (table) => ({ upsert: (row, { onConflict, ignoreDuplicates }) => ({ select: async () => {
    assert.equal(table, "notifications");
    assert.equal(ignoreDuplicates, true);
    if (row.user_id === failFor) return { data: null, error: new Error("forbindelsen røg") };
    const columns = Object.keys(row);
    const { rows } = await db.query(`INSERT INTO public.notifications(${columns.join(",")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(",")})
      ON CONFLICT (${onConflict}) DO NOTHING RETURNING id`, Object.values(row));
    return { data: rows, error: null };
  } }) }) };
  const recipients = [recipient(1), recipient(2), recipient(3)];
  const first = await sendNotices({ supabase, recipients, max: 3 });
  assert.deepEqual([first.delivered, first.already, first.failed.map((f) => `${f.teamId}: ${f.error}`)], [2, 0, ["team-2: forbindelsen røg"]]);

  failFor = null;
  const again = await sendNotices({ supabase, recipients: recipients.map((r) => ({ ...r, message: "nye tal" })), max: 3 });
  assert.deepEqual([again.delivered, again.already, again.failed], [1, 2, []]);
  const { rows } = await db.query("SELECT user_id, type, count(*)::int AS n FROM public.notifications GROUP BY 1, 2 ORDER BY 1");
  assert.deepEqual(rows, [1, 2, 3].map((n) => ({ user_id: user(n), type: "admin_notice", n: 1 })));
});

test("oversigten viser hold, linjer og antal", () => {
  const lines = formatRecipients({ recipients: [recipient(1), recipient(2, { squads: [{ squad: "junior" }, { squad: "u23" }] })], withoutUser: ["x"] });
  assert.deepEqual(lines.slice(0, 2), ["Hold 1: T", "    linje"]);
  assert.match(lines.at(-2), /^Modtagere: 2 hold \(junior 2, U23 1, begge 1\)/);
  assert.match(lines.at(-1), /^1 hold har ingen bruger/);
});
