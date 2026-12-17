import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { RIDER_TYPE_KEYS } from "../../lib/riderTypeKeys";

type RiderTypeCardTextProps = {
  primaryType?: string | null;
  secondaryType?: string | null;
};

// #9447 (ejer 17/12: "tekst overalt"; kontrol 17/12: ingen forkortelser i spillet): kortvisningen
// på telefon viser den naturlige rolle med de fulde navne som almindelig tekst. Kortet må bryde
// linjen (ved mellemrum, og lange enkeltord orddeles efter <html lang>). Ingen guldtonet boks.
// Den fulde tekst ("Natural role: ...") følger med til skærmlæser og tooltip, som mærket gav før.
export default function RiderTypeCardText({
  primaryType,
  secondaryType,
}: RiderTypeCardTextProps): ReactElement | null {
  const { t } = useTranslation("riderTypes");
  if (!primaryType || !RIDER_TYPE_KEYS.includes(primaryType)) return null;
  const hasSecondary = secondaryType && RIDER_TYPE_KEYS.includes(secondaryType) && secondaryType !== primaryType;
  const primary = t(`types.${primaryType}`);
  const secondary = hasSecondary ? t(`types.${secondaryType}`) : null;
  const full = hasSecondary
    ? t("natural.ariaLabel", { primary, secondary })
    : t("natural.ariaLabelSingle", { primary });
  return (
    <span title={full} className="whitespace-normal break-words hyphens-auto text-xs text-cz-2" data-testid="selection-card-rider-type">
      <span className="sr-only">{full}</span>
      <span aria-hidden="true">{secondary ? `${primary} / ${secondary}` : primary}</span>
    </span>
  );
}
