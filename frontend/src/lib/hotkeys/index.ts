// #6915 · Det ene sted i spillet, der importerer TanStack Hotkeys (specs §4).
// Resten af koden importerer herfra, så biblioteket kan skiftes ét sted.
// catalog.test.ts fejler, hvis en fil uden for mappen importerer det direkte.

export {
  HotkeysProvider,
  useHotkey,
  useFormatForDisplay,
  useFormatForAria,
  formatForDisplay,
  detectPlatform,
} from "@tanstack/react-hotkeys";
export type { HotkeyPlatform } from "@tanstack/react-hotkeys";

export {
  appHotkeys,
  GLOBAL_SCOPE,
  GO_TO_IDS,
  GO_TO_ROUTES,
  SHORTCUT_GROUPS,
  groupedShortcuts,
  shortcutGroup,
} from "./catalog.ts";
export type { GoToId, ShortcutGroup, ShortcutId } from "./catalog.ts";

export {
  SINGLE_KEYS_STORAGE_KEY,
  readSingleKeysEnabled,
  writeSingleKeysEnabled,
} from "./singleKeysPreference.ts";
export { isModalOpen, isTypingTarget, shouldSkipShortcut } from "./guard.ts";
