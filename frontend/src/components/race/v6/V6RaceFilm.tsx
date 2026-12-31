// #7861 · Løbsfilmen som én afspiller (spec 2026-11-07 F1-F7, wireframe v6c "Story").
// Venstre: ÉN film på den lyse kortflade (ejer 16/11). Ruteprofilen er etapesidens
// farvede profil og tidslinjen (stigninger med kategori og navn, mellemspurt, km og
// meter står på den), en guld linje med prik viser positionen, den guld km-skyder og Afspil styrer den, og
// kapitelnavnet står ved siden af. Under filmen: kapitlerne (start, udbruddet,
// stigningerne, spurten, finalen) og grupperne på vejen ved positionen.
// Højre: ÉT referat. Hver linje er en km, der hopper filmen dertil; linjen filmen
// står ved har aria-current. Referatet viser kun linjerne op til filmens position,
// så vinderen først står der, når filmen er i mål. "Din dag" og resultatet står i
// Resultater, ikke her. Kilde: kun løbsloggens historie (samme model som før).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import I18nReadyGate from "../../I18nReadyGate.jsx";
import { useStageTimeline } from "../../../hooks/useStageTimeline.js";
import { formatNumber } from "../../../lib/intl.js";
import { ownRiderIdsForOneDay } from "../../../lib/oneDayTimeline.ts";
import { effectiveEffortByRider, ownRiderIdsForStage } from "../../../lib/stageSplitTimes.ts";
import { fetchTeamOrders } from "../../../lib/tacticsOrdersAdapter.js";
import type { TeamOrdersContext } from "../../stageOrders/stageOrdersRecap.ts";
import { PlayIcon, prefersReducedMotion } from "../stagePageV2/FinaleView.tsx";
import {
  asStory, castFrom, curateMoments, formatClock, frameAt, isTimeTrialStory, lineReplayKm, namesList, pickGroups, replayGroupsAt,
  wholeStageFrames, type ReplayGroup, type StoryLine, type StoryNarrativeContext,
} from "../stagePageV2/raceStoryModel.ts";
import { useMeasuredWidth } from "../stagePageV2/StageProfileV2.tsx";
import { elevationAt, elevationSeries, profileScale, sortedClimbs, type DnfRowInput, type ResultRow, type RoleOverride, type RoleRider, type StageProfile } from "../stagePageV2/stagePageV2Model.ts";
import { useStoryText } from "../stagePageV2/storyText.ts";
import { Button, Section, SectionHeader, SkeletonLines } from "../stagePageV2/ui.ts";
import V6Route from "./V6Route.tsx";
import V6StoryExtras, { type V6FilmPosition } from "./V6StoryExtras.tsx"; // #8383
import { v6FilmStartKm, v6ResultsSeen } from "./v6StoryExtrasModel.ts"; // #8383
import { useSpoilerStory } from "../../spoiler/spoilerStoryContext.ts"; // #7859
import { SpoilerFinaleAhead, SpoilerStoryResultsNote } from "../../spoiler/SpoilerShield.tsx"; // #7859
import { filmAtFinish } from "../../spoiler/spoilerShieldModel.ts"; // #7859
import { chaseDetail, chaseLines, isChaseLine, withChaseLines, type ChaseLine } from "./chaseFilmModel.ts"; // #8824
import { chaseClock, ChaseGroup, ChaseReportLine } from "./ChaseReport.tsx"; // #8824
import AttackStoryReportLine, {
  OWN_MARK_8045, atAttackCursor, attackCheckpoints, attackGroupsAt, attackGroupsNow, attackReportSource, attackStoryFilmLines, attackSummaryLines, attackTeams, earlyAttackFilmLines, provenGainLines,
  isAttackStoryLine, reportLinesWithAttackStory, useAttackStory8045Enabled, type AttackGroupFrame, type AttackStoryLine,
} from "../AttackStory8045.tsx"; // #8045
import {
  isClimbAttackLine, isSplitTimeLine, v6ChapterAt, v6ClimbAttackCopyKey, v6ClimbAttackLines, v6CurrentLine, v6FilmChapters, v6FilmProfileGeometry, v6MoreAhead,
  v6NextChapter, v6PlayStep, v6ReportLines, v6SplitLines, v6SplitPointText, v6VisibleLines, v6WithSplitLines, type V6Chapter, type V6ClimbAttackLine, type V6FilmLine, type V6SplitLine,
} from "./v6RaceFilmModel.ts";
import { ChevronDownIcon } from "./v6Ui.ts"; // #6350
import { groupAhead, v6FilmClock, type V6ClockEvent } from "./v6FilmClock.ts"; // #6350
import { v6MarkedGroup, v6OwnTimeHighlights, v6OwnTimeReport, v6OwnTimeStory, type V6OwnTimeLine } from "./v6OwnTimeReport.ts"; // #6350
import { FilmPlace, FilmStamp } from "./V6FilmStamp.tsx"; // #6350
import V6OwnTimeDetails, { aloneText, useFilmOwnTime6350Enabled } from "./V6OwnTimeDetails.tsx"; // #6350

export interface V6RaceFilmProps {
  raceId: string | null;
  stageNumber: number;
  isStageRace: boolean;
  profile: StageProfile | null;
  results: ResultRow[];
  myTeamId: string | null;
  stageRoles: null | false | { riders?: RoleRider[]; overrides?: RoleOverride[] };
  /** Skift til Resultater (enkeltstart og en etape uden film peger dertil). */
  onShowResults: () => void;
  /** #8383: etapens udgåede (egne står i referat-afsnittet under filmen). */
  dnfRows?: DnfRowInput[];
}

const NO_RIDERS: RoleRider[] = [];
const NO_DNF: DnfRowInput[] = [];

/** Filmens og referatets pladsholdere, mens løbsloggen (eller teksterne) hentes. */
function FilmSkeleton({ filmTitle, reportTitle }: { filmTitle?: string; reportTitle?: string }) {
  return (
    <div data-race-section="race_story" className="@container">
      <div className="grid grid-cols-1 items-start gap-[14px] @4xl:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
        <Section aria-label={filmTitle}>{filmTitle ? <SectionHeader title={filmTitle} /> : null}<SkeletonLines lines={6} /></Section>
        <Section aria-label={reportTitle}>{reportTitle ? <SectionHeader title={reportTitle} /> : null}<SkeletonLines lines={6} /></Section>
      </div>
    </div>
  );
}

/**
 * Filmens tekster ligger i namespacet "raceFilm", som hentes først, når filmen vises
 * (I18nReadyGate), ikke i første indlæsning (bundle-loftet, #7861).
 */
export default function V6RaceFilm(props: V6RaceFilmProps) {
  return <I18nReadyGate ns="raceFilm" fallback={<FilmSkeleton />}><V6RaceFilmLoaded {...props} /></I18nReadyGate>;
}

/** Så længe står hver melding, når Afspil fortæller det, der sker bag vinderen. */
const BEHIND_STEP_MS = 1500;
/** Gruppen til den valgte melding på listen over grupper. */
const MARKED_ROW = " -mx-2 rounded-cz bg-cz-subtle px-2 outline-solid outline-[1.5px] -outline-offset-1 outline-cz-1";
type PassageCursor = Pick<AttackStoryLine, "id" | "km" | "known_time">;

function V6RaceFilmLoaded({ raceId, stageNumber, isStageRace, profile, results, myTeamId, stageRoles, onShowResults, dnfRows = NO_DNF }: V6RaceFilmProps) {
  const { t } = useTranslation(["races", "raceFilm"]);
  const { timeline, loading, error } = useStageTimeline(raceId, stageNumber, { story: true });
  const story = useMemo(() => asStory((timeline as { story?: unknown } | null)?.story), [timeline]);
  const riders = stageRoles ? stageRoles.riders ?? NO_RIDERS : NO_RIDERS;
  const cast = useMemo(() => ({
    ...castFrom(results, riders, stageNumber, myTeamId),
    teamOf: attackTeams(results, stageNumber, isStageRace),
  }), [results, riders, stageNumber, myTeamId, isStageRace]);

  // Samme ordre-opslag som den nuværende historie (StagePageV2): en v4-etapes forklaringer
  // venter på holdets egne ordrer; et fejlet opslag påstår intet om ordrernes virkning.
  const ran = timeline as { timeline_version?: number; created_at?: string | null; events?: StoryNarrativeContext["events"] } | null;
  const v4 = (ran?.timeline_version ?? 1) >= 2;
  const ownRiders = useMemo(
    () => (isStageRace ? ownRiderIdsForStage(results, stageNumber, myTeamId) : ownRiderIdsForOneDay(results, myTeamId)),
    [isStageRace, results, stageNumber, myTeamId],
  );
  const needsOrders = v4 && ownRiders.length > 0 && Boolean(raceId);
  const [orders, setOrders] = useState<{ key: string; value: TeamOrdersContext | null } | null>(null);
  const ordersKey = `${raceId}:${stageNumber}`;
  useEffect(() => {
    if (!needsOrders || !raceId) return undefined;
    let live = true;
    fetchTeamOrders({ raceId })
      .then((value) => { if (live) setOrders({ key: ordersKey, value: value as TeamOrdersContext | null }); })
      .catch(() => { /* catch-ok: ukendte ordrer kan ikke bære en påstand om ordrernes virkning */ });
    return () => { live = false; };
  }, [needsOrders, raceId, ordersKey]);
  const knownOrders = orders?.key === ordersKey ? orders : null;
  // Hentes sammen med løbsloggen, så svaret næsten altid er kommet, før filmen tegnes første gang.
  const attackStoryOn = useAttackStory8045Enabled();
  const ownTimeOn = useFilmOwnTime6350Enabled();

  const narrative = useMemo<StoryNarrativeContext>(() => {
    const teamNameById = new Map<string, string>();
    for (const row of results) {
      const id = row.team_id ?? row.rider?.team?.id;
      const name = row.team_name ?? row.rider?.team?.name;
      if (id && name) teamNameById.set(String(id), name);
    }
    return {
      profileType: profile?.profile_type ?? null,
      climbs: profile?.climbs ?? null,
      events: ran?.events ?? [],
      ranAt: ran?.created_at ?? null,
      teamNameById,
      effortByRider: v4 && !knownOrders ? null : effectiveEffortByRider(stageRoles, knownOrders?.value, stageNumber, { v4, ranAt: ran?.created_at ?? null }),
    };
  }, [results, profile, ran, v4, knownOrders, stageRoles, stageNumber]);

  const filmTitle = t("raceFilm:title");
  const reportTitle = t("raceFilm:report.title");

  if (loading && !story) return <FilmSkeleton filmTitle={filmTitle} reportTitle={reportTitle} />;
  if (!story) {
    return (
      <Section aria-label={filmTitle}>
        <div data-race-section="race_story" className="flex flex-wrap items-center gap-3">
          <p className="m-0 min-w-[200px] flex-1 text-sm text-cz-2">{t(error ? "raceFilm:error" : "raceFilm:none")}</p>
          <Button variant="secondary" size="md" onClick={onShowResults}>{t("racePageV6.tab.results")}</Button>
        </div>
      </Section>
    );
  }
  // #8383: mellemtider, referat-afsnittet, tabt tid, vejret og Din dag-sætningen under filmen.
  const extras = (film: V6FilmPosition) => <V6StoryExtras {...film} raceId={raceId} story={story} cast={cast} narrative={narrative} profile={profile} results={results} stageNumber={stageNumber} isStageRace={isStageRace} myTeamId={myTeamId} dnfRows={dnfRows} />;
  return <FilmBody key={`${raceId}-${stageNumber}`} resultsSeen={v6ResultsSeen(raceId, stageNumber)} story={story} profile={profile} cast={cast} narrative={narrative} timelineVersion={ran?.timeline_version ?? null} ownRiders={ownRiders} attackStoryOn={attackStoryOn} ownTimeOn={ownTimeOn} onShowResults={onShowResults} extras={extras} />;
}

type FilmReportLine = V6FilmLine | AttackStoryLine | V6SplitLine | ChaseLine;

function FilmBody({ story: originalStory, profile, cast, narrative, timelineVersion, ownRiders, attackStoryOn, ownTimeOn, onShowResults, extras, resultsSeen = false }: {
  /** #8383: etapens resultat er allerede set i fanen, så filmen åbner i mål. */
  resultsSeen?: boolean;
  story: NonNullable<ReturnType<typeof asStory>>;
  profile: StageProfile | null;
  cast: ReturnType<typeof castFrom>;
  narrative: StoryNarrativeContext;
  timelineVersion: number | null;
  ownRiders: readonly string[];
  /** #8045 (kontakt attack_story_8045): kun et ja giver angrebets forløb. Ellers står filmen som før. */
  attackStoryOn: boolean;
  /** #6350 (kontakt film_own_time_6350): kun et ja lader meldingerne følge gruppens egen tid. Ellers står filmen som før. */
  ownTimeOn: boolean;
  onShowResults: () => void;
  extras?: (film: V6FilmPosition) => ReactNode;
}) {
  const { t } = useTranslation(["races", "raceFilm"]);
  const text = useStoryText(cast);
  const D = originalStory.distance_km ?? (Number(profile?.distance_km) || 0);
  const series = useMemo(() => elevationSeries(profile), [profile]);
  const climbs = useMemo(() => sortedClimbs(profile), [profile]);
  const timeTrial = isTimeTrialStory(originalStory, profile?.profile_type, narrative.events);
  // #7965 (Codex P1): angrebet op ad sidste stigning og dets udfald, som i den hidtidige film.
  const attackLines = useMemo(() => (timeTrial ? [] : v6ClimbAttackLines(narrative.events as Parameters<typeof v6ClimbAttackLines>[0], {
    timelineVersion, climbs: profile?.climbs ?? null, mine: cast.mine, ownRiderIds: ownRiders,
    effortByRider: (narrative.effortByRider ?? null) as NonNullable<Parameters<typeof v6ClimbAttackLines>[1]>["effortByRider"], profileType: profile?.profile_type ?? null,
  })), [timeTrial, narrative, timelineVersion, profile, cast, ownRiders]);
  // #8846: En tom læsning er også et svar. Den ældre film udleder en start
  // fra udfaldet og må kun bruges, når kontakten er slukket.
  const { attackStory, groupFrames } = useMemo(() => {
    const groupFrames: AttackGroupFrame[] = [];
    const attackStory = timeTrial || !attackStoryOn ? [] : attackStoryFilmLines(narrative.events, {
      timelineVersion, climbs: profile?.climbs ?? null, distanceKm: D || null, mine: cast.mine,
      onGroups: (frame) => groupFrames.push(frame),
    });
    return { attackStory, groupFrames };
  }, [timeTrial, attackStoryOn, narrative, timelineVersion, profile, D, cast]);
  // En rytter med et fortalt angreb har allerede sit udfald. De øvrige beholder linjen om vundet tid, når loggen viser den.
  const gainLines = useMemo(() => {
    if (!attackStoryOn) return [];
    return provenGainLines(attackLines, narrative.events, { timelineVersion, climbs: profile?.climbs ?? null, distanceKm: D || null, story: attackStory });
  }, [attackStoryOn, attackStory, attackLines, narrative, timelineVersion, profile, D]);
  const story = useMemo(() => attackCheckpoints(originalStory, groupFrames), [originalStory, groupFrames]);
  // #6350: filmens ur og meldingerne på det tidspunkt, gruppen selv er fremme. null, når kontakten er
  // slukket, eller løbsloggen ikke har præcise tider: så følger alt frontens kilometer som før.
  const clock = useMemo(() => (ownTimeOn && !timeTrial ? v6FilmClock(v6OwnTimeStory(story), narrative.events as V6ClockEvent[] | null) : null), [ownTimeOn, timeTrial, story, narrative]);
  const highlights = useMemo(() => {
    if (timeTrial) return [];
    const source = attackStoryOn ? attackReportSource(story, attackStory, narrative.events) : story;
    return clock ? v6OwnTimeHighlights(source, cast, narrative) : curateMoments(source, cast, undefined, narrative);
  }, [timeTrial, attackStoryOn, clock, story, attackStory, cast, narrative]);
  const earlyAttacks = useMemo(() => (attackStoryOn ? earlyAttackFilmLines(narrative.events, highlights, {
    timelineVersion, climbs: profile?.climbs ?? null, distanceKm: D || null, mine: cast.mine,
  }) : []), [attackStoryOn, narrative, highlights, timelineVersion, profile, D, cast]);
  const storyLines = useMemo(() => attackSummaryLines(highlights, attackStory), [highlights, attackStory]);
  const frames = useMemo(() => wholeStageFrames(story), [story]);

  // #7859: spoiler-skjoldet (læst her, så filmens startpunkt kan respektere det).
  const spoiler = useSpoilerStory();
  // F6: filmen starter ved start, så intet er afsløret, før man selv spiller den. #8383: er
  // resultatet allerede set i fanen (og skjoldet slukket), åbner den i mål med alt under sig.
  const [km, setKm] = useState(() => v6FilmStartKm({ distanceKm: D, spoilerActive: spoiler.active, resultsSeen }));
  const [playing, setPlaying] = useState(false);
  const [passageCursor, setPassageCursor] = useState<PassageCursor | null>(null);
  // #6350: mellemtiden, man klikkede på, da din egen rytters afstand stod der. Den bliver stående, også når filmen spiller videre.
  const [ownGapReadId, setOwnGapReadId] = useState<string | null>(null);
  /** #6350: gruppen, man har trykket på for at se afstanden til gruppen lige foran. */
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  useEffect(() => {
    if (!playing || passageCursor) return undefined;
    const step = v6PlayStep(D);
    const id = setInterval(() => {
      setKm((cur) => {
        const next = Math.min(D, cur + step);
        if (next >= D) setPlaying(false);
        return next;
      });
    }, 100);
    return () => clearInterval(id);
  }, [playing, passageCursor, D]);

  // #7859: med spoiler-skjoldet åbner filmen etapen, når den er spillet (eller trukket) i mål,
  // samme regel som den hidtidige film. Filmen starter altid ved start, så referatet allerede
  // stopper ved positionen; vinderen står først, når filmen er i mål.
  // #6350: mellemtider følger filmens ur også med skjold. Ellers ville de flytte tidligere
  // linjer, når skjoldet åbner i mål. Den hidtidige film viser dem stadig først efter åbningen.
  const hideSplitLines = timeTrial || (spoiler.active && !clock);
  const splitLines = useMemo(() => (hideSplitLines ? [] : v6SplitLines(story, cast.mine)), [hideSplitLines, story, cast.mine]);
  // #8824: hvem der har kørt i spidsen af jagten. Kun løb, hvor loggen har skrevet det; ellers er listen tom og filmen som før.
  const turns = useMemo(() => (timeTrial ? [] : chaseLines(narrative.events, cast, timelineVersion, D)), [timeTrial, narrative.events, cast, timelineVersion, D]);
  const lines = useMemo<FilmReportLine[]>(() => {
    const baseLines = attackStoryOn ? v6ReportLines(highlights, gainLines) : v6ReportLines(storyLines, attackLines);
    const withSplits = v6WithSplitLines(baseLines, splitLines);
    // Et mislykket forsøg står kun på filmens eget ur (#6350). Uden det kom linjen, når de forreste var ved stedet, og røbede udfaldet, før rytteren var der.
    const attacks = clock ? attackStory : attackStory.filter((l) => l.phase !== "failed");
    return withChaseLines<Exclude<FilmReportLine, ChaseLine>>(attackStoryOn ? reportLinesWithAttackStory(withSplits, [...attacks, ...earlyAttacks]) : withSplits, turns);
  }, [attackStoryOn, clock, storyLines, highlights, attackStory, earlyAttacks, attackLines, gainLines, splitLines, turns]);
  const report = useMemo(() => (clock ? v6OwnTimeReport(lines, clock, narrative.events as V6ClockEvent[] | null, D, narrative.effortByRider, cast.mine) : null), [clock, lines, narrative, D, cast.mine]);
  const chapters = useMemo(() => v6FilmChapters({ distanceKm: D, climbs, sprints: profile?.sprints ?? [], lines: report?.chapters ?? highlights }), [D, climbs, profile, report, highlights]);
  const filmBelowFinish = useRef(false);
  const groupList = useRef<HTMLUListElement>(null);
  // #6350: mens filmen spiller, og når man stopper den for at læse, holder gruppelisten sin højde.
  // Ellers hopper det, man læser nedenunder. Højden slippes, når man selv flytter filmen, eller siden får en ny bredde.
  const moved = useRef(false);
  useLayoutEffect(() => {
    const list = groupList.current;
    if (list && clock) {
      if (playing) list.style.minHeight = `${Math.max(parseFloat(list.style.minHeight) || 0, list.offsetHeight)}px`;
      else if (moved.current) list.style.minHeight = "";
    }
    moved.current = false;
  });
  useEffect(() => {
    if (!clock) return undefined;
    let width = window.innerWidth;
    const release = () => {
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      if (groupList.current) groupList.current.style.minHeight = "";
    };
    window.addEventListener("resize", release);
    return () => window.removeEventListener("resize", release);
  }, [clock]);
  useEffect(() => {
    if (!spoiler.active) { filmBelowFinish.current = false; return; }
    if (!filmAtFinish(km, D)) { filmBelowFinish.current = true; return; }
    if (filmBelowFinish.current) spoiler.open(); else setKm(0);
  }, [spoiler, km, D]);

  // Er vinderen i mål, og står filmen på en melding bagfra, går Afspil videre fra melding til melding, til alt er fortalt.
  const nextBehind = (cursor: PassageCursor | null) => (report && km >= D && cursor?.km === km && cursor.known_time != null ? report.next(cursor.known_time) : null);
  const upcoming = useMemo(() => (playing && report && km >= D && passageCursor?.known_time != null ? report.next(passageCursor.known_time) : null), [playing, report, km, D, passageCursor]);
  useEffect(() => {
    if (!playing || !passageCursor) return undefined;
    const id = setTimeout(() => (upcoming ? setPassageCursor(upcoming) : setPlaying(false)), upcoming ? BEHIND_STEP_MS : 0);
    return () => clearTimeout(id);
  }, [playing, passageCursor, upcoming]);

  function togglePlay() {
    if (playing) { setPlaying(false); return; }
    const behind = nextBehind(passageCursor);
    if (behind) { // det første skridt kommer med det samme, så trykket kan ses
      setPassageCursor(behind);
      setPlaying(!prefersReducedMotion());
      return;
    }
    setPassageCursor(null);
    // Reduceret bevægelse: Afspil hopper til næste kapitel i stedet for at rulle.
    if (prefersReducedMotion()) { setKm(v6NextChapter(chapters, km)?.km ?? D); return; }
    if (km >= D) { setKm(0); setOwnGapReadId(null); }
    setPlaying(true);
  }
  const jump = (to: number, passage: PassageCursor | null = null, ownGapRead = false) => {
    moved.current = true;
    setPlaying(false);
    setOwnGapReadId(ownGapRead && passage ? passage.id : null);
    setPassageCursor(passage);
    setKm(Math.max(0, Math.min(D, to)));
  };
  // Et klik markerer den linje, man klikkede på, også når en anden melding står på samme kilometer.
  const jumpAndMark = (l: { id: string }, to: number) => jump(to, attackStoryOn ? { id: l.id, km: Math.max(0, Math.min(D, to)) } : null);
  const jumpToLine = (l: FilmReportLine, ownGapRead = false) => {
    if (report) { // #6350: filmen står ved den præcise løbstid, og fronten dér, hvor den var samtidig
      const film = report.film(l as V6OwnTimeLine);
      return jump(film.km, { id: l.id, ...film }, ownGapRead);
    }
    if (isAttackStoryLine(l) || (isChaseLine(l) && l.known_time != null)) return jump(l.km, l);
    jumpAndMark(l, isSplitTimeLine(l) || isClimbAttackLine(l) || isChaseLine(l) ? l.km : lineReplayKm(l, D || null));
  };

  const chapter = v6ChapterAt(chapters, km);
  const chapterLabel = (c: V6Chapter) => {
    if (c.kind === "climb") return c.name || t("stagePageV2.story.splits.climb");
    if (c.kind === "sprint") return t("raceFilm:chapter.sprint", { km: formatNumber(Math.round(c.km)) });
    return t(`raceFilm:chapter.${c.kind}`);
  };
  // Et klik på en tidligere observation kan blive på samme vejpunkt.
  const selected = passageCursor?.km === km && (report ? report.at(D, Infinity) : lines).some(l => l.id === passageCursor.id)
    ? passageCursor : null;
  const knownTime = selected?.known_time;
  // #6350: løbstiden på filmens ur. Fronten er i mål, når hele løbet er fortalt.
  const time = clock ? knownTime ?? (km >= D ? Infinity : clock.timeAt(km)) : null;
  const reached: FilmReportLine[] = report && time != null ? report.at(km, time) : v6VisibleLines(lines, km);
  const visible = report ? reached : atAttackCursor(reached, selected);
  const visibleTurns = visible.filter(isChaseLine);
  // I mål er det vinderens linje, også når andre kommer ind efter ham.
  const current = selected ?? (report ? (km >= D && visible.find((l) => l.kind === "finish")) || visible.at(-1) : v6CurrentLine(lines, km));
  const ahead = report && time != null ? report.more(km, time) : visible.length < reached.length || v6MoreAhead(lines, km);
  // Grupperne på vejen ved positionen; i mål er alle grupper "fremme", så dér står kun positionen (resultatet er i Resultater).
  const groups = useMemo(() => {
    if (!story.precise_times || timeTrial) return [];
    // #6350: en melding efter vinderens målgang viser stadig grupperne på vejen.
    if (km >= D && !(clock && time != null && time !== Infinity && time > clock.timeAt(D))) return [];
    if (clock && time != null) {
      const now = clock.groupsAt(time, cast);
      return attackStoryOn ? attackGroupsNow(now, groupFrames, { time, km, mine: cast.mine }) : now;
    }
    const original = replayGroupsAt(story, frames, km, cast);
    if (!attackStoryOn) return original;
    const at = attackGroupsAt(story, original, groupFrames, km, knownTime, cast.mine);
    // Før et split kan interpolation mod næste passage give hele feltet
    // et efterslæb til en front, der endnu ikke er dannet (#8846).
    if (at.length === 1 && story.field_count != null && at[0].size === story.field_count && !at[0].front) {
      return [{ ...at[0], front: true, gapS: 0, km }];
    }
    return at;
  }, [story, frames, km, cast, D, timeTrial, attackStoryOn, groupFrames, knownTime, clock, time]);
  // #6350 (3A): et tryk på en melding viser også gruppen, den handler om.
  const marked = report && selected ? v6MarkedGroup(visible.find((l) => l.id === selected.id) as V6OwnTimeLine | undefined, groups) : null;
  const { shown, rest } = pickGroups(groups, 2, marked);
  const filmTime = clock && time != null ? (time === Infinity ? clock.timeAt(D) : time) : frameAt(frames, km)?.leader_time_s;
  const kmText = formatNumber(Math.round(km * 10) / 10, { maximumFractionDigits: 1 });
  const positionText = story.precise_times && filmTime != null
    ? t("stagePageV2.story.replay.positionTime", { km: kmText, time: formatClock(filmTime) })
    : t("stagePageV2.story.kmAt", { km: kmText });
  const groupName = (g: ReplayGroup) => (g.peloton
    ? t("stagePageV2.story.group.peloton")
    : namesList(g.riderIds, cast, 2, g.size) || t("stagePageV2.story.group.riders", { count: g.size ?? 0 }));
  const groupGap = (g: ReplayGroup) => (g.front ? t("stagePageV2.story.group.leads") : g.unmeasured ? t("raceFilm:notTimed") : `+${formatClock(g.gapS)}`);
  const markedGroup = groups.find((g) => g.groupId === marked);
  const leading = clock ? groups.find((g) => g.front) : undefined;
  /** Inde i en sætning står feltet med lille. */
  const nameInText = (g: ReplayGroup) => (g.peloton ? t("raceFilm:gapPeloton") : groupName(g));
  /** Hvem gruppens tid er målt til: den, der fører nu. Kender uret ikke netop det tal, siger rækken det ikke. */
  const gapReference = (g: ReplayGroup) => (leading && !g.front && !g.unmeasured && g.behind?.get(leading.groupId) === g.gapS ? t("raceFilm:gapBehind", { group: nameInText(leading) }) : null);
  /** Afstanden til din egen rytter kendes først, når han selv er fremme. Har man læst den, forsvinder den ikke af et klik på linjen. */
  const ownGapShown = (l: V6SplitLine) => time == null || ownGapReadId === l.id || ownPassageKnown(l, time);
  const filmTitle = t("raceFilm:title");
  const reportTitle = t("raceFilm:report.title");

  return (
    <div data-race-section="race_story" className="@container">
      <div className="grid grid-cols-1 items-start gap-[14px] @4xl:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
        <Section aria-label={filmTitle}>
          <SectionHeader title={filmTitle} meta={t("raceFilm:meta")} />
          {/* #8253/#7861 (ejer 16/11): filmen bruger v6's ÉNE fælles rute (V6Route): farvet profil,
              bjergpriser, mellemspurter, mål, punktlisten og farveforklaringen. Ovenpå kun positionen:
              en guld linje med en prik (og grupperne på vejen), lagt som overlay her, da V6Route
              ingen markør-prop har. */}
          <div data-film-surface className="text-cz-1">
            {profile && series && <FilmRoute profile={profile} km={km} groups={groups} marked={marked} />}
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={playing ? t("stagePageV2.story.replay.pause") : t("stagePageV2.story.replay.play")}
                className="inline-flex min-h-11 flex-none items-center gap-1.5 rounded-cz border border-cz-border-strong px-3 text-sm font-semibold text-cz-1 hover:bg-cz-subtle"
              >
                <PlayIcon playing={playing} />
                <span aria-hidden="true">{playing ? t("stagePageV2.story.replay.pause") : t("raceFilm:play")}</span>
              </button>
              <input
                type="range"
                min={0}
                max={D}
                step={0.5}
                value={km}
                onChange={(e) => jump(Number(e.target.value))}
                // #6350: på en melding efter vinderen står skyderen allerede yderst til højre og melder ingen ændring. Et tryk dér viser resten.
                onClick={report && selected && km >= D ? (e) => { if (Number(e.currentTarget.value) >= D) jump(D); } : undefined}
                onKeyDown={report && selected && km >= D ? (e) => { if (["End", "ArrowRight", "ArrowUp", "PageUp"].includes(e.key)) jump(D); } : undefined}
                aria-label={t("stagePageV2.story.replay.scrubAria")}
                aria-valuetext={chapter ? `${t("stagePageV2.story.kmAt", { km: kmText })} · ${chapterLabel(chapter)}` : t("stagePageV2.story.kmAt", { km: kmText })}
                className="h-11 min-w-[140px] flex-1 accent-cz-accent"
              />
              <span className="flex-none font-data text-xs font-semibold tabular-nums text-cz-1">{positionText}</span>
              {chapter && <span aria-live="polite" className="flex-none text-sm text-cz-2">{chapterLabel(chapter)}</span>}
            </div>
          </div>
          {chapters.length > 1 && (
            <div role="group" aria-label={t("raceFilm:chaptersAria")} className="mt-3 flex flex-wrap gap-2">
              {chapters.map((c) => {
                const active = chapter === c;
                return (
                  <button
                    key={`${c.kind}-${c.km}`}
                    type="button"
                    aria-pressed={active}
                    onClick={() => jump(c.km)}
                    className={`rounded-cz border px-2.5 py-1 text-xs transition-colors duration-150 [@media(max-width:640px),(pointer:coarse)]:min-h-11 ${active ? "border-cz-accent bg-cz-accent/10 font-semibold text-cz-1" :"border-cz-border bg-cz-card text-cz-2 hover:text-cz-1"}`}
                  >
                    {chapterLabel(c)}
                  </button>
                );
              })}
            </div>
          )}
          {/* #6350: det samme svar på et tryk, som man ellers ser: hvor filmen står, og hvor gruppen er. Tavst, mens filmen spiller. */}
          {report && (
            <p role="status" className="sr-only">
              {selected && !playing && [positionText, markedGroup && [groupName(markedGroup), groupGap(markedGroup), gapReference(markedGroup)].filter(Boolean).join(" ")].filter(Boolean).join(". ")}
            </p>
          )}
          {shown.length > 0 && (
            <ul ref={groupList} className={"m-0 mt-3 grid list-none grid-cols-1 gap-x-6 p-0 @xl:grid-cols-2" + (clock ? " content-start" : "")}>
              {shown.map((g) => {
                const turn = chaseDetail(visibleTurns, g, km, clock ? time : null);
                const turnGap = clock ? null : turn?.frontGap ?? null; // på filmens ur står det målte hul i udfoldningen, ikke på rækken
                const reference = turnGap != null ? null : gapReference(g);
                const dot = <span className={`block h-2.5 w-2.5 flex-none rounded-full ${g.front ? "bg-cz-accent" : "bg-cz-1"} ${g.mine.length ? "ring-2 ring-cz-1 ring-offset-2 ring-offset-cz-card" : ""}`} aria-hidden="true" />;
                const under = g.mine.length ? `${t("stagePageV2.story.you")}: ${namesList(g.mine, cast, 2)}` : g.size ? t("stagePageV2.story.group.riders", { count: g.size }) : "";
                const gap = turnGap != null ? `+${chaseClock(turnGap)}` : groupGap(g);
                // #6350: tiden siger også, hvem den er målt til. Navnene får hele bredden og bliver aldrig skåret af.
                const row = clock ? (<>
                  {dot}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-baseline gap-2.5 text-sm font-semibold text-cz-1">
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{groupName(g)}</span>
                      <span className="flex-none font-data tabular-nums">{gap}</span>
                    </span>
                    <span className="flex flex-wrap justify-between gap-x-2.5 text-2xs text-cz-2">
                      <span className="min-w-0 [overflow-wrap:anywhere]">{under}</span>
                      {reference && <span data-gap-reference className="ms-auto min-w-0 text-right [overflow-wrap:anywhere]">{reference}</span>}
                    </span>
                  </span>
                </>) : (<>
                  {dot}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-semibold text-cz-1">{groupName(g)}</span>
                    <span className="truncate text-2xs text-cz-2">
                      {under}
                    </span>
                  </span>
                  <span className="flex-none font-data text-sm font-semibold tabular-nums text-cz-1">
                    {gap}
                  </span>
                </>);
                if (turn) return <ChaseGroup key={g.groupId} line={turn} marked={g.groupId === marked ? MARKED_ROW : ""} onOpen={() => setPlaying(false)}>{row}</ChaseGroup>;
                const ahead = clock ? groupAhead(g, groups) : null;
                if (ahead) {
                  const open = openGroup === g.groupId;
                  return (
                    <li key={g.groupId} aria-current={g.groupId === marked ? "true" : undefined} className={"flex flex-col justify-center border-t border-cz-border" + (open ? " bg-cz-subtle" : "") + (g.groupId === marked ? MARKED_ROW : "")}>
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => { if (!open) setPlaying(false); setOpenGroup(open ? null : g.groupId); }}
                        className="flex min-h-11 w-full items-center gap-2.5 py-1.5 text-left hover:bg-cz-subtle"
                      >
                        {row}
                        <span className="sr-only">{t("raceFilm:showGapAhead")}</span>
                        <span aria-hidden="true" className={"flex-none text-cz-2" + (open ? " rotate-180" : "")}><ChevronDownIcon size={14} /></span>
                      </button>
                      {open && <p data-gap-ahead className="m-0 break-words pb-2 pl-5 text-sm tabular-nums text-cz-1">{t("raceFilm:gapAhead", { gap: formatClock(ahead.gapS), group: nameInText(ahead.group) })}</p>}
                    </li>
                  );
                }
                return <li key={g.groupId} aria-current={g.groupId === marked ? "true" : undefined} className={"flex min-h-11 items-center gap-2.5 border-t border-cz-border py-1.5" + (g.groupId === marked ? MARKED_ROW : "")}>{row}{clock && <span aria-hidden="true" className="w-3.5 flex-none" />}</li>;
              })}
              {rest && (
                <li className="flex min-h-11 items-center border-t border-cz-border py-1.5 text-xs tabular-nums text-cz-2 @xl:col-span-2">
                  {t(!clock ? "stagePageV2.story.group.rest" : rest.unmeasured === rest.groups ? "raceFilm:restNotTimed" : "raceFilm:restPartlyTimed", {
                    groups: rest.groups, riders: rest.riders, unmeasured: rest.unmeasured ?? 0, min: formatClock(rest.minGap), max: formatClock(rest.maxGap), same: formatClock(rest.minGap) === formatClock(rest.maxGap) ? "yes" : "no",
                  })}
                </li>
              )}
            </ul>
          )}
        </Section>

        <Section aria-label={reportTitle}>
          <SectionHeader title={reportTitle} meta={timeTrial ? null : t("raceFilm:report.meta")} />
          {timeTrial ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="m-0 min-w-[200px] flex-1 text-sm text-cz-2">{t("stagePageV2.story.timeTrial")}</p>
              <Button variant="secondary" size="md" onClick={onShowResults}>{t("racePageV6.tab.results")}</Button>
            </div>
          ) : visible.length === 0 ? (
            <p className="m-0 border-t border-cz-border py-3 text-sm text-cz-2">{t("raceFilm:report.empty")}</p>
          ) : (
            <ol className="m-0 list-none p-0">
              {visible.map((l, i) => (isChaseLine(l)
                ? <ChaseReportLine key={l.id} line={l} current={current?.id === l.id} onJump={() => jumpToLine(l)} />
                : isAttackStoryLine(l)
                ? <AttackStoryReportLine key={l.id} line={l} current={current?.id === l.id} cast={cast} kmLabel={t("stagePageV2.story.kmAt", { km: text.km(l.km) })} onJump={() => jumpToLine(l)} />
                : isSplitTimeLine(l)
                ? <SplitTimeReportLine key={l.id} line={l} showOwnGap={ownGapShown(l)} current={current?.id === l.id} cast={cast} text={text} onJump={() => jumpToLine(l, ownGapShown(l))} />
                : isClimbAttackLine(l)
                ? <ClimbAttackReportLine key={l.id} afterWinner={report != null && visible.slice(0, i).some((before) => before.kind === "finish")} ownMark={attackStoryOn ? OWN_MARK_8045 : OWN_MARK_TODAY} line={l} current={current?.id === l.id} cast={cast} text={text} onJump={() => jumpToLine(l)} />
                : <ReportLine key={l.id} attackStoryOn={attackStoryOn} ownTime={report != null} line={l} current={current?.id === l.id} cast={cast} text={text} onJump={() => jumpToLine(l)} />))}
            </ol>
          )}
          {!timeTrial && spoiler.active ? <SpoilerFinaleAhead /> : !timeTrial && ahead && visible.length > 0 && (
            <p className="m-0 border-t border-dashed border-cz-border pt-2.5 text-xs text-cz-3">{t("raceFilm:report.ahead")}</p>
          )}
        </Section>
      </div>
      {extras?.({ km, distanceKm: D, lines: storyLines, timeTrial })}
      {spoiler.active && <div className="mt-[14px]"><SpoilerStoryResultsNote onShow={spoiler.showResults} /></div>}
    </div>
  );
}

type FilmGroups = ReturnType<typeof replayGroupsAt>;

/**
 * v6's fælles rute (V6Route, #8253) med filmens position ovenpå: guld linje og prik, eller
 * grupperne på vejen. V6Route har ingen markør-prop, så positionen er et overlay med samme
 * geometri som rutens profil (v6FilmProfileGeometry), målt i samme bredde.
 */
function FilmRoute({ profile, km, groups, marked }: { profile: StageProfile; km: number; groups: FilmGroups; marked: string | null }) {
  const [wrapRef, width] = useMeasuredWidth<HTMLDivElement>();
  const series = useMemo(() => elevationSeries(profile), [profile]);
  const scale = useMemo(() => (series ? profileScale(profile, series) : null), [profile, series]);
  const geo = series && scale && width > 0 ? v6FilmProfileGeometry({ width, profile, series, ...scale }) : null;
  const yAt = (at: number) => (geo && series ? geo.Y(elevationAt(series, Math.max(0, Math.min(geo.D, at)))) : 0);
  return (
    <div ref={wrapRef} className="relative">
      <V6Route profile={profile} />
      {geo && (
        <svg
          aria-hidden="true"
          data-film-position
          width={geo.W}
          height={geo.H}
          viewBox={`0 0 ${geo.W} ${geo.H}`}
          className="pointer-events-none absolute left-0 top-0 overflow-visible"
        >
          <line x1={geo.X(km)} x2={geo.X(km)} y1={geo.top - 30} y2={geo.bottom} stroke="rgb(var(--accent))" strokeWidth={2} />
          {groups.length === 0 && (
            <circle cx={geo.X(km)} cy={yAt(km)} r={6} fill="rgb(var(--accent))" stroke="var(--text-1)" strokeWidth={1} />
          )}
          {[...groups].sort((a, b) => b.gapS - a.gapS).map((g) => {
            if (g.km == null) return null;
            const x = Math.max(12, Math.min(geo.W - 12, geo.X(g.km))), y = yAt(g.km);
            return (
              <g key={g.groupId}>
                <circle cx={x} cy={y} r={g.front ? 6 : 4.5} fill={g.front ? "rgb(var(--accent))" : "var(--text-1)"} stroke={g.front ? "var(--text-1)" : "var(--bg-card)"} strokeWidth={g.front ? 1 : 1.5} />
                {g.mine.length > 0 && <circle cx={x} cy={y} r={10} fill="none" stroke="var(--text-1)" strokeWidth={2} />}
                {/* Guld alene kan næsten ikke ses på det lyse tema, så ringen har en mørk kant. */}
                {g.groupId === marked && <circle cx={x} cy={y} r={g.mine.length > 0 ? 14 : 10} fill="none" stroke="var(--text-1)" strokeWidth={5} />}
                {g.groupId === marked && <circle data-film-marked cx={x} cy={y} r={g.mine.length > 0 ? 14 : 10} fill="none" stroke="rgb(var(--accent))" strokeWidth={2.5} />}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

/** Dagens mærke ved dine ryttere, når angrebsfilmen er slukket. */
const OWN_MARK_TODAY = "rounded-cz bg-cz-1 px-1.5 py-0.5 font-data text-3xs font-bold uppercase tracking-[.08em] text-cz-body";

/** #7965: angrebet ved foden og dets udfald (to linjer), eller én linje uden topankomst. */
function ClimbAttackReportLine({ line, current, cast, text, onJump, ownMark, afterWinner }: {
  ownMark: string;
  afterWinner: boolean;
  line: V6ClimbAttackLine;
  current: boolean;
  cast: ReturnType<typeof castFrom>;
  text: ReturnType<typeof useStoryText>;
  onJump: () => void;
}) {
  const { t } = useTranslation(["races", "raceFilm"]);
  const id = line.riderIds[0];
  const rider = namesList(line.riderIds, cast, 1) || (id ? cast.nameOf(id) : null) || t("stagePageV2.story.aRider");
  return (
    <li>
      <button
        type="button"
        onClick={onJump}
        aria-current={current ? "step" : undefined}
        data-film-line={`climb-attack-${line.phase}`}
        className={`grid min-h-11 w-full grid-cols-[72px_minmax(0,1fr)] gap-2.5 border-t border-cz-border px-1 py-2 text-left hover:bg-cz-subtle ${current ? "bg-cz-subtle" : ""}`}
      >
        <FilmStamp line={line} label={t("stagePageV2.story.kmAt", { km: text.km(line.km) })} time={line.time != null ? formatClock(line.time) : null} />
        <span className="text-sm text-cz-1">
          {t(v6ClimbAttackCopyKey(line, afterWinner), { rider, climb: line.climbName ?? "" })}
          {line.mineIds.length > 0 && (
            <span className="ms-1.5 inline-flex items-center gap-1.5 align-middle">
              <span className={ownMark}>{t("stagePageV2.story.you")}</span>
            </span>
          )}
          <FilmPlace line={line} />
        </span>
      </button>
    </li>
  );
}

/** #6350: er din bedste rytter selv nået forbi mellemtiden, når filmens ur viser tiden? */
const ownPassageKnown = ({ time, myGap }: V6SplitLine, filmTime: number) => myGap?.inFront === true
  || (time != null && myGap != null && Math.round((time + myGap.gapS) * 100) <= Math.round(filmTime * 100));

/** #8343: en top eller mellemspurt i referatet: hvem der fører, og hvor din bedste ligger. */
function SplitTimeReportLine({ line, showOwnGap, current, cast, text, onJump }: {
  line: V6SplitLine;
  /** #6350: må afstanden til din egen rytter stå der nu? */
  showOwnGap: boolean;
  current: boolean;
  cast: ReturnType<typeof castFrom>;
  text: ReturnType<typeof useStoryText>;
  onJump: () => void;
}) {
  const { t } = useTranslation("races");
  const point = v6SplitPointText(line, t("stagePageV2.story.splits.climb"));
  const pointLabel = "literal" in point ? point.literal : t(point.key, point.params);
  const leaders = line.leaderIsPeloton
    ? t("stagePageV2.story.group.peloton")
    : namesList(line.riderIds, cast, 2, line.leaderSize) || (line.leaderSize ? t("stagePageV2.story.group.riders", { count: line.leaderSize }) : "");
  const leaderCount = line.leaderIsPeloton ? 1 : (line.leaderSize ?? line.riderIds.length) || 1;
  const firstName = line.firstId ? cast.nameOf(line.firstId) : null;
  const mineId = line.mineIds[0] ?? null;
  const mineName = mineId ? cast.nameOf(mineId) : null;
  let sentence = "";
  if (line.precise && leaders) sentence = t("stagePageV2.story.splitLine.leads", { names: leaders, count: leaderCount });
  else if (firstName) sentence = t("stagePageV2.story.splitLine.firstOver", { name: firstName });
  // #8343 (Codex P2): med præcise tider må rytteren, der kom først over toppen (bjergpointene), ikke forsvinde,
  // når gruppen er feltet eller flere navne. Én navngiven fører er allerede den første over.
  const firstOver = line.precise && leaders && firstName && (line.leaderIsPeloton || leaderCount > 1)
    ? t("stagePageV2.story.splitLine.firstOver", { name: firstName })
    : "";
  let mine = "";
  if (mineName && line.myGap && showOwnGap) {
    mine = line.myGap.inFront || line.myGap.gapS <= 0
      ? t("stagePageV2.story.splitLine.mineFront", { name: mineName })
      : t("stagePageV2.story.splitLine.mineBehind", { name: mineName, gap: formatClock(line.myGap.gapS) });
  }
  return (
    <li>
      <button
        type="button"
        onClick={onJump}
        aria-current={current ? "step" : undefined}
        data-film-line="split-time"
        className={`grid min-h-11 w-full grid-cols-[72px_minmax(0,1fr)] gap-2.5 border-t border-cz-border px-1 py-2 text-left hover:bg-cz-subtle ${current ? "bg-cz-subtle" : ""}`}
      >
        <FilmStamp line={line} label={t("stagePageV2.story.kmAt", { km: text.km(line.km) })} time={line.time != null ? formatClock(line.time) : null} />
        <span className="text-sm text-cz-1">
          <span className="block font-semibold">{pointLabel}</span>
          {sentence && <span className="block">{sentence}{firstOver && <> {firstOver}</>}</span>}
          {mine && <span data-split-mine className="mt-0.5 block text-xs font-semibold tabular-nums text-cz-1">{mine}</span>}
        </span>
      </button>
    </li>
  );
}

function ReportLine({ line, current, cast, text, onJump, attackStoryOn, ownTime }: { attackStoryOn: boolean; ownTime: boolean; line: StoryLine; current: boolean; cast: ReturnType<typeof castFrom>; text: ReturnType<typeof useStoryText>; onJump: () => void }) {
  const { t } = useTranslation("races");
  const note = text.mineNote(line);
  const ownMark = attackStoryOn ? OWN_MARK_8045 : OWN_MARK_TODAY;
  return (
    <li>
      <button
        type="button"
        onClick={onJump}
        aria-current={current ? "step" : undefined}
        className={`grid min-h-11 w-full grid-cols-[72px_minmax(0,1fr)] gap-2.5 border-t border-cz-border px-1 py-2 text-left hover:bg-cz-subtle ${current ? "bg-cz-subtle" : ""}`}
      >
        <FilmStamp line={line} label={text.kmLabel(line)} time={line.time != null ? formatClock(line.time) : null} />
        <span className="text-sm text-cz-1">
          {(ownTime && aloneText(line as V6OwnTimeLine<StoryLine>, cast, t)) || text.lineText(line)}
          {ownTime ? <V6OwnTimeDetails line={line as V6OwnTimeLine<StoryLine>} note={note} ownMark={ownMark} /> : <>
            {note !== null && (
              <span className="ms-1.5 inline-flex items-center gap-1.5 align-middle">
                <span className={ownMark}>{t("stagePageV2.story.you")}</span>
                {note && <span className="text-xs font-semibold text-cz-1">{note}</span>}
              </span>
            )}
            {line.narratives?.map(n => t("detail.film.event." + n.key, n.params))
              .filter((message, index, list) => !attackStoryOn || list.indexOf(message) === index)
              .map((message, index) => (
              <span key={index} className="mt-1 block text-sm text-cz-2">{message}</span>
            ))}
          </>}
        </span>
      </button>
    </li>
  );
}
