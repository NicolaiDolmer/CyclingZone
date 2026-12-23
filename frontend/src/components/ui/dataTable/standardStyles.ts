// #9329 · Cellernes klasser i den færdige tabel. Farver, kanter og gutter er de samme som
// i dataTableStyles.js; forskellen er rækkens højde (33 px med mus, 45 px med finger,
// 44 px i telefonens form) og at flaget, navnet og højre kant kan stå fast hver for sig.
import { ZONES } from "../dataTableStyles.js";
import { SENTENCE_CASE } from "../sentenceCase.ts";
import { LEAD_VAR, RANK_VAR } from "./useColumnWidths.ts";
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
  tight?: boolean | "matrix";
  /** Telefonen med lange overskrifter: lidt mindre luft, så tre kolonner kan være der. */
  dense?: boolean;
}

const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

const align = ({ numeric, alignEnd, tight }: CellOptions) => (tight === "matrix" ? "text-center" : numeric || alignEnd ? "text-right" : "text-left");

// Telefonens tabel går helt ud til skærmens kanter, så første og sidste kolonne får
// sidens egen luft (16 px).
function gutter({ form, pin, slot, tight, dense }: CellOptions): string {
  if (slot === "rank") return form === "table" ? "w-px pl-4 pr-1.5" : "w-px pl-4 pr-1";
  if (pin === "lead") return form === "table" ? "pl-4 pr-0" : "w-px pl-2 first:pl-4 pr-0";
  if (form === "phone") return pin === "name" ? (dense ? "w-full px-1.5 first:pl-4" : "w-full px-2 first:pl-4") : dense ? "px-1 last:pr-3" : "px-1.5 last:pr-4";
  if (pin === "name") return form === "full" ? "px-2 first:pl-4" : "pl-2.5 pr-3 first:pl-4";
  // Ønskestjernen og Sammenlign er én knap: kolonnen er ikke bredere end den.
  if (slot === "watch" || slot === "compare") return "w-px px-1 pointer-coarse:px-1.5";
  if (tight === "matrix") return "w-px px-0.5 last:pr-2";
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

/** Flaget låses lige til højre for placeringen og navnet lige til højre for flaget. */
export function pinStyle({ form, pin, slot }: Pick<CellOptions, "form" | "pin" | "slot">): CSSProperties | undefined {
  if (form !== "table") return undefined;
  if (pin === "name") return { left: `var(${LEAD_VAR}, 0px)` };
  return slot === "nation" ? { left: `var(${RANK_VAR}, 0px)` } : undefined;
}

export function headCellClass(o: CellOptions & { movable?: boolean; dragging?: boolean; fixedHead?: boolean }): string {
  const sticky = o.fixedHead !== false;
  return join(
    "bg-cz-card font-data text-2xs font-semibold uppercase text-cz-3",
    o.dense ? "tracking-normal" : "tracking-[.06em]",
    SENTENCE_CASE,
    gutter(o),
    align(o),
    // Fuld tabel er to lag: to linjer tekst skal kunne være inden for samme faste højde.
    // Sorteringspilen står i luften under ordet, så den ikke fylder i bredden; derfor pb-2.5.
    o.form === "full" ? "h-[45px] py-1 align-middle leading-tight" : "pt-2 pb-2.5 align-bottom",
    sticky && `sticky top-0 ${o.form === "table" && o.pin ? "z-table-corner" : "z-table-head"}`,
    pinned(o).replace("sticky ", ""),
    o.movable && "cursor-grab select-none",
    o.dragging && "opacity-50",
  );
}

/**
 * En lang overskrift brydes mellem ord i stedet for at gøre kolonnen bred ("NATUURLIJKE
 * ROL"). Inde i et ord kun, når ét ord alene er længere end loftet; er der ikke plads på
 * telefonen, vises én kolonne færre.
 */
export const HEAD_TEXT = "relative inline-block max-w-[16ch] text-balance wrap-break-word whitespace-normal align-bottom";

/** Et kort ord brydes aldrig. */
export const headWrap = (header: string): string =>
  header.length <= 12 && !/\s/.test(header) ? "whitespace-nowrap!" : "";

export function bodyCellClass(o: CellOptions & { zone?: string | null; edgeTop?: boolean; edgeBottom?: boolean }): string {
  const z = o.zone ? ZONES[o.zone as keyof typeof ZONES] : undefined;
  const opaque = o.form === "table" && o.pin;
  return join(
    "text-sm text-cz-1 [&>*]:align-middle",
    o.form === "phone" ? "h-[44px] py-0" : o.form === "full" ? "h-[45px] py-0 whitespace-nowrap" : "h-[33px] py-0 whitespace-nowrap pointer-coarse:h-[45px]",
    gutter(o),
    align(o),
    o.numeric && "font-data tabular-nums",
    pinned(o),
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
