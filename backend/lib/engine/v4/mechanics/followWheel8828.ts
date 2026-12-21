import type { BreakawayHook, EngineState, Entrant, SegmentHookContext, SegmentHookResult, StageInput } from "../types.ts";
import type { LaunchPlan8828 } from "./attackLaunch8828.ts";

// Én udtrykkelig reaktion ved rivalens første afsæt før egen stigning.
// Hverken rolle, en tidligere fælles gruppe eller en senere samling er en reaktion.
export function takeWheel8828(
  plan: LaunchPlan8828, state: EngineState, entrants: Readonly<Record<string, Entrant>>,
  hasLaterClimb: (id: string) => boolean,
): StageInput["follow_wheel_8828"] {
  const wheel = plan.wheel;
  if (!wheel || !plan.pending.has(wheel.target_id)) return undefined;
  plan.wheel = undefined;
  const { rider_id: id, target_id: target } = wheel;
  if (plan.pending.has(id) || !hasLaterClimb(id) || state.riders[id]?.status !== "racing") return undefined;
  const ownTeam = entrants[id]?.team_id;
  const rivalTeam = entrants[target]?.team_id;
  if (!(state.riders[id].wprime > 0) || !ownTeam || !rivalTeam || ownTeam === rivalTeam) return undefined;
  const source = plan.pending.get(target)?.source;
  if (!source?.rider_ids.includes(id)) return undefined;
  // Hvis hele gruppen ville flytte samlet, er der intet nyt hjul at tage.
  if (!source.rider_ids.some(other => other !== id && other !== target && state.riders[other]?.status === "racing")) return undefined;
  return wheel;
}

// M5 bruger samme hjulliste til både føringer og holdets første melding
// om klassementet. Den eksplicitte følger beskytter ingen klassementsrytter.
// Behold alle rigtige holdmeldinger, også fra samme hold, og brug ikke
// holdets melding på den særskilte følgeopgave.
export function chaseWithFollower8828(
  chase: BreakawayHook, state: EngineState, ctx: SegmentHookContext, follower: string,
): SegmentHookResult {
  // Som tempoet bruger vi gruppen ved afsættet. Et split på toppen
  // ændrer ikke, hvem der førte op ad stigningen.
  const group = ctx.sharedGroupTime?.entryGroups.find(g => g.kind === "breakaway" &&
    g.origin === "breakaway" && g.rider_ids.includes(follower));
  const team = ctx.entrants[follower]?.team_id;
  const onWheel = ctx.ownRidersOnWheel ?? [];
  if (!group || !team || state.riders[follower]?.status !== "racing" ||
    onWheel.some(w => w.rider_ids.includes(follower))) return chase(state, ctx);

  const result = chase(state, { ...ctx, ownRidersOnWheel: [...onWheel,
    { team_id: team, group_id: group.id, rider_ids: [follower], protected_rider_id: "" },
  ] });
  const events = result.events.filter(e => !(e.type === "own_riders_ahead" && e.params.reason === "on_wheel" &&
    e.params.team_id === team && e.params.group_id === group.id && !e.params.protected_rider_id));
  if (events.length === result.events.length) return result;
  const { own_rider_ahead_teams, ...rest } = result.state;
  const announced = own_rider_ahead_teams?.filter(id => id !== team);
  const teams = announced?.length ? announced : state.own_rider_ahead_teams;
  return { state: teams ? { ...rest, own_rider_ahead_teams: teams } : rest, events };
}
