// #7535 · Smaa faelles dele til planlaegningssiden: etape-stribe, klar-maerke og datoformat.
// Alle farver og ikoner kommer fra spillets egne komponenter (TerrainTypeGlyph, statusBadgeClass).
import { useTranslation } from "react-i18next";
import { intlLocale } from "../../lib/intlLocale.ts";
import { TerrainTypeGlyph, statusBadgeClass } from "./primitives.ts";

import type { Readiness } from "../../lib/planningWorkbench.ts";

// Statusmaerkets faelles stil har smaa versaler; planlaegningssiden viser dem i almindelig skrift (#8419, TASTE).
const BADGE_CAPS = /\buppercase\b|\btracking-\[[^\]]*\]/g;
const READINESS_TONE: Record<string, string> = { ready: "won", missing: "closing", locked: "info", withdrawn: "info", didNotStart: "closing" };

/** Kort dato ("Mon 2 Nov") ud fra en Europe/Copenhagen-dato (YYYY-MM-DD). */
export function formatShortDate(date: string | null | undefined, language: string, withWeekday = true): string {
  if (!date) return "";
  try {
    return new Intl.DateTimeFormat(intlLocale(language), {
      ...(withWeekday ? { weekday: "short" } : {}),
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${date}T00:00:00Z`));
  } catch {
    return date;
  }
}

/** Ugedag og dag i maaneden til ugeoversigtens kolonner (to korte linjer, plads til 375 px). */
export function formatDayHeader(date: string, language: string): { weekday: string; day: string } {
  try {
    const d = new Date(`${date}T00:00:00Z`);
    return {
      weekday: new Intl.DateTimeFormat(intlLocale(language), { weekday: "short", timeZone: "UTC" }).format(d),
      day: new Intl.DateTimeFormat(intlLocale(language), { day: "numeric", month: "short", timeZone: "UTC" }).format(d),
    };
  } catch {
    return { weekday: "", day: date };
  }
}

/** Et loebs rutetyper som en raekke af spillets terraen-ikoner (et ikon for et endagsloeb). */
export function StageStrip({
  types,
  max = 8,
  size = 13,
  className = "",
}: {
  types?: string[];
  max?: number;
  size?: number;
  className?: string;
}) {
  if (!types?.length) return null;
  const shown = types.slice(0, max);
  const extra = types.length - shown.length;
  return (
    <span className={`inline-flex items-center gap-0.5 ${className}`} data-testid="stage-strip">
      {shown.map((type, i) => (
        <TerrainTypeGlyph key={`${i}-${type}`} profileType={type} size={size} />
      ))}
      {extra > 0 && <span className="ms-0.5 font-data text-3xs tabular-nums text-cz-3">+{extra}</span>}
    </span>
  );
}

/** Loebets status som ord: listens maerke, ugens bjaelker og deres titel siger det samme. */
export function useReadinessLabel(): (readiness: Readiness) => string {
  const { t } = useTranslation("planning");
  const { t: tr } = useTranslation("races");
  return ({ state, missing, injured = 0 }) =>
    // Mangler der kun den skadedes plads, siger maerket hvorfor.
    state === "missing" ? t(injured > 0 && injured === missing ? "status.injured" : "status.missing", { count: missing }) : state === "didNotStart" ? tr("racehub.status.didNotStart") : t(`status.${state}`);
}

/** Klar / N mangler / Laast / Afmeldt / Stillede ikke op, med spillets egen status-anatomi. */
export function ReadinessBadge({ readiness }: { readiness: Readiness }) {
  const label = useReadinessLabel()(readiness);
  return (
    // #8419: ingen smaa versaler paa planlaegningssiden (TASTE); maerket staar i almindelig skrift.
    <span className={`${statusBadgeClass(READINESS_TONE[readiness.state], { emphasis: true }).replace(BADGE_CAPS, "")} shrink-0`}>
      {label}
    </span>
  );
}

/** Lille firkantet status-markoer (grøn = klar, rav = trup mangler). Ingen venstre-bjælke (TASTE §3). */
export function ReadinessMark({ state }: { state: string }) {
  const tone = state === "ready" ? "bg-cz-success" : state === "missing" || state === "didNotStart" ? "bg-cz-warning" : "bg-cz-3";
  return <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 ${tone}`} />;
}
