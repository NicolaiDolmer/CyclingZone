// #9369: vent med arbejde, som kun giver mening, når spilleren ser fanen.
import { useEffect, useState } from "react";

export interface VisibleDoc {
  hidden: boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

/** Kører `run` nu, hvis fanen ses, ellers én gang, første gang den vises. Returnerer en annullering. */
export function whenTabVisible(run: () => void, doc: VisibleDoc = document): () => void {
  if (!doc.hidden) { run(); return () => {}; }
  const listener = () => {
    if (doc.hidden) return;
    doc.removeEventListener("visibilitychange", listener);
    run();
  };
  doc.addEventListener("visibilitychange", listener);
  return () => doc.removeEventListener("visibilitychange", listener);
}

/** Som whenTabVisible, men mange kald, mens fanen er skjult, giver kun ét, når den vises. */
export function coalesceUntilVisible(run: () => void, doc?: VisibleDoc): { call: () => void; cancel: () => void } {
  let cancel: (() => void) | null = null;
  return {
    call() {
      cancel?.();
      cancel = whenTabVisible(() => { cancel = null; run(); }, doc);
    },
    cancel() { cancel?.(); cancel = null; },
  };
}

/** false, indtil fanen er vist første gang. Bliver aldrig false igen. */
export function useTabSeen(): boolean {
  const [seen, setSeen] = useState(() => typeof document === "undefined" || !document.hidden);
  useEffect(() => (seen ? undefined : whenTabVisible(() => setSeen(true))), [seen]);
  return seen;
}
