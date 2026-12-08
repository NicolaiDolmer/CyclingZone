import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Section, SectionHeader, EmptyState, FlagIcon, ChevronDownIcon, ChevronUpIcon } from "../../components/ui";
import { resolveGoalTitle, buildVisionTimeline } from "./boardroomFormat.js";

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

function milestoneTitle(t, m) {
  return resolveGoalTitle(t, m) || t(m.labelKey, m.labelParams || {});
}

function statusLine(t, m) {
  if (m.status === "achieved") return t("boardroom.vision.milestoneAchieved");
  if (m.status === "missed") return t("boardroom.vision.milestoneMissed");
  // #7928 (F12, ejer 4/12) · Milepaelen er visionens maal i sin maalsaeson.
  return t("boardroom.vision.mustHold", { season: m.seasonNumber });
}

// #7928 (F6, ejer 4/12, design A) · Afsluttede saesoner som én linje, der kan
// foldes ud. Tidslinjen nedenfor viser kun den nuvaerende saeson og frem.
function CompletedLine({ completed, t }) {
  const [open, setOpen] = useState(false);
  if (!completed) return null;
  const Chevron = open ? ChevronUpIcon : ChevronDownIcon;
  const label = completed.start === completed.end
    ? t("boardroom.vision.completedSingle", { season: completed.start, done: completed.reached, total: completed.total })
    : t("boardroom.vision.completedRange", { start: completed.start, end: completed.end, done: completed.reached, total: completed.total });
  return (
    <div className="mb-3 border-b border-cz-border pb-3">
      <button
        type="button"
        data-testid="vision-completed"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 text-start text-[13px] tabular-nums text-cz-2 hover:text-cz-1"
      >
        <span>{label}</span>
        <Chevron size={14} aria-hidden="true" className="shrink-0 text-cz-3" />
      </button>
      {open && (
        <ol data-testid="vision-completed-list" className="mt-2 flex flex-col gap-1.5">
          {completed.milestones.map((m) => (
            <li key={m.id} className="flex items-start gap-3 text-xs">
              <span className="w-16 shrink-0 tabular-nums text-cz-3">{t("boardroom.vision.seasonLabel", { season: m.seasonNumber })}</span>
              <span className="min-w-0 flex-1 text-cz-1">{milestoneTitle(t, m)}</span>
              <span className={`shrink-0 ${m.status === "achieved" ? "text-cz-success" : "text-cz-danger"}`}>{statusLine(t, m)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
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

  const { completed, nodes, upcomingCount, span } = buildVisionTimeline(vision);
  // #4570-afstemning: backend sender `vision.titleKey` = "vision.title.<dnaKey>"
  // (narrativt klub-navn). Falder til den generiske "Club vision".
  const title = vision.titleKey
    ? t(vision.titleKey, { defaultValue: t("boardroom.vision.cardTitle") })
    : t("boardroom.vision.cardTitle");
  // #7928 (F6) · Overskriften viser saesonspaendet ("Saeson 6 til 11").
  const meta = !span ? null : span.start === span.end
    ? t("boardroom.vision.metaSingle", { season: span.start })
    : t("boardroom.vision.metaRange", { start: span.start, end: span.end });
  // #7928 (F22) · vandret tidslinje kun naar kolonnerne kan baere en hel titel.
  const horizontal = nodes.length <= 5;

  return (
    <Section>
      <SectionHeader title={title} meta={meta} />
      <CompletedLine completed={completed} t={t} />
      {/* #5617 · Paa mobil er milepaelene en lodret liste. #7928 (F22) · Med
          mere end 5 punkter staar de ogsaa lodret paa computer. */}
      <div className="relative pt-2">
        {nodes.length > 1 && (
          <div className={`absolute bottom-2 left-[7.5px] top-4 w-px bg-cz-border ${horizontal ? "sm:hidden" : ""}`} aria-hidden="true" />
        )}
        {horizontal && nodes.length > 1 && (
          <div className="absolute left-10 right-10 top-[17px] hidden h-px bg-cz-border sm:block" aria-hidden="true" />
        )}
        <ol
          data-testid="vision-milestones"
          className={`relative flex flex-col gap-4 ${horizontal ? "sm:grid sm:gap-3.5" : ""}`}
          style={horizontal ? { gridTemplateColumns: `repeat(${nodes.length}, minmax(0, 1fr))` } : undefined}
        >
          {nodes.map((node) => {
            const m = node.milestone;
            const season = m ? m.seasonNumber : node.seasonNumber;
            return (
              <li
                key={m ? m.id : `here-${season}`}
                data-testid={m ? "vision-milestone" : "vision-here"}
                className={`flex items-start gap-3 ${horizontal ? "sm:block sm:text-center" : ""}`}
              >
                <div className={`flex w-4 shrink-0 justify-center pt-px ${horizontal ? "sm:block sm:w-auto sm:pt-0" : ""}`}>
                  <MilestoneDot status={node.isHere ? "current" : (m?.status ?? "pending")} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className={`text-3xs font-semibold uppercase tracking-widest ${horizontal ? "sm:mt-2" : ""} ${node.isHere ? "text-cz-accent-t" : "text-cz-3"}`}>
                    {node.isHere
                      ? t("boardroom.vision.currentSeasonLabel", { season })
                      : t("boardroom.vision.seasonLabel", { season })}
                  </p>
                  {m ? (
                    <>
                      <p data-testid="vision-milestone-title" className="mt-[3px] wrap-break-word text-[13px] font-medium text-cz-1">
                        {milestoneTitle(t, m)}
                      </p>
                      <p data-testid="vision-milestone-counts" className="mt-[2px] text-xs text-cz-3">
                        {statusLine(t, m)}
                      </p>
                      {/* #6990/#6991 · Fremdrift "x af y" paa taelle-milepaele. */}
                      {m.progress && m.progress.target != null && m.status !== "achieved" && m.status !== "missed" && (
                        <p data-testid="vision-milestone-progress" className="mt-[2px] text-xs font-medium tabular-nums text-cz-2">
                          {t("boardroom.vision.milestoneProgress", { current: m.progress.current, target: m.progress.target })}
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="mt-[3px] text-xs text-cz-3">{t("boardroom.vision.hereNoMilestone")}</p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
      {upcomingCount === 0 && (
        <p data-testid="vision-no-upcoming" className="mt-3 text-[13px] text-cz-2">{t("boardroom.vision.noUpcoming")}</p>
      )}
      <div className="mt-[18px] border-t border-cz-border pt-3 text-[13px] text-cz-2">
        {/* #7928 (F12, ejer 4/12) · Én linje om forskellen paa visionen og
            bestyrelsesplanen, saa et lavere milepaelstal ikke ligner en modsigelse. */}
        <p className="mb-1.5">{t("boardroom.vision.longTrack")}</p>
        <Link to="/help?section=mandate" className="text-cz-accent-t hover:underline">
          {t("boardroom.vision.helpLink")}
        </Link>
      </div>
    </Section>
  );
}
