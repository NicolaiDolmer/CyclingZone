// #7417: rytterens steder i et panel ved knappen eller et ark over rytterens ark.
import { SectorGlyph } from "../planning/StageSectorList.tsx"; // #7884
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon as CheckIconJs, MountainIcon as MountainIconJs } from "../ui/index.js";
import { OverlayButton, Popover, Sheet } from "../ui/overlay/index.ts";
import { registerDialogLayer } from "../../hooks/useModalA11y.js";

type TFn = (key: string, opts?: Record<string, unknown>) => string;
type IconProps = { size?: number; className?: string; "aria-hidden"?: boolean | "true" };
const CheckIcon = CheckIconJs as unknown as (props: IconProps) => ReactNode;
const MountainIcon = MountainIconJs as unknown as (props: IconProps) => ReactNode;

export interface WhenPlace {
  key: string;
  label: string;
  category: string | null;
  categoryLabel: string | null;
  /** Kilometeren på ruten og afstanden til mål; null i finalen, der ikke har én bestemt kilometer. */
  distance: string | null;
  /** Hvorfor stedet ikke kan vælges; null = det kan det. */
  reason: string | null;
}

/** Den indlejrede liste bruges fortsat til "Angreb" (#7884). */
export function useWhenList() {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const toggle = useRef<HTMLButtonElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  // Listen skubber resten ned, så den lukker først ved klikket. Lukkede den, når fingeren trykkes ned
  // (som useDismiss gør for menuer oven på siden), hoppede siden, og trykket ramte noget andet.
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("click", outside, true);
    return () => document.removeEventListener("click", outside, true);
  }, [open]);
  const close = () => { setOpen(false); toggle.current?.focus(); };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    close();
  };
  return { open, flip: () => setOpen((v) => !v), listId, toggle, box, close, onKey };
}

/** Navnet, eventuelt det valgte, og knappen "Vælg hvornår". `describedBy`: det, skærmlæseren siger om valget nu. */
export function WhenHeader({ label, name, open, listId, toggleRef, onFlip, describedBy, children = null }: { label: string; name: string; open: boolean; listId: string; toggleRef: RefObject<HTMLButtonElement | null>; onFlip: () => void; describedBy?: string; children?: ReactNode }) {
  const { t } = useTranslation("tactics") as unknown as { t: TFn };
  return (
    <span className="flex min-w-0 items-center justify-between gap-3">
      {children
        ? <span className="flex min-w-0 flex-wrap items-baseline gap-x-2"><span data-when-label="" className="text-2xs text-cz-3">{label}</span>{children}</span>
        : <span data-when-label="" className="min-w-0 text-2xs text-cz-3">{label}</span>}
      <button
        ref={toggleRef}
        type="button"
        data-when-toggle=""
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={t("when7417.aria", { part: label, name })}
        aria-describedby={describedBy}
        onClick={onFlip}
        className="-my-1 inline-flex shrink-0 items-center whitespace-nowrap rounded-cz px-1 py-1 text-2xs font-semibold text-cz-accent-t hover:underline [@media(max-width:640px),(pointer:coarse)]:min-h-11"
      >
        {t("when7417.button")}
      </button>
    </span>
  );
}

export const placeRowClass = (on: boolean, blocked: boolean) => `flex w-full items-center gap-2.5 px-2.5 py-2 text-left text-sm [@media(max-width:640px),(pointer:coarse)]:min-h-11 ${on ? "bg-cz-accent/10 font-semibold text-cz-accent-t" : blocked ? "cursor-not-allowed text-cz-3" : "text-cz-1 hover:bg-cz-subtle"}`;

/** Et sted på ruten: stigningens mærke, navnet, et flueben ved det valgte og kilometeren. */
export function PlaceContent({ on = false, category, ground, label, sub, reason, km }: { on?: boolean; category: string | null; /** Brosten eller grus. */ ground?: "cobbles" | "gravel"; label: string; sub?: string; reason: string | null; km: string }) {
  const { t } = useTranslation("tactics") as unknown as { t: TFn };
  const hard = category === "HC" || category === "1";
  return (
    <>
      {/* Samme farver som profilens stigningsmærker. */}
      {category
        ? <span role="img" aria-label={t("when7417.category", { category })} className="inline-flex h-[18px] w-6 shrink-0 items-center justify-center rounded-cz font-data text-3xs font-bold text-white" style={{ background: hard ? "rgb(var(--climb-grad-4))" : "rgb(var(--climb-grad-3))" }}>{category}</span>
        : ground ? <span className="inline-flex w-6 shrink-0 justify-center"><SectorGlyph kind={ground} /></span>
          : <span aria-hidden="true" className="inline-block h-0.5 w-6 shrink-0 bg-cz-2" />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="break-words">{label}</span>
        {sub && <span className="text-2xs font-normal text-cz-2">{sub}</span>}
        {reason && <span className="text-2xs font-normal text-cz-3">{reason}</span>}
      </span>
      {on && <CheckIcon size={14} className="shrink-0" aria-hidden="true" />}
      <span className="shrink-0 font-data text-xs font-normal tabular-nums text-cz-2">{km}</span>
    </>
  );
}

interface PickerProps {
  label: string;
  name: string;
  phone: boolean;
  places: readonly WhenPlace[];
  value: string | null;
  onPick: (key: string) => void;
}

function PlaceList({ places, value, onPick, close }: Pick<PickerProps, "places" | "value" | "onPick"> & { close: () => void }) {
  const list = useRef<HTMLUListElement>(null);
  // Rytterarket kan stadig være det gamle ark, der fanger Escape før React Aria.
  useLayoutEffect(() => {
    if (!list.current) return;
    return registerDialogLayer(list.current, { shared: true, close }).remove;
  }, [close]);

  return (
    <ul ref={list} className="m-0 list-none p-0">
      {places.map(({ key, category, categoryLabel, label, distance, reason }) => {
        const on = key === value;
        const hard = category === "HC" || category === "1";
        return (
          <li key={key} className="border-b border-cz-border last:border-b-0">
            <button
              type="button"
              data-when-place={key}
              aria-pressed={on}
              aria-disabled={reason ? true : undefined}
              onClick={() => {
                if (reason) return;
                if (!on) onPick(key);
                close();
              }}
              className={placeRowClass(on, !!reason)}
            >
              {category ? (
                <span aria-hidden="true" className={`inline-flex h-[18px] w-6 shrink-0 items-center justify-center rounded-cz font-data text-3xs font-bold ${hard ? "text-white" : "text-cz-on-accent"}`}
                  style={{ background: hard ? "rgb(var(--climb-grad-4))" : "rgb(var(--climb-grad-3))" }}>{category === "HC" ? <MountainIcon size={12} /> : category}</span>
              ) : (
                <span aria-hidden="true" className="inline-block h-0.5 w-6 shrink-0 bg-cz-2" />
              )}
              <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
                <span>{label}</span>
                {distance && <span className="text-xs font-normal tabular-nums text-cz-2">
                  {categoryLabel && categoryLabel !== label && <span className={category === "HC" ? "" : "sr-only"}>{categoryLabel} · </span>}
                  {distance}
                </span>}
                {reason && <span className="text-xs font-normal text-cz-2">{reason}</span>}
              </span>
              {on && <CheckIcon size={14} className="shrink-0" aria-hidden="true" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default function WhenPicker7417({ label, name, phone, places, value, onPick }: PickerProps) {
  const { t } = useTranslation("tactics") as unknown as { t: TFn };
  const title = t("when7417.list");
  const root = useRef<HTMLDivElement>(null), picked = useRef(false);
  // Et valg kan flytte skiftet til feltet før. Så forsvinder denne knap, og markeringen følger med til den nye.
  useLayoutEffect(() => {
    const orders = root.current?.closest("[data-tactics-orders], [role=dialog]");
    return () => {
      if (!picked.current) return;
      // To billeder senere: først da har listen selv sat markeringen tilbage.
      requestAnimationFrame(() => requestAnimationFrame(() => orders?.querySelector<HTMLButtonElement>("[data-when-picker] [data-when-toggle]")?.focus()));
    };
  }, []);
  useLayoutEffect(() => { picked.current = false; }); // knappen blev stående efter valget
  const pick = (key: string) => { picked.current = true; onPick(key); };
  const trigger = (
    <OverlayButton
      type="button"
      data-when-toggle=""
      aria-label={t("when7417.aria", { part: label, name })}
      className="-my-1 inline-flex shrink-0 items-center whitespace-nowrap rounded-cz px-1 py-1 text-2xs font-semibold text-cz-accent-t hover:underline [@media(max-width:640px),(pointer:coarse)]:min-h-11"
    >
      {t("when7417.button")}
    </OverlayButton>
  );
  const content = ({ close }: { close: () => void }) => <PlaceList places={places} value={value} onPick={pick} close={close} />;
  return (
    <div ref={root} data-when-picker="" className="flex min-w-0 items-center justify-between gap-3">
      <span data-when-label="" className="min-w-0 wrap-anywhere text-2xs text-cz-3">{label}</span>
      {phone
        ? <Sheet trigger={trigger} title={title} description={name}>{content}</Sheet>
        : <Popover trigger={trigger} aria-label={title} placement="bottom start" scrollable>{content}</Popover>}
    </div>
  );
}
