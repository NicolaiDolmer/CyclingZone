// #8298 · Wireframe v6c's små kontroller i taktik-rækken: rollen som knap, Easy | Medium |
// Hard på én linje, rutedelens dropdown med prisordet i farve, og "Extra orders"-chips.
// Kontrollerne ejer ingen regler: valgene og hvad der er spærret kommer fra værten.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useDismiss } from "../ui/useDismiss.js";
import { CheckIcon as CheckIconJs, ChevronDownIcon as ChevronDownIconJs } from "../ui/index.js";
import type { TaskCostWord } from "../race/tacticsReady7864.ts";
import { COST_CLASS } from "./TacticsRiderTable.tsx";
import { EFFORT_LEVELS, type EffortLevel } from "./tacticsV6cModel.ts";
import AnchoredPanel from "../ui/AnchoredPanel.tsx";
import { panelSide } from "../ui/overlayPlacement.ts";
import { useSinglePress } from "./UndoControl.tsx";

type IconProps = { size?: number; className?: string; "aria-hidden"?: boolean | "true" };
const CheckIcon = CheckIconJs as unknown as (props: IconProps) => ReactNode;
const ChevronDownIcon = ChevronDownIconJs as unknown as (props: IconProps) => ReactNode;
const useDismissTyped = useDismiss as unknown as (ref: { current: HTMLElement | null }, onDismiss: () => void, active: boolean) => void;

const TRIGGER = "inline-flex h-7 max-w-full items-center gap-1.5 whitespace-nowrap rounded-cz border border-cz-border bg-cz-card px-2 text-xs text-cz-1 hover:bg-cz-subtle disabled:cursor-not-allowed disabled:opacity-60 [@media(max-width:640px),(pointer:coarse)]:h-11";

/** Rollen ER knappen ("Captain ▾"); et tryk åbner rollens vælger under rækken. */
export function RoleButton({ label, open, disabled, ariaLabel, onClick }: { label: string; open: boolean; disabled: boolean; ariaLabel: string; onClick: () => void }) {
  if (disabled) return <span className="text-xs text-cz-1">{label}</span>;
  return (
    <button type="button" aria-expanded={open} aria-label={ariaLabel} onClick={onClick} className={TRIGGER}>
      {label}
      <ChevronDownIcon size={11} aria-hidden="true" className={open ? "rotate-180" : ""} />
    </button>
  );
}

/**
 * Easy | Medium | Hard på én linje, let til venstre (ejer 16/11 + 17/11). Ingen lyser = rytteren
 * følger holdets plan; et tryk på den valgte knap igen sender ham tilbage dertil (onPick med
 * samme værdi). Samme udseende som kittets Segmented (hairline, aktiv = guld-tekst på 10 % guld).
 */
export function LevelSegmented({ label, value, labelFor, disabled, onPick, fill = false, again = null }: { label: string; value: EffortLevel | null; labelFor: (l: EffortLevel) => string; disabled: boolean; onPick: (l: EffortLevel) => void; fill?: boolean; again?: string | null }) {
  const press = useSinglePress(); // #8419: et dobbelttryk er ét valg, ikke et valg og en fortrydelse
  return (
    <div role="group" aria-label={label} className={`inline-flex max-w-full overflow-hidden rounded-cz border border-cz-border bg-cz-card ${fill ? "flex w-full" : ""}`}>
      {EFFORT_LEVELS.map((l) => (
        <button
          key={l}
          type="button"
          aria-pressed={value === l}
          disabled={disabled}
          title={value === l && again ? again : undefined}
          onClick={() => press(() => onPick(l), l)}
          className={`border-s border-cz-border px-2 py-1 text-xs whitespace-nowrap transition-colors duration-150 first:border-s-0 disabled:cursor-not-allowed disabled:opacity-60 [@media(max-width:640px),(pointer:coarse)]:min-h-11 ${fill ? "min-w-0 flex-1" : ""} ${
            value === l ? "bg-cz-accent/10 font-semibold text-cz-accent-t" : "font-medium text-cz-2 hover:text-cz-1"
          }`}
        >
          {labelFor(l)}
        </button>
      ))}
    </div>
  );
}

export interface PickOption {
  value: string;
  label: string;
  cost: TaskCostWord | null;
  reason?: string | null;
  reasonCode?: string | null;
}

/**
 * Knappen med en menu under: tastatur, fokus og lukning ét sted. Menuens rækker er `menuitemradio` med
 * `data-task-choice`. Et tryk på en række, der ikke er spærret, lukker menuen og giver knappen fokus igen.
 * `tall`: menuen kan være højere end pladsen under knappen, så den åbner opad eller ruller indeni.
 */
export function MenuButton({ selected, current, ariaLabel, disabled, panelClass, tall = false, children }: { selected: string; current: ReactNode; ariaLabel: string; disabled: boolean; panelClass: string; tall?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const currentLabelId = useId();
  const ref = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const focusOnOpen = useRef<"selected" | "first" | "last">("selected");
  const entries = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])];
  const closeAndFocus = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useDismissTyped(ref, () => setOpen(false), open);
  // Før fokus sættes nedenfor: ellers ruller siden efter en menu, der bagefter flytter sig.
  useLayoutEffect(() => {
    const el = menu.current, button = trigger.current;
    if (!open || !tall || !el || !button) return;
    const { up, maxHeight } = panelSide(el.scrollHeight, button.getBoundingClientRect(), window.innerHeight);
    el.style.maxHeight = `${maxHeight}px`;
    if (up) { el.style.bottom = "100%"; el.style.marginTop = "0"; el.style.marginBottom = "4px"; }
  }, [open, tall]);
  useEffect(() => {
    if (!open) return;
    const items = entries();
    const target = focusOnOpen.current === "last" ? items.at(-1)
      : focusOnOpen.current === "first" ? items[0] : items.find((item) => item.dataset.taskChoice === selected) ?? items[0];
    target?.focus();
    focusOnOpen.current = "selected";
  }, [open, selected]);
  const handleMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocus();
      return;
    }
    const items = entries();
    const current = items.findIndex((item) => item === event.target);
    let next;
    switch (event.key) {
      case "ArrowDown": next = (current + 1) % items.length; break;
      case "ArrowUp": next = (current - 1 + items.length) % items.length; break;
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    items[next]?.focus();
  };
  if (disabled) return <span className="inline-flex items-center gap-1.5 text-xs text-cz-1">{current}</span>;
  return (
    <div ref={ref} className="relative inline-block max-w-full" onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button ref={trigger} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={ariaLabel} aria-describedby={currentLabelId}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(event) => {
          if (open || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
          event.preventDefault();
          focusOnOpen.current = event.key === "ArrowUp" ? "last" : "first";
          setOpen(true);
        }}
        className={TRIGGER}
      >
        <span id={currentLabelId} className="inline-flex min-w-0 items-center gap-1.5">{current}</span>
        <ChevronDownIcon size={11} aria-hidden="true" />
      </button>
      {open && (
        <AnchoredPanel ref={menu} role="menu" aria-label={ariaLabel} onKeyDown={handleMenuKey} onClick={(event) => { if ((event.target as HTMLElement).closest('[role="menuitemradio"]:not([aria-disabled="true"])')) closeAndFocus(); }} className={"cz-menu-panel absolute left-0 z-dropdown mt-1 rounded-cz border border-cz-border bg-cz-elevated " + panelClass}>
          {children}
        </AnchoredPanel>
      )}
    </div>
  );
}

/** Rutedelens opgave som dropdown: "Stay sheltered Easy ▾", prisordet i sin farve. */
export function PartPicker({ value, options, costLabel, ariaLabel, disabled, onPick }: { value: PickOption; options: PickOption[]; costLabel: (c: TaskCostWord) => string; ariaLabel: string; disabled: boolean; onPick: (v: string) => void }) {
  return (
    <MenuButton
      selected={value.value}
      ariaLabel={ariaLabel}
      disabled={disabled}
      panelClass="min-w-full w-max max-w-[min(18rem,calc(100vw-2rem))] py-1"
      current={<><span className="truncate">{value.label}</span>{value.cost && <span className={`font-semibold ${COST_CLASS[value.cost]}`}>{costLabel(value.cost)}</span>}</>}
    >
      {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="menuitemradio"
              tabIndex={-1}
              data-task-choice={o.value}
              data-disabled-reason={o.reasonCode ?? undefined}
              aria-checked={o.value === value.value}
              aria-disabled={o.reason ? true : undefined}
              onClick={() => { if (!o.reason && o.value !== value.value) onPick(o.value); }}
              className={`block w-full px-2.5 py-1.5 text-left text-xs [@media(max-width:640px),(pointer:coarse)]:min-h-11 ${o.reason ? "cursor-not-allowed" : "hover:bg-cz-subtle"} ${o.value === value.value ? "bg-cz-accent/10 text-cz-accent-t" : o.reason ? "text-cz-3" : "text-cz-1"}`}
            >
              <span className="flex items-center gap-2">
                <span className="shrink-0 w-3.5">{o.value === value.value && <CheckIcon size={14} aria-hidden="true" />}</span>
                <span className="flex-1">{o.label}</span>
                {o.cost && !o.reason && <span className={`font-semibold ${COST_CLASS[o.cost]}`}>{costLabel(o.cost)}</span>}
              </span>
              {o.reason && <span className="mt-0.5 block ms-5 text-3xs text-cz-3">{o.reason}</span>}
            </button>
      ))}
    </MenuButton>
  );
}

/** "Try the break" / "Sprint train": tændt = guld-tekst på 10 % guld; spærret = grå med grunden. */
export function ExtraChip({ label, on, disabled, reason, onToggle }: { label: string; on: boolean; disabled: boolean; reason: string | null; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      title={reason ?? undefined}
      onClick={onToggle}
      className={`inline-flex h-7 items-center whitespace-nowrap rounded-cz border px-2 text-xs transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 [@media(max-width:640px),(pointer:coarse)]:h-11 ${
        on ? "border-cz-accent bg-cz-accent/10 font-semibold text-cz-accent-t" : "border-cz-border bg-cz-card text-cz-1 hover:bg-cz-subtle"
      }`}
    >
      {label}
    </button>
  );
}
