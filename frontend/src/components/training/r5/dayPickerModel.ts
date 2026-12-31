// #8580 · Dagsvælgeren i I dag R5 (ejer 22/11: A = dagene frem er en oversigt; ændringer
// sker i Program pr. ugedag). Ren model; data fra GET /api/training/programs/forecast/week
// (#8591). Felterne for en dag frem regnes med SAMME funktion som i dag (dayFields) på
// datoens ugedag, med datoens løbs- og hvilefelter fra serveren. Ingen træthed frem (K-7).
import { dayFields, isTraining, STAGE, type Field } from "./todayR5Model.ts";
import type { ForecastResponse } from "../FatigueForecastModel.ts";
import type { RotationPreviewSlot } from "./programR5Model.ts";

// autoLineup (UGE-4b): holdet har ingen i løbet endnu; assistenten udtager ved løbsstart.
export type WeekRace = { raceId: string; name: string | null; kind: "stage" | "oneday"; stages: number[]; ownRiders: number; autoLineup?: boolean };
export type WeekRiderFields = {
  raceSlots: number[];
  restSlots: number[];
  rotationSlots?: RotationPreviewSlot[];
  nextRotationIndex?: number;
  recoverySlots?: number[];
};

export type RotationFields = Pick<WeekRiderFields, "rotationSlots" | "recoverySlots"> & { restSlots?: number[] };

export function rotationFieldSession(fields: RotationFields | null | undefined, slot: number): string | null {
  if (!fields?.rotationSlots) return null;
  return fields.rotationSlots[slot]?.session
    ?? (fields.recoverySlots?.includes(slot) ? "recovery" : fields.restSlots?.includes(slot) ? "rest" : null);
}
export type WeekDay = {
  date: string;
  weekday: string;
  available: boolean;
  races: WeekRace[];
  riders?: Record<string, WeekRiderFields>;
  today?: ForecastResponse;
  /** #8592: datoens "Kun denne dag"-valg pr. rytter (kun med kontakten training_day_override_8592). */
  dayOverrides?: Record<string, { session: string; beatsRule?: boolean }>;
  /** #8819 DO-10: træthedsgrænsens markering pr. rytter (kun i morgen, kun med kontakten). */
  fatigueRuleAhead?: Record<string, { kind: "fatigue" | "after_stage"; fallback: "light" | "recovery" | "rest" }>;
};
export type WeekResponse = { available: boolean; reason?: string; tickDate?: string; days: WeekDay[] };

export const PICKER_PHONE_VISIBLE = 3;

/** Ugen kan vises, når serveren har svaret med mindst én dag frem. */
export function weekUsable(week: WeekResponse | null | undefined): week is WeekResponse {
  return !!week && week.available === true && Array.isArray(week.days) && week.days.length > 1;
}

/** Hvilke datoer telefonen viser: tre ad gangen med den valgte i midten, hvor muligt. */
export function pickerWindow(selected: number, count: number, phone: boolean): number[] {
  if (!phone || count <= PICKER_PHONE_VISIBLE) return Array.from({ length: count }, (_, i) => i);
  const first = Math.max(0, Math.min(selected - 1, count - PICKER_PHONE_VISIBLE));
  return Array.from({ length: PICKER_PHONE_VISIBLE }, (_, i) => first + i);
}

/** Datoens løb for holdet: med egne ryttere, eller uden tilmeldinger, så assistenten udtager (UGE-4b). */
export function ownRaces(day: WeekDay | null | undefined): WeekRace[] {
  return (day?.races ?? []).filter((race) => race.ownRiders > 0 || race.autoLineup === true);
}

/** Datoens løb, hvor assistenten udtager holdet ved start (UGE-4b). */
export function autoRaces(day: WeekDay | null | undefined): WeekRace[] {
  return ownRaces(day).filter((race) => race.ownRiders === 0 && race.autoLineup === true);
}

/** Chip-ordet for datoen: holdets løb (etape før endagsløb), ellers træning. */
// auto: datoens løb har ingen af holdets ryttere endnu (assistenten udtager ved start). Løb med
// egne ryttere går forud for auto-løb, så chippen siger det sikre først.
export function dayKind(day: WeekDay | null | undefined): { kind: "stage" | "oneday" | "training"; stage: number | null; name: string | null; auto: boolean } {
  const all = ownRaces(day);
  const withOwn = all.filter((race) => race.ownRiders > 0);
  const races = withOwn.length > 0 ? withOwn : all;
  const stage = races.find((race) => race.kind === "stage");
  if (stage) return { kind: "stage", stage: stage.stages[0] ?? null, name: stage.name, auto: stage.ownRiders === 0 };
  const one = races.find((race) => race.kind === "oneday");
  if (one) return { kind: "oneday", stage: null, name: one.name, auto: one.ownRiders === 0 };
  return { kind: "training", stage: null, name: null, auto: false };
}

/**
 * En rytters fem felter på en dag frem: løb fra serveren, hvile (bundet uden etape eller
 * skadet) fra serveren, ellers planens pas for datoens ugedag (samme dayFields som i dag).
 */
export function futureFields({
  programSlot, planSession, fields,
}: {
  programSlot: (slot: number) => string | null;
  planSession: string | null;
  fields: WeekRiderFields | null | undefined;
}): Field[] {
  const raceSlots = new Set(fields?.raceSlots ?? []);
  const rest = new Set(fields?.restSlots ?? []);
  return dayFields({
    programSlot: (slot) => rotationFieldSession(fields, slot) ?? programSlot(slot), planSession, raceSlots,
  }).map((field, slot) => (rest.has(slot) && !raceSlots.has(slot) ? "rest" : field));
}

/**
 * Overblikket for en dag frem, med samme regel som I dag-fanens overblik (isTraining):
 * kører løb = mindst ét løbsfelt; træner = ingen løb og mindst ét rigtigt træningspas
 * (hvile, restitution og tomme felter tæller ikke). Codex P2 #8594.
 */
export function futureCounts(rows: ReadonlyArray<{ fields: Field[] }>): { training: number; racing: number } {
  let racing = 0;
  let training = 0;
  for (const row of rows) {
    const racingRow = row.fields.includes(STAGE);
    if (racingRow) racing += 1;
    else if (isTraining({ racing: false, fields: row.fields })) training += 1;
  }
  return { training, racing };
}
