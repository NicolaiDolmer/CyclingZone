// #7884: hvad der står om hvert sted i listen "Angrib fra et bestemt sted": navnet, en lille linje om, hvad stedet
// er, og kilometeren. Kun nøgler og tal; brættet oversætter.
import { formatNumber } from "../../lib/intl.js";
import type { AttackPlace7884 } from "./longAttack7884Model.ts";

type TFn = (key: string, params?: Record<string, unknown>) => string;

/** Et stykke med så mange stjerner (1-5) hedder "hårde brosten". */
const HARD_STARS = 4;
/** En stigning op til denne længde hedder en bakke. */
const HILL_KM = 2.5;
const STEEP_GRADIENT = 8;
const LAST_KM = 10;

const km = (v: number) => formatNumber(v, { maximumFractionDigits: 1 });
const ground = (t: TFn, surface: "cobbles" | "gravel", stars?: number | null) => t(`attack7884.ground.${surface}${(stars ?? 0) >= HARD_STARS ? "Hard" : ""}`);

/** Stedets navn. */
export function placeTitle7884(t: TFn, place: AttackPlace7884): string {
  const l = place.label;
  if (l.key === "finale") return l.name ? t("attack7884.top", { name: l.name }) : l.to_go_km === undefined || l.to_go_km === LAST_KM ? t("orders.lastTen") : t("attack7884.lastKm", { km: l.to_go_km });
  if (l.key === "sector") return l.name ?? ground(t, l.surface, place.facts.stars);
  const base = l.key === "climb" ? l.name : t("attack7884.unnamed", { category: l.category, km: l.km });
  return l.summit_finish ? t("attack7884.summit", { name: base }) : base;
}

/** Linjen under navnet. Null, når navnet siger det hele. */
export function placeSub7884(t: TFn, place: AttackPlace7884): string | null {
  const { label: l, facts: f } = place;
  if (l.key === "finale") return l.name ? t("attack7884.toGo", { km: l.to_go_km }) : null;
  if (f.length_km === undefined) return null;
  if (l.key === "sector") {
    const key = f.climb_name === undefined ? "sector" : f.climb_name === null || f.climb_name === l.name ? "sectorUphill" : "sectorClimb";
    return t(`attack7884.${key}`, { ground: ground(t, l.surface, f.stars), climb: f.climb_name ?? undefined, km: km(f.length_km) });
  }
  const kind = (f.length_km <= HILL_KM ? "hill" : "climb") + ((f.gradient ?? 0) >= STEEP_GRADIENT ? "Steep" : "");
  return t(`attack7884.${kind}`, { surface: f.surface ?? "none", km: km(f.length_km) });
}

/** Stedet i det valgte felt: navnet og hvor det er. */
export function placeChosen7884(t: TFn, place: AttackPlace7884): string {
  const title = placeTitle7884(t, place);
  if (place.label.key !== "finale") return t("attack7884.from", { place: title, km: place.facts.foot_km });
  const sub = placeSub7884(t, place);
  return sub ? `${title}, ${sub}` : title;
}
