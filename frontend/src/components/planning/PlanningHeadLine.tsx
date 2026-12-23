import { useTranslation } from "react-i18next";
import { deadlineCountdown, headDeadline, REMINDER_TEXT_TONE_CLASS, type SelectionReminder } from "../../lib/selectionReminder.ts";

// #8339 (ejer 17/11, med billede): sidehovedets ene linje, "Sæson 5 · 5 løb mangler en trup · næste frist om 12 t".
// Fristen er gul under 24 timer og roed, naar holdet ellers ikke stiller op. Tal og toner kommer fra serveren.
export default function PlanningHeadLine({
  seasonNumber,
  needCount,
  reminder,
}: {
  seasonNumber: number | null;
  /** Loeb uden fuld trup de naeste 8 dage, talt paa siden. */
  needCount: number;
  reminder: SelectionReminder;
}) {
  const { t } = useTranslation("planning");
  const { t: tr } = useTranslation("races");
  const deadline = headDeadline(reminder);
  const season = seasonNumber != null ? t("subtitle.season", { number: seasonNumber }) : null;
  if (!deadline) {
    return <>{[season, needCount > 0 ? t("subtitle.needSquad", { count: needCount }) : t("subtitle.allReady")].filter(Boolean).join(" · ")}</>;
  }
  const { unit, value } = deadlineCountdown(deadline.hours);
  const when = unit === "past" ? tr("selectionReminder.deadlinePassed") : tr(`selectionReminder.in.${unit}`, { count: value });
  const text =
    deadline.tone === "urgent" ? `${tr("selectionReminder.titleUrgent")} · ${when}` : t("subtitle.nextDeadline", { when });
  return (
    <>
      {/* Samme tal som linjen under saesonmatrixen (#8848). Kender kun serveren et loeb, bruges dens tal, saa
          linjen aldrig siger "alle klar" foran en frist. */}
      {[season, t("subtitle.needSquadShort", { count: needCount || reminder.races.length })].filter(Boolean).join(" · ")}
      {" · "}
      <span
        role="status"
        data-testid="planning-head-deadline"
        className={`tabular-nums ${deadline.tone === "none" ? "" : `font-semibold ${REMINDER_TEXT_TONE_CLASS[deadline.tone]}`}`}
      >
        {text}
      </span>
    </>
  );
}
