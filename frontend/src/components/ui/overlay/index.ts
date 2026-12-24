// #9073 punkt 2 / #9075 · Kittets overlays på React Aria (ejer 17/12: ét
// fundament for menuer, popups, vinduer og senere kommandopaletten). Nye
// overlays bygges herfra; de gamle (ui/Menu.jsx, ui/Modal.jsx, ui/Tooltip.jsx)
// flyttes side for side bag flag med før/efter-billeder, ikke i denne pakke.

export { Menu, MenuItem, MenuSection, MenuSeparator, MenuTrigger } from "./Menu.tsx";
export type { MenuItemProps, MenuTriggerProps } from "./Menu.tsx";
export { default as Popover } from "./Popover.tsx";
export type { PopoverProps } from "./Popover.tsx";
export { Dialog, KeepAboveWindowsUsable, Sheet } from "./Dialog.tsx";
export type { DialogProps } from "./Dialog.tsx";
export { BottomSheet } from "./Sheet.tsx";
export type { BottomSheetProps } from "./Sheet.tsx";
export { default as Tooltip } from "./Tooltip.tsx";
export type { TooltipProps } from "./Tooltip.tsx";
export { default as Kbd } from "./Kbd.tsx";
export type { KbdHotkey } from "./Kbd.tsx";
// Udløsere: React Arias egne, så de får tryk, fokus og aria-expanded rigtigt.
export { Button as OverlayButton, Focusable } from "react-aria-components";
// Rå lag til en flade med sit eget hoved og farver (telefonens menu, #9465).
export { Dialog as OverlayDialog, Modal as OverlayModal, ModalOverlay as OverlayScrim } from "react-aria-components";
