// #9447 (ejer 17/12, valg 3c) · Linjen mellem fanerne og truppen. Reglerne: squadActionModel.ts.
// Ledige pladser er et link til Auktioner (ejer 17/12), men ren tekst ved 0, for så afvises bud (#9366). De andre er knapper, der
// filtrerer tabellen; et tryk mere viser alle igen.
// Telefonen har den korte form uden prikker og må bryde til to linjer (tegningen).
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { formatNumber } from "../../lib/intl";
import type { SquadAction, SquadFilterKey } from "./squadActionModel.ts";

// Touch: ægte 44 px høje trykflader uden overlap (P16, ejer 17/12). Polstringen bruger
// luften op til fanerne og ned til knapperne, så linjens egne margener er væk her.
const TOUCH_LINE = "[@media(max-width:640px),(pointer:coarse)]:-mt-3.5 [@media(max-width:640px),(pointer:coarse)]:mb-0";
const TOUCH_TARGET = "[@media(max-width:640px),(pointer:coarse)]:min-h-11 [@media(max-width:640px),(pointer:coarse)]:min-w-11 [@media(max-width:640px),(pointer:coarse)]:py-[12.25px]";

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
      className={`-mt-[3px] mb-[11px] flex flex-wrap items-center text-[13px] ${TOUCH_LINE}`}
    >
      {actions.map(({ key, count }, i) => {
        const on = key === active;
        const long = key === "places" ? t("squad.actions.places", { count })
          : key === "contracts" ? t("squad.actions.contracts", { count, season: seasonNumber })
            : t("squad.actions.listed", { count });
        const short = key === "places" ? long
          : key === "contracts" ? t("squad.actions.contractsShort", { count })
            : t("squad.actions.listedShort");
        const box = `me-[18px] whitespace-nowrap py-[3px] ${TOUCH_TARGET} text-cz-1 sm:me-0`;
        const className = `${box} underline underline-offset-[3px] transition-colors duration-150 ${on ? "font-semibold decoration-cz-1" : "decoration-cz-3/40 hover:decoration-cz-1"}`;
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
              ? count === 0 ? <span className={box}>{label}</span> : <Link to="/auctions" className={className}>{label}</Link>
              : <button type="button" aria-pressed={on} onClick={() => onPick(key)} className={className}>{label}</button>}
          </Fragment>
        );
      })}
    </div>
  );
}
