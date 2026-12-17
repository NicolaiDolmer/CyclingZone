// #6915 / #9073 · Spillets globale tastaturgenveje (trin 1), hentet af Layout
// kun når kontakten keyboard_shortcuts_6915 er tændt for spilleren.
//
// - `?` (eller Mod+/) åbner oversigten over alle genveje.
// - `/` sætter fokus i sidens søgefelt, hvor der er et.
// - `G` + bogstav går til en side (samme stier som menuen).
//
// Biblioteket springer genvejene over, mens fokus står i et tekstfelt, en
// liste eller en menu (ignoreInputs "auto"), og Escape tilhører altid det
// øverste vindue. Alt her kan også gøres med mus og tryk: genvejene er en
// hurtigere vej, aldrig den eneste.

import { useState } from "react";
import { useNavigate } from "react-router";
import {
  appHotkeys,
  GO_TO_IDS,
  GO_TO_ROUTES,
  HotkeysProvider,
  readSingleKeysEnabled,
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

function GoTo({ id }: { id: GoToId }) {
  const navigate = useNavigate();
  useHotkey(appHotkeys[id], () => navigate(GO_TO_ROUTES[id]));
  return null;
}

function GlobalShortcuts({ onOpenOverview }: { onOpenOverview: () => void }) {
  useHotkey(appHotkeys["help.shortcuts"], () => onOpenOverview());
  // Kun når siden har et søgefelt, tager vi tasten; ellers får browseren den.
  useHotkey(
    appHotkeys["search.focus"],
    (event) => {
      const field = findPageSearch();
      if (!field) return;
      event.preventDefault();
      field.focus();
      field.select();
    },
    { preventDefault: false },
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
      defaultOptions={{ hotkey: { ignoreDefaultPrevented: true } }}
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
