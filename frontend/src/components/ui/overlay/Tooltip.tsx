// #9073 punkt 2 · Tooltip på React Aria. Én sætning til et ikon, et tal eller
// en knap, aldrig handlinger (TASTE §5a). Kan vise knappens tastaturgenvej, så
// spilleren lærer den (#6915 "Læring"). React Aria viser boblen ved hover efter
// en kort pause og straks ved tastaturfokus, lukker på Escape og holder den
// åben, mens musen er over den (WCAG 1.4.13). Teksten bliver udløserens
// beskrivelse for skærmlæsere; genvejen er kun visuel (aria-keyshortcuts
// sættes på selve knappen af den, der ejer genvejen).

import type { ReactNode } from "react";
import { Tooltip as AriaTooltip, TooltipTrigger as AriaTooltipTrigger } from "react-aria-components";
import Kbd, { type KbdHotkey } from "./Kbd.tsx";
import { tooltipClass } from "./overlayStyles.ts";

type Placement = "top" | "bottom" | "start" | "end";

export interface TooltipProps {
  /** Udløseren: en fokuserbar React Aria-kontrol (Button, Link) eller <Focusable>. */
  children: ReactNode;
  /** Én sætning. */
  label: ReactNode;
  /** Valgfri tastaturgenvej, vist som taster efter teksten. */
  shortcut?: KbdHotkey;
  placement?: Placement;
  /** Pause før boblen vises ved hover (ms). TASTE §5a: ca. 250 ms (React Arias egen standard er 1500). */
  delay?: number;
  isDisabled?: boolean;
  /** Tvinger boblen åben (Storybook, billeder). */
  defaultOpen?: boolean;
}

export default function Tooltip({ children, label, shortcut, placement = "top", delay = 250, isDisabled, defaultOpen }: TooltipProps) {
  return (
    <AriaTooltipTrigger delay={delay} closeDelay={150} isDisabled={isDisabled} defaultOpen={defaultOpen}>
      {children}
      <AriaTooltip placement={placement} offset={8} className={tooltipClass()}>
        <span>{label}</span>
        {shortcut && <Kbd hotkey={shortcut} />}
      </AriaTooltip>
    </AriaTooltipTrigger>
  );
}
