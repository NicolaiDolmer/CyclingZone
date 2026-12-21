import type { EngineState, Entrant, StageInput } from "../types.ts";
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
