// #9723 · "Rundt i divisionerne": dagens løb i de divisioner, spilleren ikke følger. Siden åbner
// med holdets egne løb (ejer 22/12), så listen er foldet sammen, til spilleren åbner den.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRightIcon } from "../../ui/icons/index.jsx";
import type { CentreDivision } from "../../../data/raceCentreData.ts";
import type { CentreRace } from "./raceCentreModel.ts";
import RaceRows from "./RaceRows.tsx";

export default function OtherDivisions({ races, divisions, nowMs }: { races: readonly CentreRace[]; divisions: readonly CentreDivision[]; nowMs: number }) {
  const { t } = useTranslation("races");
  const [open, setOpen] = useState(false);
  return (
    <details data-other-divisions className="mt-4 border-t border-cz-border pt-2" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-semibold text-cz-1 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon size={14} aria-hidden="true" className={`shrink-0 text-cz-2 motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />
        {t("raceCentre.divisions.title")}
        <span className="font-data tabular-nums text-cz-2">{races.length}</span>
      </summary>
      {/* Rækkerne tegnes først ved åbning: et live-løb henter sin historie. */}
      {open && <div className="pt-3"><RaceRows races={races} divisions={divisions} own={false} nowMs={nowMs} /></div>}
    </details>
  );
}
