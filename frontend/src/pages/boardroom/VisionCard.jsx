import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Section, SectionHeader, EmptyState, FlagIcon } from "../../components/ui";
import { resolveGoalTitle, visionSpan } from "./boardroomFormat.js";

// Milepael-prik pr. status (Main.dc.html §3): "current" = gold fyld + navy
// kant (2px, sidebar-navy — samme token som app-shellets altid-moerke
// sidebar), alt andet er en neutral/status-kant-cirkel.
function MilestoneDot({ status }) {
  if (status === "current") {
    return <div className="h-4 w-4 rounded-full border-2 border-cz-sidebar bg-cz-accent sm:mx-auto" />;
  }
  const borderClass = status === "achieved"
    ? "border-cz-success"
    : status === "missed"
      ? "border-cz-danger"
      : "border-cz-3";
  return <div className={`mt-[2px] h-3 w-3 rounded-full border-2 bg-cz-card sm:mx-auto ${borderClass}`} />;
}

export default function VisionCard({ vision }) {
  const { t } = useTranslation("board");

  if (!vision) {
    return (
      <Section>
        <SectionHeader title={t("boardroom.vision.cardTitle")} />
        <EmptyState
          icon={<FlagIcon size={26} aria-hidden="true" />}
          title={t("boardroom.vision.empty.title")}
          description={t("boardroom.vision.empty.description")}
        />
      </Section>
    );
  }

  const milestones = vision.milestones || [];
  const { seasons } = visionSpan(vision);
  // #6991 · Fremdrift som "4 af 6": antal naaede milepaele af alle.
  const reached = milestones.filter((m) => m.status === "achieved").length;
  // #7928 (F22): vandret tidslinje kun når kolonnerne kan bære en hel titel.
  const horizontal = milestones.length <= 5;
  // #4570-afstemning: backend sender `vision.titleKey` = "vision.title.<dnaKey>"
  // (narrativt klub-navn, "The Nordic project"-stil). Falder til den generiske
  // "Club vision" hvis nøglen mangler eller intet oversat indhold findes endnu.
  const title = vision.titleKey
    ? t(vision.titleKey, { defaultValue: t("boardroom.vision.cardTitle") })
    : t("boardroom.vision.cardTitle");

  return (
    <Section>
      <SectionHeader
        title={title}
        meta={seasons != null ? t("boardroom.vision.meta", { seasons }) : null}
      />
      {/* #5617 · Paa mobil er milepaelene en lodret liste (prik + linje til
          venstre, tekst i fuld bredde). Det vandrette gitter med én kolonne pr.
          milepael gav ca. 70 px pr. kolonne paa 390 px, og efter #5472's hele
          saetninger ("Finish ahead of at least 12 other managers in the
          division") blev hver titel en smal soejle paa fem linjer. Fra sm og op
          er gitteret uaendret. */}
      {milestones.length > 0 && (
        <p data-testid="vision-progress" className="mt-1 text-xs tabular-nums text-cz-2">
          {t("boardroom.vision.progress", { done: reached, total: milestones.length })}
        </p>
      )}
      {/* #7928 (F22) · Med mere end 5 milepæle blev kolonnerne så smalle på
          computer, at ord knækkede midt i ("planperiod-en"). Så står de lodret
          som på telefon. */}
      <div className="relative pt-2">
        <div className={`absolute bottom-2 left-[7.5px] top-4 w-px bg-cz-border ${horizontal ? "sm:hidden" : ""}`} aria-hidden="true" />
        {horizontal && (
          <div className="absolute left-10 right-10 top-[17px] hidden h-px bg-cz-border sm:block" aria-hidden="true" />
        )}
        <ol
          data-testid="vision-milestones"
          className={`relative flex flex-col gap-4 ${horizontal ? "sm:grid sm:gap-3.5" : ""}`}
          style={horizontal ? { gridTemplateColumns: `repeat(${milestones.length}, minmax(0, 1fr))` } : undefined}
        >
          {milestones.map((m) => (
            <li key={m.id} data-testid="vision-milestone" className={`flex items-start gap-3 ${horizontal ? "sm:block sm:text-center" : ""}`}>
              <div className={`flex w-4 shrink-0 justify-center pt-px ${horizontal ? "sm:block sm:w-auto sm:pt-0" : ""}`}>
                <MilestoneDot status={m.status} />
              </div>
              <div className="min-w-0 flex-1">
                <p className={`text-3xs font-semibold uppercase tracking-widest ${horizontal ? "sm:mt-2" : ""} ${m.isCurrentSeason ? "text-cz-accent-t" : "text-cz-3"}`}>
                  {m.isCurrentSeason
                    ? t("boardroom.vision.currentSeasonLabel", { season: m.seasonNumber })
                    : t("boardroom.vision.seasonLabel", { season: m.seasonNumber })}
                </p>
                {/* #5472 · Samme hele saetning som overblikkets "Next milestone"
                    (resolveGoalTitle, fx "Top 40 in the division"), ikke goalType-
                    korttitlen: fire ens "Division finish" sagde ikke hvad maalet
                    var. Korttitlen er kun fallback for en ukendt maaltype. */}
                <p data-testid="vision-milestone-title" className="mt-[3px] wrap-break-word text-[13px] font-medium text-cz-1">
                  {resolveGoalTitle(t, m) || t(m.labelKey, m.labelParams || {})}
                </p>
                {/* #5820/#6991 · Én sætning om HVORNÅR milepælen tælles (senest i
                    målsæsonen, med det samme hvis den nås før). Den lange
                    forklaring står i Hjælp (mandate.visionMilestones). */}
                <p data-testid="vision-milestone-counts" className="mt-[2px] text-xs text-cz-3">
                  {m.status === "achieved"
                    ? t("boardroom.vision.milestoneAchieved")
                    : m.status === "missed"
                      ? t("boardroom.vision.milestoneMissed")
                      : t("boardroom.vision.countsAt", { season: m.seasonNumber })}
                </p>
                {/* #6990/#6991 · Fremdrift "x af y" på tælle-milepæle (fx U25-ryttere). */}
                {m.progress && m.progress.target != null && m.status !== "achieved" && m.status !== "missed" && (
                  <p data-testid="vision-milestone-progress" className="mt-[2px] text-xs font-medium tabular-nums text-cz-2">
                    {t("boardroom.vision.milestoneProgress", { current: m.progress.current, target: m.progress.target })}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>
      <div className="mt-[18px] border-t border-cz-border pt-3 text-[13px] text-cz-2">
        <Link to="/help?section=mandate" className="text-cz-accent-t hover:underline">
          {t("boardroom.vision.helpLink")}
        </Link>
      </div>
    </Section>
  );
}
