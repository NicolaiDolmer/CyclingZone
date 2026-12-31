import { randomBytes, randomUUID } from "node:crypto";
import { loadSingleActiveSeason } from "./activeSeasonLookup.js";
import { prepareExtraPoolAiTeams } from "./aiTeamGenerator.js";
import { fetchAllRows, fetchAllRowsChunkedIn } from "./supabasePagination.js";
import { withSupabaseRetry } from "./supabaseErrorNormalize.js";
import { prepareExtraSeniorPoolCalendar } from "./tierCalendarMaterializer.js";
import { getOpsWebhook, sendOpsWebhook } from "./discordNotifier.js";
import { markOwnerAlert } from "./ownerAlertRouting.js";
import { captureException } from "./sentry.js";

async function prepareSignupOverflow({ supabase, division, now, ordinaryPoolIds }) {
  const season = await loadSingleActiveSeason(supabase, { select: "id, number, start_date", tag: "smart-signup-overflow" });
  if (!season || !Array.isArray(ordinaryPoolIds) || ordinaryPoolIds.length === 0) {
    throw new Error("Cannot prepare an overflow calendar without an ordinary pool and active season");
  }
  const ordinaryRaces = await fetchAllRows(() => supabase.from("races")
    .select("id, name, league_division_id, pool_race_id, race_class, race_type, stages, stages_completed, status, edition_year, game_day_start").eq("season_id", season.id)
    .in("league_division_id", ordinaryPoolIds).order("id"));
  const poolByRace = new Map(ordinaryRaces.map(({ id, league_division_id }) => [id, league_division_id]));
  const stages = await fetchAllRowsChunkedIn([...poolByRace.keys()], (ids) => supabase.from("race_stage_schedule")
    .select("race_id, stage_number, scheduled_at, game_day").in("race_id", ids)
    .order("race_id").order("stage_number"));
  const stageRows = stages.map((row) => ({ ...row, league_division_id: poolByRace.get(row.race_id) }));
  const poolsWithCalendars = [...new Set(stageRows.map(({ league_division_id }) => league_division_id))];
  const [calendar, aiTeams] = await Promise.all([
    prepareExtraSeniorPoolCalendar({ supabase, tier: division, season, races: ordinaryRaces, stageRows, ordinaryPoolIds: poolsWithCalendars, now }),
    prepareExtraPoolAiTeams(supabase, {
      tier: division, seasonNumber: season.number, now: now.toISOString(), seed: randomBytes(4).readUInt32LE(),
    }),
  ]);
  return { ...calendar, aiTeams };
}

async function sendSignupOpsAlerts(result, division) {
  const title = result.overflow_created
    ? "Smart signup opened an extra pool"
    : "Smart signup capacity is low";
  const url = await getOpsWebhook();
  if (!url) throw new Error("Missing signup ops webhook");
  const payload = markOwnerAlert({ embeds: [{
    title,
    description: `Division ${division}`,
  }] });
  await sendOpsWebhook(url, payload);
}

/**
 * p_user_id is the idempotency key for both transport retries and replanning.
 * The initial call uses the current pool state. A staged plan is expensive and
 * only prepared when all ordinary placements have been ruled out in the DB.
 */
export async function createSmartSignupTeam({
  supabase, userId, name, managerName, division, balance, sponsorIncome, now,
  prepareOverflow = prepareSignupOverflow, notifyOps = sendSignupOpsAlerts,
}) {
  let overflow = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const data = await withSupabaseRetry(async () => {
      const result = await supabase.rpc("smart_signup", {
        p_user_id: userId, p_name: name, p_manager_name: managerName, p_division: division,
        p_balance: balance, p_sponsor_income: sponsorIncome, p_now: now.toISOString(), p_overflow: overflow,
      });
      if (result.error) throw result.error;
      return result.data;
    });
    if (data?.low_capacity_alert || data?.overflow_created) {
      Promise.resolve().then(() => notifyOps(data, division)).catch((error) => {
        console.error("[smart-signup] ops alert failed:", error?.message);
        captureException(error, { tags: { component: "smart-signup-ops" } });
      });
    }
    if (data?.status === "placed" && data.team?.id && data.team.league_division_id != null) {
      return { team: data.team, created: data.created === true };
    }
    if (data?.status === "season_closing") {
      const error = new Error("Season end holds the overflow publication");
      error.code = "SMART_SIGNUP_SEASON_CLOSING";
      throw error;
    }
    if (data?.status !== "needs_overflow") throw new Error("Invalid smart signup result");
    if (attempt < 2) {
      overflow = await prepareOverflow({ supabase, division, now, ordinaryPoolIds: data.ordinary_pool_ids });
    }
  }
  throw new Error("Could not commit an overflow pool against the current calendar");
}

/**
 * A committed smart signup can be resumed by its next profile request. Only
 * the holder of the database claim runs its bootstrap or the starter heal.
 */
export async function withSmartSignupBootstrap({ supabase, teamId, run, complete }) {
  const token = randomUUID();
  const transition = (action) => withSupabaseRetry(async () => {
    const { data, error } = await supabase.rpc("smart_signup_bootstrap", {
      p_team_id: teamId, p_token: token, p_action: action,
    });
    if (error) throw error;
    return data;
  });
  try {
    const state = await transition("claim");
    if (state === "busy" || state === "complete") return { state };
    if (state !== "acquired") throw new Error("Invalid smart signup bootstrap claim result");

    const result = await run();
    if (complete) {
      if (await transition("complete") !== "complete") throw new Error("Smart signup bootstrap claim was lost");
      return { state: "complete", result, ran: true };
    }
    await transition("release");
    return { state: "released", result, ran: true };
  } catch (error) {
    try {
      await transition("release");
    } catch (releaseError) {
      captureException(releaseError, { tags: { component: "smart-signup-bootstrap-release" } });
    }
    throw error;
  }
}
