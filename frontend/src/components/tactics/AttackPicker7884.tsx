// #7884: feltet "Angreb" i rytterens ordrer (ejer 28/12 og 29/12): lad ham vælge selv, hold ham i feltet,
// eller lad ham angribe fra et sted på ruten. Ét valg. Telefonen folder listen ud i arket, computeren åbner den
// som menu. Teksterne er allerede oversat af værten.
import { useId, type ReactNode } from "react";
import { XIcon as XIconJs } from "../ui/index.js";
import { MenuButton } from "./TacticsControls.tsx";
import { PlaceContent, placeRowClass, useWhenList, WhenHeader } from "./WhenPicker7417.tsx";

type IconProps = { size?: number; className?: string; "aria-hidden"?: boolean | "true" };
const XIcon = XIconJs as unknown as (props: IconProps) => ReactNode;

export interface AttackPlaceRow { key: string; label: string; /** Hvad valget betyder, under navnet. */ sub?: string; /** Sætningen om ét forsøg står i `sub` ("Fra start"). */ ownRule?: boolean; ground?: "cobbles" | "gravel"; category: string | null; km: string; reason: string | null }

export interface AttackPickerProps {
  /** Feltets navn, og rytterens til skærmlæseren. */
  label: string;
  name: string;
  /** Det valgte: nøglen, teksten (`short` er computerens, uden kilometeren), prisen og forklaringen under det. `cleared` = intet valgt, så der er intet at fjerne. `also` = en gammel plan har to angreb; et valg giver ét. */
  chosen: { key: string; also?: string | null; label: string; short: string; price: string | null; note: string | null; cleared: boolean };
  /** Valgene uden et sted, øverst. `sub` tom = kun på computeren, hvor listen også fjerner et valg. */
  top: Array<{ key: string; label: string; sub: string | null }>;
  places: AttackPlaceRow[];
  placesLabel: string;
  price: string;
  /** Sætningen om ét forsøg. Null, når en gammel plan har to angreb. */
  rule: string | null;
  removeLabel: string;
  editable: boolean;
  /** Nøglen, krydset vælger. */
  clearKey: string;
  onPick: (key: string) => void;
}

const isChosen = (chosen: AttackPickerProps["chosen"], key: string) => key === chosen.key || key === chosen.also;

function Radio({ on }: { on: boolean }) {
  return (
    <span className="inline-flex w-6 shrink-0 justify-center" aria-hidden="true">
      <span className={"inline-flex h-4 w-4 items-center justify-center rounded-full border " + (on ? "border-cz-1 bg-cz-1" : "border-cz-3")}>{on && <span className="h-1.5 w-1.5 rounded-full bg-cz-card" />}</span>
    </span>
  );
}

function TopContent({ on, label, sub }: { on: boolean; label: string; sub: string | null }) {
  return (
    <>
      <Radio on={on} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span>{label}</span>
        {sub && <span className="text-2xs font-normal text-cz-2">{sub}</span>}
      </span>
    </>
  );
}

// Listen klipper sine kanter: fokusringen ligger inden i rækken, så den ses hele vejen rundt.
const RING = " focus-visible:-outline-offset-2!";
const topClass = (on: boolean) => `flex w-full items-center gap-2.5 px-2.5 py-2 text-left text-sm text-cz-1 [@media(max-width:640px),(pointer:coarse)]:min-h-11 ${on ? "bg-cz-accent/10" : "hover:bg-cz-subtle"}`;
const PLACES_HEAD = "border-y border-cz-border bg-cz-subtle px-2.5 py-1.5 text-2xs text-cz-2";

function Rule({ id, price, rule, className = "" }: { id: string; price: string; rule: string | null; className?: string }) {
  return <p id={id} className={"m-0 text-2xs text-cz-2 " + className}><b id={`${id}-price`} className="font-semibold text-cz-danger">{price}.</b> {rule}</p>;
}

/** Prisen gælder alle steder, sætningen om ét forsøg kun et sted uden sin egen forklaring ("Fra start" har én). */
const describedBy = (place: AttackPlaceRow, ruleId: string) => (place.ownRule ? `${ruleId}-price` : ruleId);

/** Telefon: én række, indtil der er valgt noget. */
export function AttackField7884({ label, name, chosen, top, places, placesLabel, price, rule, removeLabel, editable, clearKey, onPick }: AttackPickerProps): ReactNode {
  const { open, flip, listId, toggle, box, close, onKey } = useWhenList();
  const ruleId = useId(), chosenId = useId();
  const choices = top.filter((x) => x.sub || (x.key === chosen.key && !chosen.cleared));
  const pick = (key: string) => { if (key !== chosen.key || chosen.also) onPick(key); close(); };
  const text = <span id={chosenId} className="text-sm font-semibold text-cz-1">{chosen.label}</span>;
  if (!editable) return <div data-attack-field="" className="flex items-center gap-2"><span className="text-xs text-cz-2">{label}</span>{text}{chosen.price && <b className="whitespace-nowrap text-xs font-semibold text-cz-danger">{chosen.price}</b>}</div>;
  return (
    <div ref={box} data-attack-field="" data-when-picker={open ? "open" : "closed"} className="flex min-w-0 flex-col gap-1" onKeyDown={onKey}>
      <WhenHeader label={label} name={name} open={open} listId={listId} toggleRef={toggle} onFlip={flip} describedBy={open && !chosen.cleared ? undefined : chosenId}>{chosen.cleared ? text : null}</WhenHeader>
      {open && (
        <>
          <ul id={listId} aria-label={label} className="m-0 list-none overflow-hidden rounded-cz border border-cz-border bg-cz-card p-0">
            {choices.map((x) => (
              <li key={x.key} className="border-b border-cz-border last:border-b-0">
                <button type="button" data-attack-choice={x.key} aria-pressed={x.key === chosen.key} onClick={() => pick(x.key)} className={topClass(x.key === chosen.key) + RING}>
                  <TopContent on={x.key === chosen.key} label={x.label} sub={x.sub} />
                </button>
              </li>
            ))}
            {choices.length > 0 && places.length > 0 && <li className={PLACES_HEAD + " border-t-0"}>{placesLabel}</li>}
            {places.map((p) => (
              <li key={p.key} className="border-b border-cz-border last:border-b-0">
                <button type="button" data-attack-choice={p.key} aria-pressed={isChosen(chosen, p.key)} aria-describedby={describedBy(p, ruleId)} aria-disabled={p.reason ? true : undefined} onClick={() => { if (!p.reason) pick(p.key); }} className={placeRowClass(isChosen(chosen, p.key), !!p.reason) + RING}>
                  <PlaceContent on={isChosen(chosen, p.key)} category={p.category} ground={p.ground} label={p.label} sub={p.sub} reason={p.reason} km={p.km} />
                </button>
              </li>
            ))}
          </ul>
          {places.length > 0 && <Rule id={ruleId} price={price} rule={rule} />}
        </>
      )}
      {!open && !chosen.cleared && (
        <>
          <div data-attack-chosen={chosen.key} className="flex min-h-11 items-center justify-between gap-2 rounded-cz border border-cz-border bg-cz-card ps-2.5 text-xs text-cz-1">
            <span id={chosenId} className="min-w-0 break-words py-1">{chosen.label}{chosen.price && <> <b className="whitespace-nowrap font-semibold text-cz-danger">{chosen.price}</b></>}</span>
            <button type="button" aria-label={removeLabel} onClick={() => { onPick(clearKey); toggle.current?.focus(); }} className="inline-flex h-11 w-11 shrink-0 items-center justify-center text-cz-2 hover:text-cz-1"><XIcon size={14} aria-hidden="true" /></button>
          </div>
          {chosen.note && <p className="m-0 text-2xs text-cz-2">{chosen.note}</p>}
        </>
      )}
    </div>
  );
}

/** Computer: et felt på samme linje som rutedelene. Prisen står ved feltets navn, så knappen ikke skubber til linjen. */
export function AttackMenu7884({ label, name, chosen, top, places, placesLabel, price, rule, editable, onPick }: AttackPickerProps): ReactNode {
  const headId = useId(), ruleId = useId();
  const pick = (key: string) => { if (key !== chosen.key || chosen.also) onPick(key); };
  return (
    <MenuButton
      selected={chosen.key}
      ariaLabel={`${label}: ${name}`}
      disabled={!editable}
      tall
      panelClass="w-[28.5rem] overflow-x-hidden overflow-y-auto"
      current={<><span className="truncate">{chosen.short}</span>{chosen.price && <span className="sr-only"> {chosen.price}</span>}</>}
    >
      {top.map((x) => (
        <button key={x.key} type="button" role="menuitemradio" tabIndex={-1} data-task-choice={x.key} data-attack-choice={x.key} aria-checked={x.key === chosen.key} onClick={() => pick(x.key)} className={topClass(x.key === chosen.key) + RING + " border-b border-cz-border last:border-b-0"}>
          <TopContent on={x.key === chosen.key} label={x.label} sub={x.sub} />
        </button>
      ))}
      {places.length > 0 && (
        <div role="group" aria-labelledby={headId}>
          <div id={headId} className={PLACES_HEAD + " border-t-0"}>{placesLabel}</div>
          {places.map((p) => (
            <button key={p.key} type="button" role="menuitemradio" tabIndex={-1} data-task-choice={p.key} data-attack-choice={p.key} aria-checked={isChosen(chosen, p.key)} aria-describedby={describedBy(p, ruleId)} aria-disabled={p.reason ? true : undefined} onClick={() => { if (!p.reason) pick(p.key); }} className={placeRowClass(isChosen(chosen, p.key), !!p.reason) + RING + " border-b border-cz-border"}>
              <PlaceContent on={isChosen(chosen, p.key)} category={p.category} ground={p.ground} label={p.label} sub={p.sub} reason={p.reason} km={p.km} />
            </button>
          ))}
          <Rule id={ruleId} price={price} rule={rule} className="px-2.5 py-2" />
        </div>
      )}
    </MenuButton>
  );
}
