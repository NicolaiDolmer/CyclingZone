// #7884/#8828 · "Angrib på <sted>" på taktikfanen (wireframe docs/design/tactics-7884/angrib-paa-wireframe.html).
// Ren data: stederne kommer fra serveren (GET team-orders `long_attack_7884`, kun når løbet tager imod
// dem); planen med et sted bygges her af rytterens plan uden sted + det valgte sted, i rutens orden.
// Serveren validerer den samme plan (tacticAttackTrigger7884.validateStagePlan7884) og afviser den
// neutralt, hvis ruten er ændret siden (fingeraftrykket).
import { skipsMore7417, withAttackZone7884 } from "./switchPlaces7417.ts"; // #7417
import { STAGE_PLAN_FINAL_KM, triggerKm, type StagePlanLeg, type StagePlanRoute } from "../race/StagePlanModel.ts";

export type AttackPlaceTrigger7884 = { at: "climb_start"; kom_index: number } | { at: "sector_start"; sector_index: number } | { at: "finale" };
export type AttackPlaceLabel7884 =
  | { key: "climb"; name: string; summit_finish: boolean }
  | { key: "climbUnnamed"; category: string; km: number; summit_finish: boolean }
  /** Brosten eller grus. */
  | { key: "sector"; name: string | null; surface: "cobbles" | "gravel" }
  /** Den sidste del af etapen: 10 km, eller fra et andet sted. `name`: toppen, den begynder på. */
  | { key: "finale"; from_km: number; to_go_km?: number; name?: string };
export type AttackPlaceFacts7884 = { foot_km: number; climbs_after: number; summit_finish: boolean; valley_after_km?: number | null; category?: string | null; length_km?: number; stars?: number | null; climb_name?: string | null; gradient?: number; surface?: "cobbles" | "gravel" | null };
/** `climb_indexes`: bakkerne i et stykke brosten eller grus. `foot_km` er den nøjagtige fod, planen bygges med; `facts.foot_km` er hele kilometer til siden. */
export type AttackPlace7884 = { key: string; kind: "climb" | "sector" | "finale"; trigger: AttackPlaceTrigger7884; label: AttackPlaceLabel7884; facts: AttackPlaceFacts7884; foot_km?: number; climb_indexes?: number[] };
export type StagePlaces7884 = { fingerprint: string; places: AttackPlace7884[] };

/** Stederne for én etape fra serverens svar, eller null (løbet tager ikke imod dem). */
export function stagePlaces7884(raw: unknown, stage: number | null): StagePlaces7884 | null {
  if (stage == null || !raw || typeof raw !== "object") return null;
  const entry = (raw as Record<string, unknown>)[String(stage)];
  if (!entry || typeof entry !== "object") return null;
  const { fingerprint, places } = entry as { fingerprint?: unknown; places?: unknown };
  if (typeof fingerprint !== "string" || !Array.isArray(places) || places.length === 0) return null;
  return { fingerprint, places: places as AttackPlace7884[] };
}

type LegWithPlace = { task: StagePlanLeg["task"]; from?: StagePlanLeg["from"] | AttackPlaceTrigger7884; hunt?: StagePlanLeg["hunt"] };

export function isPlaceTrigger7884(from: unknown): from is AttackPlaceTrigger7884 {
  const at = from && typeof from === "object" ? (from as { at?: unknown }).at : null;
  return at === "climb_start" || at === "sector_start" || at === "finale";
}

export function placeKeyOf7884(trigger: AttackPlaceTrigger7884): string {
  if (trigger.at === "finale") return "finale";
  return trigger.at === "sector_start" ? `sector:${trigger.sector_index}` : `climb:${trigger.kom_index}`;
}

/** Planen uden stederne (samme regel som serveren): leddet fjernes, to ens led i træk bliver til ét. Uden sted: samme array. */
export function planWithoutAttack7884<T extends LegWithPlace>(legs: readonly T[]): T[] {
  if (!legs.some((leg, i) => i > 0 && isPlaceTrigger7884(leg.from))) return legs as T[];
  const out: T[] = [];
  legs.forEach((leg, i) => {
    if (i > 0 && isPlaceTrigger7884(leg.from)) return;
    const prev = out[out.length - 1];
    if (prev && prev.task === leg.task) return;
    out.push(leg);
  });
  return out;
}

/** Det sted rytterens plan angriber på (det første), eller null. */
export function attackPlaceKey7884(legs: readonly LegWithPlace[] | null | undefined): string | null {
  const leg = (legs ?? []).find((l, i) => i > 0 && isPlaceTrigger7884(l.from));
  return leg ? placeKeyOf7884(leg.from as AttackPlaceTrigger7884) : null;
}

/**
 * Planen med det valgte sted: angrebsleddet sættes ind ved foden i rutens orden. Angrebet på
 * de sidste 10 km tager opgaven dér; begynder et andet sted samme sted, bliver opgaven stående efter angrebet. `place` null = planen uden sted.
 * Returnerer null, når stedet ikke kan ligge i planen (kronologien, fx foden før forrige punkt).
 */
export function planWithAttack7884(legs: readonly StagePlanLeg[], place: AttackPlace7884 | null, route: StagePlanRoute): LegWithPlace[] | null {
  const base = planWithoutAttack7884(legs as LegWithPlace[]) as StagePlanLeg[];
  if (!place) return base;
  const foot = footKm7884(place, route);
  if (foot === null || !(foot > 0) || base.length === 0) return null;
  const kmOf = (leg: StagePlanLeg, i: number) => (i === 0 ? 0 : triggerKm(leg.from, route));
  const out: LegWithPlace[] = [];
  let placed = false;
  base.forEach((leg, i) => {
    const km = kmOf(leg, i);
    if (!placed && i > 0 && (leg.from?.at === "dropped" || (km !== null && km >= foot))) {
      out.push({ task: "attack", from: place.trigger });
      placed = true;
    }
    // Angrebet på den sidste del holder til mål og tager alle opgaver derfra. Et andet sted slutter før, så opgaven kører bagefter.
    if (placed && place.kind === "finale" && km !== null) return;
    out.push(leg);
  });
  if (!placed) out.push({ task: "attack", from: place.trigger });
  // Kronologi: strengt stigende km på tværs af gamle og nye punkter (sat-led tæller ikke).
  // Undtagelsen er serverens: de sidste 10 km lige efter et angreb, der begynder samme sted.
  let last = -Infinity;
  for (let i = 1; i < out.length; i++) {
    const from = out[i].from;
    if (!from || (from as { at: string }).at === "dropped") continue;
    const km = isPlaceTrigger7884(from) ? foot : triggerKm(from as StagePlanLeg["from"], route);
    if (km === null) continue;
    const afterAttack = from.at === "final_km" && Math.abs(km - last) < 1e-9 && isPlaceTrigger7884(out[i - 1].from);
    if (!(km > last) && !afterAttack) return null;
    last = km;
  }
  return out;
}

/** Som planWithAttack7884, men null, når angrebet ville fjerne en anden opgave i stilhed (#7417: motorens egne skift). Den sidste del er undtaget: dér tager angrebet opgavens plads, og feltet viser det. */
export function planWithRoom7884(legs: readonly StagePlanLeg[], place: AttackPlace7884 | null, route: StagePlanRoute): LegWithPlace[] | null {
  const plan = planWithAttack7884(legs, place, route);
  return plan && place && place.kind !== "finale" && skipsMore7417(plan as StagePlanLeg[], legs, withAttackZone7884(route, place)) ? null : plan;
}

/** Et angreb på de sidste 10 km er opgaven på de sidste 10 km: planen, som felterne viser den. Et andet sted: null. */
export function planAsLastTask7884(legs: readonly StagePlanLeg[] | null, place: AttackPlace7884 | null, route: StagePlanRoute): StagePlanLeg[] | null {
  if (!legs || place?.kind !== "finale") return null;
  return planWithAttack7884(legs, place, route)?.map((leg): StagePlanLeg => (isPlaceTrigger7884(leg.from) ? { task: leg.task, from: { at: "final_km" } } : leg as StagePlanLeg)) ?? null;
}

/**
 * Et angreb i planen, der ikke ligger ved et sted: fra en stignings top (gamle planer), på de sidste 10 km
 * eller fra starten ("Hård"). Null = intet.
 */
export function oldAttack7884(legs: readonly LegWithPlace[] | null | undefined): LegWithPlace | null {
  return (legs ?? []).find((leg, i) => leg.task === "attack" && !(i > 0 && isPlaceTrigger7884(leg.from))) ?? null;
}

/** Planen uden det angreb: opgaven før fortsætter. Kører han angreb fra starten, får han `opening`. Uden angreb: samme array. */
export function planWithoutOldAttack7884<T extends LegWithPlace>(legs: readonly T[], opening: StagePlanLeg["task"] | Pick<StagePlanLeg, "task" | "hunt">): T[] {
  if (!oldAttack7884(legs)) return legs as T[];
  const first = typeof opening === "string" ? { task: opening } : opening;
  const out: T[] = [];
  legs.forEach((leg, i) => {
    const next = i === 0 && leg.task === "attack" ? { ...leg, ...first } : leg;
    if (i > 0 && leg.task === "attack" && !isPlaceTrigger7884(leg.from)) return;
    if (out[out.length - 1]?.task === next.task) return;
    out.push(next);
  });
  return out;
}

/** Planerne uden det gamle angreb i den rækkefølge, de skal prøves: med holdplanens første opgave, ellers i læ. */
export function plansWithoutOldAttack7884(legs: readonly StagePlanLeg[], team: readonly StagePlanLeg[] | null): StagePlanLeg[][] {
  const opening = team?.[0]?.task;
  return (opening && opening !== "attack" ? [opening, "stay_sheltered" as const] : ["stay_sheltered" as const]).map((task) => planWithoutOldAttack7884(legs, task));
}

/**
 * Gamle planer angreb fra toppen af en stigning. Nu begynder et angreb ved foden (ejer 12/11), så planen
 * vises med angrebet ved foden af den samme stigning, og resten er uændret. Kan det ikke ligge der, køres
 * resten af planen uden det (`place` null). Null = planen har ikke sådan et angreb.
 */
export function attackFromFoot7884(legs: readonly StagePlanLeg[], places: readonly AttackPlace7884[], route: StagePlanRoute): { legs: LegWithPlace[]; place: string | null } | null {
  const at = legs.findIndex((leg, i) => i > 0 && leg.task === "attack" && leg.from?.at === "kom");
  if (at < 0) return null;
  const komIndex = (legs[at].from as { kom_index?: number }).kom_index;
  const place = places.find((p) => (p.trigger.at === "climb_start" && p.trigger.kom_index === komIndex) || (komIndex !== undefined && p.climb_indexes?.includes(komIndex) === true)) ?? null;
  const foot = place && footKm7884(place, route);
  const before = at === 1 ? 0 : triggerKm(legs[at - 1].from, route);
  if (!place || foot === null || before === null || !(foot > before)) return { legs: planWithoutOldAttack7884(legs as LegWithPlace[], "stay_sheltered"), place: null };
  return { legs: legs.map((leg, i): LegWithPlace => (i === at ? { ...leg, from: place.trigger } : leg)), place: place.key };
}

/** Hvor angrebet står i planen, i km: en stigning ved sin fod, et stykke, hvor det begynder, og den sidste del senest 10 km før mål, som motoren regner den. */
export function footKm7884(place: AttackPlace7884, route: StagePlanRoute): number | null {
  if (place.kind === "finale") return Math.min(place.foot_km ?? Infinity, Math.max(0, route.distance_km - STAGE_PLAN_FINAL_KM));
  const foot = place.foot_km ?? place.facts?.foot_km;
  return Number.isFinite(foot) ? foot : null;
}

/** Rytterens gemte række med eller uden sted: fingeraftrykket følger kun en plan med et sted. */
export function withAttackRoute7884<R extends { plan?: unknown; long_attack_route_7884?: unknown }>(rider: R, fingerprint: string | null): R {
  const hasPlace = Array.isArray(rider.plan) && attackPlaceKey7884(rider.plan as LegWithPlace[]) !== null;
  const { long_attack_route_7884: _old, ...rest } = rider;
  return (hasPlace && fingerprint ? { ...rest, long_attack_route_7884: fingerprint } : rest) as R;
}

/**
 * Ordren uden stederne (samme objekt, naar ingen rytter har et sted). Bruges naar loebet ikke tager imod
 * dem (kontakten slukket eller noedstop).
 */
export function orderWithoutAttack7884<O>(order: O): O {
  type Row = { plan?: unknown; long_attack_route_7884?: unknown };
  const riders: ReadonlyArray<Row> = ((order as { riders?: ReadonlyArray<Row> | null } | null)?.riders) ?? [];
  if (!riders.some((r) => Array.isArray(r.plan) && attackPlaceKey7884(r.plan as LegWithPlace[]) !== null)) return order;
  return {
    ...(order as object),
    riders: riders.map((r) => {
      if (!Array.isArray(r.plan) || attackPlaceKey7884(r.plan as LegWithPlace[]) === null) return r;
      const { long_attack_route_7884: _fp, ...rest } = r;
      return { ...rest, plan: planWithoutAttack7884(r.plan as LegWithPlace[]) };
    }),
  } as O;
}
