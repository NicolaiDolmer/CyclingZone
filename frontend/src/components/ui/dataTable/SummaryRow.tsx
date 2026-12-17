// #9447 · Sumlinjen nederst i den fælles tabel (ejer 17/12, valg 3, Forslag 1).
// Spec: docs/design/TABLE_STANDARD.md §6.
//
// Slukket som standard. En side tænder den ved at sende `summaryLabel` til tabellen
// og give de kolonner, der har noget at lægge sammen, `summary: (rows) => node`.
// Tabellen kalder selv `summary` med de VISTE rækker, så tallene altid følger
// filteret og altid står under deres egen kolonne.
//
// Linjen er tabellens <tfoot>: samme kolonnebredder som rækkerne uden at måle
// noget, og en skærmlæser læser den som tabellens sidste række.
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { summaryCellClass } from "../dataTableStyles.js";
import { summaryBottomCss, summaryCells, summaryFits, sumLines, sumsCollide, type SummaryColumn, type SummaryPlacement } from "./summaryRowModel.ts";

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
}

/** Bredden af kolonnerne foran navnet (nationen), så etiketten kan låses sammen med navnet. */
function useLeadWidth(enabled: boolean, leadCount: number) {
  const ref = useRef<HTMLTableCellElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const head = ref.current?.closest("table")?.tHead?.rows[0];
    if (!enabled || leadCount === 0 || !head) {
      setWidth(0);
      return undefined;
    }
    const leads = Array.from(head.cells).slice(0, leadCount);
    const measure = () => setWidth(leads.reduce((sum, cell) => sum + cell.getBoundingClientRect().width, 0));
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    for (const cell of leads) observer.observe(cell);
    return () => observer.disconnect();
  }, [enabled, leadCount]);
  return { ref, width };
}

/**
 * Summerne må aldrig gøre tabellen bredere end dens ramme, og to summer må aldrig
 * støde sammen til ét tal. Rækkens `data-fit` får den første form i `summaryFits`,
 * der opfylder begge dele. Er tabellen allerede bredere end rammen uden sumlinjen
 * (computer med mange kolonner), må linjen ikke gøre den bredere, end den var.
 *
 * Der begyndes altid forfra med den første form, så resultatet kun afhænger af
 * indhold og ramme. Samme mål giver samme svar, og målingen kan ikke køre i ring.
 * Alt sker før browseren tegner, så spilleren ser aldrig de forkastede former.
 */
function useFitInFrame(enabled: boolean, mobile: boolean) {
  const ref = useRef<HTMLTableRowElement | null>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    const table = row?.closest("table");
    const frame = table?.parentElement;
    if (!enabled || !row || !table || !frame) return undefined;
    const texts = Array.from(row.querySelectorAll<HTMLElement>("[data-sum-text]"));
    const tableWidth = () => table.getBoundingClientRect().width;
    const measure = () => {
      const tableLeft = table.getBoundingClientRect().left;
      return texts
        .map((el) => {
          const { left, width, top, bottom } = el.getBoundingClientRect();
          // Computerens etiket følger med ved vandret rul; regn med dens plads uden rul.
          const at = el.dataset.sumText === "pinned" ? tableLeft + PINNED_LABEL_INSET : left;
          return { el, left: at, right: at + width, width, top, bottom };
        })
        .filter((box) => box.width > 0);
    };
    const fit = () => {
      // Formen "float" melder ingen bredde: så bred er tabellen uden sumlinjen.
      let limit = frame.clientWidth;
      for (const form of summaryFits(mobile)) {
        row.dataset.fit = form;
        const width = tableWidth();
        if (form === "float") limit = Math.max(limit, width);
        if (!form.includes("rows") && width <= limit + 0.5 && !sumsCollide(measure())) return;
      }
      // Den sidste form ("rows"): fordel teksterne på linjer.
      const boxes = measure();
      sumLines(boxes).forEach((line, i) => boxes[i].el.style.setProperty("--sum-line", String(line)));
    };
    fit();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(fit);
    observer.observe(frame);
    observer.observe(table);
    for (const text of texts) observer.observe(text);
    // Kolonnerne kan flytte sig, uden at tabellen bliver bredere (fx når skriften er hentet).
    for (const head of table.tHead?.rows[0]?.cells ?? []) observer.observe(head);
    return () => observer.disconnect();
  });
  return ref;
}

/** Den fastlåste etikets afstand til tabellens venstre kant (`left-4` nedenfor). */
const PINNED_LABEL_INSET = 16;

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
}: SummaryRowProps) {
  const { labelSpan, leadCount, pinned, cells } = summaryCells(columns, { spanEmpty: mobile, labelled });
  const { ref, width } = useLeadWidth(pinned && !mobile, leadCount);
  const fixed = placement !== "static";
  const sums = cells.map((col) => (col.summary && rows.length > 0 ? col.summary(rows) : null));
  const rowRef = useFitInFrame(fixed, mobile);
  if (rows.length === 0) return null;

  const bottom: CSSProperties = placement === "static" ? {} : { bottom: summaryBottomCss(placement) };
  const pin = pinned && !mobile;
  return (
    <tfoot data-table-summary={placement}>
      <tr ref={rowRef} aria-rowindex={rowIndex} aria-labelledby={labelledBy} className={fixed ? "group/sum" : undefined}>
        {labelSpan > 0 && (
          <th
            ref={ref}
            id={labelId}
            scope="row"
            colSpan={labelSpan}
            className={summaryCellClass({ label: true, sticky: pin, placement, mobile, first: true, last: cells.length === 0 })}
            style={pin ? { ...bottom, left: -width } : bottom}
          >
            <span data-sum-text={pin ? "pinned" : ""} className={pin ? "sticky left-4 inline-block" : "group-data-[fit~=rows]/sum:inline-block"}>{label}</span>
          </th>
        )}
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
            })} ${!mobile && col.fold ? "hidden sm:table-cell" : ""}`}
            style={bottom}
          >
            {fixed && sums[i] != null ? (
              <span className={`flex ${col.tight === "matrix" ? "justify-center" : col.numeric ? "justify-end" : ""}`}>
                <span data-sum-text="" className="min-w-min group-data-[fit~=rows]/sum:mt-[calc(var(--sum-line,0)*1rem)]">{sums[i]}</span>
              </span>
            ) : sums[i]}
          </td>
        ))}
      </tr>
    </tfoot>
  );
}
