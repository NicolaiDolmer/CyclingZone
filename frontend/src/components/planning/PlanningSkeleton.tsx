// #9504 · Planlægningens venteflade: samme bredde, sidehoved og kort som siden selv (PAGE_TEMPLATES: hovedet
// bliver stående, kun indholdet skifter), så intet hopper, når siden er hentet. Stille grå, ingen bevægelse
// (#2230). Bruges både, mens spillet finder ud af hvilken planlægningsside spilleren har, og mens den nye hentes.
import { useTranslation } from "react-i18next";
import PageHeaderBase from "../ui/PageHeader.jsx";
import { SkeletonLines } from "../ui/Skeleton.jsx";

const PageHeader = PageHeaderBase as unknown as (props: Record<string, unknown>) => any;

/** Indholdet uden sidehoved: siden selv viser det samme, mens loebene hentes. Telefonen aabner paa ét loeb. */
export function PlanningSkeletonBody() {
  return (
    <>
      <div className="mb-3.5 hidden min-h-[9rem] rounded-cz border border-cz-border bg-cz-card p-4 sm:block">
        <SkeletonLines lines={4} />
      </div>
      <div className="grid items-start gap-3.5 lg:grid-cols-[296px_minmax(0,1fr)]">
        <div className="min-h-[36rem] rounded-cz border border-cz-border bg-cz-card p-4 lg:min-h-[20rem]">
          <SkeletonLines lines={8} />
        </div>
        <div className="hidden min-h-[36rem] rounded-cz border border-cz-border bg-cz-card p-4 lg:block">
          <SkeletonLines lines={8} />
        </div>
      </div>
    </>
  );
}

export default function PlanningSkeleton() {
  // "races" ligger i grundpakken, så titlen aldrig vises som en rå nøgle, før "planning" er hentet.
  const { t } = useTranslation("races");
  const { t: tc } = useTranslation("common");
  return (
    <div className="mx-auto max-w-[1600px]" aria-busy="true" data-testid="planning-skeleton">
      <PageHeader
        title={t("hub.title")}
        subtitle={"\u00a0"}
        // Telefonen: vaelgeren staar under titlen og Holdstrategi under den (samme hoejde som paa siden selv).
        actions={
          <div aria-hidden="true" className="flex flex-wrap items-center gap-2">
            <div className="h-11 w-[min(20.5rem,calc(100vw-2rem))] rounded-cz border border-cz-border bg-cz-card sm:h-8 sm:w-64" />
            <div className="h-11 w-24 sm:h-8" />
          </div>
        }
      />
      <p role="status" className="sr-only">{tc("actions.loading")}</p>
      <PlanningSkeletonBody />
    </div>
  );
}
