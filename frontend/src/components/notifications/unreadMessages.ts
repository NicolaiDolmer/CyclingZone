// #9514 · Menuens tal for ulæste beskeder, når ens beskeder er samlet: en
// samlet linje tæller som én, præcis som i Indbakken. Slukket kontakt, 0 eller 1
// ulæst: tallet er uændret, og der hentes intet ekstra.
import { supabase } from "../../lib/supabase.ts";
import { fetchPlayerFeatureFlags } from "../../lib/playerFeatureFlags.js";
import { digestOptionsFromFlags, INBOX_LIMIT, unreadAsMessages, type InboxRow } from "../../lib/inboxDigestGroups.ts";

export async function countUnreadMessages(userId: string, unreadRows: number): Promise<number> {
  if (unreadRows < 2) return unreadRows;
  const options = digestOptionsFromFlags(await fetchPlayerFeatureFlags());
  if (!Object.values(options).some(Boolean)) return unreadRows;
  const { data, error } = await supabase
    .from("notifications")
    .select("id, type, related_id, is_read, created_at, metadata")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(INBOX_LIMIT);
  if (error || !data) return unreadRows;
  return unreadAsMessages(unreadRows, data as unknown as InboxRow[], options);
}
