// #9723 · "Vælg divisioner": flueben pr. division, gemt på kontoen med det samme.
import { useTranslation } from "react-i18next";
import { divisionLabel } from "../../../lib/divisionLabel.ts";
import { retryUiPrefs, updateUiPref, type UiPrefSaveState } from "../../../lib/userUiPrefs.ts";
import { Sheet } from "../../ui/overlay/index.ts";
import type { CentreDivision } from "../../../data/raceCentreData.ts";
import { SQUADS, withDivision } from "./raceCentreModel.ts";

export default function DivisionPicker({ divisions, followed, saveState, onClose }: {
  divisions: readonly CentreDivision[]; followed: ReadonlySet<number>; saveState: UiPrefSaveState; onClose: () => void;
}) {
  const { t } = useTranslation("races");
  const failed = saveState === "failed" || saveState === "local" || saveState === "too_long";
  return (
    <Sheet title={t("raceCentre.v2.follow.choose")} isOpen onOpenChange={(open) => { if (!open) onClose(); }}>
      {failed && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-x-3 text-sm text-cz-danger">
          <span>{t("raceCentre.v2.follow.notSaved")}</span>
          <button type="button" className="min-h-11 text-cz-1 underline underline-offset-2" onClick={() => void retryUiPrefs()}>{t("raceCentre.error.retry")}</button>
        </div>
      )}
      {SQUADS.map((squad) => {
        const rows = divisions.filter((d) => d.squad === squad);
        if (!rows.length) return null;
        return (
          <fieldset key={squad} className="m-0 min-w-0 border-0 border-t border-cz-border p-0 py-3 first-of-type:border-t-0 first-of-type:pt-0">
            <legend className="float-left mb-1 w-full p-0 text-[13px] font-semibold text-cz-1">{squad === "senior" ? t("raceCentre.v2.follow.senior") : t(`raceLevel.${squad}`)}</legend>
            <div className="clear-both grid sm:grid-cols-2">
              {rows.map((division) => (
                <label key={division.id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-cz-1">
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 rounded-[3px] accent-cz-accent"
                    checked={followed.has(division.id)}
                    onChange={(e) => {
                      const on = e.currentTarget.checked;
                      void updateUiPref("race_centre_divisions", (stored) => withDivision(stored, division.id, on));
                    }}
                  />
                  {divisionLabel(division.label)}
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
    </Sheet>
  );
}
