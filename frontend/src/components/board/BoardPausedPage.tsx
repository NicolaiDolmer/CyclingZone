import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { EmptyState, PageHeader } from "../ui";
import { buttonClass } from "../ui/buttonStyles.js";

export default function BoardPausedPage() {
  const { t } = useTranslation(["board", "common"]);

  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader title={t("page.title")} />
      <EmptyState
        title={t("teamPaused.title")}
        description={t("teamPaused.body")}
        action={
          <Link to="/dashboard" className={buttonClass({ variant: "secondary", size: "sm" })}>
            {t("common:nav.item.dashboard")}
          </Link>
        }
      />
    </div>
  );
}
