// #9514 · Indbakkens linjer: de samlede beskeder (inboxDigestGroups.ts) sammen med
// sidens øvrige bøtter (groupNotifications.js).
import { groupNotifications } from "./groupNotifications.js";
import { digestEntries, type DigestEntry, type InboxDigestOptions, type InboxRow } from "./inboxDigestGroups.ts";

export * from "./inboxDigestGroups.ts";

type PlainEntry =
  | { kind: "single"; notification: InboxRow }
  | { kind: "aggregate"; key: string; latest_at: string; items: InboxRow[]; digest?: undefined };
export type InboxEntry = PlainEntry | DigestEntry;

function latestAt(entry: InboxEntry): number {
  return Date.parse(entry.kind === "single" ? entry.notification.created_at : entry.latest_at) || 0;
}

/**
 * Indbakkens linjer, nyeste først. `visible` er sidens filter: en samlet linje
 * vises hel, så snart én af dens beskeder hører til filteret, så antal og navne
 * altid er rigtige.
 */
export function buildInboxEntries(
  rows: InboxRow[],
  options: InboxDigestOptions = {},
  visible: (row: InboxRow) => boolean = () => true,
): InboxEntry[] {
  const digests = digestEntries(rows ?? [], options);
  const folded = new Set(digests.flatMap((entry) => entry.items.map((item) => item.id)));
  const rest = (rows ?? []).filter((row) => !folded.has(row.id) && visible(row));
  const plain = groupNotifications(rest) as unknown as PlainEntry[];
  if (digests.length === 0) return plain;
  return [...plain, ...digests.filter((entry) => entry.items.some(visible))].sort((a, b) => latestAt(b) - latestAt(a));
}
