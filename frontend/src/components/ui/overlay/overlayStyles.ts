// #9073 punkt 2 / #9075 · Fælles klasser for kittets overlays på React Aria
// (Menu, Popover, Dialog, Sheet, Tooltip, Kbd). Én kilde, så byggeklodserne og
// deres prøver ser det samme. TASTE §5a: hairline + 5 px radius, menu 256 px,
// kort 384 px, `shadow-overlay` kun på svævende flader, ingen guld i overlays.
// Overgange følger P14 (140-240 ms, kun opacity/transform) via de eksisterende
// cz-overlay-*-klasser i index.css, som respekterer reduceret bevægelse.

/** Svævende flade under en udløser: hairline, 5 px radius, kort-baggrund. */
const FLOATING = "rounded-cz border border-cz-border bg-cz-card text-cz-1 shadow-overlay outline-hidden";

/** Højst skærmbredden minus 1 rem, så en flade aldrig gør siden bredere (#6728). */
const VIEWPORT_CAP = "max-w-[calc(100vw-1rem)]";

export function menuPopoverClass(): string {
  return `cz-menu-panel ${FLOATING} ${VIEWPORT_CAP} w-64 overflow-y-auto overscroll-contain`;
}

export function menuListClass(): string {
  return "py-1 outline-hidden";
}

/**
 * Menupunkt: 36 px højt med mus, 44 px på touch (P16). React Aria sætter
 * data-focused på det aktive punkt (tastatur og mus), så markeringen er den
 * samme uanset input. Farlige handlinger er røde, aldrig guld.
 */
export function menuItemClass({ danger = false }: { danger?: boolean } = {}): string {
  const tone = danger
    ? "text-cz-danger data-[focused]:bg-cz-danger/10"
    : "text-cz-1 data-[focused]:bg-cz-subtle";
  return (
    "flex min-h-9 w-full cursor-default select-none items-center gap-2 px-3 py-1.5 text-start text-sm outline-hidden " +
    // Samme touch-regel som kittets knapper (buttonStyles.js): telefonbredde eller grov pointer.
    "[@media(max-width:640px),(pointer:coarse)]:min-h-11 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 " +
    tone
  );
}

/** Fast plads til ikonet, så teksten står lige under hinanden (modern-web-guidance `menu`). */
export const MENU_ICON_SLOT = "inline-flex h-4 w-4 shrink-0 items-center justify-center text-cz-3";

/** Gruppens navn: samme størrelse som punkterne, halvfed, dæmpet (TASTE P5 regel A). */
export function menuSectionHeaderClass(): string {
  return "px-3 pb-1 pt-3 text-sm font-semibold text-cz-2 first:pt-1";
}

/** Grupper adskilles af én hairline. */
export function menuSeparatorClass(): string {
  return "my-1 h-px border-0 bg-cz-border";
}

/** Opslagskort/popover: 384 px, p-4 (TASTE §5a). */
export function popoverClass({ width = "card" }: { width?: "card" | "auto" } = {}): string {
  const w = width === "card" ? "w-96" : "w-max";
  return `cz-overlay-panel ${FLOATING} ${VIEWPORT_CAP} ${w} p-4`;
}

/** Mørkt lag bag en dialog eller et ark. Siden bagved ruller ikke med (TASTE §3a punkt 3). */
export function modalOverlayClass({ sheet = false }: { sheet?: boolean } = {}): string {
  const place = sheet
    ? "items-end justify-center sm:items-center sm:p-4"
    : "items-center justify-center p-4";
  return `cz-overlay-backdrop fixed inset-0 z-modal flex overscroll-contain bg-black/60 ${place}`;
}

const DIALOG_SIZES = {
  sm: "sm:max-w-sm",
  md: "sm:max-w-lg",
  lg: "sm:max-w-2xl",
} as const;

export type DialogSize = keyof typeof DIALOG_SIZES;

/** Midterstillet vindue: samme panel som den gamle Modal (modalStyles.panelClass), uden skygge på laget. */
export function dialogPanelClass({ size = "md" }: { size?: DialogSize } = {}): string {
  return (
    "cz-overlay-panel flex max-h-[calc(100dvh-2rem)] w-full flex-col overflow-hidden rounded-cz border border-cz-border " +
    `bg-cz-card text-cz-1 outline-hidden ${DIALOG_SIZES[size] ?? DIALOG_SIZES.md}`
  );
}

/**
 * Bundark på telefon (fuld bredde, højst 85 % højde, afrundet top, plads til
 * sikkert område), midterstillet vindue fra 640 px (TASTE P18, MOBILE_TASTE).
 */
export function sheetPanelClass({ size = "md" }: { size?: DialogSize } = {}): string {
  return (
    "cz-overlay-panel flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-cz border-t border-cz-border bg-cz-card text-cz-1 outline-hidden " +
    "pb-[env(safe-area-inset-bottom)] sm:max-h-[calc(100dvh-2rem)] sm:rounded-cz sm:border sm:pb-0 " +
    (DIALOG_SIZES[size] ?? DIALOG_SIZES.md)
  );
}

/** Lukkeknap: stroke-ikon, 44 × 44 px trykflade på touch, 32 px med mus. */
export function closeButtonClass(): string {
  return (
    "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-cz text-cz-3 transition-colors duration-150 " +
    "hover:bg-cz-subtle hover:text-cz-1 [@media(max-width:640px),(pointer:coarse)]:h-11 [@media(max-width:640px),(pointer:coarse)]:w-11"
  );
}

/** Tooltip: én sætning, ingen handlinger (TASTE §5a), samme boble som den gamle Tooltip. */
export function tooltipClass(): string {
  return (
    `cz-tooltip z-overlay flex w-max max-w-xs items-center gap-2 rounded-cz border border-cz-border bg-cz-elevated ` +
    "px-2.5 py-1.5 text-xs text-cz-1 shadow-overlay"
  );
}

/** Én tast: hairline-ramme, tabulære tal, ingen skygge. */
export function kbdClass(): string {
  return (
    "inline-flex h-5 min-w-5 items-center justify-center rounded-cz border border-cz-border bg-cz-subtle px-1 " +
    "font-sans text-2xs font-medium leading-none tabular-nums text-cz-2"
  );
}
