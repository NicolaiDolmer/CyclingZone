// #8280 (TASTE P21) — ren logik bag tabellens titellinje, så den kan testes med
// `node --test` uden DOM. Selve markuppen bor i TableTitleBar.tsx.

import type { ComponentType, ReactNode } from "react";

export type TitleBarOption ={ value: string | number; label: string };

export type TitleBarChoice = {
  key: string;
  ariaLabel: string;
  value: string | number;
  onChange: (event: { target: { value: string } }) => void;
  options: TitleBarOption[];
  /** #9011: kun på telefon eller kun på computer. */
  only?: "phone" | "desktop";
  /** #9447: egen kontrol (fx en søgbar liste) i stedet for det native <select>. Skal være en fast komponent. */
  Control?: ComponentType<{ choice: TitleBarChoice; onPick: (value: string) => void }>;
};

export type TitleBarColumnItem = { key: string; label: string; checked: boolean; disabled?: boolean };

/** #9329 (TASTE P25 punkt 5): én gruppe i kolonnearket med «Vis alle» / «Skjul alle». */
export type TitleBarColumnGroup = {
  key: string;
  label: string;
  items: TitleBarColumnItem[];
  allShown: boolean;
  allHidden: boolean;
  onShowAll: () => void;
  onHideAll: () => void;
};

export type TitleBarColumns = {
  label?: string;
  hint?: string;
  count: number;
  total: number;
  items: TitleBarColumnItem[];
  /** #9329: arket i grupper. Når sat, tegnes grupperne i stedet for den flade `items`-liste. */
  groups?: TitleBarColumnGroup[] | null;
  onToggle: (key: string) => void;
  footer?: { label: string; checked: boolean; onToggle: () => void } | null;
  /** #9329: den færdige tabels egen kolonnevælger. Når sat, tegnes den i stedet for listerne. */
  panel?: ReactNode;
  /** Arkets faste bund sammen med `panel` («Sæt tilbage til standard»). */
  panelFooter?: ReactNode;
  /** #9329: tabellens visninger (Overblik | Evner), kun i telefonens form. */
  view?: TitleBarView | null;
  /** #9329: alle viste kolonner, der kan sorteres, med hele deres navn. */
  sortable?: { key: string; label: string }[];
};

/** Tabellens visninger side om side i titellinjen. */
export type TitleBarView = {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
};

/** "3/9": hvor mange kolonner der vises ud af de kolonner man kan vælge imellem. */
export function columnsSummary(count: number | undefined, total: number | undefined): string {
  const safeTotal = Math.max(0, Number(total) || 0);
  const safeCount = Math.min(Math.max(0, Number(count) || 0), safeTotal);
  return `${safeCount}/${safeTotal}`;
}

/**
 * Den tekst et valg viser i selve linjen: den valgte options label. Et valg
 * uden match (fx en værdi der ikke længere findes) falder tilbage til første
 * option, så linjen aldrig står tom.
 */
export function choiceLabel(choice: { value?: string | number; options?: TitleBarOption[] } | null | undefined): string {
  const options = choice?.options ?? [];
  const match = options.find((o) => String(o.value) === String(choice?.value ?? ""));
  return (match ?? options[0])?.label ?? "";
}

/**
 * Telemetri-nyttelasten for `table_control_used` (#8280). KUN side og kontrolnavn
 * (og for kolonner den statiske kolonnenøgle) — aldrig søgetekst, filterværdier,
 * rytter-, hold- eller bruger-id. Formålet er at kunne vælge standardvalg ud fra
 * brug; det kræver ikke persondata. `shown` siger, om en kolonne blev vist eller
 * skjult (#9329), så man kan se, hvilke kolonner spillerne beholder.
 */
export function tableControlPayload(
  page: string | undefined,
  control: string,
  item: string | null = null,
  shown?: boolean,
): { page: string; control: string; item?: string; shown?: boolean } {
  const payload: { page: string; control: string; item?: string; shown?: boolean } = {
    page: String(page || "unknown"),
    control: String(control),
  };
  if (item != null) payload.item = String(item);
  if (shown !== undefined) payload.shown = shown;
  return payload;
}
