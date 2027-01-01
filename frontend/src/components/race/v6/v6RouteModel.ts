// #8253 · Én fælles rute i løbsside v6: den farvede profil fra Etape-fanen
// (StageProfileV2) med bjergpriser, mellemspurter og mål. Ren logik her, så
// reglerne kan testes uden React: hvilke punkter ruten har, hvad der står ved
// hvert mærke, og hvilke etiketter der får plads uden at overlappe.
import { sortedClimbs, type StageProfile } from "../stagePageV2/stagePageV2Model.ts";
import { boxesHit, climbLabelOrder, climbLabelVariants, climbMarkBoxes, finishClimbIndex, isFinishClimb, placeClimbLabels, sprintMarkBoxes, type ClimbLabelSpot, type LabelBox } from "../climbLabels.ts";

/** Samme grænse som StageProfileV2's smalle tegning: under den er ruten SMAL. */
export const V6_ROUTE_NARROW_BELOW = 640;
/** "Sidste 10 km" markeres kun, når etapen er længere end det. */
export const V6_ROUTE_FINAL_KM = 10;

export type V6RouteSize = "wide" | "narrow";
export function v6RouteSize(width: number): V6RouteSize {
  return width > 0 && width < V6_ROUTE_NARROW_BELOW ? "narrow" : "wide";
}

/** Kategori som Etape-fanens mærke skriver den (HC, 1-4, ellers "?"). */
export function v6RouteCategory(cat: string | null | undefined): string {
  const c = String(cat ?? "").toUpperCase();
  return c === "HC" ? "HC" : c || "?";
}

/** Hårdeste kategori først (HC, 1, 2, 3, 4); ukendt sidst. */
export function v6RouteCategoryRank(cat: string): number {
  if (cat === "HC") return 0;
  const n = Number(cat);
  return Number.isFinite(n) && n > 0 ? n : 9;
}

export interface V6RouteClimb { number: number; km: number; cat: string; name: string; rank: number; lengthKm: number; gradient: number }
export interface V6RouteSprint { number: number; km: number }
export interface V6RoutePoints { climbs: V6RouteClimb[]; sprints: V6RouteSprint[]; finishKm: number; finalKmFrom: number | null }

/**
 * Rutens punkter i km-orden. Bjergpriserne nummereres 1..n efter hvor de topper,
 * mellemspurterne 1..n efter km. Kun etapens egen profil; intet hentes.
 */
export function v6RoutePoints(profile: StageProfile): V6RoutePoints {
  const climbs = sortedClimbs(profile).map((c, i) => {
    const cat = v6RouteCategory(c.category);
    return { number: i + 1, km: Number(c.crest_km), cat, name: String(c.name ?? ""), rank: v6RouteCategoryRank(cat), lengthKm: Number(c.length_km), gradient: Number(c.avg_gradient) };
  });
  const sprints = (Array.isArray(profile.sprints) ? profile.sprints : [])
    .filter((s) => s && s.kind === "intermediate" && Number.isFinite(Number(s.km)))
    .map((s) => Number(s.km))
    .sort((a, b) => a - b)
    .map((km, i) => ({ number: i + 1, km }));
  const finishKm = Number(profile.distance_km) || 0;
  return { climbs, sprints, finishKm, finalKmFrom: finishKm > V6_ROUTE_FINAL_KM ? finishKm - V6_ROUTE_FINAL_KM : null };
}

/** Mål på toppen: StageProfileV2 tegner så ingen måltekst (stigningens mærke står der). */
export function v6SummitFinish(points: V6RoutePoints): boolean {
  const last = points.climbs[points.climbs.length - 1];
  return last != null && isFinishClimb(last.km, points.finishKm);
}

/** km som hele tal, som profilens akse og Etape-fanen skriver dem. */
export function v6RouteKm(km: number): number {
  return Math.round(km);
}

/** Teksten ved en bjergpris: bred = "#2 · km 56", smal = kun "#2" (km står i listen). */
export function v6ClimbTag(c: Pick<V6RouteClimb, "number" | "km">, size: V6RouteSize): string {
  return size === "narrow" ? `#${c.number}` : `#${c.number} · km ${v6RouteKm(c.km)}`;
}

/** Teksten ved en mellemspurt: bred = "km 42", smal = ingen (mærket alene; km står i listen). */
export function v6SprintTag(s: Pick<V6RouteSprint, "km">, size: V6RouteSize): string | null {
  return size === "narrow" ? null : `km ${v6RouteKm(s.km)}`;
}

// ── Etiketter uden overlap ─────────────────────────────────────────────────
//
// Stigningernes etiketter følger den fælles regel i ../climbLabels.ts: målstigningen først, så de
// hårdeste, og både bredde og højde regnes med. Bred: navn og "#2 · km 56"; smal: kun "#2" (navn og km
// står i listen). Spurternes km placeres til sidst på samme måde.

/** Anslået tekstbredde (font-data, tabular): bred nok til aldrig at undervurdere tal. */
export function v6TextWidth(text: string, fontPx: number): number {
  return Math.ceil(text.length * fontPx * 0.6);
}

export interface V6RouteLabelPlan {
  climbs: Array<{ spot: ClimbLabelSpot | null; tag: string; name: string | null }>;
  sprints: Array<{ side: "left" | "right" | null; tag: string | null }>;
}

export interface V6RouteLabelOptions {
  /** Felter der allerede er optaget: målets tekst og højdetallene i venstre side. */
  blocked?: LabelBox[];
  /** Målstregens øverste punkt. */
  lineTop?: number;
}

/** Spurtens tekst ved siden af dens mærke, som V6Route tegner den. */
export function v6SprintLabelBox(x: number, y: number, side: "left" | "right", tag: string): LabelBox {
  const w = v6TextWidth(tag, 11), x0 = side === "right" ? x + 11 : x - 11 - w;
  return { x0, x1: x0 + w, y0: y - 35, y1: y - 21 };
}

/** Hele etiket-planen for én tegning. `x` og `y` omsætter et km til pixel på profilen. */
export function v6RouteLabelPlan(points: V6RoutePoints, size: V6RouteSize, width: number, x: (km: number) => number, y: (km: number) => number, { blocked = [], lineTop }: V6RouteLabelOptions = {}): V6RouteLabelPlan {
  const texts = points.climbs.map((c) => ({ tag: v6ClimbTag(c, size), name: size === "wide" && c.name ? c.name : null }));
  const sprintMarks = points.sprints.flatMap((s) => sprintMarkBoxes(x(s.km), y(s.km)));
  const spots = placeClimbLabels({
    width,
    items: points.climbs.map((c, i) => ({ x: x(c.km), y: y(c.km), variants: climbLabelVariants(texts[i].name ?? "", texts[i].tag) })),
    order: climbLabelOrder(points.climbs.map((c) => ({ crestKm: c.km, rank: c.rank, lengthKm: c.lengthKm, gradient: c.gradient })), points.finishKm),
    finish: finishClimbIndex(points.climbs.map((c) => c.km), points.finishKm),
    lineTop,
    blocked: [...blocked, ...sprintMarks],
    curveY: (px) => y((px / width) * points.finishKm),
  });
  const taken = [...blocked, ...points.climbs.flatMap((c) => climbMarkBoxes(x(c.km), y(c.km))), ...spots.flatMap((s) => (s ? [s.box] : []))];
  const sprints = points.sprints.map((s, i): V6RouteLabelPlan["sprints"][number] => {
    const tag = v6SprintTag(s, size);
    if (!tag) return { side: null, tag };
    const sx = x(s.km), others = sprintMarks.filter((_, j) => Math.floor(j / 2) !== i);
    const side = (sx > width * 0.6 ? ["left", "right"] as const : ["right", "left"] as const).find((d) => {
      const box = v6SprintLabelBox(sx, y(s.km), d, tag);
      return box.x0 >= 0 && box.x1 <= width && ![...taken, ...others].some((b) => boxesHit(box, b, 4));
    }) ?? null;
    if (side) taken.push(v6SprintLabelBox(sx, y(s.km), side, tag));
    return { side, tag };
  });
  return { climbs: texts.map((text, i) => ({ ...text, spot: spots[i] })), sprints };
}
