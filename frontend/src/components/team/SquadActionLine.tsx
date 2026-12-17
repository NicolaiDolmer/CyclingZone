// #9447 (ejer 17/12, valg 3c) · Linjen mellem fanerne og truppen. Reglerne: squadActionModel.ts.
// Ledige pladser er et link til Auktioner (ejer 17/12). De andre er knapper, der
// filtrerer tabellen; et tryk mere viser alle igen.
// Telefonen har den korte form uden prikker og må bryde til to linjer (tegningen).
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { formatNumber } from "../../lib/intl";
import type { SquadAction, SquadFilterKey } from "./squadActionModel.ts";

interface SquadActionLineProps {
  actions: SquadAction[];
  active: SquadFilterKey | null;
  seasonNumber: number | null;
  onPick: (key: SquadFilterKey) => void;
}

export default function SquadActionLine({ actions, active, seasonNumber, onPick }: SquadActionLineProps) {
  const { t } = useTranslation("team");
  if (actions.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={t("squad.actions.ariaLabel")}
      data-testid="squad-action-line"
      className="-mt-[3px] mb-[9px] flex flex-wrap items-center text-[13px] sm:mb-[11px]"
    >
      {actions.map(({ key, count }, i) => {
        const on = key === active;
        const long = key === "places" ? t("squad.actions.places", { count })
          : key === "contracts" ? t("squad.actions.contracts", { count, season: seasonNumber })
            : t("squad.actions.listed", { count });
        const short = key === "places" ? long
          : key === "contracts" ? t("squad.actions.contractsShort", { count })
            : t("squad.actions.listedShort");
        const className = `me-[18px] whitespace-nowrap py-[3px] text-cz-1 underline underline-offset-[3px] transition-colors duration-150 sm:me-0 ${on ? "font-semibold decoration-cz-1" : "decoration-cz-3/40 hover:decoration-cz-1"}`;
        const label = (
          <>
            <b className="font-data tabular-nums">{formatNumber(count)}</b>{" "}
            <span className="sm:hidden">{short}</span>
            <span className="hidden sm:inline">{long}</span>
          </>
        );
        return (
          <Fragment key={key}>
            {i > 0 && <span aria-hidden="true" className="mx-2.5 hidden text-cz-3/40 sm:inline">·</span>}
            {key === "places"
              ? <Link to="/auctions" className={className}>{label}</Link>
              : <button type="button" aria-pressed={on} onClick={() => onPick(key)} className={className}>{label}</button>}
          </Fragment>
        );
      })}
    </div>
  );
}
