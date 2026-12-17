// #6915 / #9073 · Spillets ene liste over tastaturgenveje (trin 1).
//
// Hele spillet henter sine genveje her: hvilken tast, hvilket område (scope),
// hvilken gruppe i `?`-oversigten og hvilken tekst. TanStack Hotkeys
// (`@tanstack/react-hotkeys`) importeres KUN i frontend/src/lib/hotkeys/, så
// biblioteket kan skiftes ét sted (specs §4). `Mod` er Cmd på Mac og Ctrl
// ellers; formateringen gør det rigtigt for spillerens platform.
//
// Regler (specs §3, prøvet i catalog.test.ts):
// - Ingen genvej fyrer i tekstfelter (bibliotekets ignoreInputs, prøvet i e2e).
// - Ingen genvej tager en browser-genvej (Ctrl/Cmd+T, W, N, L, R, Q ...).
// - Genvejene er en genvej, aldrig den eneste vej: alt kan gøres med mus og tryk.
// - Enkelttaster kan slås fra i oversigten (WCAG 2.1.4), og oversigten kan
//   altid åbnes med Mod+/ også da.
//
// `meta.name` er en i18n-nøgle i common.json (shortcuts.*), ikke en tekst.

import { defineAppHotkeys } from "@tanstack/react-hotkeys";

/** Grupperne i `?`-oversigten, i den rækkefølge de vises. */
export const SHORTCUT_GROUPS = ["general", "navigation"] as const;
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

/** Område for genveje, der gælder overalt i spillet. */
export const GLOBAL_SCOPE = "global";

export const appHotkeys = defineAppHotkeys({
  "help.shortcuts": {
    hotkey: { default: "?", alternates: ["Mod+/"] },
    meta: { name: "shortcuts.items.overview", group: "general" },
  },
  "search.focus": {
    hotkey: "/",
    meta: { name: "shortcuts.items.search", group: "general" },
  },
  "go.dashboard": {
    hotkey: ["G", "D"],
    meta: { name: "shortcuts.items.goDashboard", group: "navigation" },
  },
  "go.team": {
    hotkey: ["G", "H"],
    meta: { name: "shortcuts.items.goTeam", group: "navigation" },
  },
  "go.training": {
    hotkey: ["G", "T"],
    meta: { name: "shortcuts.items.goTraining", group: "navigation" },
  },
  "go.planning": {
    hotkey: ["G", "P"],
    meta: { name: "shortcuts.items.goPlanning", group: "navigation" },
  },
  "go.riders": {
    hotkey: ["G", "M"],
    meta: { name: "shortcuts.items.goRiders", group: "navigation" },
  },
  "go.results": {
    hotkey: ["G", "R"],
    meta: { name: "shortcuts.items.goResults", group: "navigation" },
  },
});

export type ShortcutId = keyof typeof appHotkeys;

/**
 * Hvor `G` + bogstav fører hen. Samme stier som menuen (Layout.jsx), så en
 * genvej aldrig fører et andet sted hen end knappen. Marked peger på
 * Marked-gruppens første punkt, indtil den samlede markedsside findes (#8440).
 */
export const GO_TO_ROUTES = {
  "go.dashboard": "/dashboard",
  "go.team": "/team",
  "go.training": "/training",
  "go.planning": "/planning",
  // TODO(#8440): flyt G M til den samlede markedsside, når #8440 lander.
  "go.riders": "/riders",
  "go.results": "/resultater",
} as const satisfies Partial<Record<ShortcutId, string>>;

export type GoToId = keyof typeof GO_TO_ROUTES;

export const GO_TO_IDS = Object.keys(GO_TO_ROUTES) as GoToId[];

/** Gruppen for en genvej (til oversigten). */
export function shortcutGroup(id: ShortcutId): ShortcutGroup {
  return appHotkeys[id].meta?.group as ShortcutGroup;
}

/** Genvejene grupperet i oversigtens rækkefølge. */
export function groupedShortcuts(): Array<{ group: ShortcutGroup; ids: ShortcutId[] }> {
  const ids = Object.keys(appHotkeys) as ShortcutId[];
  return SHORTCUT_GROUPS.map((group) => ({ group, ids: ids.filter((id) => shortcutGroup(id) === group) }));
}
