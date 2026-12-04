import { foldNameNordic } from "./pcmRiderMatcher.js";
import { fetchAllRows, fetchAllRowsKeyset } from "./supabasePagination.js";

// The UUID primary key lets each scan advance independently across deletion
// or insertion elsewhere in the table. The first and last ranges are open-ended.
const TEAM_BOOTSTRAP_ID_BOUNDARIES = Array.from({ length: 7 }, (_, index) =>
  ((index + 1) * 2).toString(16) + "0000000-0000-0000-0000-000000000000");

async function loadTeamBootstrapNames(supabase) {
  const ranges = await Promise.all([null, ...TEAM_BOOTSTRAP_ID_BOUNDARIES].map((lower, index) => {
    const upper = TEAM_BOOTSTRAP_ID_BOUNDARIES[index];
    return fetchAllRowsKeyset((after) => {
      let query = supabase.from("riders").select("id,firstname,lastname").order("id");
      if (upper) query = query.lt("id", upper);
      if (after) return query.gt("id", after);
      return lower ? query.gte("id", lower) : query;
    });
  }));
  return ranges.flat();
}

/** Load all existing names for the folded-name uniqueness check. */
export async function fetchExistingFoldedRiderNames(supabase, { forTeamBootstrap = false } = {}) {
  const riders = forTeamBootstrap
    ? await loadTeamBootstrapNames(supabase)
    : await fetchAllRows(() => supabase.from("riders").select("firstname,lastname").order("id"));
  return new Set(riders.map((rider) => foldNameNordic(rider.firstname + " " + rider.lastname)));
}
