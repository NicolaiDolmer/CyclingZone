// #9329 · Kolonnevælgerens indhold i den færdige tabel (ejer 17/12). Øverst «Vises»: de
// viste kolonner i tabellens egen rækkefølge, krydset skjuler, og håndtaget (mus) eller
// pilene (telefon og finger) flytter. Nederst «Skjult»: plus viser kolonnen igen, på den
// plads den havde. Navnet står altid først og kan ikke skjules.
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon, PlusIcon, UndoIcon, XIcon } from "../icons/index.jsx";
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
  /** Svarer true, når valget er gemt på kontoen. Først da siger arket det til skærmlæsere. */
  onToggle: (key: string) => Promise<boolean>;
  onToggleGroup: (group: string, keys: string[], hide: boolean) => void;
  onOrder: (key: string, next: readonly string[]) => Promise<boolean>;
  /** Arket er åbent (true) eller lukket igen (false). */
  onOpen?: (open: boolean) => void;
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

/** Overskrift over en af de to lister, med antallet ved siden af. */
function ListTitle({ id, label, count }: { id: string; label: string; count: number }) {
  return (
    <h3 id={id} className="flex items-baseline gap-2 border-b border-cz-border pb-2 text-sm font-semibold text-cz-1">
      {label}
      <span className="font-data text-xs font-medium tabular-nums text-cz-3">{count}</span>
    </h3>
  );
}

export function ColumnPanel({
  columns,
  hidden,
  groups = [],
  arrows,
  phoneCount = null,
  onToggle,
  onToggleGroup,
  onOrder,
  onOpen,
}: ColumnPanelProps) {
  const { t } = useTranslation("common");
  const [message, setMessage] = useState("");
  const panelRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    scrollerRef.current = scrollParent(listRef.current);
  }, []);
  useEffect(() => {
    onOpen?.(true);
    return () => onOpen?.(false);
  }, [onOpen]);
  // Kun det seneste valg meldes; et ældre svar, der kommer sent, siger intet.
  const latest = useRef(0);
  const announce = (saved: Promise<boolean>, text: string) => {
    const mine = (latest.current += 1);
    setMessage("");
    void saved.then((ok) => {
      if (ok && latest.current === mine) setMessage(text);
    });
  };

  const movable = columns.filter((c) => !c.fixed);
  const orderKey = movable.map((c) => c.key).join(",");
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const order = useMemo(() => (orderKey ? orderKey.split(",") : []), [orderKey]);
  const shown = columns.filter((c) => c.locked || !hidden.has(c.key));
  const away = columns.filter((c) => !c.locked && hidden.has(c.key));
  // Kun de viste kolonner har en plads, spilleren kan se; de skjulte springes over.
  const seen = shown.filter((c) => !c.fixed).map((c) => c.key);

  // Et tryk kan slukke eller fjerne den knap, der havde fokus. Fokus flyttes så til den
  // nærmeste knap, der giver mening, så tastaturet ikke mister sin plads.
  const refocus = useRef<{ key: string; name: string }[] | null>(null);
  useEffect(() => {
    const wanted = refocus.current;
    refocus.current = null;
    for (const { key, name } of wanted ?? []) {
      const button = panelRef.current?.querySelector<HTMLButtonElement>(
        `[data-panel-key="${CSS.escape(key)}"] button[data-act="${name}"]:not(:disabled)`,
      );
      if (!button) continue;
      button.focus({ preventScroll: true });
      button.scrollIntoView({ block: "nearest" });
      return;
    }
  });

  const commit = (key: string, next: readonly string[], from: string | null) => {
    if (next.every((k, i) => k === order[i])) return;
    if (from) refocus.current = [from, "up", "down"].map((name) => ({ key, name }));
    const column = movable.find((c) => c.key === key)?.label ?? key;
    const places = next.filter((k) => seen.includes(k));
    announce(onOrder(key, next), t("table.columns.moved", { column, position: places.indexOf(key) + 1, total: places.length }));
  };
  const step = (key: string, by: -1 | 1, from: string) => commit(key, moveStep(order, key, by, hidden), from);

  const toggle = (column: PanelColumn, hide: boolean) => {
    const list = (hide ? shown : away).map((c) => c.key);
    const at = list.indexOf(column.key);
    const act = hide ? "hide" : "show";
    refocus.current = [
      ...[...list.slice(at + 1), ...list.slice(0, at).reverse()].map((key) => ({ key, name: act })),
      { key: column.key, name: hide ? "show" : "hide" },
    ];
    announce(onToggle(column.key), t(hide ? "table.columns.nowHidden" : "table.columns.nowShown", { column: column.label }));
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

  const lastOnPhone = phoneCount === null ? null : seen[phoneCount - 1] ?? null;
  // eslint-disable-next-line react-hooks/refs -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const top = listRef.current?.getBoundingClientRect().top ?? 0;
  const firstFixed = new Set(columns.slice(0, columns.findIndex((c) => !c.fixed)).map((c) => c.key));

  // Et samlet valg for en gruppe: vis eller skjul alle dens kolonner på én gang.
  const groupRow = (group: (typeof groups)[number]) => {
    const keys = movable.filter((c) => c.group === group.key && !c.locked).map((c) => c.key);
    if (keys.length < 2) return null;
    const id = `columns-${group.key}`;
    return (
      <div key={group.key} className={`flex items-center justify-between gap-3 ${group.key === "abilities" ? "mb-4" : "mt-3"}`}>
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
  };

  return (
    <div data-testid="column-panel" ref={panelRef}>
      <p className="mb-4 text-xs text-cz-3">
        {phoneCount === null ? t("table.columns.hintDrag") : t("table.columns.hintPhone", { shown: phoneCount })}
      </p>
      {/* De mange evner vises eller skjules samlet øverst, så ingen skal trykke 17 gange. */}
      {groups.filter((g) => g.key === "abilities").map(groupRow)}
      <ListTitle id="columns-shown" label={t("table.columns.shownTitle")} count={shown.length} />
      <ul ref={listRef} aria-labelledby="columns-shown" data-testid="columns-shown" className="relative mb-6 flex flex-col">
        {shown.map((column) => {
          const at = seen.indexOf(column.key);
          return (
            <li
              key={column.key}
              data-panel-key={column.key}
              data-panel-movable={column.fixed ? undefined : ""}
              className={`flex min-h-11 items-center border-b ${column.key === lastOnPhone ? "border-cz-1" : "border-cz-border"} ${drag.dragging === column.key ? "opacity-50" : ""}`}
            >
              <span className="min-w-0 flex-1 text-sm text-cz-1 wrap-break-word">{column.label}</span>
              {firstFixed.has(column.key) && (
                <span className="flex-none px-2 text-xs text-cz-3">{t("table.columns.alwaysFirst")}</span>
              )}
              {!column.fixed && arrows && (
                <>
                  <button type="button" data-act="up" className={ICON_BUTTON} disabled={at === 0}
                    aria-label={t("table.columns.moveUp", { column: column.label })}
                    onClick={() => step(column.key, -1, "up")}>
                    <ArrowUpIcon size={16} aria-hidden="true" />
                  </button>
                  <button type="button" data-act="down" className={ICON_BUTTON} disabled={at === seen.length - 1}
                    aria-label={t("table.columns.moveDown", { column: column.label })}
                    onClick={() => step(column.key, 1, "down")}>
                    <ArrowDownIcon size={16} aria-hidden="true" />
                  </button>
                </>
              )}
              {!column.fixed && !arrows && (
                <button
                  type="button"
                  data-act="grip"
                  aria-label={t("table.columns.move", { column: column.label })}
                  aria-keyshortcuts="ArrowUp ArrowDown"
                  className={`${ICON_BUTTON} touch-none cursor-grab select-none`}
                  onPointerDown={(e) => drag.onPointerDown(column.key, e)}
                  onKeyDown={(e) => {
                    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                    e.preventDefault();
                    step(column.key, e.key === "ArrowUp" ? -1 : 1, "grip");
                  }}
                >
                  <GripVerticalIcon size={16} aria-hidden="true" />
                </button>
              )}
              {!column.locked && (
                <button type="button" data-act="hide" className={ICON_BUTTON}
                  aria-label={t("table.columns.hide", { column: column.label })}
                  onClick={() => toggle(column, true)}>
                  <XIcon size={16} aria-hidden="true" />
                </button>
              )}
            </li>
          );
        })}
        {drag.drop && (
          <li aria-hidden="true" data-testid="column-drop-line" className="pointer-events-none absolute inset-x-0 h-0.5 -translate-y-1/2 bg-cz-1" style={{ top: drag.drop.at - top }} />
        )}
      </ul>
      <ListTitle id="columns-hidden" label={t("table.columns.hiddenTitle")} count={away.length} />
      <ul aria-labelledby="columns-hidden" data-testid="columns-hidden" className="flex flex-col">
        {away.map((column) => (
          <li key={column.key} data-panel-key={column.key} className="flex min-h-11 items-center border-b border-cz-border">
            <span className="min-w-0 flex-1 text-sm text-cz-2 wrap-break-word">{column.label}</span>
            <button type="button" data-act="show" className={ICON_BUTTON}
              aria-label={t("table.columns.show", { column: column.label })}
              onClick={() => toggle(column, false)}>
              <PlusIcon size={16} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {groups.filter((g) => g.key !== "abilities").map(groupRow)}
      <div role="status" className="sr-only">{message}</div>
    </div>
  );
}

export interface ColumnSaveProblemProps {
  problem: "failed" | "too_long" | null;
  onRetry: () => void;
  className?: string;
}

/** Valget blev ikke gemt: sig det kort, og lad spilleren prøve igen. */
export function ColumnSaveProblem({ problem, onRetry, className = "" }: ColumnSaveProblemProps) {
  const { t } = useTranslation("common");
  if (!problem) return null;
  return (
    <div role="alert" data-testid="columns-not-saved" className={`flex flex-wrap items-center gap-x-3 text-sm text-cz-danger ${className}`}>
      <span className="py-2">{t(problem === "too_long" ? "table.columns.notSavedFull" : "table.columns.notSaved")}</span>
      {problem === "failed" && (
        <button type="button" className={`${TEXT_BUTTON} px-0! text-cz-1! underline underline-offset-2`} onClick={onRetry}>
          {t("table.columns.retry")}
        </button>
      )}
    </div>
  );
}

/** Arkets faste bund: altid synlig, uanset hvor lang listen er. */
export function ColumnPanelReset({ canReset, onReset, problem, onRetry }: { canReset: boolean; onReset: () => Promise<boolean> } & ColumnSaveProblemProps) {
  const { t } = useTranslation("common");
  const [done, setDone] = useState(false);
  return (
    <div className="flex w-full flex-col items-start">
      <ColumnSaveProblem problem={problem} onRetry={onRetry} />
      <button type="button" data-testid="columns-reset" className={`${TEXT_BUTTON} px-0!`} disabled={!canReset}
        onClick={() => {
          setDone(false);
          void onReset().then(setDone);
        }}>
        <UndoIcon size={16} aria-hidden="true" />
        {t("table.columns.reset")}
      </button>
      <div role="status" className="sr-only">{done && !canReset ? t("table.columns.resetDone") : ""}</div>
    </div>
  );
}
