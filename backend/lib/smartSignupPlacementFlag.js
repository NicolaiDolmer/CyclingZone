import { evaluateFlagStage, readFlagStage, readFlagStageStrict } from "./featureStage.js";

export const SMART_SIGNUP_PLACEMENT_FLAG = "smart_signup_placement_enabled";

export async function isSmartSignupPlacementEnabled(supabase) {
  return evaluateFlagStage(await readFlagStage(supabase, SMART_SIGNUP_PLACEMENT_FLAG));
}

export async function readSmartSignupPlacementForSeasonEnd(supabase) {
  return evaluateFlagStage(await readFlagStageStrict(supabase, SMART_SIGNUP_PLACEMENT_FLAG));
}
