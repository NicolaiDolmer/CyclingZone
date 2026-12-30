// #9723 · Det øverste løb. Live: profil, grupper, km igen, holdets egne ryttere og sidste
// hændelse. Ellers holdets næste løb med nedtælling og udtagelsens status.
//
// ÆRLIGHED: sted, hul og hændelser læses af løbshistorien, som løbssiden også bruger
// (useStageTimeline, replayGroupsAt, honestTimelineEvents). Findes den ikke, står der kun
// det, vi ved: at etapen er i gang, hvornår den startede, og hvem der kører for holdet.
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { riderOutBy as riderOutByJs } from "../../../../../backend/lib/raceStory.js";
import { isTimeTrialNarrative, type NarrativeEvent } from "../../../../../backend/lib/engine/v4/mechanics/narrativeCauses6469.ts";
import { useRiderNames } from "../../../hooks/useRiderNames.js";
import { useStageTimeline } from "../../../hooks/useStageTimeline.js";
import { morningFromStory, splitBreakawayRiders } from "../../../lib/breakawayLabels6299.ts";
import { formatNumber } from "../../../lib/intl.js";
import { latestFilmEvent, playbackKm } from "../../../lib/raceCentre.js";
import { formatCountdown } from "../../../lib/stageScheduleConfig.js";
import { collectRiderIds, describeEvent } from "../../../lib/stageTimelineFilm.js";
import { filmKmValue, honestTimelineEvents } from "../../../lib/stageTimelineKmSpan.ts";
import { ClockIcon, PlayIcon } from "../../ui/icons/index.jsx";
import Badge from "../../ui/Badge.tsx";
import { buttonClass } from "../../ui/buttonStyles.js";
import RaceLevelBadge from "../RaceLevelBadge.tsx";
import { asStory, castFrom, formatClock, isTimeTrialStory, namesList, replayGroupsAt, wholeStageFrames, type RaceStory, type ReplayGroup, type StorySnapshot } from "../stagePageV2/raceStoryModel.ts";
import { Section } from "../stagePageV2/ui.ts";
import LeadProfile from "./LeadProfile.tsx";
import { LiveBadge, LiveMeter, STORY_RETRY } from "./LiveProgress.tsx";
import { useStageProfile, type CentreDivision } from "../../../data/raceCentreData.ts";
import { liveGroups, type CentreRace, type SelectionStatus } from "./raceCentreModel.ts";
import { NAME_LINK, raceAction, raceHref, raceMeta, startsOnOwnToday, startText } from "./raceCentreText.ts";

const riderOutBy = riderOutByJs as unknown as (story: RaceStory, at: StorySnapshot) => (riderId: string, km: number) => boolean;
/** Holdets egne ryttere nævnes alle: der er højst en løbstrup. */
const NAMES_SHOWN = 8;

interface Shared { race: CentreRace; divisions: readonly CentreDivision[]; nowMs: number }

function Heading({ race, divisions, badge, aside, action }: Omit<Shared, "nowMs"> & { badge: ReactNode; aside: ReactNode; action: ReactNode }) {
  const { t } = useTranslation("races");
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-60">
        <div className="flex flex-wrap items-center gap-2">{badge}<RaceLevelBadge squad={race.squad} /></div>
        <h2 className="m-0 mt-2 text-xl font-semibold text-cz-1 wrap-anywhere"><Link to={raceHref(race)} className={`inline-block ${NAME_LINK}`}>{race.raceName}</Link></h2>
        <p className="m-0 mt-1 text-[13px] text-cz-2">{raceMeta(race, divisions, t)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 max-sm:w-full max-sm:justify-between">{aside}{action}</div>
    </div>
  );
}

function Field({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-cz-2">{title}</dt>
      <dd className="m-0 mt-1 text-sm text-cz-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

const lastSnapshot = (story: RaceStory, km: number) => story.snapshots.filter((s) => s.km <= km + 1e-9).at(-1);

export function LiveRace({ race, divisions, nowMs }: Shared) {
  const { t } = useTranslation("races");
  const profile = useStageProfile(race.raceId, race.stageNumber);
  // Historien skrives lige efter etapens resultat, så den hentes først, når etapen er skrevet.
  const written = race.stagesCompleted >= race.stageNumber;
  const { timeline, loading } = useStageTimeline(race.raceId, written ? race.stageNumber : null, { story: true, retry: STORY_RETRY });
  const events = timeline?.events as NarrativeEvent[] | undefined;
  const story = useMemo(() => asStory(timeline?.story), [timeline]);
  const frames = useMemo(() => (story ? wholeStageFrames(story) : []), [story]);
  const honest = useMemo(() => honestTimelineEvents(events, { timelineVersion: timeline?.timeline_version }), [events, timeline]);
  const nameIds = useMemo(() => [...collectRiderIds(events), ...race.riderIds], [events, race.riderIds]);
  const names = useRiderNames(nameIds) as Map<string, string>;
  // Uden resultater: navnene må ikke røbe, hvem der vandt.
  const cast = useMemo(
    () => castFrom([], race.riderIds.map((id) => ({ rider_id: id, name: names.get(id) ?? null, race_role: null })), race.stageNumber, null),
    [race.riderIds, race.stageNumber, names],
  );

  const eventsKm = Math.max(0, ...(events ?? []).map((e) => Number(e?.km) || 0));
  const distanceKm = story?.distance_km ?? (eventsKm || null);
  const km = distanceKm ? playbackKm({ scheduledMs: race.scheduledMs, nowMs, distanceKm }) : null;
  const timeTrial = story ? isTimeTrialStory(story, profile?.profile_type, events) : isTimeTrialNarrative(events, profile?.profile_type);

  const live = useMemo(() => {
    if (!story || km == null || timeTrial) return null;
    const snapshot = lastSnapshot(story, km);
    const isOut = snapshot ? riderOutBy(story, snapshot) : () => false;
    const outIds = new Set(race.riderIds.filter((id) => isOut(id, km)));
    const morning = morningFromStory(story);
    const isBreakaway = (g: ReplayGroup) => g.groupId.startsWith("breakaway") && splitBreakawayRiders(g.riderIds, morning).label !== "group_ahead";
    return { ...liveGroups(replayGroupsAt(story, frames, km, cast), { isBreakaway, outIds, ownIds: race.riderIds }), out: [...outIds] };
  }, [story, km, timeTrial, frames, cast, race.riderIds]);

  const event = km == null ? null : latestFilmEvent(honest, km);
  const described = event ? describeEvent(event, { riderNameById: names }) : null;
  const list = (ids: string[]) => namesList(ids, cast, NAMES_SHOWN) || t("stagePageV2.story.group.riders", { count: ids.length });
  const kmText = (value: number) => formatNumber(Math.round(value * 10) / 10, { maximumFractionDigits: 1 });
  // Hvem der er udgået, ved vi, også når feltet er kørt i stykker: de må ikke stå som kørende igen.
  const riding = live ? race.riderIds.filter((id) => !live.out.includes(id)) : race.riderIds;
  const elsewhere = live
    ? [
        !live.pelotonKnown && live.out.length > 0 && riding.length > 0 && list(riding),
        live.pelotonKnown && live.ahead.length > 0 && t("raceCentre.v2.riders.ahead", { names: list(live.ahead) }),
        live.pelotonKnown && live.behind.length > 0 && t("raceCentre.v2.riders.behind", { names: list(live.behind) }),
        live.out.length > 0 && t("raceCentre.v2.riders.out", { names: list(live.out) }),
      ].filter((line): line is string => Boolean(line))
    : [];

  return (
    <section aria-label={race.raceName}><Section className="border-cz-danger/40!">
      <Heading
        race={race} divisions={divisions}
        badge={<LiveBadge />}
        aside={(
          <div>
            {km != null && distanceKm && !timeTrial && <p data-km-to-go className="m-0 font-data text-xl font-bold tabular-nums text-cz-1">{t("raceCentre.v2.kmToGo", { km: formatNumber(Math.max(0, Math.round(distanceKm - km))) })}</p>}
            <p className="m-0 mt-0.5 text-[13px] tabular-nums text-cz-2">{startText(race.scheduledMs, nowMs, t)}</p>
          </div>
        )}
        action={<Link to={raceHref(race)} className={buttonClass()}><PlayIcon size={14} aria-hidden="true" />{t("raceCentre.action.watchLive")}</Link>}
      />
      <LeadProfile profile={profile} progressKm={timeTrial ? null : km} marks={live?.marks} />
      <LiveMeter race={race} nowMs={nowMs} className="mt-4" />
      {/* Én linje med fast plads, så kortet ikke hopper, når historien kommer. */}
      <p className="m-0 mt-3 min-h-5 text-sm tabular-nums text-cz-1">
        {live?.gap ? (
          <span data-gap>{t(`raceCentre.v2.gap.${live.gap.name}${live.gap.km == null ? "" : "Km"}`, { gap: formatClock(live.gap.seconds), km: live.gap.km == null ? "" : kmText(live.gap.km) })}</span>
        ) : !described && !loading ? t("raceCentre.card.liveNoFilm") : null}
      </p>
      <dl className={`m-0 mt-4 grid content-start gap-4 border-t border-cz-border pt-4 sm:min-h-16 sm:grid-cols-3 ${loading ? "max-sm:min-h-44" : ""}`}>
        <Field title={t("raceCentre.v2.riders.title")}>
          {elsewhere.length ? elsewhere.map((line) => <span key={line} className="block">{line}</span>)
            : live?.pelotonKnown && live.inPeloton.length ? t("raceCentre.v2.riders.allInPeloton")
            : list(race.riderIds)}
        </Field>
        {live?.pelotonKnown && (
          <Field title={t("raceCentre.v2.riders.peloton")}>{live.inPeloton.length ? list(live.inPeloton) : t("raceCentre.v2.riders.none")}</Field>
        )}
        {event && described && (
          <Field title={t("raceCentre.v2.riders.latest")}>
            <span className="font-data tabular-nums text-cz-2">{t("detail.film.km", { value: filmKmValue(event, formatNumber) })}</span>{" "}{String(t(`detail.film.event.${described.key}`, described.params))}
          </Field>
        )}
      </dl>
    </Section></section>
  );
}

function selectionText(selection: SelectionStatus | null, t: ReturnType<typeof useTranslation>["t"]): string {
  if (!selection) return t("raceCentre.card.lineupUnknown");
  if (selection.absence) return t(`racehub.status.${selection.absence}`);
  return t(selection.complete ? "raceCentre.card.lineupReady" : "raceCentre.card.lineupIncomplete", { selected: selection.selected, max: selection.max });
}

export function NoRaceToday() {
  const { t } = useTranslation("races");
  return <p className="m-0 mb-4 border-b border-cz-border pb-4 text-sm text-cz-1">{t("raceCentre.yours.emptyTitle")}</p>;
}

/** Holdets næste løb. `today` = false: ingen løb i dag, så kortet siger det og fører til planlægningen. */
export function NextRace({ race, divisions, nowMs, selection, today }: Shared & { selection: SelectionStatus | null | undefined; today: boolean }) {
  const { t } = useTranslation("races");
  const profile = useStageProfile(race.raceId, race.stageNumber);
  const action = raceAction(race, true, selection, t);
  return (
    <section aria-label={race.raceName}><Section>
      {!today && !startsOnOwnToday(race.scheduledMs, nowMs) && <NoRaceToday />}
      <Heading
        race={race} divisions={divisions}
        badge={<Badge icon={<ClockIcon size={12} aria-hidden="true" />}>{t("raceCentre.state.upcoming")}</Badge>}
        aside={(
          <div>
            <p data-countdown className="m-0 font-data text-xl font-bold tabular-nums text-cz-1">{formatCountdown(race.scheduledMs, nowMs, t)}</p>
            <p className="m-0 mt-0.5 text-[13px] tabular-nums text-cz-2">{startText(race.scheduledMs, nowMs, t)}</p>
          </div>
        )}
        action={today
          ? action === undefined
            ? <span aria-hidden="true" className={`invisible ${buttonClass({ variant: "secondary" })}`}>{t("raceCentre.action.reviewTactics")}</span>
            : <Link to={raceHref(race)} className={buttonClass({ variant: "secondary" })}>{action}</Link>
          : <Link to="/planning" className={buttonClass({ variant: "secondary" })}>{t("raceCentre.v2.openPlanning")}</Link>}
      />
      <LeadProfile profile={profile} />
      <p data-selection-status className="m-0 mt-4 min-h-9 border-t border-cz-border pt-4 text-sm tabular-nums text-cz-1">
        {selection === undefined ? "" : selectionText(selection, t)}
      </p>
    </Section></section>
  );
}
