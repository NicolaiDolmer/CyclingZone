// #9465 (ejer 22/12: "Ja, en lille prik"): Menu-knappen viser en prik, når der er noget
// nyt inde i menuen, som ikke allerede vises på en af de andre knapper i bunden.
import { resolveNavBadgeCount } from "./navBadges.js";
import { resolveNavDot } from "./patchNotesUnread.js";
import { PHONE_NAV_ROUTES } from "./phoneNav.ts";

interface NewsItem { to: string; badge?: boolean; dot?: boolean }

export function menuHasNews(
  groups: readonly { items: readonly NewsItem[] }[],
  bottomItems: readonly NewsItem[],
  badgeCounts: Record<string, number>,
  dotFlags: Record<string, boolean>,
): boolean {
  const onBar: readonly string[] = PHONE_NAV_ROUTES;
  return [...groups.flatMap((g) => g.items), ...bottomItems].some((item) =>
    !onBar.includes(item.to) && (resolveNavBadgeCount(item, badgeCounts) > 0 || resolveNavDot(item, dotFlags)));
}
