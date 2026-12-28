// #8419 · Handlingen og dens Fortryd på samme plads (ejer 28/12, tegning 1e). Efter trykket står der
// kort, hvad der skete, og fokus går til Fortryd. Et dobbelttryk rammer aldrig både handlingen og Fortryd.
// 44 px trykflade på telefon, understreget tekst, ingen ny guldknap.
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "../race/stagePageV2/ui.ts";
import { DOUBLE_PRESS_MS } from "./tacticsUndo8419.ts";

export interface UndoState {
  /** Handlingens ord, eller null når der intet er at gøre. */
  action: string | null;
  /** Kortere ord til telefonen, hvor pladsen siger, hvad det gælder. */
  actionShort?: string | null;
  /** Hvad der lige er sket (null = intet at fortryde), og en kort udgave til telefonen. */
  done: string | null;
  doneShort: string | null;
  undoLabel: string;
  disabled: boolean;
  /** Tæller op ved hvert tryk i netop denne kontrol, så fokus kan følge med. */
  moves: number;
  onAction: () => void;
  onUndo: () => void;
}

/** Trykkene i én kontrol: et tryk lige efter det forrige tæller ikke, heller ikke en tast, der holdes nede. */
export function useSinglePress() {
  const last = useRef(Number.NEGATIVE_INFINITY);
  return (run: () => void, guarded = true) => {
    const now = performance.now();
    const tooSoon = now - last.current < DOUBLE_PRESS_MS;
    last.current = now;
    if (!guarded || !tooSoon) run();
  };
}

const LINK = "rounded-cz text-left text-xs font-medium text-cz-1 underline decoration-cz-border-strong underline-offset-4 hover:decoration-current disabled:cursor-not-allowed disabled:opacity-50";

export default function UndoControl({ state, look, short = false, badge = null, testId }: {
  state: UndoState;
  /** inline = i en linje · button = som Kassér i Trup · stacked = under mærket ved telefonens Gem. */
  look: "inline" | "button" | "stacked";
  short?: boolean;
  /** Mærket over ordet (stacked), fx "Ikke gemt". */
  badge?: ReactNode;
  testId: string;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const seen = useRef(state.moves);
  const press = useSinglePress();
  useEffect(() => {
    if (seen.current === state.moves) return;
    seen.current = state.moves;
    const button = box.current?.querySelector("button");
    if (button?.getClientRects().length) button.focus({ preventScroll: true });
  }, [state.moves]);
  const text = short ? state.doneShort : state.done;
  const stacked = look === "stacked";
  // Hele feltet er trykfladen, så ordet kan stå tæt på mærket og stadig rammes med en finger.
  const link = stacked
    ? `${LINK} leading-5 before:absolute before:-inset-x-1 before:inset-y-0 before:content-['']`
    : `${LINK} leading-4 [@media(max-width:640px),(pointer:coarse)]:min-h-11 [@media(max-width:640px),(pointer:coarse)]:min-w-11`;
  return (
    <span ref={box} data-testid={testId} onMouseDown={(e) => { if (e.detail > 1) e.preventDefault(); /* dobbelttrykket må ikke tage fokus fra Fortryd */ }} className={stacked ? "relative flex min-h-11 min-w-11 flex-col items-start justify-center" : "inline-flex min-w-0 items-center gap-x-3"}>
      {!state.done && badge}
      <span role="status" className={`min-w-0 text-xs text-cz-2 ${state.done ? "" : "sr-only"}`}>
        {text && (short && state.done !== text ? <><span aria-hidden="true">{text}</span><span className="sr-only">{state.done}</span></> : text)}
      </span>
      {state.done ? (
        <button key="undo" type="button" disabled={state.disabled} onClick={() => press(state.onUndo)} className={`${link} shrink-0`}>{state.undoLabel}</button>
      ) : state.action == null ? null : look === "button" ? (
        <Button key="action" variant="ghost" size="sm" disabled={state.disabled} onClick={() => press(state.onAction)} className="shrink-0">{state.action}</Button>
      ) : (
        <button key="action" type="button" disabled={state.disabled} onClick={() => press(state.onAction)} className={link}>{state.action}</button>
      )}
    </span>
  );
}
