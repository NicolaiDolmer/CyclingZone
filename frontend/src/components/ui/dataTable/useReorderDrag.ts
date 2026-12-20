// #9329 · Træk en kolonne til en ny plads med mus eller pen: i tabellens overskrift
// (vandret) og i kolonnevælgeren (lodret). Pointer events, ikke HTML5-drag: en
// overskrift er en knap, og knapper kan ikke trækkes i Firefox.
//
// - Trækket begynder først efter START_PX, så et klik stadig sorterer.
// - En streg viser, hvor kolonnen lander; intet flytter sig undervejs. Ingen streg =
//   kolonnen bliver, hvor den er.
// - Tæt på kanten ruller feltet selv. Escape fortryder.
// - Finger bruger ikke træk (det ville stjæle rulningen); der er pile i stedet.
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { dropTarget, edgeScroll, type DragSlot, type DropTarget } from "./reorderModel.ts";

const START_PX = 6;

export interface ReorderDrag {
  /** Kolonnen, der trækkes lige nu. */
  dragging: string | null;
  /** Stregens plads i viewporten, eller null når slippet ikke flytter noget. */
  drop: DropTarget | null;
  onPointerDown: (key: string, event: ReactPointerEvent<HTMLElement>) => void;
}

export function useReorderDrag({
  axis,
  slots,
  scroller,
  onDrop,
}: {
  axis: "x" | "y";
  /** De flytbare elementer i vist rækkefølge, målt nu. */
  slots: () => DragSlot[];
  /** Det felt, der ruller med, når markøren er ved kanten. */
  scroller: RefObject<HTMLElement | null>;
  onDrop: (key: string, before: string | null) => void;
}): ReorderDrag {
  const [state, setState] = useState<{ key: string; drop: DropTarget | null } | null>(null);
  const latest = useRef({ slots, onDrop });
  useEffect(() => {
    latest.current = { slots, onDrop };
  });
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const onPointerDown = useCallback(
    (key: string, event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || event.pointerType === "touch" || stop.current) return;
      const { pointerId } = event;
      const origin = axis === "x" ? event.clientX : event.clientY;
      let pointer = origin;
      let active = false;
      let frame = 0;
      let drop: DropTarget | null = null;

      const update = () => {
        drop = dropTarget(latest.current.slots(), key, pointer);
        setState((prev) => (prev?.key === key && prev.drop?.at === drop?.at && prev.drop?.before === drop?.before ? prev : { key, drop }));
      };
      const tick = () => {
        const el = scroller.current;
        if (el) {
          const box = el.getBoundingClientRect();
          const by = axis === "x" ? edgeScroll(pointer, box.left, box.right) : edgeScroll(pointer, box.top, box.bottom);
          if (by) {
            if (axis === "x") el.scrollLeft += by;
            else el.scrollTop += by;
            update();
          }
        }
        frame = requestAnimationFrame(tick);
      };
      const move = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        pointer = axis === "x" ? e.clientX : e.clientY;
        if (!active) {
          if (Math.abs(pointer - origin) < START_PX) return;
          active = true;
          document.documentElement.style.cursor = "grabbing";
          frame = requestAnimationFrame(tick);
        }
        e.preventDefault();
        update();
      };
      const finish = (commit: boolean) => {
        cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", keydown, true);
        document.removeEventListener("selectstart", noSelect);
        stop.current = null;
        if (!active) return;
        document.documentElement.style.cursor = "";
        setState(null);
        // Klikket efter et træk må ikke også sortere kolonnen.
        const swallow = (e: MouseEvent) => {
          e.stopPropagation();
          e.preventDefault();
        };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
        if (commit && drop) latest.current.onDrop(key, drop.before);
      };
      const up = (e: PointerEvent) => {
        if (e.pointerId === pointerId) finish(true);
      };
      const cancel = (e: PointerEvent) => {
        if (e.pointerId === pointerId) finish(false);
      };
      const keydown = (e: KeyboardEvent) => {
        if (e.key !== "Escape" || !active) return;
        // Arket må ikke lukke på den samme Escape.
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      };
      const noSelect = (e: Event) => {
        if (active) e.preventDefault();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", keydown, true);
      document.addEventListener("selectstart", noSelect);
      stop.current = () => finish(false);
    },
    [axis, scroller],
  );

  return { dragging: state?.key ?? null, drop: state?.drop ?? null, onPointerDown };
}
