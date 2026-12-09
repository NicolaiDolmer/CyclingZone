// #9329 · Kolonnearket (TASTE P25 punkt 5): alle tabellens kolonner i grupper,
// med «Vis alle» / «Skjul alle» pr. gruppe. Navnet og sidens rækkehandling er
// låst (altid synlige). Valget gemmes af siden (useAccountColumnChoice →
// kontoen); arket kender kun det skjulte sæt og en måde at sætte det på.
import type { TitleBarColumns } from "../tableTitleBar.ts";
import { columnCounts, columnSheetGroups, setGroupHidden, withoutLocked, type SheetColumn } from "./tanstackTableModel.ts";

export interface ColumnSheetInput {
  columns: SheetColumn[];
  hidden: ReadonlySet<string>;
  setHidden: (next: Set<string>) => void;
  /** Gruppens navn i arket (fx t("columnGroups.abilities")). */
  groupLabel: (groupKey: string) => string;
  label?: string;
  hint?: string;
}

export function buildColumnSheet({ columns, hidden, setHidden, groupLabel, label, hint }: ColumnSheetInput): TitleBarColumns {
  const safeHidden = withoutLocked(columns, hidden);
  const groups = columnSheetGroups(columns, safeHidden);
  const { count, total } = columnCounts(columns, safeHidden);
  const toggle = (key: string) => {
    if (columns.find((c) => c.key === key)?.locked) return;
    const next = new Set(safeHidden);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setHidden(next);
  };
  return {
    label,
    hint,
    count,
    total,
    items: groups.flatMap((g) => g.items),
    onToggle: toggle,
    groups: groups.map((g) => ({
      ...g,
      label: groupLabel(g.key),
      onShowAll: () => setHidden(setGroupHidden(columns, safeHidden, g.key, false)),
      onHideAll: () => setHidden(setGroupHidden(columns, safeHidden, g.key, true)),
    })),
  };
}
