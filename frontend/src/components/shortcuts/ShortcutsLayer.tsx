// #6915 / #9073 · Spillets globale tastaturgenveje (trin 1), hentet af Layout
// kun når kontakten keyboard_shortcuts_6915 er tændt for spilleren.
//
// - `?` (eller Mod+/) åbner oversigten over alle genveje.
// - `/` sætter fokus i sidens søgefelt, hvor der er et.
// - `G` + bogstav går til en side (samme stier som menuen).
//
// Ingen genvej fyrer fra et skrivefelt (input, textarea, contenteditable,
// combobox), heller ikke Ctrl/Cmd + /, og ingen fyrer bag et åbent modalt
// vindue (lib/hotkeys/guard.ts). Vi forhindrer kun browserens egen handling,
// når genvejen faktisk bruges; ellers får browseren tasten. Escape tilhører
// altid det øverste vindue. Alt her kan også gøres med mus og tryk: genvejene er en
// hurtigere vej, aldrig den eneste.

import { useState } from "react";
import { useNavigate } from "react-router";
import {
  appHotkeys,
  GO_TO_IDS,
  GO_TO_ROUTES,
  HotkeysProvider,
  readSingleKeysEnabled,
  shouldSkipShortcut,
  useHotkey,
  writeSingleKeysEnabled,
  type GoToId,
} from "../../lib/hotkeys/index.ts";
import ShortcutsOverview from "./ShortcutsOverview.tsx";

/**
 * Sidens søgefelt: et felt markeret med data-shortcut-search vinder, ellers det
 * første synlige søgefelt i sidens indhold (<main>). Menuens søgning ligger
 * uden for <main> og tæller ikke med.
 */
export function findPageSearch(root: ParentNode = document): HTMLInputElement | null {
  const candidates = [
    ...root.querySelectorAll<HTMLInputElement>("[data-shortcut-search]"),
    ...root.querySelectorAll<HTMLInputElement>('main input[type="search"]'),
  ];
  return candidates.find((el) => !el.disabled && el.getClientRects().length > 0) ?? null;
}

/** Kør kun genvejen uden for skrivefelter og modale vinduer, og tag så tasten. */
function guarded(run: () => boolean | void) {
  return (event: KeyboardEvent) => {
    if (shouldSkipShortcut(event)) return;
    if (run() === false) return;
    event.preventDefault();
  };
}

function GoTo({ id }: { id: GoToId }) {
  const navigate = useNavigate();
  useHotkey(appHotkeys[id], guarded(() => {
    void navigate(GO_TO_ROUTES[id]);
  }));
  return null;
}

function GlobalShortcuts({ onOpenOverview }: { onOpenOverview: () => void }) {
  useHotkey(appHotkeys["help.shortcuts"], guarded(() => onOpenOverview()));
  // `/` tager kun over uden for felter og kun når siden har et søgefelt; ellers
  // får browseren tasten (fx Firefox' hurtigsøgning). Det står i oversigten.
  useHotkey(
    appHotkeys["search.focus"],
    guarded(() => {
      const field = findPageSearch();
      if (!field) return false;
      field.focus();
      field.select();
    }),
  );
  return (
    <>
      {GO_TO_IDS.map((id) => (
        <GoTo key={id} id={id} />
      ))}
    </>
  );
}

export default function ShortcutsLayer() {
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [singleKeysOn, setSingleKeysOn] = useState(() => readSingleKeysEnabled());
  const changeSingleKeys = (on: boolean) => {
    setSingleKeysOn(on);
    writeSingleKeysEnabled(on);
  };
  return (
    <HotkeysProvider
      appHotkeys={appHotkeys}
      suspendCharacterKeys={!singleKeysOn}
      // React Aria lukker sine vinduer på Escape og markerer tasten som brugt.
      // preventDefault og stopPropagation: false, fordi guarded() selv tager tasten,
      // når genvejen bruges; ellers når tasten feltet, siden og browseren uændret.
      defaultOptions={{ hotkey: { ignoreDefaultPrevented: true, preventDefault: false, stopPropagation: false } }}
    >
      <GlobalShortcuts onOpenOverview={() => setOverviewOpen(true)} />
      <ShortcutsOverview
        isOpen={overviewOpen}
        onOpenChange={setOverviewOpen}
        singleKeysOn={singleKeysOn}
        onSingleKeysChange={changeSingleKeys}
      />
    </HotkeysProvider>
  );
}
