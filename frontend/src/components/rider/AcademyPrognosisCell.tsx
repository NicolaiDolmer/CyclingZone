import { useTranslation } from "react-i18next";
import { potentialFromAcademy } from "../../lib/potentialDisplay6853";
import PotentialRoleBox from "./PotentialRoleBox";
import PotentialEstimate from "./PotentialEstimate";
import PotentialBandValue from "./PotentialBandValue";
import { potentialViewOf } from "../../lib/potentialEstimateDisplay";

export type AcademyPrognosis = {
  stage: string;
  nextStageDays: number | null;
  band: { lo: number; hi: number | null; role?: string | null; bestRole?: boolean } | null;
};

export default function AcademyPrognosisCell({ prognosis }: { prognosis: AcademyPrognosis }) {
  const { t } = useTranslation("academy");
  // #6110: bærer prognosen selv skønnet, er tal + ord hele cellen.
  const estimateView = potentialViewOf(prognosis);
  if (estimateView) return <PotentialEstimate view={estimateView} />;
  const { stage, band, nextStageDays } = prognosis;
  const display = potentialFromAcademy(prognosis);
  // Kort på fladen (mobilens smalle kolonne); forklaringen og dage til næste
  // trin står i tooltip'en.
  const title = [
    t("prognosis.tooltip"),
    nextStageDays != null ? t(band ? "prognosis.nextDays" : "prognosis.learningDays", { days: nextStageDays }) : null,
  ].filter(Boolean).join(" ");
  if (!band) {
    return (
      <span className="flex flex-col leading-tight" title={title} data-testid="academy-prognosis-learning">
        <span className="text-xs text-cz-2">{t("prognosis.learning")}</span>
        {nextStageDays != null && (
          <span className="text-3xs text-cz-3 tabular-nums">{t("prognosis.daysLeft", { days: nextStageDays })}</span>
        )}
      </span>
    );
  }
  // #9132 (ejer 4/12, "ét tal overalt"): båndet vises som ét tal (midten), som Trup.
  // Intervallet, aflæsningens trin og forklaringen står i tooltip'en.
  const bandTitle = [
    `${t("prognosis.report.range", { lo: band.lo, hi: band.hi ?? band.lo })} · ${t(`prognosis.${stage}`)}.`,
    title,
  ].join(" ");
  return (
    <span data-testid="academy-prognosis-band" data-academy-stage={stage}>
      <PotentialBandValue
        lo={band.lo}
        hi={band.hi}
        title={bandTitle}
        testId="academy-prognosis-value"
        // #6853: typeboksen når tallet er rollen med højest potentiale.
        after={display?.showRole ? <PotentialRoleBox role={display.role} lo={display.lo} hi={display.hi} /> : null}
      />
    </span>
  );
}
