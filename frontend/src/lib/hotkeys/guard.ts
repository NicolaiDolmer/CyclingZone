// #6915 · Fælles vagt for spillets genveje. Biblioteket springer allerede
// tekstfelter over for det første tastetryk, men ikke kombinationer med Ctrl
// eller Cmd og ikke felter med role="combobox". Vagten gælder hver genvej og
// hvert trin i en sekvens, så ingen genvej nogensinde fyrer fra et skrivefelt
// eller bag et åbent modalt vindue.

const TEXT_INPUT_TYPES_THAT_DO_NOT_TYPE = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

const TYPING_ROLES = new Set(["combobox", "textbox", "searchbox", "spinbutton"]);

/** Står fokus (eller tastetrykket) i et felt, hvor spilleren skriver? */
export function isTypingTarget(node: EventTarget | null | undefined): boolean {
  if (!node || typeof (node as Element).closest !== "function") return false;
  const el = node as HTMLElement;
  if (el.isContentEditable) return true;
  const field = el.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
  if (field) {
    if (field instanceof HTMLInputElement) return !TEXT_INPUT_TYPES_THAT_DO_NOT_TYPE.has(field.type);
    return true;
  }
  const role = el.closest("[role]")?.getAttribute("role")?.trim().split(/\s+/)[0];
  return role !== undefined && TYPING_ROLES.has(role);
}

/**
 * Er et modalt vindue åbent? Native <dialog> og aria-modal kendes direkte.
 * React Aria sætter ikke aria-modal, men gør alt uden for vinduet `inert`;
 * et `inert`-element ved siden af et vindue betyder derfor et åbent modalt vindue.
 */
export function isModalOpen(doc: Document = document): boolean {
  if (doc.querySelector('[aria-modal="true"], dialog:modal') !== null) return true;
  if (doc.querySelector("[inert]") === null) return false;
  return Array.from(doc.querySelectorAll('[role="dialog"], [role="alertdialog"]')).some(
    (el) => el.closest("[inert]") === null && el.getClientRects().length > 0,
  );
}

/**
 * Skal genvejen springes over? Ser både på tastetrykkets mål og på det fokuserede
 * element (et tomt contenteditable kan have fokus, mens målet er dets forælder).
 */
export function shouldSkipShortcut(event: KeyboardEvent, doc: Document = document): boolean {
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  const target = path[0] ?? event.target;
  return isTypingTarget(target) || isTypingTarget(doc.activeElement) || isModalOpen(doc);
}
