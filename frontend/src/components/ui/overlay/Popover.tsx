// #9073 punkt 2 · Popover på React Aria: et opslag eller et lille panel ved en
// knap uden at forlade siden (fx filtre, et opslagskort). React Aria placerer
// den ved knappen, vender den ved skærmkanten, lukker på Escape og ved tryk
// udenfor og sender fokus tilbage til knappen. Indholdet ligger i en
// navngiven dialog, så skærmlæsere hører, hvad der åbnede.

import type { ReactElement, ReactNode } from "react";
import { Dialog as AriaDialog, DialogTrigger, Popover as AriaPopover } from "react-aria-components";
import { popoverClass } from "./overlayStyles.ts";

type Placement = "bottom" | "bottom start" | "bottom end" | "top" | "top start" | "top end" | "start" | "end";

export interface PopoverProps {
  /** Knappen, der åbner panelet: en React Aria <Button>. */
  trigger: ReactElement;
  /** Dialogens navn for skærmlæsere, når panelet ikke har en synlig overskrift. */
  "aria-label"?: string;
  /** Id på panelets synlige overskrift (foretrækkes frem for aria-label). */
  "aria-labelledby"?: string;
  children: ReactNode | ((opts: { close: () => void }) => ReactNode);
  placement?: Placement;
  /** "card" = 384 px opslagskort (TASTE §5a), "auto" = så bredt som indholdet. */
  width?: "card" | "auto";
  defaultOpen?: boolean;
}

export default function Popover({
  trigger,
  children,
  placement = "bottom start",
  width = "card",
  defaultOpen,
  ...labels
}: PopoverProps) {
  return (
    <DialogTrigger defaultOpen={defaultOpen}>
      {trigger}
      <AriaPopover placement={placement} offset={8} className={popoverClass({ width })}>
        <AriaDialog {...labels} className="outline-none">
          {({ close }) => (typeof children === "function" ? children({ close }) : children)}
        </AriaDialog>
      </AriaPopover>
    </DialogTrigger>
  );
}
