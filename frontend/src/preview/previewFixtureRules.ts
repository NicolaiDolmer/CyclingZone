// #9253 / #9289 (ejer "Ja" 8/12): spillets regler koert mod preview-mocks og fixtures, saa
// umulige data aldrig naar et wireframe, et preview-billede eller en spiller.
//
// Hver regel peger paa sin kilde. Reglerne er laest fra koden og dokumenterne, ikke gaettet:
//   fem-pas              TRAINING_RULES "Tilstand én gang pr. dato" (#5928): fem loebsdage pr. dato.
//   loeb-eller-traening  #9248 (ejer 8/12): aldrig loeb og traening paa samme (rytter, loebsdag).
//                        Motoren skriver et loebsfelt med intensity "race" (dailyTrainingEngine.js).
//   hvile-giver-intet    TRAINING_RULES §3/§5.4 + help.json: hvile giver ingen XP og ingen gevinst.
//   skadet-hviler        TRAINING_RULES §5.4: en skadet rytter faar "rest", ingen gevinst, starter ikke.
//   loebsrytter-traener  #9248 (ejer 8/12): en rytter i loeb traener planen paa datoens andre loebsdage.
//                        Heuristik: uden `plannedRestSlots` doemmes hvile paa alle >=2 andre felter som
//                        fejl (en traethedsregel kan ogsaa give hvile); angiv planen, hvis hvilen er lovlig.
//   loebstal-passer      Overblikket ("2 koerer loeb") skal taelle de samme ryttere, som har et loebsfelt.
//   prognose-felter      trainingWeekPlanForecast.js: et felt er loeb ELLER hvile, aldrig begge, 0..4.
//   skadeakser-passer    injuryRaceDays.js: injured_until udledes af den sidste skadede loebsdag.
//                        Bruger injuryTimeLeft's laesning (N inkl. i dag); om motorens N ogsaa
//                        taeller en allerede koert loebsdag, er ikke verificeret mod prod (#9328).
//   loebsdag-samlet      En rytters race_day paa datoen = mindst eet af hans felter er et loeb.
//
// Validatoren genbruger spillets egne hjaelpere (injuryTimeLeft / injuredSlotsToday) i stedet
// for at skrive skadesreglen igen. Den er ren og koerer under `node --test`.
import { injuredSlotsToday, injuryTimeLeft } from "../lib/training.js";

export const SLOTS_PER_DATE = 5;
export type Violation = { file: string; rider: string; date: string; rule: string; message: string };
export const formatViolation = (v: Violation) => `${v.file} · ${v.rider} · ${v.date} · ${v.rule}: ${v.message}`;

/** En loebsdag i en kvittering eller rapport (samme form som motorens rapport-raekke). */
export type SlotActivity = {
  game_day: number | null | undefined;
  race_day?: boolean | null;
  intensity?: string | null;
  focus?: string | null;
  xp?: Record<string, number> | null;
  gains?: Record<string, number> | null;
  injured?: boolean | null;
};

type Ctx = { file: string; rider: string; date: string };
const positive = (map: Record<string, number> | null | undefined) =>
  Object.entries(map ?? {}).filter(([, v]) => Number(v) > 0).map(([k, v]) => `${k} ${v}`);

/** Er feltet et loeb? Motoren: intensity "race"; fixtures kan ogsaa kun saette race_day. */
const isRace = (a: SlotActivity) => a.race_day === true || a.intensity === "race";
const isRest = (a: SlotActivity) => a.intensity === "rest";
const isPending = (a: SlotActivity) => a.intensity === "unknown_pending";

/**
 * En rytters loebsdage paa een dato. `injuredSlots` er de felter, hvor spillets skaderegel siger
 * skadet; `plannedRestSlots` de felter, hvor rytterens egen plan er hvile (ellers ukendt).
 */
export function checkRiderDate(
  ctx: Ctx,
  activities: readonly SlotActivity[],
  { injuredSlots = [], plannedRestSlots = null, expectFullDate = true, riderRaceDay }: {
    injuredSlots?: readonly number[]; plannedRestSlots?: readonly number[] | null; expectFullDate?: boolean; riderRaceDay?: boolean | null;
  } = {},
): Violation[] {
  const out: Violation[] = [];
  const add = (rule: string, message: string) => out.push({ ...ctx, rule, message });
  const days = activities.map((a) => a.game_day);
  if (days.some((d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) >= SLOTS_PER_DATE)) {
    add("fem-pas", `loebsdag uden for 0..4: ${JSON.stringify(days)}`);
  }
  if (new Set(days).size !== days.length) add("fem-pas", `samme loebsdag to gange: ${JSON.stringify(days)}`);
  if (expectFullDate && activities.length !== SLOTS_PER_DATE) add("fem-pas", `${activities.length} loebsdage, en afregnet dato har ${SLOTS_PER_DATE}`);

  for (const a of activities) {
    const slot = `loebsdag ${a.game_day}`;
    if (a.race_day === true && a.intensity != null && a.intensity !== "race") {
      add("loeb-eller-traening", `${slot} er baade loeb og traening (intensity "${a.intensity}")`);
    }
    // intensity "race" uden race_day er lovligt (loebsudviklingen slukket, eller styrt paa etapen).
    if (isRest(a)) {
      const xp = positive(a.xp), gains = positive(a.gains);
      if (xp.length) add("hvile-giver-intet", `${slot} er hvile men giver XP (${xp.join(", ")})`);
      if (gains.length) add("hvile-giver-intet", `${slot} er hvile men giver point (${gains.join(", ")})`);
    }
    // Kun skade ved feltets START: rapportens `injured` er ogsaa sand, naar skaden opstod i passet
    // eller paa etapen (dailyTrainingEngine: skaden starter efter passet), og det er lovligt.
    const injured = injuredSlots.includes(Number(a.game_day));
    if (injured && !isRest(a)) {
      add("skadet-hviler", `${slot}: skadet rytter ${isRace(a) ? "koerer loeb" : `traener (${a.focus ?? a.intensity})`}, motoren giver hvile`);
    }
  }

  const races = activities.filter(isRace);
  const free = activities.filter((a) => !isRace(a) && !isPending(a));
  const planned = plannedRestSlots == null ? null : new Set(plannedRestSlots);
  if (races.length && free.length && !activities.some((a) => a.injured === true || injuredSlots.includes(Number(a.game_day)))
    && free.every((a) => isRest(a) && (planned == null || !planned.has(Number(a.game_day))))
    && (planned != null || free.length >= 2)) {
    add("loebsrytter-traener", `koerer loeb paa loebsdag ${races.map((a) => a.game_day).join("+")} men hviler alle ${free.length} andre; efter #9248 traener han planen dér`);
  }
  if (riderRaceDay != null && riderRaceDay !== races.length > 0) {
    add("loebsdag-samlet", `race_day=${riderRaceDay}, men ${races.length} af felterne er loeb`);
  }
  return out;
}

/** Hvor prognosen sender en skadet rytters felter (#9339/#9323): dagsprognosen som `injuredSlots`
 *  (trainingWeekPlanForecast.js), ugens kommende datoer som `restSlots`; null = kun loebs-tjekket. */
export type InjuryField = "injuredSlots" | "restSlots" | null;

/** Prognosens felter for een rytter paa een dato (GET /forecast og /forecast/week). */
export function checkForecastFields(
  ctx: Ctx,
  fields: { raceSlots?: readonly number[] | null; restSlots?: readonly number[] | null; injuredSlots?: readonly number[] | null },
  injuredSlots: readonly number[] = [],
  injuryField: InjuryField = "restSlots",
): Violation[] {
  const out: Violation[] = [];
  const add = (rule: string, message: string) => out.push({ ...ctx, rule, message });
  const race = fields.raceSlots ?? [], rest = fields.restSlots ?? [], sent = fields.injuredSlots ?? [];
  for (const s of [...race, ...rest, ...sent]) {
    if (!Number.isInteger(s) || s < 0 || s >= SLOTS_PER_DATE) add("prognose-felter", `felt ${s} findes ikke (0..4)`);
  }
  const both = race.filter((s) => rest.includes(s));
  if (both.length) add("prognose-felter", `felt ${both.join(", ")} er baade loeb og hvile`);
  for (const s of injuredSlots) {
    if (race.includes(s)) add("skadet-hviler", `felt ${s}: skadet rytter koerer loeb`);
    else if (injuryField === "restSlots" && !rest.includes(s)) add("skadet-hviler", `felt ${s}: skadet rytter staar ikke som hvile (restSlots), saa planen vises`);
    else if (injuryField === "injuredSlots" && !sent.includes(s)) add("skadet-hviler", `felt ${s}: skadet rytter mangler i injuredSlots, saa planen vises`);
  }
  // Prognosen maa heller ikke kalde en rask rytters felt skadet (samme regel som motoren).
  for (const s of sent) if (!injuredSlots.includes(s)) add("skadet-hviler", `felt ${s}: injuredSlots siger skadet, men reglen siger rask`);
  return out;
}

/** Overblikkets loebstal mod de ryttere, der faktisk har et loebsfelt. */
export function checkRacingCount(ctx: Ctx, declared: number, ridersWithRace: readonly string[]): Violation[] {
  return declared === ridersWithRace.length ? [] : [{
    ...ctx, rule: "loebstal-passer",
    message: `overblikket siger ${declared} koerer loeb, men ${ridersWithRace.length} har et loebsfelt (${ridersWithRace.join(", ")})`,
  }];
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/**
 * Skadens to akser (injuryRaceDays.js): med `injury_race_days_left` = N (inkl. i dag) og ingen
 * felter koert endnu er sidste skadede loebsdag paa dato i dag + floor((N-1)/5); injured_until
 * skal vaere den dato. Uden loebsdagstal gaelder kun datoen.
 */
export function checkInjuryAxes(ctx: Ctx, condition: Record<string, unknown> | null | undefined, today: Date): Violation[] {
  const left = injuryTimeLeft(condition, today) as { count: number; unit: string; approxDate: string | null };
  if (left.unit !== "race_day" || left.count <= 0) return [];
  const expected = isoDate(addDays(today, Math.floor((left.count - 1) / SLOTS_PER_DATE)));
  return left.approxDate === expected ? [] : [{
    ...ctx, rule: "skadeakser-passer",
    message: `${left.count} loebsdage tilbage inkl. i dag slutter ${expected}, men injured_until er ${left.approxDate}`,
  }];
}

/** Skadede felter `daysAhead` datoer fra i dag, efter spillets regel (lib/training.js). */
export const injuredSlotsOn = (condition: unknown, today: Date, daysAhead = 0) =>
  injuredSlotsToday(condition, today, SLOTS_PER_DATE, daysAhead) as number[];
