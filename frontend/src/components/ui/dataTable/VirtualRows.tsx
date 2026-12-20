// #9074 · Den virtualiserede tabelkrop (@tanstack/react-virtual). Egen fil, så
// biblioteket kun hentes, når en tabel har over VIRTUALIZE_ROW_THRESHOLD rækker.
//
// Polstringsrækker øverst og nederst i <tbody> (frem for absolut placerede
// rækker), så tabellens kolonnebredder, sticky overskrift og sticky navnekolonne
// opfører sig som i en almindelig tabel.
import { useEffect, useLayoutEffect, useRef } from "react";
import type { MutableRefObject, ReactNode, RefObject } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { withoutSums } from "./summaryRowModel.ts";
import { virtualPadding } from "./tanstackTableModel.ts";

export interface VirtualRowsApi {
  scrollToIndex: (index: number) => void;
}

interface VirtualRowsProps {
  count: number;
  getKey: (index: number) => string | number;
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** Overskriftens højde: rækkerne begynder under den i scroll-boksen. */
  scrollMargin: number;
  estimateSize: number;
  overscan: number;
  colSpan: number;
  /** Kolonnesættets nøgler: bredde-låsen nulstilles, når det ændres (ikke kun antallet). */
  columnsKey: string;
  apiRef: MutableRefObject<VirtualRowsApi | null>;
  renderRow: (index: number, measure: (el: Element | null) => void) => ReactNode;
}

export default function VirtualRows({ count, getKey, scrollerRef, scrollMargin, estimateSize, overscan, colSpan, columnsKey, apiRef, renderRow }: VirtualRowsProps) {
  // eslint-disable-next-line react-hooks/incompatible-library -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => estimateSize,
    getItemKey: getKey,
    overscan,
    scrollMargin,
  });
  useEffect(() => {
    apiRef.current = { scrollToIndex: (index) => virtualizer.scrollToIndex(index) };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, virtualizer]);

  // Kolonnebredder: i en almindelig tabel bestemmer ALLE rækker bredden; her kun
  // de synlige. Så en kolonne ikke hopper smallere/bredere under scroll, låses
  // hver overskrift til den største bredde, den har haft (kun vokse, aldrig
  // krympe). Måles kun når de tegnede rækker eller kolonnesættet skifter.
  // Nulstilles når kolonnesættet ændres, og fjernes ved afmontering.
  const items = virtualizer.getVirtualItems();
  const firstIndex = items[0]?.index ?? -1;
  const lastIndex = items[items.length - 1]?.index ?? -1;
  const widest = useRef<{ columnsKey: string; widths: number[] }>({ columnsKey, widths: [] });
  useLayoutEffect(() => {
    const heads = scrollerRef.current?.querySelectorAll<HTMLTableCellElement>("thead th");
    if (!heads) return;
    if (widest.current.columnsKey !== columnsKey) {
      heads.forEach((th) => (th.style.minWidth = ""));
      widest.current = { columnsKey, widths: [] };
    }
    withoutSums(heads[0]?.closest("table"), () => {
      heads.forEach((th, i) => {
        const width = th.getBoundingClientRect().width;
        if (width > (widest.current.widths[i] ?? 0)) {
          widest.current.widths[i] = width;
          th.style.minWidth = `${width}px`;
        }
      });
    });
  }, [scrollerRef, columnsKey, firstIndex, lastIndex, renderRow]);
  useEffect(() => {
    const scroller = scrollerRef.current;
    return () => scroller?.querySelectorAll<HTMLTableCellElement>("thead th").forEach((th) => (th.style.minWidth = ""));
  }, [scrollerRef]);

  // Rækker der allerede er tegnet, genbruges som samme element: React springer dem
  // så over, og en scroll-frame tegner kun de rækker, der lige er rullet ind.
  // Kassen tømmes, når siden tegner tabellen om (ny renderRow).
  const rowCache = useRef<{ renderRow: VirtualRowsProps["renderRow"] | null; rows: Map<number, ReactNode> }>({ renderRow: null, rows: new Map() });
  if (rowCache.current.renderRow !== renderRow) rowCache.current = { renderRow, rows: new Map() };

  const previous = rowCache.current.rows;
  const visible = new Map<number, ReactNode>();
  for (const item of items) {
    visible.set(item.index, previous.get(item.index) ?? renderRow(item.index, virtualizer.measureElement));
  }
  rowCache.current.rows = visible;
  const padding = virtualPadding(items, virtualizer.getTotalSize(), scrollMargin);
  return (
    <>
      {padding.top > 0 && (
        <tr aria-hidden="true" data-virtual-spacer="">
          <td colSpan={colSpan} style={{ height: padding.top, padding: 0, border: 0 }} />
        </tr>
      )}
      {items.map((item) => visible.get(item.index))}
      {padding.bottom > 0 && (
        <tr aria-hidden="true" data-virtual-spacer="">
          <td colSpan={colSpan} style={{ height: padding.bottom, padding: 0, border: 0 }} />
        </tr>
      )}
    </>
  );
}
