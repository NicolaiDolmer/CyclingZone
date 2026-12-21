// #8828: ét sæt lodtrækninger på den fysiske nedkørsel. Kun lokale data
// mellem motorens hooks, aldrig en del af etapeinput, tidslinje eller resultat.
import type { EngineState, Entrant, RaceGroup, SegmentHookResult, StageIncident, TimelineEvent } from "../types.ts";
import { splitGroup } from "../groups.ts";
import { incidentEvent, round2 } from "../timeline.ts";
import { addIncidentChaser, hasHelperNearby, type ResolvedIncident } from "./incidents.ts";
import { finishDescentTopRefs } from "./descent.ts";
import { bookFinishDescentClosure, finishDescentAttackGainCapSeconds } from "./timeModel.ts";

type Hit = {
  km: number;
  riderId: string;
  soloId: string;
  abandonedGap: number;
  descent?: true;
  resolve: (helperNearby: boolean) => ResolvedIncident;
};

export type DescentPlan8828 = {
  hits: Hit[];
  attacks: {
    source: string;
    attackerIds: string[];
    kind: RaceGroup["kind"];
    origin: RaceGroup["origin"];
    newGroupId: string;
    gainSeconds: number;
  }[];
};

// M16 fører kun den akkumulerede holdfaktor. Flyt aldrig en ældre gruppe,
// tid eller reserve med tilbage, når arbejdet er afregnet på sin egen strækning.
export function transferTeamWork8828(state: EngineState, paid: EngineState): EngineState {
  const riders = { ...state.riders };
  for (const [id, rider] of Object.entries(riders)) {
    const factor = paid.riders[id].team_cp_factor;
    if (factor !== rider.team_cp_factor) riders[id] = { ...rider, team_cp_factor: factor };
  }
  return { ...state, riders };
}

// Tidstabet følger den aktuelle gruppe. Et M3-styrt har endnu ingen gevinst
// at betale tilbage, da nedkørselsangrebet først godskrives ved udgangen.
export function applyHits8828(
  state: EngineState, hits: readonly Hit[], entrants: Readonly<Record<string, Entrant>>, unsplit = false,
  summit?: readonly RaceGroup[],
): SegmentHookResult {
  const events: TimelineEvent[] = [];
  const entry = state.groups;
  for (const hit of hits) {
    const { riderId, km } = hit;
    const rider = state.riders[riderId];
    const group = state.groups.find(g => g.rider_ids.includes(riderId));
    if (!group || rider?.status !== "racing") continue;
    const atRisk = unsplit ? entry.find(g => g.rider_ids.includes(riderId))! : group;
    const nearby = hasHelperNearby(atRisk.rider_ids, entrants, state.riders, riderId);
    const resolved = hit.resolve(nearby);
    const { kind, outcome, severity, injuryDays, timeLossSeconds, helperAssist } = resolved;
    const incident: StageIncident = { rider_id: riderId, km, kind, outcome, severity,
      injury_days: injuryDays, time_loss_seconds: timeLossSeconds, helper_assist: helperAssist };
    const groups = outcome === "protected_three_km_rule" ? state.groups :
      splitGroup(state.groups, group.id, [riderId], {
        id: hit.soloId, kind: "solo", gapSecondsDelta: outcome === "abandoned" ? hit.abandonedGap : timeLossSeconds ?? 0,
      });
    // Som i M3 beholder den udskilte rytter sin kildes lukning fra toppen.
    const top = outcome === "time_loss" ? summit?.find(g => g.rider_ids.includes(riderId)) : undefined;
    if (top) {
      const prior = state.finish_descent_regroup?.[group.id];
      const closed = Math.max(prior?.closedSeconds ?? 0, round2(top.gap_seconds - group.gap_seconds));
      state = { ...state, finish_descent_regroup: bookFinishDescentClosure(state.finish_descent_regroup,
        hit.soloId, prior?.topGapSeconds ?? top.gap_seconds, closed) };
    }
    state = {
      ...state, groups, stage_incidents: [...(state.stage_incidents ?? []), incident],
      riders: { ...state.riders, [riderId]: { ...rider, incidents: rider.incidents + 1,
        status: outcome === "abandoned" ? "abandoned" : rider.status } },
      ...(outcome === "time_loss" ? {
        incident_chasers: addIncidentChaser(state.incident_chasers, riderId, nearby ? "assisted" : "alone"),
      } : {}),
    };
    events.push(incidentEvent(km, { riderId, kind, outcome, severity, injuryDays, timeLossSeconds, helperAssist,
      ...(hit.descent ? { cause: "descent_attack" } : {}) }));
  }
  return { state, events };
}

// Den oprindelige udtagelse til nedkørselsangreb består. Kun ryttere, som
// stadig sidder i kilden, kan få gevinsten. Mål loftet på de faktiske tider.
export function finishDescent8828(
  state: EngineState, plan: DescentPlan8828, summit: readonly RaceGroup[], from: number, to: number, finish: boolean,
): SegmentHookResult {
  const events: TimelineEvent[] = [];
  let groups = state.groups;
  let book = state.finish_descent_regroup;
  for (const attack of plan.attacks) {
    const group = state.groups.find(g => g.id === attack.source);
    if (!group) continue;
    const ids = attack.attackerIds.filter(id => group.rider_ids.includes(id) && state.riders[id].status === "racing");
    if (!ids.length || ids.length === group.rider_ids.length) continue;
    const top = finish ? finishDescentTopRefs(summit, state.groups, group) : null;
    if (top?.front) top.front.closedSeconds = Math.max(top.closedSeconds, book?.[group.id]?.closedSeconds ?? 0);
    const gain = top ? Math.min(attack.gainSeconds, finishDescentAttackGainCapSeconds(to - from, top.ahead, top.front))
      : attack.gainSeconds;
    if (!(gain > 0)) continue;
    groups = splitGroup(groups, group.id, ids, {
      id: attack.newGroupId, kind: ids.length === 1 ? "solo" : attack.kind, origin: attack.origin, gapSecondsDelta: -gain,
    });
    if (top) book = bookFinishDescentClosure(book, attack.newGroupId, top.topGapSeconds, (top.front?.closedSeconds ?? top.closedSeconds) + gain);
    events.push({ type: "finale_attack", km: round2(to), params: {
      direction: "descent", rider_ids: ids, group_id: attack.newGroupId, gained_seconds: gain,
    } });
  }
  if (book) state = { ...state, finish_descent_regroup: book };
  return { state: { ...state, groups }, events };
}
