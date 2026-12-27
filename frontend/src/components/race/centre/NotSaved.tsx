// #9723 · Valget af divisioner kunne ikke gemmes. Står i vælgeren, og på siden når den er lukket.
import { useTranslation } from "react-i18next";
import { retryUiPrefs, type UiPrefSaveState } from "../../../lib/userUiPrefs.ts";

export default function NotSaved({ saveState }: { saveState: UiPrefSaveState }) {
  const { t } = useTranslation("races");
  if (saveState !== "failed" && saveState !== "local" && saveState !== "too_long") return null;
  return (
    <div role="alert" className="mb-3 flex flex-wrap items-center gap-x-3 text-sm text-cz-danger">
      <span>{t("raceCentre.v2.follow.notSaved")}</span>
      {/* Er der ikke plads til valget, hjælper det ikke at prøve igen: så er der ingen knap. */}
      {saveState !== "too_long" && <button type="button" className="min-h-11 text-cz-1 underline underline-offset-2" onClick={() => void retryUiPrefs()}>{t("raceCentre.error.retry")}</button>}
    </div>
  );
}
