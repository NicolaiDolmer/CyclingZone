// #9329 · Den virtualiserede krop til den færdige tabel. Egen fil, så
// @tanstack/react-virtual kun hentes, når en liste er længere end VIRTUAL_ROWS_OVER.
//
// Virker både når siden ruller (Chrome og telefoner) og når tabellens egen boks ruller
// (Safari og Firefox på computer). En række, der har fokus, bliver stående, selv om den
// rulles ud af billedet, så et halvt udfyldt felt ikke forsvinder.
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { defaultRangeExtractor, useVirtualizer, useWindowVirtualizer, type Range, type Virtualizer } from "@tanstack/react-virtual";

export interface VirtualRowsApi {
  scrollToIndex: (index: number) => void;
}

export interface StandardVirtualRowsProps {
  count: number;
  getKey: (index: number) => string | number;
  /** "window" = siden ruller; "box" = tabellens egen ramme ruller. */
  scroll: "window" | "box";
  scrollerRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLTableSectionElement | null>;
  rowPx: number;
  /** Rækkerne kan have forskellig højde (telefonen, hvor et navn kan fylde to linjer). */
  measured?: boolean;
  colSpan: number;
  /** Rækker, der altid er tegnet, fx dem med de længste navne, så kolonnerne ikke bliver bredere under rul. */
  always?: readonly number[];
  apiRef?: MutableRefObject<VirtualRowsApi | null>;
  renderRow: (index: number, measure?: (el: Element | null) => void) => ReactNode;
}

const OVERSCAN = 10;

export default function StandardVirtualRows(props: StandardVirtualRowsProps) {
  return props.scroll === "window" ? <WindowRows {...props} /> : <BoxRows {...props} />;
}

function useShared({ getKey, rowPx, bodyRef, always = [] }: StandardVirtualRowsProps) {
  const [focused, setFocused] = useState<number | null>(null);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return undefined;
    const onFocus = (e: FocusEvent) => {
      const index = (e.target as HTMLElement).closest<HTMLElement>("tr[data-row-index]")?.dataset.rowIndex;
      setFocused(index === undefined ? null : Number(index));
    };
    const onBlur = (e: FocusEvent) => {
      if (!body.contains(e.relatedTarget as Node | null)) setFocused(null);
    };
    body.addEventListener("focusin", onFocus);
    body.addEventListener("focusout", onBlur);
    return () => {
      body.removeEventListener("focusin", onFocus);
      body.removeEventListener("focusout", onBlur);
    };
  }, [bodyRef]);
  const alwaysKey = always.join();
  const rangeExtractor = useCallback(
    (range: Range) => {
      const shown = defaultRangeExtractor(range);
      const extra = [...(alwaysKey ? alwaysKey.split(",").map(Number) : []), ...(focused === null ? [] : [focused])].filter((index) => index < range.count);
      return extra.length ? [...new Set([...shown, ...extra])].sort((a, b) => a - b) : shown;
    },
    [focused, alwaysKey],
  );
  return { estimateSize: () => rowPx, getItemKey: getKey, overscan: OVERSCAN, rangeExtractor };
}

function WindowRows(props: StandardVirtualRowsProps) {
  const { bodyRef, count } = props;
  const [margin, setMargin] = useState(0);
  // Kroppens top i dokumentet. Alt over tabellen kan skifte højde (filtre, bannere).
  useLayoutEffect(() => {
    const measure = () => {
      const top = bodyRef.current?.getBoundingClientRect().top;
      if (top !== undefined) setMargin(Math.round(top + window.scrollY));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, [bodyRef]);
  const virtualizer = useWindowVirtualizer({
    ...useShared(props),
    count,
    scrollMargin: margin,
    // eslint-disable-next-line react-hooks/refs -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
    scrollPaddingStart: headHeight(bodyRef.current),
  });
  return <Rows {...props} margin={margin} virtualizer={virtualizer} />;
}

function BoxRows(props: StandardVirtualRowsProps) {
  const { scrollerRef, bodyRef, count } = props;
  const [head, setHead] = useState(0);
  // Overskriften kan blive højere, når kolonnerne skifter; samme tal tegner ikke om.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  useLayoutEffect(() => setHead(headHeight(bodyRef.current)));
  // eslint-disable-next-line react-hooks/incompatible-library -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const virtualizer = useVirtualizer({
    ...useShared(props),
    count,
    getScrollElement: () => scrollerRef.current,
    scrollMargin: head,
    scrollPaddingStart: head,
  });
  return <Rows {...props} margin={head} virtualizer={virtualizer} />;
}

const headHeight = (body: HTMLTableSectionElement | null): number =>
  body?.parentElement?.querySelector("thead")?.offsetHeight ?? 0;

function Spacer({ height, colSpan }: { height: number; colSpan: number }) {
  if (height <= 0) return null;
  return (
    <tr aria-hidden="true" data-virtual-spacer="">
      <td colSpan={colSpan} style={{ height, padding: 0, border: 0 }} />
    </tr>
  );
}

function Rows({ renderRow, measured, colSpan, apiRef, margin, virtualizer }: StandardVirtualRowsProps & { margin: number; virtualizer: Virtualizer<any, any> }) {
  useEffect(() => {
    if (!apiRef) return undefined;
    apiRef.current = { scrollToIndex: (index) => virtualizer.scrollToIndex(index) };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, virtualizer]);

  // En række, der allerede er tegnet, genbruges som samme element, så en rulning kun
  // tegner de rækker, der lige er kommet til. Tømmes, når siden tegner tabellen om.
  const cache = useRef<{ renderRow: unknown; rows: Map<number, ReactNode> }>({ renderRow: null, rows: new Map() });
  // eslint-disable-next-line react-hooks/refs -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const previous = cache.current.renderRow === renderRow ? cache.current.rows : new Map<number, ReactNode>();
  const items = virtualizer.getVirtualItems();
  // eslint-disable-next-line react-hooks/refs -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const rows = new Map(items.map((item) => [item.index, previous.get(item.index) ?? renderRow(item.index, measured ? virtualizer.measureElement : undefined)]));
  // eslint-disable-next-line react-hooks/refs -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  cache.current = { renderRow, rows };

  let bottom = margin;
  return (
    <>
      {items.map((item) => {
        const gap = item.start - bottom;
        // eslint-disable-next-line react-hooks/immutability -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
        bottom = item.end;
        return (
          <Fragment key={item.key}>
            <Spacer height={gap} colSpan={colSpan} />
            {rows.get(item.index)}
          </Fragment>
        );
      })}
      <Spacer height={virtualizer.getTotalSize() - (bottom - margin)} colSpan={colSpan} />
    </>
  );
}
