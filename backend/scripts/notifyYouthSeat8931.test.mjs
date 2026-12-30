import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPglite, source } from "../lib/__fixtures__/trainingRaceSlot9248Schema.js";
import { deadlineProblem, formatRecipients, listCode, listEntries, onlyApproved, parseArgs, readApprovedList, saveList, sendNotices } from "./notifyYouthSeat8931.mjs";

const user = (n) => `00000000-0000-0000-0000-0000000000${String(n).padStart(2, "0")}`;
const recipient = (n, extra = {}) => ({ teamId: `team-${n}`, teamName: `Hold ${n}`, userId: user(n), title: "T", message: "a\n\nlinje\n\nb", squads: [{ squad: "junior" }], ...extra });

test("uden --send sker der intet, og --send kræver koden for ejerens liste", () => {
  assert.deepEqual(parseArgs([]), { send: false, approve: null });
  assert.deepEqual(parseArgs(["--send", "--approve=0123456789ab"]), { send: true, approve: "0123456789ab" });
  assert.throws(() => parseArgs(["--send"]), /kræver koden/);
  for (const argv of [["--sned"], ["--approve=0123456789ab"], ["--send", "--approve=kort"], ["--send", "--send"]]) assert.throws(() => parseArgs(argv), /Brug:/);
});

test("beskeden sendes ikke, hvis skiftet er flyttet, ukendt eller fristen er overskredet", () => {
  const now = new Date("2026-12-23T18:00:00Z");
  assert.equal(deadlineProblem({ plannedAt: new Date("2026-12-26T16:00:00Z"), now }), null);
  assert.match(deadlineProblem({ plannedAt: "2026-12-26T18:00:00Z", now }), /sæsonskiftet er sat til/);
  assert.match(deadlineProblem({ plannedAt: null, now }), /ukendt/);
  assert.match(deadlineProblem({ plannedAt: "2026-12-26T16:00:00Z", now: new Date("2026-12-26T16:00:00Z") }), /overskredet/);
});

test("kun hold på ejerens liste får beskeden, også når listen har ændret sig", () => {
  const dir = mkdtempSync(join(tmpdir(), "pladsbesked-"));
  const both = [{ squad: "u23" }, { squad: "junior" }];
  const shown = [recipient(1), recipient(2, { squads: both }), recipient(3), recipient(4)];
  const code = saveList(listEntries(shown), dir);
  assert.match(code, /^[0-9a-f]{12}$/);
  assert.equal(listCode(listEntries([...shown].reverse())), code, "rækkefølgen betyder intet");
  assert.notEqual(listCode(listEntries(shown.slice(1))), code);

  // Hold 1 har rettet op. Hold 2 mangler nu kun U23. Hold 3 er nu også ramt i U23. Hold 5 er nyt.
  const now = [recipient(2, { squads: [{ squad: "u23" }] }), recipient(3, { squads: both }), recipient(4), recipient(5)];
  const { recipients, added } = onlyApproved(now, readApprovedList(code, dir));
  assert.deepEqual(recipients.map((r) => r.teamId), ["team-2", "team-4"]);
  assert.deepEqual(added.map((r) => r.teamId), ["team-3", "team-5"]);

  writeFileSync(join(dir, `pladsbesked-${code}.json`), JSON.stringify(listEntries(now)));
  assert.throws(() => readApprovedList(code, dir), /passer ikke til koden/);
  assert.throws(() => readApprovedList("ffffffffffff", dir), /ENOENT/);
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
  const first = await sendNotices({ supabase, recipients });
  assert.deepEqual([first.delivered, first.already, first.failed.map((f) => `${f.teamId}: ${f.error}`)], [2, 0, ["team-2: forbindelsen røg"]]);

  failFor = null;
  const again = await sendNotices({ supabase, recipients: recipients.map((r) => ({ ...r, message: "nye tal" })) });
  assert.deepEqual([again.delivered, again.already, again.failed], [1, 2, []]);
  const { rows } = await db.query("SELECT user_id, type, count(*)::int AS n FROM public.notifications GROUP BY 1, 2 ORDER BY 1");
  assert.deepEqual(rows, [1, 2, 3].map((n) => ({ user_id: user(n), type: "admin_notice", n: 1 })));
});

test("oversigten viser hold, linjer og antal", () => {
  const lines = formatRecipients({ recipients: [recipient(1), recipient(2, { squads: [{ squad: "junior" }, { squad: "u23" }] })], withoutUser: ["x"] });
  assert.deepEqual(lines.slice(0, 4), ["Hold 1: T", "    a", "    linje", "    b"]);
  assert.match(lines.at(-2), /^Modtagere: 2 hold \(junior 2, U23 1, begge 1\)/);
  assert.match(lines.at(-1), /^1 hold har ingen bruger/);
});
