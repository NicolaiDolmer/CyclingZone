// #9073 punkt 2 · Menu på React Aria: handlinger på en ting (TASTE §5a,
// højreklik- og rækkemenuer). React Aria giver menu-rollerne, piletaster,
// Home/End, søgning på første bogstav, Escape og fokus tilbage til knappen.
// Tab forlader menuen (modern-web-guidance `menu`). Hvert punkt kan have et
// stroke-ikon i en fast plads og vise sin tastaturgenvej til højre; genvejen
// er aria-hidden, fordi den allerede står som aria-keyshortcuts på punktet.

import type { ReactElement, ReactNode } from "react";
import {
  Header,
  Menu as AriaMenu,
  MenuItem as AriaMenuItem,
  MenuSection as AriaMenuSection,
  MenuTrigger as AriaMenuTrigger,
  Popover as AriaPopover,
  Separator,
  type MenuItemProps as AriaMenuItemProps,
  type MenuProps as AriaMenuProps,
} from "react-aria-components";
import { useFormatForAria } from "../../../lib/hotkeys/index.ts";
import Kbd, { type KbdHotkey } from "./Kbd.tsx";
import {
  MENU_ICON_SLOT,
  menuItemClass,
  menuListClass,
  menuPopoverClass,
  menuSectionHeaderClass,
  menuSeparatorClass,
} from "./overlayStyles.ts";

type Placement = "bottom start" | "bottom end" | "top start" | "top end";

export interface MenuTriggerProps {
  /** Knappen, der åbner menuen: en React Aria <Button> (sætter selv aria-haspopup og aria-expanded). */
  trigger: ReactElement;
  children: ReactNode;
  placement?: Placement;
  defaultOpen?: boolean;
}

/** Knap + menu i en svævende flade under knappen (vender om ved skærmkanten). */
export function MenuTrigger({ trigger, children, placement = "bottom start", defaultOpen }: MenuTriggerProps) {
  return (
    <AriaMenuTrigger defaultOpen={defaultOpen}>
      {trigger}
      <AriaPopover placement={placement} offset={6} className={menuPopoverClass()}>
        {children}
      </AriaPopover>
    </AriaMenuTrigger>
  );
}

export function Menu<T extends object>({ className = "", ...rest }: AriaMenuProps<T> & { className?: string }) {
  return <AriaMenu {...rest} className={`${menuListClass()} ${className}`.trim()} />;
}

export interface MenuItemProps extends Omit<AriaMenuItemProps, "children" | "className"> {
  children: ReactNode;
  /** Stroke-ikon fra kittet (16 px). */
  icon?: ReactNode;
  /** Tastaturgenvej, vist til højre. */
  shortcut?: KbdHotkey;
  /** Farlig handling (slet, fyr, sælg): rød tekst, aldrig guld. */
  danger?: boolean;
}

export function MenuItem({ children, icon, shortcut, danger = false, textValue, ...rest }: MenuItemProps) {
  const formatForAria = useFormatForAria();
  const ariaShortcut = shortcut ? formatForAria(shortcut as never) : undefined;
  return (
    <AriaMenuItem
      {...rest}
      textValue={textValue ?? (typeof children === "string" ? children : undefined)}
      aria-keyshortcuts={ariaShortcut}
      className={menuItemClass({ danger })}
    >
      {icon !== undefined && <span aria-hidden="true" className={MENU_ICON_SLOT}>{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && (
        <span aria-hidden="true" className="ms-4 shrink-0">
          <Kbd hotkey={shortcut} />
        </span>
      )}
    </AriaMenuItem>
  );
}

/** En navngiven gruppe af punkter (gruppenavnet læses op for skærmlæsere). */
export function MenuSection({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return (
    <AriaMenuSection>
      {title && <Header className={menuSectionHeaderClass()}>{title}</Header>}
      {children}
    </AriaMenuSection>
  );
}

/** Én hairline mellem grupper. */
export function MenuSeparator() {
  return <Separator className={menuSeparatorClass()} />;
}
