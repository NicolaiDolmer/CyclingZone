import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TableSheet } from "../components/ui/TableTitleBar.tsx";
import { CheckIcon, FilterIcon, TableIcon } from "../components/ui/icons/index.jsx";
import type { TitleBarColumns } from "../components/ui/tableTitleBar.ts";

type Modes = {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
};

export function HistoryControls({ modes, columns }: { modes: Modes; columns: TitleBarColumns | null }) {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const title = t("table.titleBar.columns");
  const full = columns?.footer;
  return (
    <div className="flex flex-wrap items-center justify-between border-b border-cz-border px-1 text-xs font-medium text-cz-2 min-[380px]:px-2">
      <div role="group" aria-label={modes.label} className="flex flex-wrap items-center">
        {modes.options.map(({value, label}) => (
          <button key={value} type="button" aria-pressed={value === modes.value}
            onClick={() => modes.onChange(value)}
            className="min-h-11 min-w-11 border-b-2 border-transparent px-1 min-[380px]:px-2 aria-pressed:border-cz-accent aria-pressed:font-semibold aria-pressed:text-cz-accent-t">
            {label}
          </button>
        ))}
      </div>
      {columns && full && (
        <div className="ms-auto flex items-center">
          <button type="button" aria-label={title} aria-expanded={open} aria-haspopup="dialog"
            onClick={() => setOpen(true)} disabled={full.checked}
            className="flex size-11 items-center justify-center disabled:opacity-40">
            <FilterIcon size={16} aria-hidden="true" />
          </button>
          <span className="h-4 border-s border-cz-border" />
          <button type="button" className="flex min-h-11 min-w-11 items-center gap-1 ps-1 min-[380px]:ps-2 aria-pressed:text-cz-accent-t"
            aria-pressed={full.checked} onClick={full.onToggle}>
            <TableIcon size={14} className="max-[379px]:hidden" aria-hidden="true" />
            {full.label}
          </button>
          <TableSheet open={open} onClose={() => setOpen(false)} title={title} closeLabel={t("table.titleBar.close")}>
            {columns.hint && <p className="mb-2 text-sm text-cz-2">{columns.hint}</p>}
            {columns.items?.map(item => (
              <button type="button" key={item.key} aria-pressed={item.checked} disabled={item.disabled}
                onClick={() => columns.onToggle?.(item.key)}
                className="flex min-h-11 w-full items-center justify-between border-b border-cz-border text-sm aria-pressed:font-semibold">
                {item.label}{item.checked && <CheckIcon size={16} aria-hidden="true" />}
              </button>
            ))}
          </TableSheet>
        </div>
      )}
    </div>
  );
}
