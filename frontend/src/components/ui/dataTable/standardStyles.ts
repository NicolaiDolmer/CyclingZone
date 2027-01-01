// #9329 · Cellernes klasser i den færdige tabel. Farver, kanter og gutter er de samme som
// i dataTableStyles.js; forskellen er rækkens højde (33 px med mus, 45 px med finger,
// 44 px i telefonens form) og at flaget, navnet og højre kant kan stå fast hver for sig.
import { ZONES } from "../dataTableStyles.js";
import { SENTENCE_CASE } from "../sentenceCase.ts";
import { keepVar, LEAD_VAR, NATION_VAR, RANK_VAR } from "./useColumnWidths.ts";
import type { CSSProperties } from "react";

/** table = computer; phone = navn + tre kolonner; full = telefonens Fuld tabel. */
export type TableForm = "table" | "phone" | "full";
export type Pin = "lead" | "name" | "end" | null;

interface CellOptions {
  form: TableForm;
  pin: Pin;
  slot?: string;
  numeric?: boolean;
  /** Højrestillet uden talskrift. */
  alignEnd?: boolean;
  /** `matrix`: evnerne. `beforeMatrix`: tæt, men med 8 px frem til den første evne. */
  tight?: boolean | "matrix" | "beforeMatrix";
  /** Telefonen med lange overskrifter: lidt mindre luft, så tre kolonner kan være der. */
  dense?: boolean;
  /** Kolonnens nøgle, når den altid skal kunne ses (`keep` på kolonnen). */
  keep?: string;
  /** Yderst i en gruppe af kolonner, der altid kan ses. */
  keepStart?: boolean;
  keepEnd?: boolean;
}

const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

const align = ({ numeric, alignEnd, tight }: CellOptions) => (tight === "matrix" ? "text-center" : numeric || alignEnd ? "text-right" : "text-left");

// Telefonens tabel går helt ud til skærmens kanter, så første og sidste kolonne får
// sidens egen luft (16 px).
export function gutter({ form, pin, slot, tight, dense }: CellOptions): string {
  if (slot === "rank") return form === "table" ? "w-px pl-4 pr-1.5" : "w-px pl-4 pr-1";
  if (slot === "rank_change") return "w-px px-1.5";
  if (pin === "lead") return form === "table" ? "pl-4 pr-0" : "w-px pl-2 first:pl-4 pr-0";
  if (form === "phone") return pin === "name" ? (dense ? "w-full px-1.5 first:pl-4" : "w-full px-2 first:pl-4") : dense ? "px-1 last:pr-3" : "px-1.5 last:pr-4";
  if (pin === "name") return form === "full" ? "px-2 first:pl-4" : "pl-2.5 pr-3 first:pl-4";
  // Ønskestjernen og Sammenlign er én knap: kolonnen er ikke bredere end den.
  if (slot === "watch" || slot === "compare") return "w-px px-1 pointer-coarse:px-1.5";
  if (tight === "matrix") return "w-px px-0.5 last:pr-2";
  if (tight === "beforeMatrix") return "pl-1 pr-1.5 last:pr-2";
  if (tight) return "px-1 last:pr-2";
  // 8 px på hver side (ejer 17/12): så kan stjerne, Sammenlign, Hold og Status ses ved 1440 px.
  return "px-2";
}

// Fast i siden kun på computer: telefonens Fuld tabel er to lag, ikke CSS sticky (D-047).
function pinned({ form, pin }: CellOptions): string {
  if (form !== "table" || !pin) return "";
  if (pin === "end") return "sticky right-0 border-l border-cz-border";
  return pin === "name" ? "sticky border-r border-cz-border" : "sticky left-0";
}

/** Ændringen låses lige til højre for placeringen, så flaget og til sidst navnet. */
export function pinStyle({ form, pin, slot, keep }: Pick<CellOptions, "form" | "pin" | "slot" | "keep">): CSSProperties | undefined {
  if (form !== "table") return undefined;
  if (keep) return { left: `var(${keepVar(keep, "left")}, auto)`, right: `var(${keepVar(keep, "right")}, auto)` };
  if (pin === "name") return { left: `var(${LEAD_VAR}, 0px)` };
  if (slot === "rank_change") return { left: `var(${RANK_VAR}, 0px)` };
  return slot === "nation" ? { left: `var(${NATION_VAR}, 0px)` } : undefined;
}

/**
 * Streg om de kolonner, der altid kan ses, når tabellen ruller, så man ser, at de andre ruller
 * ind under dem. Ikke en kant: den ville ændre kolonnens bredde.
 */
const KEEP_START =
  "in-data-[table-scrolls]:before:absolute in-data-[table-scrolls]:before:inset-y-0 in-data-[table-scrolls]:before:left-0 in-data-[table-scrolls]:before:w-px in-data-[table-scrolls]:before:bg-cz-border in-data-[table-scrolls]:before:content-['']";
const KEEP_END =
  "in-data-[table-scrolls]:after:absolute in-data-[table-scrolls]:after:inset-y-0 in-data-[table-scrolls]:after:right-0 in-data-[table-scrolls]:after:w-px in-data-[table-scrolls]:after:bg-cz-border in-data-[table-scrolls]:after:content-['']";
const keepEdges = (o: CellOptions) => join(o.keepStart && KEEP_START, o.keepEnd && KEEP_END);

export function headCellClass(o: CellOptions & { movable?: boolean; dragging?: boolean; fixedHead?: boolean }): string {
  const sticky = o.fixedHead !== false;
  return join(
    "bg-cz-card font-data text-2xs font-semibold uppercase text-cz-3",
    o.dense ? "tracking-normal" : "tracking-[.06em]",
    SENTENCE_CASE,
    gutter(o),
    align(o),
    // Fuld tabel er to lag: to linjer tekst skal kunne være inden for samme faste højde.
    // Evnernes sorteringspil står i luften under ordet (TASTE P22); derfor pb-2.5.
    o.form === "full" ? "h-[45px] py-1 align-middle leading-tight" : "pt-2 pb-2.5 align-bottom",
    sticky && `sticky top-0 ${o.form === "table" && (o.pin || o.keep) ? "z-table-corner" : "z-table-head"}`,
    pinned(o).replace("sticky ", ""),
    keepEdges(o),
    o.movable && "cursor-grab select-none",
    o.movable && o.keep && "in-data-[table-scrolls]:cursor-default",
    o.dragging && "opacity-50",
  );
}

/**
 * En lang overskrift brydes mellem ord i stedet for at gøre kolonnen bred ("NATUURLIJKE
 * ROL"). Inde i et ord kun, når ét ord alene er længere end loftet; er der ikke plads på
 * telefonen, vises én kolonne færre. Pilen ved siden af ordet har sin egen plads oven i loftet.
 */
export const HEAD_TEXT = "relative inline-block max-w-[calc(16ch+1rem)] text-balance wrap-break-word whitespace-normal align-bottom";

/** Et kort ord brydes aldrig. */
export const headWrap = (header: string): string =>
  header.length <= 12 && !/\s/.test(header) ? "whitespace-nowrap!" : "";

export function bodyCellClass(o: CellOptions & { zone?: string | null; edgeTop?: boolean; edgeBottom?: boolean }): string {
  const z = o.zone ? ZONES[o.zone as keyof typeof ZONES] : undefined;
  const opaque = o.form === "table" && (o.pin || o.keep);
  return join(
    "text-sm text-cz-1 [&>*]:align-middle",
    // Navnet har samme vægt som i den gamle tabel (telefonen fremhæver selv efternavnet).
    o.form === "table" && o.pin === "name" && "font-medium",
    o.form === "phone" ? "h-[44px] py-0" : o.form === "full" ? "h-[45px] py-0 whitespace-nowrap" : "h-[33px] py-0 whitespace-nowrap pointer-coarse:h-[45px]",
    gutter(o),
    align(o),
    o.numeric && "font-data tabular-nums",
    pinned(o),
    o.keep && "sticky",
    keepEdges(o),
    opaque && "z-table-col",
    z ? (opaque ? z.stickyCell : z.cell) : opaque ? "bg-cz-card group-hover:bg-cz-subtle" : "",
    z && o.edgeTop ? z.edgeTop : "border-t border-cz-border",
    z && o.edgeBottom ? z.edgeBottom : "",
  );
}

/** Afsnittets linje (fx en træningsgruppe): navnet til venstre, dets knapper til højre. */
export function sectionHeadClass({ form, end = false }: { form: TableForm; end?: boolean }): string {
  return join(
    "border-t border-cz-border bg-cz-subtle align-middle font-normal",
    form === "phone" ? "h-[53px] py-1" : "h-[37px] py-0.5 pointer-coarse:h-[53px]",
    end ? "pl-2 pr-4 text-right" : "pl-4 pr-2 text-left",
  );
}
