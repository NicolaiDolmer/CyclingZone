import { aggregateTrainingRuns } from "./trainingDailyReceipt.ts";

// #8389: /api/training/me oversat til det, siderne viser. Ren funktion; ét sted for, hvad et
// manglende felt betyder. Et felt bag en slukket kontakt mangler helt i svaret.
type Answer = Record<string, unknown>;
type Runs = Parameters<typeof aggregateTrainingRuns>[0];

export function trainingView(answer: Answer | undefined) {
  const data = (answer ?? {}) as Record<string, any>;
  return {
    slots: data.slots ?? null,                      // { total, used, remaining }
    plans: data.plans ?? {},                        // { <rider_id>: { focus, intensity } }
    teamId: data.teamId ?? null,
    enabled: data.enabled ?? false,
    dailyReceiptEnabled: data.dailyReceiptEnabled === true,
    // #6030 fjernede visningen af rå kørsler; et manglende flag må ikke ændre formen (#6314).
    todayRun: aggregateTrainingRuns((data.todayRuns ?? (data.todayRun ? [data.todayRun] : [])) as Runs)[0] ?? null,
    condition: data.condition ?? {},                // { <rider_id>: { form, fatigue, injured_until, risk } }
    progress: data.progress ?? {},
    capped: data.capped ?? {},                      // #2578: kun evnernes nøgler, aldrig tal
    xpBar: (data.xp_bar ?? null) as Record<string, Record<string, { xp: number; price: number }>> | null, // #7947: null = procentvisning
    trainability: data.trainability ?? {},          // #1974
    smartDefaultFocus: data.smartDefaultFocus ?? {}, // #1894
    weekPlan: data.weekPlan ?? null,                // #1895
    riderWeekPlans: data.riderWeekPlans ?? {},
    racingToday: data.racingToday ?? {},            // #4375: mangler feltet, er der ingen mærker
    trainingScore: data.trainingScore ?? null,      // #4851: null = slukket, {} = tændt uden data
    dayClose: data.dayClose ?? null,                // #4847: null = "Træn i dag" som før
    // Kun et ægte true tænder en ny visning; et ældre svar giver den gamle.
    mobileTable: data.mobileTable === true,         // #3643
    decisionCard: data.decisionCard === true,       // #6110
    fatigueDays70: (data.fatigueDays70 ?? null) as Record<string, number> | null,
    effortLevels: data.effortLevels === true,       // #7947
  };
}

/** Kortet uden én nøgle. */
export function without<T>(map: Record<string, T> | undefined, key: string): Record<string, T> {
  const next = { ...map };
  delete next[key];
  return next;
}
