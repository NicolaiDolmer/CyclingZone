// #7266. Offline paired checks. Historical routes and line-ups, controlled orders.
// No claim of recreating a particular production race, player or calendar.
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { loadExport, stageClass } from "./tacticsEffects7266.mjs";
import { sortedStages, splitEntrants } from "./lib/tourScorecard.mjs";
import { createJerseyLeaderTracker } from "./lib/komGcOverlap6937.mjs";
import { CURRENT_RACE_RULES_REVISION, isS5ProfilesV3OrLater, isKnownRulesRevision } from "../../lib/raceEngineRulesRevision.ts";
import { loadRaceEngineV4 } from "../../lib/raceEngineV4Bridge.js";
import { rankByCumTimeAsc } from "../../lib/raceClassifications.js";
import { legacyOrderFromPlan } from "../../lib/stagePlan.ts";
import { stageConditionWork, raceConditionLoads } from "../../lib/raceFatigue.js";
import { settleTrainingDateConditionV2 } from "../../lib/conditionModelV2.js";

function eligible(data) {
  const stages = sortedStages(data);
  const [a, b] = stages;
  if (a?.stage_number !== 1 || b?.stage_number !== 2 || !["itt", "itt_hilly"].includes(a.profile_type)
    || stageClass(b.profile_type) !== "mountain" || stages[2]?.stage_number === 2) return [];
  const { entrants, droppedWithoutAbilities } = splitEntrants(data);
  if (droppedWithoutAbilities || new Set(entrants.map(e => e.rider_id)).size !== entrants.length) return [];
  const human = new Set((data.teams ?? []).filter(t => t.is_ai === false).map(t => t.id));
  const leaders = new Set(entrants.filter(e => e.race_role === "captain").map(e => e.team_id));
  return entrants.filter(e => e.race_role === "helper" && human.has(e.team_id) && leaders.has(e.team_id));
}

export function findPairs(records) {
  return records.flatMap(data => {
    const [helper] = eligible(data).sort((a, b) => a.rider_id.localeCompare(b.rider_id));
    return helper ? [{ data, helperId: helper.rider_id }] : [];
  });
}

export function firstDifference(left, right) {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    if (!isDeepStrictEqual(left[index], right[index])) {
      return { index, left: left[index] ?? null, right: right[index] ?? null };
    }
  }
  return null;
}

// Order and final rank are never treated as proof of a named pull.
// Compare the whole field's event stream; print only the event type and location.
function eventMark(event) {
  return event && { type: event.type, km: event.params?.exact_km ?? event.km ?? null };
}

// Report field names, never dynamic keys such as rider IDs or the raw payload.
export function changedEventFields(left, right) {
  if (left == null || right == null) return ["event"];
  const fields = ["type", "km", "time", "exact_time", "exact_km", "rider_id", "rider_ids", "group_id",
    "gap_seconds", "reason", "task", "rank", "time_seconds", "team_id", "to_group_id", "from_group_id", "top", "win_type"];
  const paths = [];
  for (const [prefix, a, b] of [["", left, right], ["params.", left.params, right.params]]) {
    for (const key of fields) if (!isDeepStrictEqual(a?.[key], b?.[key])) paths.push(prefix + key);
  }
  return paths.length ? paths : ["other payload"];
}

function compare(left, right) {
  const diff = firstDifference(left.events, right.events);
  return {
    firstEventChange: diff && { index: diff.index, fields: changedEventFields(diff.left, diff.right), left: eventMark(diff.left), right: eventMark(diff.right) },
    standingsChanged: !isDeepStrictEqual(left.standings, right.standings),
    helperLoadChanged: left.summary.load !== right.summary.load,
  };
}

function replay(v4, data, { helperId, revision, seed, openingFatigue = 0 }, effort, task) {
  const stages = sortedStages(data);
  const [itt, mountain] = stages;
  const entrants = splitEntrants(data).entrants.map(e => e.rider_id === helperId ? { ...e, fatigue: openingFatigue } : e);
  const helper = entrants.find(e => e.rider_id === helperId);
  const jerseys = createJerseyLeaderTracker(revision, true);

  function stage(profile, field, order, gcStandings) {
    const n = profile.stage_number;
    const riders = field.map(e => e.rider_id === helperId ? { ...e, effort: order.effort } : e);
    // Control all manager orders. Never mix a cached plan into either arm.
    const res = v4.simulateStage({
      entrants: riders, stageProfile: profile, stageNumber: n, raceStages: stages,
      seedString: [data.race.id, n, "decision7266", seed].join(":"),
      teamOrderRows: [{ team_id: helper.team_id, stage_number: n, breakaway_stance: "neutral",
        riders: [{ rider_id: helperId, ...order }] }],
      isStageRace: true, squad: data.race.squad ?? null, rulesRevision: revision, gcStandings,
      jerseyLeaders: jerseys.leadersFor(riders),
    });
    // The bridge can fall back to the legacy effort even if the single-leg plan was lost.
    if (order.plan && res.v4Output.stage_plan_load_efforts?.[helperId] !== order.effort) {
      throw new Error("Missing or unexpected mountain plan effort");
    }
    const work = stageConditionWork({ rulesRevision: revision, stageNumber: n, profileType: profile.profile_type, v4Result: res });
    const loads = new Map(raceConditionLoads(riders.map(r => r.rider_id), profile.profile_type, res.efforts, revision, work, {
      distanceKm: profile.distance_km, seasonRaceDaysByRider: new Map(riders.map(e => [e.rider_id, n - 1])),
    }).map(r => [r.rider_id, r.load]));
    const standings = res.ranked.map(r => ({ id: r.rider_id, rank: r.rank, gap: r.stageGap }));
    const events = res.v4Output.timeline.events;
    const finish = standings.find(r => r.id === helperId);
    const summary = {
      openingFatigue: riders.find(e => e.rider_id === helperId).fatigue ?? 0,
      effort: res.efforts.get(helperId), load: loads.get(helperId),
      finish: finish ? { rank: finish.rank, gap: finish.gap } : null,
    };
    return { res, loads, events, standings, summary };
  }

  const day = stage(itt, entrants, { effort, try_break: false, leadout: false }, []);
  jerseys.addStage(day.res, itt);
  const prev = new Map(day.standings.map(r => [r.id, r]));
  const cumulative = new Map();
  const positions = new Map();
  const next = [];
  for (const e of entrants) {
    const id = e.rider_id;
    const result = prev.get(id);
    if (!result) continue;
    const load = day.loads.get(id);
    if (!Number.isFinite(load)) throw new Error("Missing ITT load");
    // Synthetic date: race, then four rest slots. No medical bonus or pre-race history.
    const condition = settleTrainingDateConditionV2({
      riderId: id, dateStr: "2026-01-01", condition: { fatigue: e.fatigue ?? 0, form: e.form ?? 50 },
      intensities: ["race", "rest", "rest", "rest", "rest"], raceLoads: [load, 0, 0, 0, 0],
      recoveryAbility: e.abilities.recovery ?? 50,
    });
    if (condition.injury.injured) throw new Error("Injury outside the scope of the controlled pair");
    cumulative.set(id, result.gap - (day.res.passages?.perRider?.get(id)?.bonus_seconds ?? 0));
    positions.set(id, result.rank);
    next.push({ ...e, fatigue: condition.fatigue, form: condition.form });
  }
  const returning = next.find(e => e.rider_id === helperId);
  if (!returning) throw new Error("Helper did not finish the ITT. No second-day comparison possible.");
  if (!next.some(e => e.team_id === helper.team_id && e.race_role === "captain")) {
    throw new Error("Helper's captain did not finish the ITT. No second-day comparison possible.");
  }
  day.summary.nextFatigue = returning.fatigue;
  const plan = [{ task }];
  const climb = stage(mountain, next, { ...legacyOrderFromPlan(plan), plan }, rankByCumTimeAsc(next, cumulative, positions));
  return { itt: day, mountain: climb };
}

export function tracePair(v4, data, options) {
  if (!isKnownRulesRevision(options.revision) || !isS5ProfilesV3OrLater(options.revision)) throw new Error("Unsupported plan revision");
  if (options.openingFatigue !== undefined && (!Number.isFinite(options.openingFatigue) || options.openingFatigue < 0 || options.openingFatigue > 100)) throw new Error("Invalid initial fatigue");
  if (!options.seed || !eligible(data).some(e => e.rider_id === options.helperId)) throw new Error("Invalid seed, helper or stages");
  function checkedReplay(effort, task = "shelter_leader") {
    const run = replay(v4, data, options, effort, task);
    const repeat = replay(v4, data, options, effort, task);
    if (!isDeepStrictEqual(run, repeat)) throw new Error(`Same-input replay diverged: ${effort}/${task}`);
    return run;
  }
  const baseline = checkedReplay("normal");
  const mountainOrder = checkedReplay("normal", "tempo");
  const priorDay = checkedReplay("save");
  const project = run => ({ itt: run.itt.summary, mountain: run.mountain.summary });
  const compareDays = run => ({ itt: compare(baseline.itt, run.itt), mountain: compare(baseline.mountain, run.mountain) });
  if (!isDeepStrictEqual(baseline.itt, mountainOrder.itt)) throw new Error("Mountain order changed the ITT");
  const report = {
    revision: options.revision, repeatable: true, baseline: project(baseline),
    mountainOrder: project(mountainOrder), priorDay: project(priorDay),
    mountainOnly: compare(baseline.mountain, mountainOrder.mountain),
    priorDayOnly: compareDays(priorDay),
  };
  if (options.includeAllOut) {
    const allOut = checkedReplay("all_out");
    report.allOut = project(allOut);
    report.allOutOnly = compareDays(allOut);
  }
  return report;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , dir, seed, ...args] = process.argv;
  const includeAllOut = args.includes("--all-out");
  const [initial = "0", extra] = args.filter(arg => arg !== "--all-out");
  if (!dir || !seed || extra !== undefined) throw new Error("Usage: node backend/scripts/dev/decisionReplay7266.mjs <offline-race-directory> <seed> [initial-helper-fatigue] [--all-out] (private report)");
  const cases = findPairs(loadExport(dir).map(entry => entry.data));
  if (!cases.length) throw new Error("No suitable opening ITT and mountain pair");
  const v4 = await loadRaceEngineV4();
  const reports = cases.map(({ data, helperId }) => tracePair(v4, data, { helperId, seed, revision: CURRENT_RACE_RULES_REVISION, openingFatigue: Number(initial), includeAllOut }));
  console.log(JSON.stringify({ kind: "offline-controlled-itt-mountain", seed, reports }, null, 2));
}
