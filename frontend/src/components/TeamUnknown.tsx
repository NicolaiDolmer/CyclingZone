import { useTranslation } from "react-i18next";
import Button from "./ui/Button.jsx";
import ErrorState from "./ui/ErrorState.jsx";

/** Vises, mens spillerens hold ikke kan læses. Rammen (Layout) prøver selv igen; på Mit Hold trykker spilleren. */
export default function TeamUnknown() {
  const { t } = useTranslation("common");
  return (
    <div className="mx-auto w-full max-w-4xl">
      <ErrorState
        title={t("networkError")}
        action={<Button variant="secondary" size="sm" onClick={() => window.location.reload()}>{t("table.columns.retry")}</Button>}
      />
    </div>
  );
}
