import test from "node:test";
import assert from "node:assert/strict";
import { pickNextSidebarDeadline, type SelectionReminderRace } from "./sidebarDeadline.ts";

const now = Date.parse("2026-12-01T10:00:00Z");
function race(id: string, deadline_at: string): SelectionReminderRace {
  return { id, name: id, deadline_at, hours_until: 1, entry_count: 2, target_size: 4, tone: "warning" };
}

test("the sidebar picks the earliest deadline still open, regardless of order", () => {
  const later = race("later", "2026-12-01T13:00:00Z");
  const expired = race("expired", "2026-12-01T10:00:00Z");
  const next = race("next", "2026-12-01T11:00:00Z");
  assert.equal(pickNextSidebarDeadline([later, expired, next], now), next);
  assert.equal(pickNextSidebarDeadline([expired], now), null);
  assert.equal(pickNextSidebarDeadline([], now), null);
});
