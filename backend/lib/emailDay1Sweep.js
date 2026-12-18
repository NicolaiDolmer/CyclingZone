// Day-1 nudge sweep (#2725, D1). Targets teams created 20-30h ago — a single
// hourly tick window wide enough that an hourly cron cadence never skips a
// team between ticks, narrow enough that it only fires once per team
// (dedupe_key = `day1:<userId>` is the hard guard against a repeat if the
// window is ever widened later).
//
// Same human-team filter as emailWelcomeSweep.js.
//
// Review fix (PR #2728): production data shows only ~1/3 of new teams have
// any race_results within 24h, so the D1 copy cannot unconditionally claim
// "your results are already on the board" — that would be an invented claim
// for up to 2/3 of recipients (house hard rule: no invented content in
// player-facing copy). Per team we check race_results existence (an
// exists-style lookup on race_results.team_id, which points directly at
// teams, no riders-join needed) and pass hasResults into buildDay1Email so
// it renders one of two truthful variants. The check sits inside the
// existing per-team try/catch, so a failed results lookup for one team is
// isolated exactly like any other per-team failure (counts as `failed`,
// does not block the rest of the sweep).
//
// #2853 v2 (2026-09-02): the #3310/#3912 per-race/per-stage deep link this
// lookup used to build (ordering by imported_at desc, selecting race_id +
// stage_number) is dropped along with it — the locked copy in
// docs/drafts/mailtekster-2853-v2-dolmer-2026-09-02.md's day1 variants both
// point the single CTA at the plain dashboard, so buildDay1Email no longer
// accepts a latestRaceId/latestStageNumber. The lookup is now a plain
// existence check (`.limit(1)` on `id`), one column instead of four.
//
// #2853 DA follow-up (2026-09-03): users.language is read alongside email
// and passed straight through to buildDay1Email; emailTemplates.js owns the
// actual copy selection ('da' -> Danish, anything else -> English).
//
// #8681 (season pause): a team created between two seasons has no race on its
// calendar, so the no-results copy ("your first race is on the calendar") was
// an invented claim for it. For a team without results the sweep now asks the
// question the dashboard's first-race card asks: is there a race this team can
// still pick a squad for, or a stage race under way that it rides? If not, it
// is a season pause, and buildDay1Email renders the pause variant with the
// next season's start date when one is known.
//
// Same source as the dashboard, read the same way:
//   - the races: the team's pool in the active season, not completed, at most
//     DASHBOARD_RACE_LIMIT (frontend/src/data/dashboardData.ts, readCore)
//   - the team's own entries in those races (same file, entriesQuery)
//   - the date: the earliest season with status "upcoming"
//     (backend/lib/firstRaceCardFlag.js, next_season_start)
// The rule itself, isSeasonPauseForTeam below, answers exactly what
// pickFirstRaceCardRace(...) === null answers in frontend/src/lib/
// firstRaceCardModel.js. The server cannot import that file (Railway builds
// from backend/ alone, railway.backendOnlyFiles.test.js), so the two are held
// together by a parity test in emailDay1Sweep.test.js that runs both over
// every combination of status, stages and entry. A pause lookup that fails
// counts as a failed team, like the results lookup: the sweep never guesses a
// variant, and the next hourly tick tries the team again.

import { fetchAllRows } from "./supabasePagination.js";
import { readEmailLoopStage } from "./emailLoopFlag.js";
import { sendLoopEmail } from "./emailService.js";
import { buildDay1Email } from "./emailTemplates.js";
import { unsubscribeUrlForStage, assertUnsubSecretForStage } from "./emailUnsubUrl.js";
import { createEmailFailureCollector, postPermanentFailureAlert } from "./emailOpsAlert.js";
import { recordEmailSweepRun } from "./emailHealthReport.js";
import { captureException } from "./sentry.js";
import { copenhagenDate } from "./copenhagenDate.js";

export const DAY1_WINDOW_MIN_MS = 20 * 60 * 60 * 1000;
export const DAY1_WINDOW_MAX_MS = 30 * 60 * 60 * 1000;

// The dashboard reads at most this many of the pool's races (dashboardData.ts).
export const DASHBOARD_RACE_LIMIT = 50;

/**
 * Is it a season pause for this team: no race it can still pick a squad for,
 * and no stage race under way that it rides? Pure. Mirrors
 * pickFirstRaceCardRace(...) === null (frontend/src/lib/firstRaceCardModel.js),
 * bound by the parity test in emailDay1Sweep.test.js.
 *
 * @param {object} p
 * @param {Array<{id?: string, status?: string|null, stages?: number|null, stages_completed?: number|null}>|null|undefined} p.races
 * @param {Set<string>|null|undefined} p.enteredRaceIds  races the team has entries in
 * @returns {boolean}
 */
export function isSeasonPauseForTeam({ races, enteredRaceIds }) {
  const entered = enteredRaceIds instanceof Set ? enteredRaceIds : new Set();
  for (const race of Array.isArray(races) ? races : []) {
    const view = raceView(race);
    if (view === "scheduled") return false; // not started: the squad can still be picked
    if (view === "live" && entered.has(race.id)) return false; // under way, and the team rides it
  }
  return true;
}

// Where a race stands, read from its row the way the dashboard reads it
// (frontend raceHubLogic.deriveRaceStatus): a stage race keeps status
// "scheduled" while it is under way, so the stage count decides.
function raceView(race) {
  const status = race?.status;
  if (status !== "scheduled") return status;
  const done = Number.isFinite(race.stages_completed) ? race.stages_completed : 0;
  const total = Number.isFinite(race.stages) && race.stages > 0 ? race.stages : 1;
  if (done >= total) return "completed";
  return done > 0 ? "live" : "scheduled";
}

// One pause reader per sweep run. The active season, each pool's races and
// the next season's start are the same for every team in the run, so they are
// read once and only when a team without results needs them; only the team's
// own entries are read per team. A failed read is not kept: it throws for
// that team, and the next team asks again.
// Today's calendar date in Copenhagen as YYYY-MM-DD (lib/copenhagenDate.js).
export { copenhagenDate };

function createSeasonPauseReader(supabase, now) {
  const today = copenhagenDate(now);
  let activeSeasonId; // undefined = not read yet, null = no single active season
  let nextSeasonStart; // undefined = not read yet, null = unknown
  const racesByPool = new Map();

  async function readActiveSeasonId() {
    if (activeSeasonId !== undefined) return activeSeasonId;
    const { data, error } = await supabase.from("seasons").select("id").eq("status", "active").limit(2);
    if (error) throw new Error(`active season lookup: ${error.message}`);
    // The dashboard reads the active season with .single(): anything but
    // exactly one active season is "no season", and then there are no races.
    activeSeasonId = (data || []).length === 1 ? data[0].id : null;
    return activeSeasonId;
  }

  async function readPoolRaces(poolId) {
    if (!poolId) return [];
    if (racesByPool.has(poolId)) return racesByPool.get(poolId);
    const seasonId = await readActiveSeasonId();
    if (!seasonId) return [];
    const { data, error } = await supabase
      .from("races")
      .select("id, status, stages, stages_completed")
      .eq("season_id", seasonId)
      .eq("league_division_id", poolId)
      .not("status", "eq", "completed")
      .order("name")
      .limit(DASHBOARD_RACE_LIMIT);
    if (error) throw new Error(`races lookup: ${error.message}`);
    racesByPool.set(poolId, data || []);
    return racesByPool.get(poolId);
  }

  async function readNextSeasonStart() {
    if (nextSeasonStart !== undefined) return nextSeasonStart;
    const { data, error } = await supabase
      .from("seasons")
      .select("start_date")
      .eq("status", "upcoming")
      .order("start_date", { ascending: true })
      .limit(1);
    if (error) throw new Error(`upcoming season lookup: ${error.message}`);
    const start = data?.[0]?.start_date ?? null;
    // An upcoming season whose start date has already passed (the season
    // change has not run yet) would make "the next season starts on <date>"
    // name a day in the past: then the mail is sent without the date.
    nextSeasonStart = start && String(start).slice(0, 10) >= today ? start : null;
    return nextSeasonStart;
  }

  /** @returns {Promise<{seasonPause: boolean, nextSeasonStart: string|null, activeSeason: boolean}>} */
  return async function readSeasonPause(team) {
    const races = await readPoolRaces(team.league_division_id);
    let seasonPause = isSeasonPauseForTeam({ races, enteredRaceIds: new Set() });
    // Only a stage race under way can still change the answer, and only if
    // the team rides it, so the entries are read only when the rule says
    // "pause" for a team with no entries at all.
    if (seasonPause && races.length > 0) {
      const { data, error } = await supabase
        .from("race_entries")
        .select("race_id")
        .eq("team_id", team.id)
        .in("race_id", races.map((race) => race.id))
        .order("race_id")
        .limit(1000);
      if (error) throw new Error(`race_entries lookup: ${error.message}`);
      const enteredRaceIds = new Set((data || []).map((entry) => entry.race_id));
      seasonPause = isSeasonPauseForTeam({ races, enteredRaceIds });
    }
    // #8681 (kontrol 18/12): uden én aktiv sæson træner ingen, så pausens løfte om daglig
    // træning er ikke sandt. Kalderen sender så ingen pausemail.
    const activeSeason = (await readActiveSeasonId()) != null;
    return { seasonPause, nextSeasonStart: seasonPause ? await readNextSeasonStart() : null, activeSeason };
  };
}

export async function runEmailDay1Sweep({
  supabase,
  now = new Date(),
  // #2853 (fund 8/9): stage frem for "aktiv ja/nej" — se emailWelcomeSweep.js.
  readStage = readEmailLoopStage,
  send = sendLoopEmail,
  unsubSecret = process.env.EMAIL_UNSUB_SECRET,
  sendWebhookFn = null,
  getOpsWebhookFn = null,
  recordRun = recordEmailSweepRun,
  captureExceptionFn = captureException,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  const stage = await readStage(supabase, "day1");
  if (stage === "off") return { candidates: 0, sent: 0, skipped: 0, failed: 0 };

  // ÉN fejl pr. koersel, ikke én pr. hold pr. tick (#2853, fund 8/9).
  assertUnsubSecretForStage(stage, unsubSecret);

  const minCreatedIso = new Date(now.getTime() - DAY1_WINDOW_MAX_MS).toISOString();
  const maxCreatedIso = new Date(now.getTime() - DAY1_WINDOW_MIN_MS).toISOString();

  const candidates = await fetchAllRows(() =>
    supabase
      .from("teams")
      .select("id, name, user_id, created_at, league_division_id")
      .eq("is_ai", false)
      .eq("is_bank", false)
      .eq("is_frozen", false)
      .eq("is_test_account", false)
      .gte("created_at", minCreatedIso)
      .lte("created_at", maxCreatedIso)
      .not("user_id", "is", null)
      .order("created_at")
  );

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const failureCollector = createEmailFailureCollector();
  const readSeasonPause = createSeasonPauseReader(supabase, now);
  // Ejer 4/12 (#8681): næste sæsons dato skal altid være kendt. Går en pausemail ud uden
  // dato (ingen kommende sæson, ingen dato eller en passeret dato), er det en fejl, der
  // meldes til Sentry én gang pr. kørsel, så datoen bliver sat (kontrol 18/12).
  let sentWithoutDate = 0;

  for (const team of candidates) {
    try {
      const { data: userRow, error } = await supabase
        .from("users").select("email, language").eq("id", team.user_id).maybeSingle();
      if (error) throw new Error(`users lookup: ${error.message}`);
      if (!userRow?.email) { skipped += 1; continue; }

      const { data: resultRows, error: resultsError } = await supabase
        .from("race_results")
        .select("id")
        .eq("team_id", team.id)
        .limit(1);
      if (resultsError) throw new Error(`race_results lookup: ${resultsError.message}`);
      const hasResults = (resultRows || []).length > 0;

      // #8681: a team with results gets the results mail whatever the calendar
      // says, so the pause is only read for a team without any.
      const { seasonPause, nextSeasonStart, activeSeason } = hasResults
        ? { seasonPause: false, nextSeasonStart: null, activeSeason: true }
        : await readSeasonPause(team);
      // Pausemailen lover daglig træning, der tæller i den nye sæson. Uden aktiv sæson er
      // det ikke sandt, og der er ingen anden sand dag 1-mail: holdet får ingen (kontrol 18/12).
      if (seasonPause && !activeSeason) { skipped += 1; continue; }

      const unsubscribeUrl = unsubscribeUrlForStage({ userId: team.user_id, secret: unsubSecret, stage });
      const { subject, html, text } = buildDay1Email({
        teamName: team.name, hasResults, seasonPause, nextSeasonStart, unsubscribeUrl, language: userRow.language,
      });
      // En mail med dato må ikke sendes igen, efter datoen er passeret (kontrol 18/12): et
      // gensend gemmer derfor også mailen uden dato, som bruges fra dagen efter startdatoen.
      const retryFallback = seasonPause && nextSeasonStart
        ? {
          validThrough: String(nextSeasonStart).slice(0, 10),
          ...buildDay1Email({
            teamName: team.name, hasResults, seasonPause, nextSeasonStart: null, unsubscribeUrl, language: userRow.language,
          }),
        }
        : null;
      const result = await send({
        supabase,
        userId: team.user_id,
        teamId: team.id,
        type: "day1",
        dedupeKey: `day1:${team.user_id}`,
        to: userRow.email,
        subject,
        html,
        text,
        unsubscribeUrl,
        stage,
        failureCollector,
        ...(retryFallback ? { retryFallback } : {}),
      });
      if (result?.status === "sent" || result?.status === "dry_run") {
        sent += 1;
        if (seasonPause && !nextSeasonStart) sentWithoutDate += 1;
      } else skipped += 1;
    } catch (err) {
      failed += 1;
      console.error(`  ❌ day1-email fejlede for hold ${team.id}:`, err?.message || err);
      captureExceptionFn(err, {
        tags: { cron: "email-day1" },
        extra: { teamId: team.id, userId: team.user_id },
      });
    }
  }

  if (sentWithoutDate > 0) {
    captureExceptionFn(
      new Error(`day1 season-pause mail sent without a date to ${sentWithoutDate} team(s): the next season start date is missing or has passed`),
      { tags: { cron: "email-day1", reason: "next-season-date-missing" }, extra: { teams: sentWithoutDate } },
    );
  }

  // ÉN samlet ops-alarm for koerslen (#2853) + tal til sundhedsrapporten.
  // Fund 8/9 (review-runde 2): alarmen SKAL ligge i try/catch (samme
  // moenster som emailRetrySweep.js's dead-alarm) -- ellers vaelter en
  // kastende ops-webhook sweepen FOER recordRun naar at logge koerslen.
  try {
    await postPermanentFailureAlert({ collector: failureCollector, sweep: "email-day1", now, sendWebhookFn, getOpsWebhookFn });
  } catch (err) {
    // best-effort: de permanente fejl staar ALLEREDE i Sentry og i
    // email_log.error. En Discord-kanal der er nede maa ikke koste os
    // koerslens tal i sundhedsrapporten.
    console.error("[email:day1] ops-alarm fejlede:", err?.message || err);
  }
  await recordRun({ supabase, emailType: "day1", stage, candidates: candidates.length, sent, skipped, failed });

  return { candidates: candidates.length, sent, skipped, failed };
}
