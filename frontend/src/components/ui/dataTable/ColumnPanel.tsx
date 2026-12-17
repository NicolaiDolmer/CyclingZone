// #9329 · Kolonnevælgerens indhold i den færdige tabel: alle kolonner i tabellens egen
// rækkefølge. Tryk på en kolonne viser eller skjuler den; håndtaget (mus) eller pilene
// (telefon og finger) flytter den. Navnet står altid først og kan ikke skjules.
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, GripVerticalIcon, UndoIcon } from "../icons/index.jsx";
import { moveBefore, moveStep } from "../../../lib/tableColumnChoice.ts";
import { useReorderDrag } from "./useReorderDrag.ts";

export interface PanelColumn {
  key: string;
  label: string;
  locked: boolean;
  fixed: boolean;
  group?: string;
}

export interface ColumnPanelProps {
  /** Flaget, navnet og andre faste kolonner først, derefter de flytbare i vist rækkefølge. */
  columns: readonly PanelColumn[];
  hidden: ReadonlySet<string>;
  /** Grupper med fælles «Vis alle» / «Skjul alle» (fx de 15 evner). */
  groups?: readonly { key: string; label: string }[];
  /** Pile i stedet for håndtag. */
  arrows: boolean;
  /** Telefonen: så mange synlige kolonner står ved siden af navnet. */
  phoneCount?: number | null;
  canReset: boolean;
  onToggle: (key: string) => void;
  onToggleGroup: (group: string, keys: string[], hide: boolean) => void;
  onOrder: (key: string, next: readonly string[]) => void;
  onReset: () => void;
}

const ICON_BUTTON =
  "inline-flex h-11 w-11 flex-none items-center justify-center rounded-cz text-cz-2 transition-colors hover:text-cz-1 disabled:opacity-30";
const TEXT_BUTTON = "inline-flex min-h-11 items-center gap-2 px-2 text-xs font-medium text-cz-2 hover:text-cz-1 disabled:opacity-40";

/** Det nærmeste felt, der faktisk ruller (arkets krop). */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY)) node = node.parentElement;
  return node;
}

export function ColumnPanel({
  columns,
  hidden,
  groups = [],
  arrows,
  phoneCount = null,
  canReset,
  onToggle,
  onToggleGroup,
  onOrder,
  onReset,
}: ColumnPanelProps) {
  const { t } = useTranslation("common");
  const [message, setMessage] = useState("");
  const listRef = useRef<HTMLUListElement | null>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    scrollerRef.current = scrollParent(listRef.current);
  }, []);

  const movable = columns.filter((c) => !c.fixed);
  const order = useMemo(() => movable.map((c) => c.key), [movable.map((c) => c.key).join(",")]);

  // Efter et tryk på en pil kan knappen være blevet slukket (øverst eller nederst).
  // Fokus flyttes så til den anden pil, så tastaturet ikke mister sin plads.
  const refocus = useRef<{ key: string; name: string } | null>(null);
  useEffect(() => {
    const wanted = refocus.current;
    refocus.current = null;
    if (!wanted) return;
    const item = listRef.current?.querySelector(`[data-panel-key="${CSS.escape(wanted.key)}"]`);
    const button =
      item?.querySelector<HTMLButtonElement>(`button[data-move="${wanted.name}"]:not(:disabled)`) ??
      item?.querySelector<HTMLButtonElement>("button[data-move]:not(:disabled)");
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
  }, [order]);

  const commit = (key: string, next: readonly string[], from: string | null) => {
    if (next.every((k, i) => k === order[i])) return;
    if (from) refocus.current = { key, name: from };
    onOrder(key, next);
    const column = movable.find((c) => c.key === key)?.label ?? key;
    setMessage(t("table.columns.moved", { column, position: next.indexOf(key) + 1, total: next.length }));
  };

  const drag = useReorderDrag({
    axis: "y",
    scroller: scrollerRef,
    slots: () =>
      Array.from(listRef.current?.querySelectorAll<HTMLElement>("li[data-panel-movable]") ?? [], (li) => {
        const box = li.getBoundingClientRect();
        return { key: li.dataset.panelKey ?? "", start: box.top, end: box.bottom };
      }),
    onDrop: (key, before) => commit(key, moveBefore(order, key, before), null),
  });

  const visible = movable.filter((c) => !hidden.has(c.key));
  const lastOnPhone = phoneCount === null ? null : visible[phoneCount - 1]?.key ?? null;
  const top = listRef.current?.getBoundingClientRect().top ?? 0;

  return (
    <div data-testid="column-panel">
      <p className="mb-2 text-xs text-cz-3">
        {phoneCount === null ? t("table.columns.hintDrag") : t("table.columns.hintPhone", { shown: phoneCount })}
      </p>
      <button type="button" data-testid="columns-reset" className={`${TEXT_BUTTON} mb-1 px-0!`} disabled={!canReset}
        onClick={() => {
          onReset();
          setMessage(t("table.columns.resetDone"));
        }}>
        <UndoIcon size={16} aria-hidden="true" />
        {t("table.columns.reset")}
      </button>
      {groups.map((group) => {
        const keys = movable.filter((c) => c.group === group.key && !c.locked).map((c) => c.key);
        if (keys.length < 2) return null;
        const id = `columns-${group.key}`;
        return (
          <div key={group.key} className="mb-3 flex items-center justify-between gap-3">
            <span id={id} className="text-sm text-cz-2">{group.label}</span>
            <span className="flex">
              <button type="button" id={`${id}-show`} aria-labelledby={`${id}-show ${id}`} className={TEXT_BUTTON}
                disabled={keys.every((k) => !hidden.has(k))} onClick={() => onToggleGroup(group.key, keys, false)}>
                {t("table.titleBar.showAll")}
              </button>
              <button type="button" id={`${id}-hide`} aria-labelledby={`${id}-hide ${id}`} className={TEXT_BUTTON}
                disabled={keys.every((k) => hidden.has(k))} onClick={() => onToggleGroup(group.key, keys, true)}>
                {t("table.titleBar.hideAll")}
              </button>
            </span>
          </div>
        );
      })}
      <ul ref={listRef} className="relative flex flex-col border-t border-cz-border">
        {columns.map((column) => {
          const shown = !hidden.has(column.key);
          const at = order.indexOf(column.key);
          return (
            <li
              key={column.key}
              data-panel-key={column.key}
              data-panel-movable={column.fixed ? undefined : ""}
              className={`flex items-center border-b ${column.key === lastOnPhone ? "border-cz-1" : "border-cz-border"} ${drag.dragging === column.key ? "opacity-50" : ""}`}
            >
              <button
                type="button"
                aria-pressed={shown}
                disabled={column.locked}
                onClick={() => onToggle(column.key)}
                className={`flex min-h-11 min-w-0 flex-1 items-center gap-3 px-1 text-left text-sm transition-colors ${shown ? "text-cz-1" : "text-cz-3 hover:text-cz-1"}`}
              >
                <span className="flex h-4 w-4 flex-none items-center justify-center">
                  {shown && <CheckIcon size={16} aria-hidden="true" />}
                </span>
                <span className="min-w-0 wrap-break-word">{column.label}</span>
              </button>
              {!column.fixed && arrows && (
                <>
                  <button type="button" data-move="up" className={ICON_BUTTON} disabled={at === 0}
                    aria-label={t("table.columns.moveUp", { column: column.label })}
                    onClick={() => commit(column.key, moveStep(order, column.key, -1), "up")}>
                    <ArrowUpIcon size={16} aria-hidden="true" />
                  </button>
                  <button type="button" data-move="down" className={ICON_BUTTON} disabled={at === order.length - 1}
                    aria-label={t("table.columns.moveDown", { column: column.label })}
                    onClick={() => commit(column.key, moveStep(order, column.key, 1), "down")}>
                    <ArrowDownIcon size={16} aria-hidden="true" />
                  </button>
                </>
              )}
              {!column.fixed && !arrows && (
                <button
                  type="button"
                  data-move="grip"
                  aria-label={t("table.columns.move", { column: column.label })}
                  aria-keyshortcuts="ArrowUp ArrowDown"
                  className={`${ICON_BUTTON} touch-none cursor-grab select-none`}
                  onPointerDown={(e) => drag.onPointerDown(column.key, e)}
                  onKeyDown={(e) => {
                    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                    e.preventDefault();
                    commit(column.key, moveStep(order, column.key, e.key === "ArrowUp" ? -1 : 1), "grip");
                  }}
                >
                  <GripVerticalIcon size={16} aria-hidden="true" />
                </button>
              )}
            </li>
          );
        })}
        {drag.drop && (
          <li aria-hidden="true" data-testid="column-drop-line" className="pointer-events-none absolute inset-x-0 h-0.5 -translate-y-1/2 bg-cz-1" style={{ top: drag.drop.at - top }} />
        )}
      </ul>
      <div role="status" className="sr-only">{message}</div>
    </div>
  );
}
