// #9723 · "Rundt i divisionerne": dagens løb i de divisioner, spilleren ikke følger. Siden åbner
// med holdets egne løb (ejer 22/12), så listen er foldet sammen, til spilleren åbner den. Den bliver
// ved med at være åben, når spilleren kommer tilbage fra et løb.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRightIcon } from "../../ui/icons/index.jsx";
import type { CentreDivision } from "../../../data/raceCentreData.ts";
import type { CentreRace } from "./raceCentreModel.ts";
import { LiveBadge } from "./LiveProgress.tsx";
import RaceRows from "./RaceRows.tsx";

const OPEN_KEY = "cz-race-centre-others-open";
function readOpen(): boolean {
  try { return window.sessionStorage.getItem(OPEN_KEY) === "1"; } catch { return false; }
}
function writeOpen(open: boolean): void {
  try { window.sessionStorage.setItem(OPEN_KEY, open ? "1" : "0"); } catch { /* privat visning: valget gælder kun nu */ }
}

export default function OtherDivisions({ races, divisions, nowMs }: { races: readonly CentreRace[]; divisions: readonly CentreDivision[]; nowMs: number }) {
  const { t } = useTranslation("races");
  const [open, setOpen] = useState(readOpen);
  return (
    <details data-other-divisions open={open} className="mt-4 border-t border-cz-border pt-2" onToggle={(e) => { setOpen(e.currentTarget.open); writeOpen(e.currentTarget.open); }}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-semibold text-cz-1 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon size={14} aria-hidden="true" className={`shrink-0 text-cz-2 motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />
        <h3 className="m-0 text-sm font-semibold">{t("raceCentre.divisions.title")}</h3>
        <span className="font-data tabular-nums text-cz-2">{races.length}</span>
        {!open && races.some((r) => r.state === "live") && <LiveBadge />}
      </summary>
      {/* Rækkerne tegnes først ved åbning: et live-løb henter sin historie. */}
      {open && <div className="pt-3"><RaceRows races={races} divisions={divisions} own={false} nowMs={nowMs} /></div>}
    </details>
  );
}
