// #9723 · Fremdriften i et løb, der kører nu: samme linje som på det gamle Løbscenter. Den regnes
// af uret alene, så den også findes i en enkeltstart, og før løbets historie er skrevet.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { NarrativeEvent } from "../../../../../backend/lib/engine/v4/mechanics/narrativeCauses6469.ts";
import { useRiderNames } from "../../../hooks/useRiderNames.js";
import { useStageTimeline } from "../../../hooks/useStageTimeline.js";
import { formatNumber } from "../../../lib/intl.js";
import { latestFilmEvent, playbackKm } from "../../../lib/raceCentre.js";
import { collectRiderIds, describeEvent } from "../../../lib/stageTimelineFilm.js";
import { filmKmValue, honestTimelineEvents } from "../../../lib/stageTimelineKmSpan.ts";
import Badge from "../../ui/Badge.tsx";
import { ProgressMeter } from "../../ui/index.js";
import type { CentreRace } from "./raceCentreModel.ts";

/** Resultatet skrives lidt før historien, så en manglende historie hentes igen: tæt i tre minutter,
 * derefter én gang i minuttet, så længe løbet er live. */
export const STORY_RETRY = { everyMs: 15_000, times: 12, thenEveryMs: 60_000 };

/** Det samme live-mærke overalt på siden: rødt med en pulserende prik. */
export function LiveBadge() {
  const { t } = useTranslation("races");
  return <Badge tone="danger" icon={<span aria-hidden="true" className="h-[7px] w-[7px] rounded-full bg-cz-danger ring-[3px] ring-cz-danger/20 motion-safe:animate-pulse" />}>{t("raceCentre.state.live")}</Badge>;
}

export function LiveMeter({ race, nowMs, className }: { race: CentreRace; nowMs: number; className?: string }) {
  const { t } = useTranslation("races");
  return (
    <ProgressMeter className={className} max={100} ariaLabel={t("raceCentre.card.playbackProgress")} label={undefined}
      value={Math.round(playbackKm({ scheduledMs: race.scheduledMs, nowMs, distanceKm: 100 }))} />
  );
}

/** Et live-løb i en række: seneste hændelse og fremdrift. */
export default function LiveRowLine({ race, nowMs }: { race: CentreRace; nowMs: number }) {
  const { t } = useTranslation("races");
  const written = race.stagesCompleted >= race.stageNumber;
  const { timeline, loading } = useStageTimeline(race.raceId, written ? race.stageNumber : null, { retry: STORY_RETRY });
  const events = timeline?.events as NarrativeEvent[] | undefined;
  const names = useRiderNames(useMemo(() => collectRiderIds(events), [events])) as Map<string, string>;
  const honest = useMemo(() => honestTimelineEvents(events, { timelineVersion: timeline?.timeline_version }), [events, timeline]);
  const distanceKm = Math.max(0, ...(events ?? []).map((e) => Number(e?.km) || 0));
  const event = distanceKm ? latestFilmEvent(honest, playbackKm({ scheduledMs: race.scheduledMs, nowMs, distanceKm })) : null;
  const described = event ? describeEvent(event, { riderNameById: names }) : null;
  return (
    <div data-live-line className="mt-1">
      <p className="m-0 min-h-5 text-[13px] text-cz-2 wrap-anywhere">
        {event && described
          ? <><span className="font-data tabular-nums">{t("detail.film.km", { value: filmKmValue(event, formatNumber) })}</span>{" "}{String(t(`detail.film.event.${described.key}`, described.params))}</>
          : loading ? null : t("raceCentre.card.liveNoFilm")}
      </p>
      <LiveMeter race={race} nowMs={nowMs} className="mt-2" />
    </div>
  );
}
