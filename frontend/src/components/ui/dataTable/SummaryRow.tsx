// #9447 · Sumlinjen nederst i den fælles tabel (ejer 17/12, valg 3, Forslag 1).
// Spec: docs/design/TABLE_STANDARD.md §6.
//
// Slukket som standard. En side tænder den ved at sende `summaryLabel` til tabellen
// og give de kolonner, der har noget at lægge sammen, `summary: (rows) => node`.
// Tabellen kalder selv `summary` med de VISTE rækker, så tallene altid følger
// filteret og altid står under deres egen kolonne.
//
// Linjen er tabellens <tfoot>: samme kolonnebredder som rækkerne, og en skærmlæser
// læser den som tabellens sidste række. Pladsen er almindelig CSS (summaryTextClass);
// kun to spørgsmål måles: kan tabellen rulle vandret, og støder to tekster sammen?
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { summaryCellClass, summaryTextClass } from "../dataTableStyles.js";
import { joinTableFit } from "./tableFit.ts";
import { summaryBottomCss, summaryCells, sumLines, sumsCollide, type SummaryColumn, type SummaryPlacement } from "./summaryRowModel.ts";

type Row = any;

interface SummaryRowProps {
  columns: SummaryColumn<Row, ReactNode>[];
  rows: Row[];
  label?: ReactNode;
  placement: SummaryPlacement;
  /** Telefonens tabel: smal gutter, runde hjørner og en etiket der må brede sig. */
  mobile?: boolean;
  /** Samme smalle gutter som telefonens dataceller, når der er mere end tre kolonner. */
  tightCells?: boolean;
  rowIndex?: number;
  /** false = kun tallenes celler (telefonens «Fuld tabel», hvor navnet er sin egen tabel). */
  labelled?: boolean;
  /** Etikettens id, så talrækken i «Fuld tabel» kan pege på den. */
  labelId?: string;
  /** Navnet til en række uden egen etiket (id'et på etiketten i navneblokken). */
  labelledBy?: string;
  /** #9329: den færdige tabel. Rækkernes egen luft pr. kolonne; kolonnerne foran navnet står også fast. */
  spaceOf?: (column: SummaryColumn<Row, ReactNode>) => string;
}

const widthOf = (el: Element) => el.getBoundingClientRect().width;

/** Sumlinjen beslutter sidst i tabellens fælles tilpasning (sidens trin har lavere tal). */
export const SUMMARY_FIT_ORDER = 100;

function textBoxes(row: HTMLTableRowElement) {
  return Array.from(row.querySelectorAll<HTMLElement>("[data-sum-text]"), (el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { el, left, right, top, bottom, lines: Math.max(1, Math.round((bottom - top) / parseFloat(getComputedStyle(el).lineHeight))) };
  }).filter((box) => box.right > box.left);
}

/**
 * Sætter rækkens `data-fit` (trinnet i tabellens fælles tilpasning, tableFit.ts). Svaret
 * er fjernet, når det kaldes, og sidens egne trin har allerede sat deres.
 */
function fitRow(row: HTMLTableRowElement, table: HTMLTableElement, frame: HTMLElement, mobile: boolean, leadCount: number) {
  // Bredden af kolonnerne foran navnet, så etiketten kan låses sammen med navnet.
  const lead = Array.from(table.tHead?.rows[0]?.cells ?? []).slice(0, leadCount).reduce((sum, cell) => sum + widthOf(cell), 0);
  row.style.setProperty("--sum-lead", `${lead}px`);
  // Telefonens tabel klipper i stedet for at rulle, så der er "wide" aldrig sandt.
  if (!mobile && widthOf(table) > frame.clientWidth + 1) {
    row.dataset.fit = "wide";
    return;
  }
  if (!sumsCollide(textBoxes(row))) return;
  row.dataset.fit = "rows";
  const boxes = textBoxes(row);
  sumLines(boxes).forEach((line, i) => boxes[i].el.style.setProperty("--sum-line", String(line)));
}

/**
 * Sumlinjens trin i tabellens fælles tilpasning (tableFit.ts). Det beslutter efter sidens
 * egne trin, og én observer for hele tabellen måler igen, kun når en størrelse er en anden.
 */
function useFitInFrame(enabled: boolean, mobile: boolean, leadCount: number, shape: string) {
  const ref = useRef<HTMLTableRowElement | null>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    const table = row?.closest("table");
    const frame = table?.parentElement;
    if (!enabled || !row || !table || !frame) return undefined;
    return joinTableFit(table, frame, {
      order: SUMMARY_FIT_ORDER,
      reset: () => {
        delete row.dataset.fit;
      },
      apply: () => fitRow(row, table, frame, mobile, leadCount),
      // Kolonnerne kan flytte sig, uden at tabellen bliver bredere (fx når skriften er hentet).
      // Højden tæller også: en etiket kan få en linje mere uden at blive bredere.
      watched: () => [...(table.tHead?.rows[0]?.cells ?? []), ...row.querySelectorAll("[data-sum-text]")],
    });
  }, [enabled, mobile, leadCount, shape]);
  return ref;
}

export function SummaryRow({
  columns,
  rows,
  label = null,
  placement,
  mobile = false,
  tightCells = false,
  rowIndex,
  labelled = true,
  labelId,
  labelledBy,
  spaceOf,
}: SummaryRowProps) {
  const { labelSpan, leadCount, pinned, cells } = summaryCells(columns, { spanEmpty: mobile, labelled });
  const fixed = placement !== "static";
  const sums = cells.map((col) => (col.summary ? col.summary(rows) : null));
  const shape = `${labelSpan}|${columns.map((col) => col.key).join()}|${sums.map((sum) => (sum == null ? 0 : 1)).join("")}`;
  const rowRef = useFitInFrame(fixed, mobile, spaceOf ? 0 : leadCount, shape);

  const bottom: CSSProperties = placement === "static" ? {} : { bottom: summaryBottomCss(placement) };
  const pin = pinned && !mobile;
  // Etiketten flugter med den første kolonnes venstre kant.
  const compactLabel = !mobile && Boolean(columns[0]?.compact);
  const fill = Boolean(spaceOf);
  const labelSpace = spaceOf && columns[0] ? spaceOf(columns[0]) : null;
  return (
    <tfoot data-table-summary={placement}>
      <tr ref={rowRef} aria-rowindex={rowIndex} aria-labelledby={labelledBy} className={fixed ? "group/sum" : undefined}>
        {labelSpan > 0 && (
          <th
            id={labelId}
            scope="row"
            colSpan={labelSpan}
            className={summaryCellClass({ label: true, sticky: pin, compact: compactLabel, placement, mobile, first: true, last: cells.length === 0, space: labelSpace })}
            style={pin && fixed ? { ...bottom, left: "calc(-1 * var(--sum-lead, 0px))" } : bottom}
          >
            {fixed ? (
              // Rullet vandret er kun navnets bredde synlig, så etiketten brydes inden for den.
              <span className={`${summaryTextClass({ label: true, fill })} ${pin ? `sticky ${compactLabel && !fill ? "left-2" : "left-4"} group-data-[fit=wide]/sum:max-w-[calc(100%-var(--sum-lead,0px))]` : ""}`}>
                <span data-sum-text="" className="min-w-min">{label}</span>
              </span>
            ) : label}
          </th>
        )}
        {/* `fold` skjules som i rækkerne: en tabel uden navnekolonne bruger også denne gren på telefon. */}
        {cells.map((col, i) => (
          <td
            key={col.key}
            className={`${summaryCellClass({
              numeric: col.numeric,
              stickyEnd: !mobile && col.stickyEnd,
              compact: mobile || col.compact,
              tight: col.tight || (mobile && tightCells),
              placement,
              mobile,
              first: labelSpan === 0 && i === 0,
              last: i === cells.length - 1,
              space: spaceOf?.(col),
            })} ${!mobile && col.fold ? "hidden sm:table-cell" : ""}`}
            style={bottom}
          >
            {fixed && sums[i] != null ? (
              <span className={summaryTextClass({ numeric: col.numeric, tight: col.tight, keep: col.summaryKeep, fill })}>
                <span data-sum-text="" className="min-w-min group-data-[fit=rows]/sum:mt-[calc(var(--sum-line,0)*1rem)]">{sums[i]}</span>
              </span>
            ) : sums[i]}
          </td>
        ))}
      </tr>
    </tfoot>
  );
}
