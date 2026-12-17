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
import { summaryBottomCss, summaryCells, type SummaryColumn, type SummaryPlacement } from "./summaryRowModel.ts";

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
  if (rows.length === 0) return null;

  const bottom: CSSProperties = placement === "static" ? {} : { bottom: summaryBottomCss(placement) };
  const pin = pinned && !mobile;
  return (
    <tfoot data-table-summary={placement}>
      <tr aria-rowindex={rowIndex} aria-labelledby={labelledBy}>
        {labelSpan > 0 && (
          <th
            ref={ref}
            id={labelId}
            scope="row"
            colSpan={labelSpan}
            className={summaryCellClass({ label: true, sticky: pin, placement, mobile, first: true, last: cells.length === 0 })}
            style={pin ? { ...bottom, left: -width } : bottom}
          >
            <span className={pin ? "sticky left-4 inline-block" : undefined}>{label}</span>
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
            {col.summary ? col.summary(rows) : null}
          </td>
        ))}
      </tr>
    </tfoot>
  );
}
