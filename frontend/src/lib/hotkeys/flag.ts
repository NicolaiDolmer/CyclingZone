// #6915 / #9073 · Kontakten keyboard_shortcuts_6915 (off | beta | on) for
// tastaturgenvejene (trin 1: `?`-oversigten, `/` til søgning, `G` + bogstav).
// Seedes off. Layout læser stadiet og henter først genvejslaget (og dermed
// TanStack Hotkeys og React Aria), når kontakten er tændt for spilleren, så
// spillere med kontakten slukket ikke henter en eneste byte mere.
//
// Filen importerer bevidst intet bibliotek: Layout ligger i hovedpakken.

export const KEYBOARD_SHORTCUTS_FLAG_KEY = "keyboard_shortcuts_6915";

/** Er genvejene tændt for denne spiller? Beta-testere og "on" for alle; alt andet = off. */
export function isKeyboardShortcutsOn(stage: string | null | undefined): boolean {
  return stage === "beta" || stage === "on";
}
