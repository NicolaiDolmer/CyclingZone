import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import PageHeader from "../ui/PageHeader";
import { PrivateDeclineFeedback, PublicDeclineFeedback } from "./DeclineFeedback";
import type { OwnFeedback } from "./DeclineFeedback";

function OwnScore() {
  const { t } = useTranslation("roadmap", { keyPrefix: "contributions" });
  const [view, setView] = useState<OwnFeedback | "guest" | "error" | "loading">("loading");
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch("/api/local-roadmap-own-feedback", {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (response.status === 401) {
          if (!controller.signal.aborted) setView("guest");
          return;
        }
        if (!response.ok) throw new Error("Feedback request failed");
        const data = await response.json();
        if (
          data?.decision !== "declined-after-feedback" ||
          Object.keys(data).length !== 2 ||
          !(
            data.ownIdeaScore === null ||
            (Number.isInteger(data.ownIdeaScore) &&
              data.ownIdeaScore >= 1 &&
              data.ownIdeaScore <= 6)
          )
        ) {
          throw new Error("Invalid own feedback");
        }
        if (!controller.signal.aborted) setView(data);
      } catch {
        if (!controller.signal.aborted) setView("error");
      }
    }
    void read();
    return () => controller.abort();
  }, []);
  return typeof view === "string" ? (
    <p role="status">{t(`feedback.${view}`)}</p>
  ) : (
    <PrivateDeclineFeedback feedback={view} />
  );
}

export default function DeclineDraftPage({ own = false }: { own?: boolean }) {
  const { t } = useTranslation("roadmap", { keyPrefix: "contributions" });
  return (
    <section className="mx-auto max-w-4xl px-4 pt-7 pb-16 text-cz-1 sm:px-8">
      <PageHeader title={t(own ? "feedback.privateTitle" : "feedback.publicTitle")} />
      {own ? (
        <OwnScore />
      ) : (
        <PublicDeclineFeedback summary={{ decision: "declined-after-feedback", signal: "mixed" }} />
      )}
    </section>
  );
}
