// #8419 · Én regel for navnene på rutens stigninger, for alle store ruteprofiler (Etape-fanen,
// løbssidens Ruten og Taktik, Planlægning). TASTE P19: navn, kategori og den rigtige højde på toppen.
//
// Målstigningen får plads først, så den hårdeste kategori, så flest stigningsmeter. Alt er felter med
// både bredde og højde: to navne må gerne stå over hinanden, og en top langt nede spærrer ikke for et
// navn højt oppe. En tekst prøver ved siden af sit mærke, den anden side og så lige over mærket; kan den
// hele tekst ikke stå, flytter et navn i vejen sig, hvis det kan, og ellers prøves navnet alene og så
// på to linjer. Et felt fri af kurven foretrækkes, og en tekst står aldrig lige over en anden stignings
// mærke, for så ligner den dens navn. Ren logik, ingen React.

export interface LabelBox { x0: number; x1: number; y0: number; y1: number }
export interface ClimbLabelLine { text: string; width: number; kind: "name" | "detail" }
/** Hvor teksten begynder: `x` og `side` vandret, `baselines` lodret (én pr. linje). */
export interface ClimbLabelSpot { side: "left" | "right"; x: number; variant: number; lines: ClimbLabelLine[]; baselines: number[]; box: LabelBox }
export interface ClimbLabelItem {
  /** Toppens punkt på profilen. */
  x: number;
  y: number;
  /** Måder at skrive teksten på, den bedste først; den første, der har plads, vælges. */
  variants: ClimbLabelLine[][];
}
export interface ClimbLabelInput {
  width: number;
  items: ClimbLabelItem[];
  /** Rækkefølgen, der får plads (indeks i `items`). */
  order: number[];
  /** Målstigningen; er der trangt om mærket, står navnet øverst på målstregen (`lineTop`), hvor "Mål" ellers står. */
  finish?: number | null;
  lineTop?: number;
  /** Andre mærker og tekster, der ikke må dækkes (spurter, mål, højdetal). */
  blocked?: LabelBox[];
  /** Kurvens punkt (SVG-y) ved et x; et felt over kurven foretrækkes. */
  curveY?: (x: number) => number;
  /** Øverste y en tekst må nå. */
  top?: number;
}

export const CLIMB_MARK_HALF = 11;
const MARK_TOP = 48, MARK_BOTTOM = 28, SIDE_GAP = 14, LINE = 14, EDGE = 6, OWN_GAP = 12;

/** Målstigningen: toppen ligger under 1 km fra mål. */
export const isFinishClimb = (crestKm: number, finishKm: number): boolean => finishKm > 0 && finishKm - crestKm < 1;

export interface ClimbRankInput { crestKm: number; rank: number; lengthKm?: number; gradient?: number }
/** Målstigningens plads i listen, eller null når etapen ikke slutter på toppen. */
export function finishClimbIndex(crests: number[], finishKm: number): number | null {
  const best = crests.reduce((b, km, i) => (isFinishClimb(km, finishKm) && (b < 0 || km >= crests[b]) ? i : b), -1);
  return best < 0 ? null : best;
}
/** Målstigningen først, så hårdeste kategori, så flest stigningsmeter, så tidligst på ruten. */
export function climbLabelOrder(climbs: ClimbRankInput[], finishKm: number): number[] {
  const last = finishClimbIndex(climbs.map((c) => c.crestKm), finishKm);
  const gain = (c: ClimbRankInput) => (c.lengthKm ?? 0) * (c.gradient ?? 0);
  return climbs.map((_, i) => i).sort((a, b) =>
    Number(b === last) - Number(a === last) || climbs[a].rank - climbs[b].rank || gain(climbs[b]) - gain(climbs[a]) || climbs[a].crestKm - climbs[b].crestKm || a - b);
}

/** Mærket og dets streg ned til kurven. */
export function climbMarkBoxes(x: number, y: number): LabelBox[] {
  return [{ x0: x - CLIMB_MARK_HALF, x1: x + CLIMB_MARK_HALF, y0: y - MARK_TOP, y1: y - MARK_BOTTOM }, { x0: x - 1, x1: x + 1, y0: y - MARK_BOTTOM, y1: y }];
}
/** Spurtens mærke og streg, som StageProfileV2 tegner dem. */
export function sprintMarkBoxes(x: number, y: number): LabelBox[] {
  return [{ x0: x - 8, x1: x + 8, y0: y - 36, y1: y - 20 }, { x0: x - 1, x1: x + 1, y0: y - 20, y1: y }];
}

export function boxesHit(a: LabelBox, b: LabelBox, padX = 0, padY = 0): boolean {
  return a.x0 < b.x1 + padX && a.x1 > b.x0 - padX && a.y0 < b.y1 + padY && a.y1 > b.y0 - padY;
}

// Bredden, målt på rigtige navne og tal i 12 px fed og 11 px: højst så meget pr. tegn, og lidt ekstra til korte tekster.
const NAME_CHAR = 6.3, DETAIL_CHAR = 5.5, SHORT = 5;
const line = (text: string, kind: ClimbLabelLine["kind"]): ClimbLabelLine => ({ text, kind, width: text.length * (kind === "name" ? NAME_CHAR : DETAIL_CHAR) + SHORT });

/** Navn og tal, så navnet alene, så navnet på to linjer. Uden navn kun tallene. */
export function climbLabelVariants(name: string, detail: string | null): ClimbLabelLine[][] {
  if (!name) return detail ? [[line(detail, "detail")]] : [];
  const out = [...(detail ? [[line(name, "name"), line(detail, "detail")]] : []), [line(name, "name")]];
  const words = name.split(" ");
  if (words.length > 1) {
    const cuts = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(" "), words.slice(i + 1).join(" ")]);
    const best = cuts.reduce((a, b) => (Math.max(b[0].length, b[1].length) < Math.max(a[0].length, a[1].length) ? b : a));
    out.push(best.map((text) => line(text, "name")));
  }
  return out;
}

/** Felterne for én skrivemåde i den rækkefølge, de prøves. */
function spots(it: ClimbLabelItem, variant: number, width: number, lineTop: number | null): ClimbLabelSpot[] {
  const texts = it.variants[variant], lines = texts.length, w = Math.max(...texts.map((l) => l.width));
  const sides: Array<"left" | "right"> = it.x > width * 0.6 ? ["left", "right"] : ["right", "left"];
  const make = (side: "left" | "right", x: number, bottom: number): ClimbLabelSpot => {
    return {
      side, x, variant, lines: texts,
      baselines: Array.from({ length: lines }, (_, i) => bottom - 3 - (lines - 1 - i) * LINE),
      box: { x0: side === "right" ? x : x - w, x1: side === "right" ? x + w : x, y0: bottom - lines * LINE, y1: bottom },
    };
  };
  // Ved siden af: midt for mærket. Over: teksten flugter med mærkets kant, dog fri af målstregen i højre kant.
  const middle = it.y - (MARK_TOP + MARK_BOTTOM) / 2 + (lines * LINE) / 2 + 1;
  const over = it.y - MARK_TOP - 3, edge = Math.min(width - EDGE, it.x + CLIMB_MARK_HALF);
  return [
    ...sides.map((s) => make(s, s === "right" ? it.x + SIDE_GAP : it.x - SIDE_GAP, middle)),
    ...sides.map((s) => make(s, s === "right" ? Math.max(0, it.x - CLIMB_MARK_HALF) : edge, over)),
    ...(lineTop === null ? [] : [make("left", width, lineTop - 1)]),
  ];
}

/** Plads til hver tekst; null = kun mærket (navnet står i listen under ruten). */
export function placeClimbLabels({ width, items, order, finish = null, lineTop, blocked = [], curveY, top = 0 }: ClimbLabelInput): Array<ClimbLabelSpot | null> {
  const out: Array<ClimbLabelSpot | null> = items.map(() => null);
  const taken = [...blocked, ...items.flatMap((it) => climbMarkBoxes(it.x, it.y))];
  const clear = (b: LabelBox) => {
    if (!curveY) return true;
    for (let x = b.x0; x <= b.x1; x += 4) if (curveY(x) < b.y1) return false;
    return true;
  };
  // 6 px luft også lodret: ellers læses to navne over hinanden som ét navn på to linjer.
  const meets = (a: LabelBox, b: LabelBox) => boxesHit(a, b, 6, 6);
  /** Står teksten lige over en anden stignings mærke? */
  const claimsOther = (i: number, b: LabelBox) => items.some((o, j) =>
    j !== i && b.x0 < o.x + CLIMB_MARK_HALF + 2 && b.x1 > o.x - CLIMB_MARK_HALF - 2 && b.y1 <= o.y - MARK_TOP + 2 && o.y - MARK_TOP - b.y1 < OWN_GAP);
  /** Felterne, der er fri af mærker, tal og kanter; fri af kurven først. */
  const open = (i: number, variant: number) => {
    const free = spots(items[i], variant, width, i === finish ? lineTop ?? null : null).filter(({ box }) =>
      box.x0 >= 0 && box.x1 <= width && box.y0 >= top && !taken.some((b) => boxesHit(box, b, 2)) && !claimsOther(i, box));
    return [...free.filter((s) => clear(s.box)), ...free.filter((s) => !clear(s.box))];
  };
  const hits = (spot: ClimbLabelSpot, except: number) => out.flatMap((o, j) => (o && j !== except && meets(spot.box, o.box) ? [j] : []));
  const place = (i: number, variant: number): boolean => {
    const choices = open(i, variant);
    const free = choices.find((s) => !hits(s, i).length);
    if (free) { out[i] = free; return true; }
    // Ét navn i vejen: kan det flytte til en anden af sine pladser uden at miste tekst, får begge plads.
    for (const s of choices) {
      const [j, ...more] = hits(s, i);
      if (more.length) continue;
      const moved = open(j, out[j]!.variant).find((o) => !meets(o.box, s.box) && !hits(o, j).length);
      if (moved) { out[j] = moved; out[i] = s; return true; }
    }
    return false;
  };
  for (const i of order) items[i].variants.some((_, variant) => place(i, variant));
  return out;
}
