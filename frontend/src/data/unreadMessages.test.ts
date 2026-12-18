import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// unreadMessages.ts importerer supabase-klienten, som kræver Vite-miljøet. Reglen
// prøves derfor gennem countInboxMessages, og koblingen læses i kilden.
import { countInboxMessages, INBOX_LIMIT, type InboxRow } from "../lib/inboxDigests.ts";

const src = readFileSync(new URL("./unreadMessages.ts", import.meta.url), "utf8");
const layout = readFileSync(new URL("../components/Layout.jsx", import.meta.url), "utf8");

test("menuens tal og Indbakken bruger samme optælling og samme udsnit", () => {
  // Tallet vises straks som på main; den samlede optælling kommer bagefter (kontrol 6).
  assert.match(layout, /setUnread\(raw\);\s*const seq = \+\+unreadRefineSeq;\s*void countUnreadMessages\(userId, raw\)/);
  assert.doesNotMatch(layout, /setUnread\(await fetchUnreadCount/);
  assert.match(src, /\.limit\(INBOX_LIMIT\)/);
  assert.match(src, /return unreadAsMessages\(unreadRows, /);
  assert.equal(INBOX_LIMIT, 200);
  const page = readFileSync(new URL("../pages/NotificationsPage.jsx", import.meta.url), "utf8");
  assert.match(page, /\.limit\(200\)/);
  assert.match(page, /countInboxMessages\(notifications, digestOptions\)/);
});

test("to ulæste rækker i én linje er én ulæst besked", () => {
  const created_at = "2026-12-16T18:00:00Z";
  const rows: InboxRow[] = [
    { id: "a", type: "academy_signed", related_id: "r1", created_at, metadata: { messageCode: "notif.academySigned.message", riderName: "Ada", contractEndSeason: 6 } },
    { id: "b", type: "contract_expiring", related_id: "r1", created_at, metadata: { messageParams: { rider: "Ada", season: 6 } } },
    { id: "c", type: "board_update", created_at },
  ];
  assert.equal(countInboxMessages(rows, { academy: true }).unread, 2);
});
