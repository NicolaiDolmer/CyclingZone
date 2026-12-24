import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { ExchangeIcon } from "./ui";
import { buttonClass } from "./ui/buttonStyles.js";

export const MAX_COMPARE = 3;

export function CompareToggle({ active, onToggle, disabled = false, className = "" }) {
  const { t } = useTranslation("common");
  return (
    <button
      onClick={e => { e.stopPropagation(); onToggle(); }}
      disabled={disabled && !active}
      title={active ? t("controls.compareRemove") : disabled ? t("controls.compareMax", { max: MAX_COMPARE }) : t("controls.compareSelect")}
      className={`inline-flex items-center justify-center leading-none transition-all shrink-0 px-1.5 py-1 rounded-cz
        ${active ? "bg-cz-accent/10 text-cz-accent-t border border-cz-accent/40" : "text-cz-3 hover:text-cz-2 border border-transparent hover:border-cz-border"}
        ${disabled && !active ? "opacity-30 cursor-not-allowed" : ""}
        ${className}`}
    >
      <ExchangeIcon size={14} aria-hidden="true" />
    </button>
  );
}

export function CompareBar({ ids, onClear }) {
  const navigate = useNavigate();
  const { t } = useTranslation("common");
  if (ids.length === 0) return null;
  const canCompare = ids.length >= 2;
  return (
    // #9465: over telefonens nye bundmenu. Uden den er tillægget 0, og bjælken står som før.
    <div data-compare-bar="" className="fixed bottom-[calc(1rem+var(--cz-phone-nav-clearance,0px))] left-1/2 -translate-x-1/2 z-overlay bg-cz-card border border-cz-accent/30
      rounded-cz shadow-overlay px-4 py-2.5 flex items-center gap-3">
      <span className="text-cz-2 text-sm">
        <span className="text-cz-accent-t font-bold">{ids.length}</span>/{MAX_COMPARE} {t("controls.compareSelectedLabel")}
        {!canCompare && <span className="text-cz-3 text-xs ms-2">{t("controls.compareMinHint")}</span>}
      </span>
      <button onClick={() => navigate(`/compare?ids=${ids.join(",")}`)}
        disabled={!canCompare}
        className={buttonClass({ variant: "primary", size: "sm" })}>
        {t("controls.compareButton")}
      </button>
      <button onClick={onClear}
        className="text-cz-3 hover:text-cz-2 text-xs px-2">{t("controls.clear")}</button>
    </div>
  );
}

