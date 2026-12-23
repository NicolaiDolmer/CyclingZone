// #8592 · "Kun denne dag": et pas for én rytter (flere eller en gruppe) på én dato i den
// rullende uge. Ejerbeslutning 26/11 på #8592 (seks punkter) og #8819 (to svar plus Fable-dommens
// fire fund). Dommer-scenarier DO-1..DO-15: docs/audits/8592-kun-denne-dag-dommer-scenarier.md.
//
// Forrang (motor og prognose, samme funktion):
//   løb / binding / skade > træthedsgrænsen (medmindre valget er nyere, DO-10) > dato-valget
//   > rotation > ugeblok > ugedag > plan.
// Ugeplanen ændres aldrig; dato-valget bor i sin egen tabel (training_day_overrides) og
// gælder kun sin dato. Dagen efter læser motoren intet valg, og planen kører igen.
// Det virker for alle hold, også uden program (#8819, DO-11): uden program er planen den samme
// som i går, og valget erstatter den kun på datoen.
//
// #9173 (ejer 16/12, "A: gælder kun i dag"): et tryk på I dag for en rytter med program gemmes her
// for dagens dato, med sin indsats (Let/Mellem/Hård). Har spilleren kun valgt indsatsen, kører
// programmets egne pas på det niveau, også rotationens og ugeblokkens. Dagen kan ændres, til den er
// trænet. Scenarier ID-1..ID-47: docs/audits/9173-i-dag-vinder-i-dag-dommer-scenarier.md.
//
// Kontakt `training_day_override_8592` (off | beta | on), seedet off. Off = motoren læser
// kontakten, men aldrig tabellen, og API'et afviser skrivning med 409 feature_disabled.
import express from "express";
import { readFlagStage, readFlagStageStrict, evaluateFlagStage } from "./featureStage.js";
import { isProgramSession, programForSession } from "./trainingPrograms.js";
import { isV3OnlySession, isTrainingCatalogV3EnabledForViewer } from "./trainingCatalogV3.js";
import { applyFatigueRules } from "./trainingFatigueRules.ts";
import { effortForWrite, isEffortLevel } from "./trainingEffortLevels.js";
import { copenhagenDateString, copenhagenHour } from "./copenhagenTime.js";
import { fetchAllRows } from "./supabasePagination.js";
import { isTrainingDateDue, readTrainingMidnightFrom } from "./trainingMidnight.js";

export const TRAINING_DAY_OVERRIDE_FLAG_KEY = "training_day_override_8592";
export const DAY_OVERRIDE_TABLE = "training_day_overrides";
/** Den rullende uge: i morgen og seks dage mere (ejer punkt 5, "de næste 7 dage"). */
export const DAY_OVERRIDE_WINDOW_DAYS = 7;
/** Største antal ryttere i én skrivning (en hel trup er langt under). */
export const DAY_OVERRIDE_MAX_RIDERS = 60;
/** Hvor langt tilbage skærmen viser, hvordan valgene gik (efter datoen, #8819 fund 1). */
export const DAY_OVERRIDE_RECENT_DAYS = 7;
/** Rækkens `session`, når kun indsatsen er valgt (#9173). I koden er valgets `session` så null. */
export const LEVEL_ONLY_SESSION = "program";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

// ── Kontakten ─────────────────────────────────────────────────────────────

/** Viewerens svar (API'et): beta = kun beta-testere. Fejl = off (featureStage fail-safe). */
export async function isDayOverrideEnabled(supabase, { isBetaTester = false } = {}) {
  return evaluateFlagStage(await readFlagStage(supabase, TRAINING_DAY_OVERRIDE_FLAG_KEY, { fresh: true }), { isBetaTester });
}

/**
 * Motorens svar for holdet. Kan kontakten ikke læses, kaster kaldet (#8834 Fable punkt 1): et
 * "off ved læsefejl" ville lade planen køre og tabe spillerens valg i stilhed, så datoen prøves
 * igen i stedet. På beta kaster et fejlet ejer-opslag af samme grund, så datoen aldrig afregnes
 * halvt med og halvt uden valget.
 */
export async function isDayOverrideEnabledForTeam(supabase, teamId) {
  const stage = await readFlagStageStrict(supabase, TRAINING_DAY_OVERRIDE_FLAG_KEY);
  if (stage === true || stage === "on") return true;
  if (stage !== "beta") return false;
  const { data: team, error: teamError } = await supabase.from("teams").select("user_id").eq("id", teamId).maybeSingle();
  if (teamError) throw new Error(`training_day_override owner load (team ${teamId}): ${teamError.message ?? teamError}`);
  if (!team?.user_id) return false;
  const { data: user, error: userError } = await supabase.from("users").select("role, is_beta_tester").eq("id", team.user_id).maybeSingle();
  if (userError) throw new Error(`training_day_override owner beta load (team ${teamId}): ${userError.message ?? userError}`);
  return user?.role === "admin" || user?.is_beta_tester === true;
}

/**
 * #8834 Fable punkt 4: API'et afgør beta på samme måde som motoren, ud fra holdets ejer (admin
 * eller beta-tester), så en skærm aldrig tilbyder et valg, motoren ikke bruger, eller omvendt.
 * Fejl = off her: API'et afviser så skrivningen synligt (409), og intet valg gemmes.
 */
export async function isDayOverrideEnabledForRequest(supabase, req, isViewerBetaTester) {
  const teamId = req?.team?.id;
  if (!teamId) return isDayOverrideEnabled(supabase, { isBetaTester: await isViewerBetaTester(req) });
  try {
    return await isDayOverrideEnabledForTeam(supabase, teamId);
  } catch {
    // catch-ok: viewer-vejen er fail-safe off (afvist skrivning er synlig); motoren kaster selv.
    return false;
  }
}

// ── Datoerne ──────────────────────────────────────────────────────────────

export function addDaysYmd(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Dagsvælgerens datoer: i dag + 1 til og med i dag + 7 (DO-7). I dag vælges på I dag (#9173). */
export function overrideWindow(today) {
  return Array.from({ length: DAY_OVERRIDE_WINDOW_DAYS }, (_, i) => addDaysYmd(today, i + 1));
}

export function isOverrideDate(date, today) {
  return typeof date === "string" && YMD.test(date) && overrideWindow(today).includes(date);
}

/** #9173: et valg kan gemmes for i dag og for dagsvælgerens datoer. Fortiden og dag 8 afvises. */
export function isWritableOverrideDate(date, today) {
  return date === today || isOverrideDate(date, today);
}

// ── Motorens regel (ren) ──────────────────────────────────────────────────

/**
 * Datoens pas som (fokus, intensitet), via samme vej som en programcelle (programForSession).
 * Hvile bevarer rytterens fokus. Et pas kataloget ikke kan levere (fx et v3-pas med kataloget
 * slukket) giver null, og planen gælder.
 * #9173: `previousFocus` og `previousIntensity` er feltets pas efter programmet (ugedag, ugeblok
 * eller rotation). Har spilleren kun valgt indsatsen, kører netop det pas på det valgte niveau;
 * hvile og aktiv restitution er hele dage uden niveau og står (ID-3).
 */
export function overrideProgram({ override, previousFocus = null, previousIntensity = null, catalogV3 = false, effortLevels = false }) {
  if (!override) return null;
  if (override.session == null) {
    if (!effortLevels || !isEffortLevel(override.effort) || !previousIntensity) return null;
    return { focus: previousFocus, intensity: isEffortLevel(previousIntensity) ? override.effort : previousIntensity };
  }
  if (!isProgramSession(override.session)) return null;
  const chosen = programForSession(override.session, previousFocus, { catalogV3, effort: override.effort ?? null, effortLevels });
  return chosen?.ok ? { focus: chosen.focus, intensity: chosen.intensity } : null;
}

/**
 * DO-10 (ejer 26/11, #8819: nyeste information vinder). Valget går forud for træthedsgrænsen,
 * når spilleren traf det, mens grænsen synligt havde erstattet dagen (rækkens beats_fatigue_rule),
 * og valget faktisk kan køres. Ellers bestemmer grænsen, og feltet stemples "fatigue_rule".
 */
export function overrideBeatsFatigueRule(override, appliedProgram) {
  return !!(override?.beatsRule && appliedProgram);
}

/**
 * Markeringen på feltets kvittering (ejer punkt 4): hvad der skete med valget i netop dette felt.
 * "race" | "bound_rest" | "injured" | "unknown" | "unavailable" | "fatigue_rule" | "trained".
 */
export function overrideOutcome({ raced = false, boundRest = false, injured = false, unknown = false, fatigueRule = null, applied = true }) {
  if (unknown) return "unknown";
  if (raced) return "race";
  if (boundRest) return "bound_rest";
  if (injured) return "injured";
  if (!applied) return "unavailable";
  if (fatigueRule) return "fatigue_rule";
  return "trained";
}

export function overrideStamp({ override, ...facts }) {
  return {
    session: override.session, outcome: overrideOutcome(facts),
    ...(override.effort ? { effort: override.effort } : {}),
    ...(override.beatsRule ? { beats_fatigue_rule: true } : {}),
  };
}

// Det vigtigste, der tog valget, vinder sammendraget (samme rækkefølge som overrideOutcome).
const OUTCOME_RANK = ["unknown", "race", "bound_rest", "injured", "unavailable", "fatigue_rule"];

/**
 * Feltenes markeringer for én rytter på én dato → det, skærmen siger (#8819 fund 1):
 * { outcome, some } hvor outcome er "trained" eller det, der tog valget, og some = kun nogle felter.
 * Ingen markeringer = null.
 */
export function summarizeOverrideOutcomes(outcomes) {
  const list = (outcomes ?? []).filter((o) => typeof o === "string");
  if (list.length === 0) return null;
  const taken = list.filter((o) => o !== "trained");
  if (taken.length === 0) return { outcome: "trained", some: false };
  const outcome = OUTCOME_RANK.find((o) => taken.includes(o)) ?? taken[0];
  return { outcome, some: taken.length < list.length };
}

/**
 * DO-10: grænsens markering for i morgen, som spilleren ser den i dag (dagsvælgeren). Tallet er
 * aftenens prognose for i dag, som er morgendagens start; samme regel som motoren (felt 1).
 * Map(rider_id → { kind, fallback }). Uden prognose eller regler: tom.
 */
export function fatigueRuleMarksAhead({ today, rules }) {
  const out = new Map();
  if (!rules || !today?.available || !today.riders) return out;
  for (const [riderId, entry] of Object.entries(today.riders)) {
    const fatigue = Number(entry?.fatigue);
    if (entry?.fatigue == null || !Number.isFinite(fatigue)) continue;
    // Prøvepasset er et normalt pas, så enhver erstatning (let, restitution, hvile) slår igennem.
    const { stamp } = applyFatigueRules({
      program: { focus: "endurance", intensity: "normal" }, rule: rules.forRider(riderId),
      fatigueAtDateStart: fatigue, slotIndex: 0, rodeStagePreviousDate: (entry.raceSlots?.length ?? 0) > 0,
    });
    if (stamp) out.set(riderId, { kind: stamp.kind, fallback: stamp.fallback });
  }
  return out;
}

/**
 * #9173 ID-30 og ID-31: rytterne, hvor I dag viser, at grænsen har taget noget af dagens valg. Et nyt
 * valg efter den linje går forud for grænsen. Samme svar, som skærmen tegner linjen af.
 */
export function ridersLimitedToday(today) {
  return new Set(Object.entries(today?.riders ?? {})
    .filter(([, entry]) => entry?.dateOverride?.outcome === "fatigue_rule" || entry?.dateOverride?.limited === true).map(([id]) => id));
}

// ── Læsning ───────────────────────────────────────────────────────────────

const isTraining = (session) => isProgramSession(session) && session !== "rest" && session !== "recovery";

/**
 * Rækken → valget: { session, beatsRule, effort?, trainingBeforeRest? }. `session` er null, når kun
 * indsatsen er valgt (#9173). Et ukendt pas, eller 'program' uden indsats, er intet valg (null).
 */
function rowOverride(row) {
  const effort = isEffortLevel(row.effort) ? row.effort : null;
  const levelOnly = row.session === LEVEL_ONLY_SESSION;
  if (levelOnly ? !effort : !isProgramSession(row.session)) return null;
  return {
    session: levelOnly ? null : row.session, beatsRule: row.beats_fatigue_rule === true,
    ...(effort ? { effort } : {}),
    ...(row.session === "rest" && isTraining(row.training_before_rest) ? { trainingBeforeRest: row.training_before_rest } : {}),
  };
}

// 42703 (læsning) og PGRST204 (skrivning): kolonnerne fra #9173 findes først et par minutter efter
// udgivelsen (auto-migrate, #2642).
const isMissingColumn = (error) => error?.code === "42703" || error?.code === "PGRST204";
const ROW_COLUMNS = "rider_id, override_date, session, beats_fatigue_rule";

/** Holdets rækker, afgrænset af `where`. Uden kolonnerne fra #9173 har ingen række en indsats, og der læses uden dem. */
async function readRows({ supabase, teamId, where, label }) {
  // pagination-safe: one team roster on at most eight dates (UNIQUE team_id, rider_id, override_date).
  // schema-columns-ok: the table is created by database/2026-11-26-8592-training-day-overrides.sql, effort and training_before_rest by database/2026-12-22-9173-day-override-effort.sql (both post-merge); only read with the switch on.
  const read = (columns) => where(supabase.from(DAY_OVERRIDE_TABLE).select(columns).eq("team_id", teamId));
  let result = await read(`${ROW_COLUMNS}, effort, training_before_rest`);
  if (isMissingColumn(result.error)) result = await read(ROW_COLUMNS);
  if (result.error) throw new Error(`training day overrides${label}: ${result.error.message ?? result.error}`);
  return result.data ?? [];
}

/** Datoens valg for holdet: Map(rider_id → valget, se rowOverride). Fejl kaster (datoen prøves igen). */
export async function loadDateOverrides({ supabase, teamId, tickDate }) {
  const rows = await readRows({ supabase, teamId, label: ` (team ${teamId}, ${tickDate})`, where: (query) => query.eq("override_date", tickDate) });
  return new Map(rows.map((row) => [row.rider_id, rowOverride(row)]).filter(([, override]) => override));
}

/**
 * Motorens indgang. `gate` er kontaktens svar for holdet (læst i motorens fælles opslag): off =
 * intet opslag i tabellen, og motoren er præcis som før (DO-8). Ingen valg = null.
 */
export async function loadEngineDateOverrides({ supabase, teamId, tickDate, gate }) {
  if (!gate) return null;
  const map = await loadDateOverrides({ supabase, teamId, tickDate });
  return map.size ? map : null;
}

/** Holdets valg fra i dag og frem: Map(date → Map(rider_id → valget)). */
export async function loadWeekDateOverrides({ supabase, teamId, today }) {
  const rows = await readRows({
    supabase, teamId, label: ` week (team ${teamId})`,
    where: (query) => query.gte("override_date", today).lte("override_date", addDaysYmd(today, DAY_OVERRIDE_WINDOW_DAYS)),
  });
  const out = new Map();
  for (const row of rows) {
    const override = rowOverride(row);
    if (!override) continue;
    if (!out.has(row.override_date)) out.set(row.override_date, new Map());
    out.get(row.override_date).set(row.rider_id, override);
  }
  return out;
}

/**
 * DO-9 (#8819 fund 2): et valg fra en tidligere dato bevares, til datoen er gjort op for holdet
 * (training_date_work = complete). En dato, der stadig er pending eller partial, prøves igen
 * af motoren med datoens eget valg, så rækken må ikke forsvinde før.
 */
export async function deleteExpiredOverrides({ supabase, teamId, today }) {
  // pagination-safe: one roster x the few past dates still waiting (at most a week of rows).
  const { data: stale, error } = await supabase.from(DAY_OVERRIDE_TABLE).select("override_date")
    .eq("team_id", teamId).lt("override_date", today);
  if (error) throw new Error(`training day overrides cleanup read (team ${teamId}): ${error.message ?? error}`);
  const dates = [...new Set((stale ?? []).map((row) => row.override_date))];
  if (dates.length === 0) return;
  // pagination-safe: one team x a few dates (one row per season and date).
  const { data: work, error: workError } = await supabase.from("training_date_work").select("tick_date, status")
    .eq("team_id", teamId).in("tick_date", dates);
  if (workError) throw new Error(`training day overrides cleanup work (team ${teamId}): ${workError.message ?? workError}`);
  const byDate = new Map();
  for (const row of work ?? []) {
    if (!byDate.has(row.tick_date)) byDate.set(row.tick_date, []);
    byDate.get(row.tick_date).push(row.status);
  }
  // #8834 Fable punkt 3: en dato uden nogen training_date_work-række for holdet (holdet trænede
  // ikke den dato, fx uden for sæsonen) bliver aldrig "complete". Den ryddes, når den er ældre
  // end vinduet, så rækken ikke står for evigt. Datoer med pending/partial venter som før.
  // Fable-gentjek 27/11: kun når motoren beviseligt er forbi datoen (holdet har en arbejdsrække
  // på en SENERE dato). Står motoren stille, oprettes rækken dovent ved indhentning, og valget
  // skal da stadig bruges.
  const orphanBefore = addDaysYmd(today, -DAY_OVERRIDE_WINDOW_DAYS);
  const orphans = dates.filter((date) => !byDate.get(date)?.length && date < orphanBefore);
  let latestWork = null;
  if (orphans.length) {
    // pagination-safe: one row, the team's latest training date.
    const { data: latest, error: latestError } = await supabase.from("training_date_work").select("tick_date")
      .eq("team_id", teamId).order("tick_date", { ascending: false }).limit(1);
    if (latestError) throw new Error(`training day overrides cleanup latest (team ${teamId}): ${latestError.message ?? latestError}`);
    latestWork = latest?.[0]?.tick_date ?? null;
  }
  const settled = dates.filter((date) => {
    const statuses = byDate.get(date);
    if (!statuses?.length) return orphans.includes(date) && latestWork !== null && latestWork > date;
    return statuses.every((status) => status === "complete");
  });
  if (settled.length === 0) return;
  const { error: deleteError } = await supabase.from(DAY_OVERRIDE_TABLE).delete().eq("team_id", teamId).in("override_date", settled);
  if (deleteError) throw new Error(`training day overrides cleanup (team ${teamId}): ${deleteError.message ?? deleteError}`);
}

/**
 * #8819 fund 1 (efter datoen): sådan gik holdets valg de seneste dage, fra feltenes kvitteringer.
 * [{ date, riderId, session, effort?, outcome, some, beatsRule }], nyeste dato først. `session` er
 * null, når kun indsatsen var valgt (#9173).
 */
export async function loadRecentOverrideOutcomes({ supabase, teamId, today }) {
  const since = addDaysYmd(today, -DAY_OVERRIDE_RECENT_DAYS);
  // A full roster x seven dates x every field can pass PostgREST's 1000-row cap (Codex P2 on
  // #8834), so read every page in a stable order: the primary key after the date, so a rider's
  // fields on one date never split across pages.
  let data;
  try {
    data = await fetchAllRows(() => supabase.from("training_rider_ticks")
      .select("rider_id, season_id, tick_date, game_day, date_override:report->date_override")
      .eq("team_id", teamId).gte("tick_date", since).lt("tick_date", today)
      .not("report->date_override", "is", null)
      .order("tick_date", { ascending: false }).order("rider_id").order("season_id").order("game_day"));
  } catch (error) {
    throw new Error(`training day overrides recent (team ${teamId}): ${error?.message ?? error}`, { cause: error });
  }
  const byKey = new Map();
  for (const row of data ?? []) {
    const stamp = row.date_override;
    if (!stamp || typeof stamp !== "object") continue;
    const effort = isEffortLevel(stamp.effort) ? stamp.effort : null;
    if (!isProgramSession(stamp.session) && !(stamp.session == null && effort)) continue;
    const key = `${row.tick_date}:${row.rider_id}`;
    if (!byKey.has(key)) byKey.set(key, { date: row.tick_date, riderId: row.rider_id, session: null, beatsRule: false, outcomes: [] });
    const entry = byKey.get(key);
    // #9173 ID-24: et løb, der blev kørt tidligere på dagen, bærer valget fra dengang. Dagens valg er det, der trænede.
    if (entry.outcomes.length === 0 || stamp.outcome !== "race") {
      entry.session = stamp.session ?? null;
      if (effort) entry.effort = effort; else delete entry.effort;
    }
    entry.outcomes.push(stamp.outcome);
    if (stamp.beats_fatigue_rule === true) entry.beatsRule = true;
  }
  return [...byKey.values()].map(({ outcomes, ...entry }) => ({ ...entry, ...summarizeOverrideOutcomes(outcomes) }))
    .filter((entry) => entry.outcome)
    .sort((a, b) => b.date.localeCompare(a.date) || a.riderId.localeCompare(b.riderId));
}

const plainOverride = (o) => ({
  session: o.session,
  ...(o.effort ? { effort: o.effort } : {}),
  ...(o.trainingBeforeRest ? { trainingBeforeRest: o.trainingBeforeRest } : {}),
  ...(o.beatsRule ? { beatsRule: true } : {}),
});

/**
 * Ugens svar får datoens valg pr. rytter på hver dag (`dayOverrides`) og, for i morgen,
 * grænsens markering (`fatigueRuleAhead`, DO-10). Uden valg og markeringer: uændret.
 */
export function attachDayOverrides(week, byDate, { ruleMarks = null } = {}) {
  if (!week?.available || !Array.isArray(week.days)) return week;
  for (const day of week.days) {
    const map = byDate?.get(day.date);
    if (map?.size) day.dayOverrides = Object.fromEntries([...map].map(([id, o]) => [id, plainOverride(o)]));
  }
  if (ruleMarks?.size && week.days[1]) week.days[1].fatigueRuleAhead = Object.fromEntries(ruleMarks);
  return week;
}

// ── Skrivning (ren validering) ────────────────────────────────────────────

/**
 * Body → { ok, riderIds?, groupId?, date, session?, levelOnly } eller { ok:false, status, reason }.
 * #9173: for i dag kan en indsats følge med (`effort`), eller kun den skifte (`levelOnly`).
 */
export function parseOverrideWrite(body, { today, needSession = true }) {
  const date = body?.date;
  if (!isWritableOverrideDate(date, today)) return { ok: false, status: 400, reason: "invalid_date" };
  const groupId = typeof body?.groupId === "string" && body.groupId ? body.groupId : null;
  const riderIds = Array.isArray(body?.riderIds) ? [...new Set(body.riderIds.filter((id) => typeof id === "string" && id))] : [];
  if (!groupId && riderIds.length === 0) return { ok: false, status: 400, reason: "invalid_riders" };
  if (riderIds.length > DAY_OVERRIDE_MAX_RIDERS) return { ok: false, status: 400, reason: "invalid_riders" };
  const levelOnly = needSession && body?.levelOnly === true;
  if (needSession && date !== today && (levelOnly || body?.effort != null)) return { ok: false, status: 400, reason: "invalid_effort" };
  if (needSession && !levelOnly && !isProgramSession(body?.session)) return { ok: false, status: 400, reason: "invalid_session" };
  return { ok: true, date, groupId, riderIds, session: needSession && !levelOnly ? body.session : null, levelOnly };
}

/**
 * #9173: rytterens valg efter ét tryk. `before` er valget for datoen, før trykket. Det, trykket ikke
 * nævner, står: et tryk skifter træningen, indsatsen eller begge.
 *   · Kun indsatsen: den træning, der er valgt for i dag, beholdes, også hen over Hvile (ID-4 og
 *     ID-6). Er ingen valgt, er det programmets egne pas på det niveau (`session` null, ID-3).
 *   · Kun træningen (`effort` ikke sendt): den indsats, der er valgt for i dag, beholdes (ID-4).
 *     Er ingen valgt, eller sendes null, er det passets eget niveau.
 *   · Hvile og aktiv restitution har intet niveau. Hvile husker træningen fra før (ID-6).
 */
export function nextChoice({ session = null, levelOnly = false, effort, before = null }) {
  const kept = isTraining(before?.session) ? before.session : before?.trainingBeforeRest ?? null;
  const chosen = levelOnly ? kept : session;
  const level = effort === undefined ? before?.effort : effort;
  const wholeDay = chosen === "rest" || chosen === "recovery";
  return {
    session: chosen,
    ...(level && !wholeDay ? { effort: level } : {}),
    ...(chosen === "rest" && kept ? { trainingBeforeRest: kept } : {}),
  };
}

/** Valget → rækken (det modsatte af rowOverride). */
const overrideRow = ({ teamId, riderId, date, override, at }) => ({
  team_id: teamId, rider_id: riderId, override_date: date,
  session: override.session ?? LEVEL_ONLY_SESSION, effort: override.effort ?? null, training_before_rest: override.trainingBeforeRest ?? null,
  beats_fatigue_rule: override.beatsRule === true, updated_at: at,
});

// ── Ruterne: /api/training/programs/day-overrides ─────────────────────────

const PASS = (_req, _res, next) => next();
// Datoen er gjort op (samme to stadier som SETTLED_STATUSES i trainNow.js).
const SETTLED_STATUSES = new Set(["complete", "needs_reconciliation"]);

/**
 * `fatigueRuleAhead(req)` → Map(rider_id → markering): grænsens markering for i morgen,
 * som spilleren ser den lige nu i dagsvælgeren. Serveren afgør selv, om et valg er
 * truffet efter markeringen (DO-10); klienten sender intet om det.
 * `fatigueRuleToday(req)` → Set(rider_id): rytterne, hvor I dag lige nu viser, at grænsen har taget
 * noget af dagens valg (#9173, ID-30 og ID-31).
 * `planLock(kind)` → samme lås som de andre gem af dagens træning (trainNow.js).
 */
export function createDayOverrideRouter({
  supabase, requireAuth, isViewerBetaTester, writeLimiter = PASS, readLimiter = PASS, captureExceptionFn = () => {},
  clock = () => new Date(), fatigueRuleAhead = async () => new Map(), fatigueRuleToday = async () => new Set(),
  saveGuard = (_req, _res, next) => next(), // #9435 (valg A)
  planLock = () => PASS, // #9173: Træn nu låser også valget for i dag
}) {
  const router = express.Router();
  const today = () => copenhagenDateString(clock());
  const enabled = async (req) => isDayOverrideEnabledForRequest(supabase, req, isViewerBetaTester);
  const todayPlanLock = planLock("plan");

  /** Låsens afvisning som en værdi ({ status, body }), eller null, når dagens træning stadig kan ændres. */
  const planLockRefusal = (req) => new Promise((resolve, reject) => {
    const refusal = { status: 409, body: null };
    const res = { status(code) { refusal.status = code; return res; }, json(body) { refusal.body = body; resolve(refusal); return res; } };
    Promise.resolve(todayPlanLock(req, res, (err) => (err ? reject(err) : resolve(null)))).catch(reject);
  });

  /**
   * #9173 ID-34, ID-35 og ID-39: er i dag trænet med Træn nu, gjort op eller ved at blive regnet, ændrer et valg
   * intet mere. Uden reglen om kl. 24 regnes dagen fra kl. 20, hold for hold. Svarer afvisningen eller null.
   */
  async function todayClosed(req, date) {
    const now = clock();
    const [{ data, error }, midnightFrom] = await Promise.all([
      // pagination-safe: one team on one date (one row per season).
      supabase.from("training_date_work").select("tick_date, status").eq("team_id", req.team.id).eq("tick_date", date),
      readTrainingMidnightFrom(supabase),
    ]);
    if (error) throw new Error(`training day overrides date work (team ${req.team.id}): ${error.message ?? error}`);
    const trained = { status: 409, body: { error: "train_now_locked" } };
    if (data?.length && data.every((row) => SETTLED_STATUSES.has(row.status))) return trained;
    const locked = await planLockRefusal(req); // først: efter midnat siger den, at gårsdagen tælles op (ID-37)
    if (locked) return locked;
    return isTrainingDateDue({ tickDate: date, today: copenhagenDateString(now), hour: copenhagenHour(now), midnightFrom }) ? trained : null;
  }

  /** Skriver rækkerne. Uden kolonnerne fra #9173 gemmes kun et valg, der intet mister ved det; ellers en fejl. */
  async function writeRows(rows) {
    const save = (list) => supabase.from(DAY_OVERRIDE_TABLE).upsert(list, { onConflict: "team_id,rider_id,override_date" });
    let { error } = await save(rows);
    if (isMissingColumn(error) && rows.every((row) => row.session !== LEVEL_ONLY_SESSION && row.effort == null && row.training_before_rest == null)) {
      ({ error } = await save(rows.map(({ effort: _effort, training_before_rest: _training, ...row }) => row)));
    }
    if (error) throw new Error(error.message);
  }

  async function deleteRows(teamId, date, riderIds) {
    const { error } = await supabase.from(DAY_OVERRIDE_TABLE).delete().eq("team_id", teamId).eq("override_date", date).in("rider_id", riderIds);
    if (error) throw new Error(error.message);
  }

  /**
   * #9173 ID-39: ændrer valgene for i dag og spørger lige før og lige efter, om dagen er lukket. Blev
   * den trænet imens, sættes valgene fra før tilbage, og trykket afvises, så "Gemt" aldrig står over
   * en dag, der blev trænet uden valget. Svarer afvisningen eller null.
   */
  async function changeToday(req, { date, riderIds, before, change }) {
    const closed = await todayClosed(req, date);
    if (closed) return closed;
    await change();
    const late = await todayClosed(req, date);
    if (!late) return null;
    const had = riderIds.filter((id) => before.has(id));
    const added = riderIds.filter((id) => !before.has(id));
    if (had.length) await writeRows(had.map((id) => overrideRow({ teamId: req.team.id, riderId: id, date, override: before.get(id), at: clock().toISOString() })));
    if (added.length) await deleteRows(req.team.id, date, added);
    return late;
  }

  /** Rytternes valg for i dag, før trykket. */
  async function choicesToday(teamId, date, riderIds) {
    const wanted = new Set(riderIds);
    return new Map([...await loadDateOverrides({ supabase, teamId, tickDate: date })].filter(([id]) => wanted.has(id)));
  }

  async function ownRiderIds(teamId) {
    // pagination-safe: one team roster (senior + academy), far below the 1000-row cap.
    const { data, error } = await supabase.from("riders").select("id").eq("team_id", teamId).eq("is_retired", false);
    if (error) throw new Error(error.message);
    return new Set((data ?? []).map((row) => row.id));
  }

  async function groupMemberIds(teamId, groupId) {
    // pagination-safe: one group on one team.
    const { data, error } = await supabase.from("training_group_members").select("rider_id").eq("team_id", teamId).eq("group_id", groupId);
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => row.rider_id);
  }

  async function targets(req, parsed) {
    const own = await ownRiderIds(req.team.id);
    const ids = parsed.groupId ? await groupMemberIds(req.team.id, parsed.groupId) : parsed.riderIds;
    if (ids.length === 0) return { ok: false, status: 400, reason: "invalid_riders" };
    if (ids.some((id) => !own.has(id))) return { ok: false, status: 403, reason: "not_own_rider" };
    return { ok: true, ids };
  }

  router.get("/", requireAuth, readLimiter, async (req, res) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    try {
      if (!(await enabled(req))) return res.json({ enabled: false, overrides: [] });
      const now = today();
      await deleteExpiredOverrides({ supabase, teamId: req.team.id, today: now });
      const [byDate, recent] = await Promise.all([
        loadWeekDateOverrides({ supabase, teamId: req.team.id, today: now }),
        loadRecentOverrideOutcomes({ supabase, teamId: req.team.id, today: now }),
      ]);
      const overrides = [...byDate].flatMap(([date, map]) => [...map].map(([riderId, o]) => ({ riderId, date, ...plainOverride(o) })));
      res.json({ enabled: true, today: now, window: overrideWindow(now), overrides, recent });
    } catch (err) {
      captureExceptionFn(err);
      res.status(500).json({ error: err.message });
    }
  });

  // PUT body { riderIds?: string[], groupId?: string, date: "YYYY-MM-DD", session }, og for i dag også
  // { session, effort } eller { levelOnly: true, effort } (#9173, nextChoice).
  router.put("/", requireAuth, writeLimiter, saveGuard, async (req, res) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    try {
      if (!(await enabled(req))) return res.status(409).json({ error: "feature_disabled" });
      const now = today();
      const parsed = parseOverrideWrite(req.body, { today: now });
      if (!parsed.ok) return res.status(parsed.status).json({ error: parsed.reason });
      if (isV3OnlySession(parsed.session) && !(await isTrainingCatalogV3EnabledForViewer(supabase, () => isViewerBetaTester(req)))) {
        return res.status(400).json({ error: "invalid_session" });
      }
      const isToday = parsed.date === now;
      // Indsatsen følger sin egen kontakt (#7947). Slukket: passet på sit eget niveau, og kun indsats afvises.
      const effortWrite = isToday ? await effortForWrite(supabase, req.body?.effort) : { ok: true };
      const { effort } = effortWrite;
      if (!effortWrite.ok || (parsed.levelOnly && !effort)) return res.status(400).json({ error: "invalid_effort" });
      const target = await targets(req, parsed);
      if (!target.ok) return res.status(target.status).json({ error: target.reason });
      // DO-10: et valg truffet, mens grænsen synligt har erstattet dagen, går forud for grænsen. I
      // morgen viser dagsvælgeren markeringen, i dag viser I dag den på et valg, grænsen har taget
      // (#9173, ID-30 og ID-31); et nyt valg samme dag går stadig forud (ID-32). Længere ude: aldrig.
      const before = isToday ? await choicesToday(req.team.id, now, target.ids) : new Map();
      const limited = [...before.values()].some((o) => !o.beatsRule) ? await fatigueRuleToday(req) : new Set();
      const marks = parsed.date === addDaysYmd(now, 1) ? await fatigueRuleAhead(req) : new Map();
      const beatsRule = (riderId) => marks?.has(riderId) === true
        || (before.has(riderId) && (before.get(riderId).beatsRule || limited.has(riderId)));
      await deleteExpiredOverrides({ supabase, teamId: req.team.id, today: now });
      const at = clock().toISOString();
      const saved = target.ids.map((riderId) => ({
        riderId, override: { ...nextChoice({ ...parsed, effort, before: before.get(riderId) }), beatsRule: beatsRule(riderId) },
      }));
      const save = () => writeRows(saved.map((row) => overrideRow({ teamId: req.team.id, date: parsed.date, at, ...row })));
      const refused = isToday ? await changeToday(req, { date: now, riderIds: target.ids, before, change: save }) : await save();
      if (refused) return res.status(refused.status).json(refused.body);
      res.json({
        ok: true, date: parsed.date, session: parsed.session, riderIds: target.ids,
        beatsRuleRiderIds: saved.filter((row) => row.override.beatsRule).map((row) => row.riderId),
        overrides: saved.map((row) => ({ riderId: row.riderId, date: parsed.date, ...plainOverride(row.override) })),
      });
    } catch (err) {
      captureExceptionFn(err);
      res.status(500).json({ error: err.message });
    }
  });

  // DELETE body { riderIds?: string[], groupId?: string, date } ("Tilbage til planen", DO-6)
  router.delete("/", requireAuth, writeLimiter, saveGuard, async (req, res) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    try {
      if (!(await enabled(req))) return res.status(409).json({ error: "feature_disabled" });
      const now = today();
      const parsed = parseOverrideWrite(req.body, { today: now, needSession: false });
      if (!parsed.ok) return res.status(parsed.status).json({ error: parsed.reason });
      const target = await targets(req, parsed);
      if (!target.ok) return res.status(target.status).json({ error: target.reason });
      const remove = () => deleteRows(req.team.id, parsed.date, target.ids);
      const refused = parsed.date === now
        ? await changeToday(req, { date: now, riderIds: target.ids, before: await choicesToday(req.team.id, now, target.ids), change: remove })
        : await remove();
      if (refused) return res.status(refused.status).json(refused.body);
      await deleteExpiredOverrides({ supabase, teamId: req.team.id, today: now });
      res.json({ ok: true, date: parsed.date, riderIds: target.ids });
    } catch (err) {
      captureExceptionFn(err);
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}
