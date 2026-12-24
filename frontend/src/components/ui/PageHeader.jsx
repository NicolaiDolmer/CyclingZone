// #2849 bølge 0 — DEN kanoniske sidehoved-recipe (docs/design/PAGE_TEMPLATES.md).
// Erstatter de 9 håndrullede header-varianter fra design-audit'en.
// Action-cluster-kontrakt: maks én Select (sm) + én primær Button (sm) — intet andet.
// På mobil wrapper clusteret under titel-blokken (flex-wrap).
//
// #9447: bag titles_tabcounts_9447 er titlen menuens ord for siden; et holdnavn eller
// sæsonnummer, der stod som titel, flytter til undertitlen. Slukket = uændret.
import { isValidElement } from "react";
import { useMenuHeading } from "../../lib/useTitlesTabCounts.ts";
import Skeleton from "./Skeleton.jsx";

/**
 * @param {{
 *   title: import("react").ReactNode,
 *   subtitle?: import("react").ReactNode,
 *   actions?: import("react").ReactNode,
 *   className?: string,
 *   mobileActionsBelow?: boolean,
 *   actionsInTitleRow?: boolean,
 *   ownTitle?: boolean,
 *   [key: string]: any,
 * }} props
 */
export default function PageHeader({ title: pageTitle, subtitle: pageSubtitle, actions = null, className = "", mobileActionsBelow = false, actionsInTitleRow = false, ownTitle = false, ...rest }) {
  const menuHeading = useMenuHeading();
  // ownTitle: en underside uden eget menupunkt (Holdstrategi) beholder sit eget navn.
  const menu = ownTitle ? null : menuHeading;
  let title = pageTitle;
  let subtitle = pageSubtitle;
  if (menu) {
    title = menu.title;
    const isPlaceholder = isValidElement(pageTitle) && pageTitle.type === Skeleton;
    if (menu.keepTitle && pageTitle && pageTitle !== menu.title && !isPlaceholder) {
      // En pladsholder (data-subtitle-pending) fylder sin egen linje; navnet skal stå på
      // samme linje, så siden under sidehovedet ikke flytter sig, når data kommer.
      const pending = Boolean(/** @type {any} */ (pageSubtitle)?.props?.["data-subtitle-pending"]);
      if (pending) subtitle = <span className="flex h-[1.5em] items-center gap-1"><span className="min-w-0 truncate">{pageTitle} ·</span>{pageSubtitle}</span>;
      else subtitle = pageSubtitle ? <>{pageTitle} · {pageSubtitle}</> : pageTitle;
    }
  }
  // Spor 9: the action sits in the title's own row (top right corner) and the row
  // keeps its height with or without an action, so content below never moves.
  if (actionsInTitleRow) return (
    <header className={`mb-6 ${className}`} {...rest}>
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h1 className="min-w-0 font-data text-[20px] font-bold tracking-[-0.01em] text-cz-1">{title}</h1>
        {actions && <div className="flex flex-none items-center gap-2">{actions}</div>}
      </div>
      {subtitle && <p className="mt-1 text-[13px] text-cz-2">{subtitle}</p>}
    </header>
  );
  return (
    <header
      className={`mb-6 flex flex-wrap items-center justify-between gap-4 ${mobileActionsBelow ? "max-sm:flex-col max-sm:items-start" : ""} ${className}`}
      {...rest}
    >
      <div className="min-w-0">
        <h1 className="font-data text-[20px] font-bold tracking-[-0.01em] text-cz-1">{title}</h1>
        {subtitle && <p className="mt-1 text-[13px] text-cz-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </header>
  );
}
