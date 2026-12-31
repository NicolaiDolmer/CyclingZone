// #8297 · Hvilket udseende taktik-editoren har. Løbssiden v6 (bag race_page_v6) sætter
// "v6c" omkring sin Taktik-fane; alle andre steder (den gamle løbsside, etapeside 2.0)
// er der ingen provider, og editoren tegner præcis som før ("classic").
// Logikken (gem-vejen, valideringen, holdplanerne) er den samme i begge udseender:
// kun visningen skifter.
import { createContext, useContext, type ReactNode, type RefObject } from "react";

export type TacticsLayout = "classic" | "v6c";

export const TacticsLayoutContext = createContext<TacticsLayout>("classic");

/** Editorens udseende; "classic" uden provider. */
export function useTacticsLayout(): TacticsLayout {
  return useContext(TacticsLayoutContext);
}

// Løbssiden v6 giver Taktik-fanen sin egen farvede rute (V6Route, som Etape-fanen og wireframe v6c).
// undefined = ingen provider: editoren tegner sin egen rute som før. null = ingen rute.
export const TacticsRouteContext = createContext<ReactNode | undefined>(undefined);

export function useTacticsRoute(): ReactNode | undefined {
  return useContext(TacticsRouteContext);
}

// Ejer 25/12 (Refs #8355): telefonens ark "Dagens plan". Her står rytterlisten i selve arket (trin 2) i
// stedet for i et rullepanel under kortet.
export const TeamPlanSheetContext = createContext(false);

// #8419: planlægningssidens gem-knap står i løbets hoved, langt fra panelets bund. Giver værten et element
// her, står gem-status, fejl og konfliktens genveje dér, ved knappen, i stedet for i bunden.
export const TacticsStatusSlotContext = createContext<HTMLElement | null>(null);

// #8419: pladsen ved værtens Gem til Kassér taktik (undefined = ingen vært, så står den i panelets egen bund).
// `onNote` siger, om beskeden med Fortryd vises, så en fast bjælke bliver stående imens.
export interface TacticsUndoHost {
  slot: HTMLElement | null;
  /** Kassér står i panelet selv, når værten ikke har en plads fremme (telefonens ark). */
  inPanel: boolean;
  onNote: (shown: "discard" | "reset" | null) => void;
}
export const TacticsUndoHostContext = createContext<TacticsUndoHost | undefined>(undefined);

export function useTacticsUndoHost(): TacticsUndoHost | undefined {
  return useContext(TacticsUndoHostContext);
}

export function useTacticsStatusSlot(): HTMLElement | null {
  return useContext(TacticsStatusSlotContext);
}

// #8419: spørgsmålet om ugemte ændringer på telefonen er åbent. Det bærer selv gemmets besked, så panelets egen
// udgave af den læses ikke op imens (TacticsPanel). TacticsStatusQuietContext siger det videre til beskeden.
export const TacticsAskOpenContext = createContext(false);
export const TacticsStatusQuietContext = createContext(false);

// #8419: værten kan gemme fanens kladde uden panelets egen knap ("Gem og luk" på telefonen) og vente på svaret.
// Fanen lægger sit gem her; om alt blev gemt, ses på, om kladden er væk, og om en etape var gået i gang.
export const TacticsSaveRefContext = createContext<RefObject<TacticsHostSave | null> | null>(null);
/** "kept" = noget er stadig ugemt, "stage_started" = en etape gik i gang imens, ellers er alt gemt. */
export type TacticsHostSaveResult = "stage_started" | "kept" | undefined;
/** Fanens gem, som siden kalder det. `saving` = fanen er selv i gang med et gem. */
export type TacticsHostSave = { save: () => Promise<TacticsHostSaveResult>; saving: boolean };
