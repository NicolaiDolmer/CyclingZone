// #9723 · Løbscenteret med løbet først (ejer 22/12, retning B), bag race_centre_v2_9723.
// Skabelon T2 (docs/design/PAGE_TEMPLATES.md). "Se live" på det øverste løb er sidens
// eneste guldknap.
import { Suspense, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { lazyWithRetry } from "../../../lib/lazyWithRetry.js";
import { useUiPref, useUiPrefsLoad } from "../../../lib/userUiPrefs.ts";
import { CalendarIcon, EmptyState, ErrorState, PageHeader, PageLoader, SectionAction } from "../../ui/index.js";
import { buttonClass } from "../../ui/buttonStyles.js";
import { Button, Section, SectionHeader, SectionStack, SkeletonLines } from "../stagePageV2/ui.ts";
import { LiveRace, NextRace, NoRaceToday } from "./LeadRace.tsx";
import NotSaved from "./NotSaved.tsx";
import OtherDivisions from "./OtherDivisions.tsx";
import RaceRows from "./RaceRows.tsx";
import { divisionLabel } from "../../../lib/divisionLabel.ts";
import { useCentreDay, useNextOwnRace, useSelectionStatuses, useStageResults, type CentreDivision } from "../../../data/raceCentreData.ts";
import { buildCentreDay, parseDivisionIds, type CentreRace, type CentreSlot } from "./raceCentreModel.ts";

const DivisionPicker = lazyWithRetry(() => import("./DivisionPicker.tsx"));

/** Højden af kortet med næste løb (målt), så dagens løb under det ikke flytter sig, når det kommer. */
const NEXT_HEIGHT = "min-h-[400px] sm:min-h-[344px] xl:min-h-[322px]";

function NoNextRace({ title, onRetry }: { title: string; onRetry?: () => void }) {
  const { t } = useTranslation("races");
  if (onRetry) {
    return <ErrorState title={t("raceCentre.v2.nextError")} description={title} action={<Button size="sm" variant="secondary" onClick={onRetry}>{t("raceCentre.error.retry")}</Button>} />;
  }
  return (
    <EmptyState icon={<CalendarIcon size={26} aria-hidden="true" />} title={title} description={undefined}
      action={<Link to="/planning" className={buttonClass({ variant: "secondary", size: "sm" })}>{t("raceCentre.v2.openPlanning")}</Link>} />
  );
}

function CentreBody({ ownDivisions, slots, divisions, divisionsFailed, nowMs, onReload }: {
  ownDivisions: number[]; slots: CentreSlot[]; divisions: CentreDivision[]; divisionsFailed: boolean; nowMs: number; onReload: () => void;
}) {
  const { t } = useTranslation("races");
  const [stored, , saveState] = useUiPref("race_centre_divisions", "");
  const { status: prefStatus, reload: reloadPrefs } = useUiPrefsLoad();
  const [picking, setPicking] = useState(false);
  const followed = useMemo(() => new Set(parseDivisionIds(stored)), [stored]);
  const ownDivisionIds = useMemo(() => new Set(ownDivisions), [ownDivisions]);
  const choices = useMemo(() => divisions.filter((d) => !ownDivisionIds.has(d.id)), [divisions, ownDivisionIds]);
  const day = useMemo(
    () => buildCentreDay(slots, { nowMs, ownDivisionIds, followedIds: followed }),
    [slots, nowMs, ownDivisionIds, followed],
  );
  const { next, reload: reloadNext } = useNextOwnRace(ownDivisions, day.lead === null, nowMs);
  const nextRace: CentreRace | null = next.status === "ready" ? { ...next.slot, state: "upcoming", riding: next.slot.riderIds.length > 0, open: true } : null;
  const lead = day.lead?.race ?? nextRace;
  const selections = useSelectionStatuses(
    [lead, ...day.rest].filter((r): r is CentreRace => r?.open === true).map((r) => r.raceId),
  );

  // Kun divisioner, der kan vælges til og fra: holdets egen eller en nedlagt division tæller ikke
  // som fulgt. Mangler listen, ved vi det ikke, og så gælder det gemte.
  const followsAny = divisions.length > 0 ? choices.some((d) => followed.has(d.id)) : followed.size > 0;

  // Første visning venter på dagens resultater og næste løb, som det gamle Løbscenter: så er intet på siden,
  // der kan flytte sig, uanset hvad svaret er. Derefter bliver siden stående, når noget hentes igen.
  const results = useStageResults(day.rest);
  const known = next.status !== "loading" || day.lead !== null;
  const complete = known && results.settled;
  const [shown, setShown] = useState(false);
  if (complete && !shown) setShown(true);

  // Kontoens valg eller listen over divisioner kunne ikke hentes. Siges også, når browserens egen kopi
  // af valget vises: den kan være gammel.
  const followFailed = prefStatus === "failed" || divisionsFailed;

  // Kører holdet slet ikke i dag, er det divisionens løb og ikke "dine": så står divisionens navn over dem.
  const restTitle = day.rest.some((r) => r.state === "live" || r.open) ? t("raceCentre.v2.rest.title") : t("raceCentre.yours.title");
  const restDivisions = [...new Set(day.rest.map((r) => divisionLabel(divisions.find((d) => d.id === r.divisionId)?.label)))].filter(Boolean).join(" · ");

  if (!shown) return <PageLoader />;
  return (
    <SectionStack>
      {day.lead?.kind === "live" ? <LiveRace key={day.lead.race.raceId} race={day.lead.race} divisions={divisions} nowMs={nowMs} />
        : lead ? <NextRace race={lead} divisions={divisions} nowMs={nowMs} selection={selections.get(lead.raceId)} today={day.lead !== null || day.ownToday} />
        : next.status === "none" ? <NoNextRace title={t("raceCentre.v2.noNextRace")} />
        : next.status === "error" ? <Section>{!day.ownToday && <NoRaceToday />}<NoNextRace title={t("raceCentre.error.body")} onRetry={reloadNext} /></Section>
        : <Section>{!day.ownToday && <NoRaceToday />}<div className={NEXT_HEIGHT}><SkeletonLines lines={4} /></div></Section>}

      {day.rest.length > 0 && (
        <Section>
          <SectionHeader title={day.ownToday ? restTitle : restDivisions || t("raceCentre.divisions.title")} />
          <RaceRows races={day.rest} divisions={divisions} own selections={selections} nowMs={nowMs} />
        </Section>
      )}

      <Section>
        <SectionHeader
          title={t("raceCentre.v2.follow.title")}
          className="items-center!"
          action={choices.length > 0 && (
            <SectionAction type="button" className="pointer-coarse:min-h-11 max-sm:min-h-11" aria-haspopup="dialog" onClick={() => setPicking(true)}>{t("raceCentre.v2.follow.choose")}</SectionAction>
          )}
        />
        {!picking && <NotSaved saveState={saveState} />}
        {followFailed && (
          <div role="alert" className="mb-3 flex flex-wrap items-center gap-x-3 text-sm text-cz-1">
            <span>{t("raceCentre.v2.follow.loadError")}</span>
            <button type="button" className="min-h-11 underline underline-offset-2" onClick={() => { if (prefStatus === "failed") reloadPrefs(); if (divisionsFailed) onReload(); }}>{t("raceCentre.error.retry")}</button>
          </div>
        )}
        {/* Til kontoens valg er hentet, ved vi ikke, hvilken liste et løb hører til: så flytter intet sig bagefter. */}
        {prefStatus === "loading" && !stored ? <SkeletonLines lines={2} /> : <>
        {day.followed.length > 0
          ? <RaceRows races={day.followed} divisions={divisions} own={false} nowMs={nowMs} />
          : followsAny ? <p className="m-0 text-sm text-cz-2">{t("raceCentre.v2.follow.noneToday")}</p>
          : followFailed ? null
          : <p className="m-0 min-h-5 text-sm text-cz-2">{prefStatus === "ready" && choices.length > 0 ? t("raceCentre.v2.follow.empty") : null}</p>}
        {day.others.length > 0 && <OtherDivisions races={day.others} divisions={divisions} nowMs={nowMs} />}
        </>}
      </Section>
      {picking && (
        <Suspense fallback={null}>
          <DivisionPicker divisions={choices} followed={followed} saveState={saveState} onClose={() => setPicking(false)} />
        </Suspense>
      )}
    </SectionStack>
  );
}

export default function RaceCentreV2() {
  const { t } = useTranslation("races");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const { day, reload } = useCentreDay(nowMs);
  // Kører noget nu, flytter afspilningen sig mere end en kilometer på 15 sekunder; ellers er et minut nok.
  const started = day.status === "ready" && day.slots.some((s) => s.scheduledMs <= nowMs && nowMs - s.scheduledMs < 3_600_000);
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), started ? 15_000 : 60_000);
    return () => clearInterval(id);
  }, [started]);

  return (
    <div data-race-centre="v2" className="mx-auto w-full max-w-[1600px] pb-16">
      <PageHeader title={t("raceCentre.title")} subtitle={t("raceCentre.subtitle")} />
      {day.status === "loading" ? <PageLoader />
        : day.status === "error" ? (
          <ErrorState title={t("raceCentre.error.title")} description={t("raceCentre.error.body")}
            action={<Button size="sm" variant="secondary" onClick={reload}>{t("raceCentre.error.retry")}</Button>} />
        ) : <CentreBody ownDivisions={day.ownDivisionIds} slots={day.slots} divisions={day.divisions} divisionsFailed={day.divisionsFailed} nowMs={nowMs} onReload={reload} />}
    </div>
  );
}
