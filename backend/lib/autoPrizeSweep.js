// Auto-prize sweep (#WS1): udbetaler udestående præmier for completede løb i den
// aktive sæson. Genbruger den idempotente paySeasonPrizesToDate (prize_paid_at +
// idempotency_key gør gentagne ticks harmløse). Gated bag runtime-flag — fail-safe
// OFF: er flaget ikke eksplicit tændt, udbetales intet.
//
// Bevidst cron-sweep med interval (ikke inline-ved-completion): et løb afvikles,
// og admin har indtil næste sweep-tick til at re-derivere race-points hvis nødvendigt,
// før prize_paid_at sættes og løbet låses (Beslutning A, plan-Fase 0).
import { isAutoPrizeEnabled } from "./autoPrizeFlag.js";
import { paySeasonPrizesToDate } from "./prizePayoutEngine.js";
import { payRaceDaySponsorsToDate } from "./sponsorRaceDayIncome.js";
import { renewOutdatedSponsorContracts } from "./sponsorContractsService.js";
import { captureException } from "./sentry.js";
import { chargeRaceDayTravelStaffToDate } from "./upkeepPerRaceDay.ts";
import { FINANCE_ACTOR_TYPE } from "./economyConstants.js";

export async function runAutoPrizeSweep({
  supabase,
  isEnabled = isAutoPrizeEnabled,
  payFn = paySeasonPrizesToDate,
  sponsorFn = payRaceDaySponsorsToDate,
  travelStaffFn = chargeRaceDayTravelStaffToDate,
  renewSponsorsFn = renewOutdatedSponsorContracts,
  now = new Date(),
} = {}) {
  if (!(await isEnabled(supabase))) return { paid: 0, skipped: "flag_off" };

  const { data: season, error } = await supabase
    .from("seasons").select("id, number").eq("status", "active").maybeSingle();
  if (error) throw new Error(`seasons: ${error.message}`);
  if (!season) return { paid: 0, skipped: "no_active_season" };

  // #3316: hold, som skiftets fornyelse ikke nåede, får deres aftale, FØR løbene gøres op.
  // En fejl her må ikke holde de andre holds penge tilbage; næste kørsel prøver igen.
  try {
    await renewSponsorsFn({ supabase, seasonNumber: season.number, now });
  } catch (renewError) {
    console.error("[auto-prize] sponsor catch-up failed (non-fatal):", renewError?.message || renewError);
    captureException(renewError, { tags: { flow: "sponsor-catch-up", stage: "sweep" } });
  }

  const result = await payFn(season.id, null, supabase, { actorType: FINANCE_ACTOR_TYPE.SYSTEM });

  // #1663: per-løbsdag-sponsor-indkomst krediteres ved samme finaliserings-sweep
  // (idempotent per (race, team) — gentagne ticks er harmløse).
  const sponsor = await sponsorFn(season.id, supabase, { actorType: FINANCE_ACTOR_TYPE.SYSTEM });

  // #4385: rejse og personale pr. seniorløbsdag trækkes i samme afregning som
  // præmien og sponsorens løbsdags-indtægt (ejer-valg 4). Gated bag
  // upkeep_per_race_day inde i funktionen (fail-safe OFF → intet trækkes).
  // Idempotent pr. (løb, etape, hold).
  const travelStaff = await travelStaffFn(season.id, supabase, { actorType: FINANCE_ACTOR_TYPE.SYSTEM });

  return {
    paid: result.races_paid ?? 0,
    total: result.total_paid ?? 0,
    sponsor_credited: sponsor?.credited ?? 0,
    travel_staff_charged: travelStaff?.charged ?? 0,
  };
}
