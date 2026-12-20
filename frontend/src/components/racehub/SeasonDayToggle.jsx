// Z1 v0 (#1146) — Season/Day-skifter på planlægnings-boardet.
// Ren URL-flip (ejeren af `?view=` er PlanningHubPage); ingen egen tilstand.
// #9447: tegnes af kittets `Segmented` (PAGE_TEMPLATES: "never hand-roll a fourth"),
// som på Mit hold og Daglig træning. Den håndlavede udgave havde udfyldt navy-flade
// som aktiv side og ingen trykflade på telefon.
import { useTranslation } from "react-i18next";
import Segmented from "../ui/Segmented.jsx";

export default function SeasonDayToggle({ view, onChange }) {
  const { t } = useTranslation("races");
  return (
    <Segmented
      label={t("hub.tabSelection")}
      value={view}
      onChange={onChange}
      options={[
        { value: "season", label: t("seasonView.toggleSeason") },
        { value: "day", label: t("seasonView.toggleDay") },
      ]}
    />
  );
}
