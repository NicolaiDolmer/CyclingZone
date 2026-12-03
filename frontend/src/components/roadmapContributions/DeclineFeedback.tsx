import { useTranslation } from "react-i18next";

// The outcome adapter must receive a formal editorial decision. Visibility,
// rotation and withdrawal are deliberately separate states.
export type Decision = "declined-after-feedback" | "rotated" | "hidden" | "withdrawn" | "open";
type PublishedSummary = { decision: Decision; signal: "mixed" | "low-support" | "unspecified" };
export type OwnFeedback = { decision: Decision; ownIdeaScore: 1 | 2 | 3 | 4 | 5 | 6 | null };

export function PublicDeclineFeedback({ summary }: { summary: PublishedSummary }) {
  const { t } = useTranslation("roadmap", { keyPrefix: "contributions" });
  if (summary.decision !== "declined-after-feedback") return null;
  return <p>{t(`feedback.${summary.signal}`)}</p>;
}

// Only the authenticated own-view adapter supplies this component. It has no
// manager selector, item link, or public leaderboard dependency.
export function PrivateDeclineFeedback({ feedback }: { feedback: OwnFeedback | null }) {
  const { t } = useTranslation("roadmap", { keyPrefix: "contributions" });
  if (feedback?.decision !== "declined-after-feedback") return null;
  return (
    <p>
      {feedback.ownIdeaScore === null
        ? t("feedback.noScore")
        : t("feedback.ownScore", { score: feedback.ownIdeaScore })}
    </p>
  );
}
