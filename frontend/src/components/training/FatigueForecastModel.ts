// FatigueForecastModel — ren logik bag "Fatigue tonight: approx. X" (#5933).
// Ingen imports, saa node --test kan koere den uden en browser.

export type ForecastBand = "ok" | "warn" | "risk";
import type { RotationPreviewSlot } from "./r5/programR5Model.ts";

export type ForecastEntry = {
  fatigue: number | null; band: ForecastBand | null; raceSlots?: number[]; pendingSlots?: number[];
  pendingNonStarterSessions?: Partial<Record<number, string>>;
  rotationSlots?: RotationPreviewSlot[];
  nextRotationIndex?: number;
  restSlots?: number[];
  // #9339: dagens felter, skaden goer til hvile (samme regel som motoren). Sendes altid.
  injuredSlots?: number[];
  recoverySlots?: number[];
  fieldSource?: (number | null)[];
  taken?: number[];
  lockMovedFrom?: number | null;
  // #8592 + #8819: dagens "Kun denne dag"-valg og det, der skete med det (fund 1).
  dateOverride?: { session: string; outcome?: "trained" | "race" | "bound_rest" | "injured" | "fatigue_rule" | "unavailable" | "unknown"; some?: boolean; beatsRule?: boolean } | null;
};
export type ForecastResponse = {
  available?: boolean;
  settled?: boolean;
  tickDate?: string;
  riders?: Record<string, ForecastEntry>;
  weekPrioritySettled?: Record<string, Record<number, number | null>>;
};

// Et svar uden kendt baand maa aldrig vises som "frisk": fald tilbage til den
// forsigtige "traet"-tekst.
export function forecastTone(entry: Pick<ForecastEntry, "band">): ForecastBand {
  return entry.band === "ok" || entry.band === "warn" || entry.band === "risk" ? entry.band : "warn";
}

// Felter dagens loeb har laast for rytteren (regel A), som 0-baserede slots.
export function raceSlotsFor(forecast: ForecastResponse | null, riderId: string | null | undefined): ReadonlySet<number> {
  if (!forecast?.available || forecast.settled || !riderId) return new Set();
  return new Set(forecast.riders?.[riderId]?.raceSlots ?? []);
}

// #9339: felter skaden goer til hvile i dag, som 0-baserede slots (samme vagter som loebsfelterne).
export function injuredSlotsFor(forecast: ForecastResponse | null, riderId: string | null | undefined): ReadonlySet<number> {
  if (!forecast?.available || forecast.settled || !riderId) return new Set();
  return new Set(forecast.riders?.[riderId]?.injuredSlots ?? []);
}
