import { Fragment, useState, useEffect, useCallback, useMemo, useLayoutEffect, useRef, Suspense } from "react";
import { useTranslation } from "react-i18next";
import i18n from "../i18n/index.js";
import { supabase } from "../lib/supabase";
import { Link, useParams, useSearchParams, useLocation, useNavigate } from "react-router";
import RiderLink from "../components/RiderLink";
import TeamLink from "../components/TeamLink";
import RaceTeamTab from "../components/race/RaceTeamTab.jsx";
import RaceTacticsTab from "../components/race/RaceTacticsTab.jsx";
import StageStripe from "../components/race/StageStripe.jsx";
import { Flag } from "../components/Flag";
import {
  FlagIcon,
  ArrowDownIcon,
  LightningIcon,
  Portal,
  Skeleton,
  Button,
  CategoryTag,
  Section,
  SectionStack,
  SectionHeader,
  EmptyState,
  ErrorState,
  Tabs,
  TabList,
  Tab,
  CollapsibleSection,
  SkeletonLines,
  Segmented, // #8253
  // #4628 (TASTE P7): tilbage-linket bar en unicode-pil ("← Race library") i selve
  // locale-strengen. Pile er ikke ikoner — de arver linjehoejde, rammer ikke
  // baseline og ser forskellige ud pr. platform. Nu et stroke-chevron + ren tekst.
  ChevronLeftIcon,
  ChevronDownIcon,
} from "../components/ui";
import { WRAP, SCROLLER } from "../components/ui/dataTableStyles.js";
import { buttonClass } from "../components/ui/buttonStyles.js";
import { tooltipClass } from "../components/ui/tooltipStyles.js";
import { formatNumber } from "../lib/intl";
import { showsDnfStagePrefix, showsStageCount } from "../lib/raceTypeLabels.ts";
import { resultEntity, resultTeamName } from "../lib/raceResultEntity.js";
import { buildRaceRecap, incidentReasonKey, withdrawalGroupMoment, dnfRowsForStage, ownStageAbandons, teamIdByRiderFromRows } from "../lib/raceRecap.js";
import { buildRaceReport } from "../lib/raceReport.js";
import { fetchAllRows } from "../lib/supabasePagination";
import { logEvent } from "../lib/logEvent";
import { deriveRaceStatus } from "../lib/raceHubLogic.js";
import { buildLiveStandings } from "../lib/raceLiveStandings.js";
import { classificationRowsForStage } from "../lib/raceStageClassifications.js";
import {
  deriveStageNumbers,
  overallSeedStageNumber,
  validateInitialStage,
  stagesToPreload,
  jerseyHoldersForStage,
  shouldStartStageFetch,
  stageFetchState,
  settleStageFetch,
} from "../lib/raceResultsSelectors.js";
import { terrainBucket } from "../lib/stageTerrain.js";
import {
  racePhase,
} from "../lib/racePageTabs.js";
import { useStageRoles } from "../hooks/useStageRoles.js";
import { useCanPickRiders } from "../data/useCanPickRiders.ts";
import { useStageTimeline } from "../hooks/useStageTimeline.js";
import { historyForStage, participationForResult, participationFlagsForResult, breakawayMarkerEntries, withFinishSafetyNet } from "../lib/raceParticipationMarkers.ts";
import { raceHasYouthClassification, withoutHiddenYouthClassification, isHiddenYouthCareerEvent } from "../lib/youthClassification.ts";
import { countdownParts, countdownSegments } from "../lib/stageScheduleConfig.js";
import { whyBeatsForStage, storyTagsForRider, momentsForStage } from "../lib/raceStageMoments.js";
import { dayformLineMoment, dayformLineI18nKey } from "../lib/dayformLine.js";
import { groupPassagesForStage } from "../lib/raceStagePassages.js";
import { classificationPointTotals } from "../lib/raceClassificationTotals.js";
import { withClassificationGaps } from "../lib/raceClassificationGaps.js";
import { hasRouteData } from "../lib/stageRouteProfile.js";
import { buildFinalKilometrePlayback } from "../lib/finalKilometre.js";
import { profileLabelKey, finaleLabelKey } from "../lib/stageProfileConfig.js";
import TerrainTypeGlyph from "../components/race/TerrainTypeGlyph.jsx";
import StageProfileCard from "../components/race/StageProfileCard.jsx";
import LegacyStageProfileCard from "../components/race/LegacyStageProfileCard.jsx";
import StoryOfTheStageSection from "../components/race/StoryOfTheStageSection.jsx";
import StageOrdersRecap from "../components/stageOrders/StageOrdersRecap.tsx"; // #6299
import StageSplitTimes from "../components/race/StageSplitTimes.jsx"; // #6080
import { ownRiderIdsForStage, effectiveEffortByRider } from "../lib/stageSplitTimes.ts"; // #6080
import { ownRiderIdsForOneDay } from "../lib/oneDayTimeline.ts"; // #6512
import { fetchTeamOrders } from "../lib/tacticsOrdersAdapter.js"; // #6080: v4-ordrens effort vinder
import { lazyWithRetry } from "../lib/lazyWithRetry.js";
import { planningPath } from "../lib/planningBackLink.ts";
import { defaultStage, resolveV2Tab, todaysStages } from "../components/race/stagePageV2/stagePageV2Model.ts"; // #6570
import { fetchStageProfiles } from "../components/race/stagePageV2/stageProfilesQuery.ts"; // #6570
import { useUiPref } from "../lib/userUiPrefs.ts"; // #8501
import { useRacePageV6Enabled } from "../components/race/v6/racePageV6Flag.ts"; // #7778
import { lacksRiders, resolveV6Tab, tacticsButtonState, tacticsCta, v6Overall, v6WhenLabel } from "../components/race/v6/racePageV6Model.ts"; // #7778
import V6RaceHeroCard, { V6_STRIP_RESERVED_CLASS } from "../components/race/v6/V6RaceHeroCard.tsx"; // #7778 udgave E
import { EMPTY_RESULTS_CONTROLS, effectiveNation, filterResultRows, isFiltering, mineOnlyFromTeamFilter, resultNations, sharedMineControls, teamFilterAfterMineToggle } from "../components/race/v6/resultsControlsModel.ts"; // #7860 #7865 #7862
import { useWideContainer } from "../hooks/useWideContainer.ts";
import { ownRidersPlace, resultListView, splitNameForWrap } from "../components/race/v6/resultListView.ts"; // #8501
import { getCountryName } from "../lib/countryUtils.js"; // #7862: nationsfilter og søgning på nation
import RaceLevelBadge from "../components/race/RaceLevelBadge.tsx"; // #8853

// #3914: FinalKilometrePlayback vises nu bag en stille knap (StoryOfTheStage-
// Section, "The Final Kilometre") i stedet for altid-øverst — lazy-loadet
// (eget chunk) så bundle-vagtens luft holder uanset hvor mange der besøger
// etape-fanen uden nogensinde at åbne afspilningen.
// #5014: lazyWithRetry (ikke bart React.lazy) — samme retry-vaern som
// App.jsx's route-chunks; en stale-chunk-fejl skal klassificeres som
// chunk_load_error, ikke render_error (CYCLINGZONE-5H).
const FinalKilometrePlayback = lazyWithRetry(() => import("../components/race/FinalKilometrePlayback.jsx"));
// #6570: etapeside 2.0 i eget chunk (kun modellen, som RaceDetailPage selv bruger, er statisk).
const StagePageV2 = lazyWithRetry(() => import("../components/race/stagePageV2/StagePageV2.tsx"));
// #7778: løbssiden v6 trin 1 bag kontakten race_page_v6 (eget chunk; slukket = uændret side).
const RacePageV6 = lazyWithRetry(() => import("../components/race/v6/RacePageV6.tsx"));
// #7860/#7865: soegefeltet i resultaterne vises kun med v6 taendt, saa det ligger i sin egen pakke
// (loebssidens pakke laa 0,1 KB over loftet). Pladsen holdes, mens det hentes.
// Teksterne hentes med, så felterne aldrig står et øjeblik med rå nøgler, der er så lange, at de skubber listen ned (#8501).
const loadV6ResultsControls = () => Promise.all([import("../components/race/v6/V6ResultsControls.tsx"), i18n.loadNamespaces("results")]).then(([module]) => module);
const V6ResultsControls = lazyWithRetry(loadV6ResultsControls);
const V6ResultsNoMatch = lazyWithRetry(() => loadV6ResultsControls().then((m) => ({ default: m.V6ResultsNoMatch })));

// #959 Etape-resultater V1 — detaljeret pr.-etape-visning.
//
// Data-virkelighed: race_results gemmer pr. ETAPE: result_type="stage" (fuld
// målrækkefølge) + de daglige trøjebærere (leader/points_day/mountain_day/
// young_day, én række pr. etape). De samlede klassementer (gc/points/mountain/
// young/team) gemmes ved sidste etape = det endelige resultat.
//
// Gaps (#959 V1, ejer-valgt 2026-06-17): Race Engine v2 (#1102) skriver nu
// finish_time som et "+M:SS"-gab — pr.-etape-gab på "stage"-rækker og kumulativt
// GC-gab på "gc"-rækker (de øvrige klassementer har det ikke). Bunch-finish giver
// korrekt "+0:00" for hele feltet (s.t.). Gamle PCM-importerede løb har tom
// finish_time → gap-kolonnen vises kun når data findes. (V2 efter launch: pr.-
// etape-klassement-snapshots + bonussekunder.)
//
// #2849 bølge 3: migreret til T3 (profil/detail-skabelonen, docs/design/
// PAGE_TEMPLATES.md) — hero-bånd (tilbage-link → kategori-tags/meta → titel →
// primary-CTA → stat-række) + max-w-5xl indhold. FØRSTE T3-migrering i repoet.
// StageStripe (etape-navigation) migreres BEVIDST IKKE til ui/Tabs — den bærer
// terræn-/tids-information pr. etape som almindelige tekst-faner ville tabe;
// se PR-beskrivelsen for begrundelsen. classTab-under-fanerne (stage/gc/points/
// mountain/young/team, fast kardinalitet 6) migreres derimod til ui/Tabs.

// De endelige klassementer ("Samlet"-fanen), i visnings-rækkefølge.
// Label kommer fra t(`detail.classification.${key}`).
const CLASSIFICATIONS = [
  { key: "gc" },
  { key: "points" },
  { key: "mountain" },
  { key: "young" },
  { key: "team" },
];

// #2081: klassement-sub-faner INDE i en etape-fane (Stage · Overall · Points ·
// Mountain · Youth · Teams) — samme 5 nøgler som CLASSIFICATIONS + 'stage'.
const STAGE_CLASS_TABS = ["stage", "gc", "points", "mountain", "young", "team"];

// Daglige trøjebærere — vist som badges på hver etape-fane.
// Label kommer fra t(`detail.jersey.${dayType}`).
// Trøjefarver kommer fra navngivne CSS-tokens i index.css (--jersey-*), så
// callsiten ikke baerer raa hex (#671 anti-drift). Ægte cykel-jersey-hues.
const JERSEYS = [
  { dayType: "leader",       bg: "rgb(var(--jersey-leader-bg))",   fg: "rgb(var(--jersey-leader-fg))" },
  { dayType: "points_day",   bg: "rgb(var(--jersey-points-bg))",   fg: "rgb(var(--jersey-points-fg))" },
  { dayType: "mountain_day", bg: "rgb(var(--jersey-mountain-bg))", fg: "rgb(var(--jersey-mountain-fg))" },
  { dayType: "young_day",    bg: "rgb(var(--jersey-young-bg))",    fg: "rgb(var(--jersey-young-fg))" },
];

// #4581: race_results-kolonnelisten er UÆNDRET fra før — nu bare genbrugt to steder
// (initial preload i loadAll + on-demand etapeskift, se fetchStageResultRows
// nedenfor) i stedet for duplikeret. Siden hentede tidligere ALLE etapers ALLE
// klassementer på hvert load (Giro della Penisola 14/18 etaper: 11.947 rækker,
// 2,43 MB, 12 sekventielle round-trips — #4581). Nu hentes kun én stage_number ad
// gangen: alle result_types for DEN etape er strukturelt bounded af feltstørrelsen
// (issue-audit 1/9: ~180-250 rækker/dag-type/etape), men den sidste etape af et
// FÆRDIGT løb bærer BÅDE dag-typerne OG de definitive slut-klassementer (gc/points/
// mountain/young/team) på samme stage_number, hvilket kan nærme sig/overstige
// PostgREST's 1.000-rækkers-loft — fetchAllRows bruges derfor ubetinget (pagination-
// safe via delegering, ikke en antaget grænse).
const RACE_RESULT_SELECT = "id, stage_number, result_type, rank, rider_id, rider_name, team_id, team_name, finish_time, points_earned, prize_money, sprint_points, kom_points, in_breakaway, breakaway_caught, rider:rider_id(id, firstname, lastname, nationality_code), team:team_id(id, name)";

function fetchStageResultRows(raceId, stageNumber) {
  return fetchAllRows(() =>
    supabase
      .from("race_results")
      .select(RACE_RESULT_SELECT)
      .eq("race_id", raceId)
      .eq("stage_number", stageNumber)
      .order("id")
  );
}

// Sub-4 (#2448): ét sted der afgør om en etape får den ægte rute-graf eller
// #1484-piktogrammet. Ingen rutedata → ingen syntetisk kurve (ejer-princip).
// #2818: hasClassifications = findes bjerg-/pointkonkurrencen overhovedet i
// dette løb? I virkelig cykelsport gør den KUN det i etapeløb — de er per
// definition akkumulerende konkurrencer over flere dage. Paris-Roubaix og
// Milano-Sanremo har ingen prikket trøje, kun én vinder. Ruten må gerne vise
// kategoriserede stigninger (det gør ægte klassikere også — Koppenberg, Poggio),
// men der må ikke stå point på spil. Backendens racePassages.js gater allerede
// korrekt på isStageRace; det var kun fladen der lovede noget den ikke indfrier.
/** @param {{ profile: any, stageLabel?: any, passages: any, tier: any, hasClassifications?: boolean }} props */
function StageProfileSlot({ profile, stageLabel, passages, tier, hasClassifications = true }) {
  if (hasRouteData(profile)) {
    return <StageProfileCard profile={profile} stageLabel={stageLabel} passages={passages} tier={tier} hasClassifications={hasClassifications} />;
  }
  return <LegacyStageProfileCard profile={profile} stageLabel={stageLabel} />;
}

// #3985: #3914 flyttede den fulde profilgraf (inkl. #1484-terræn-badget) ned i
// en default-lukket "Etapeprofil"-sektion — for etaper MED rutedata (Sub-4)
// forsvandt terræn-typen (flad/bakket/bjerg/brosten/enkeltstart) dermed helt
// fra synet uden et ekstra klik (spiller-rapport 19/8). Denne lille tag
// gengiver KUN terræn-kategorien, i etape-fanens metadata-linje, uden at
// genåbne #3914's "resultat øverst"-beslutning eller folde noget ud. Ukendt
// profile_type → null (graceful degrade, ingen falsk visning).
// #4748/#4487: ikon + label kommer nu fra DEN delte tabel (TerrainTypeGlyph,
// terrainTypeIcons.ts) i stedet for en lokal TERRAIN_ICON_BY_PROFILE-kopi —
// samme ikon-sæt som StageStripe og StageDetailPanel bruger.
function StageTerrainTag({ profileType }) {
  const labelKey = profileLabelKey(profileType);
  if (!labelKey) return null;
  return (
    <CategoryTag className="gap-1">
      <TerrainTypeGlyph profileType={profileType} size={13} showLabel labelClassName="" />
    </CategoryTag>
  );
}

function riderName(res) {
  if (res.rider) return `${res.rider.firstname} ${res.rider.lastname}`;
  return res.rider_name || "—";
}

// #6185: ikon-FORM + tone pr. tilstand (klassenavne ordret, så Tailwinds scanner finder dem).
const BREAKAWAY_MARKER_ICON = { flag: FlagIcon, dropped: ArrowDownIcon, bolt: LightningIcon };
const BREAKAWAY_MARKER_TONE = { accent: "text-cz-accent-t", muted: "text-cz-3", danger: "text-cz-danger", later: "text-cz-2" };

// #6185: markøren er tap-tilgængelig på touch: et tryk viser teksten, et andet tryk på samme markør skjuler den, hover virker
// på desktop. Boblen bruger Tooltip-stilen (tooltipClass) men renderes i en Portal
// med fixed position (følger markøren ved scroll/resize): resultattabellens
// scroller klipper ellers boblen (mobil, sidste række).
// preventDefault stopper at trykket navigerer via RiderLink-ankeret markøren ligger i.
// #6185 review: markøren ligger INDE i ankeret, så den er bevidst IKKE fokuserbar
// (ingen tabIndex: et fokuserbart element i et link er nested-interactive).
// Tilstanden når skærmlæsere via linkets navn (role="img" + aria-label).
// Trykfladen er 24 px (p-[4.5px] om 15 px-ikonet); den negative margin æder den
// ekstra polstring, så layout og udseende er uændret (samme 19 px-boks som før).
const MARKER_HIT_INSET = 2.5;
function MarkerTip({ label, className = "", children }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  const show = useCallback(() => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    const maxWidth = Math.min(224, window.innerWidth - 16);
    const left = rect.left + MARKER_HIT_INSET;
    setPos({ left: Math.max(8, Math.min(left, window.innerWidth - maxWidth - 8)), top: rect.bottom - MARKER_HIT_INSET, maxWidth });
  }, []);
  const hide = useCallback(() => setPos(null), []);
  // #6185 review: hover (kun mus) viser; et tryk skifter (andet tryk paa samme
  // maerke lukker). Pointer-typen skelner, saa touch-browserens emulerede
  // mouseenter ikke aabner boblen lige foer trykket lukker den igen.
  const lastPointerRef = useRef("mouse");
  const onPointerEnter = useCallback((e) => { if (e.pointerType === "mouse") show(); }, [show]);
  const onPointerLeave = useCallback((e) => { if (e.pointerType === "mouse") hide(); }, [hide]);
  const onClick = useCallback((e) => {
    e.preventDefault(); e.stopPropagation();
    if (lastPointerRef.current === "mouse" || !pos) show(); else hide();
  }, [pos, show, hide]);
  useEffect(() => {
    if (!pos) return undefined;
    const onKey = (e) => { if (e.key === "Escape") hide(); };
    // Et tryk et andet sted lukker boblen (markøren kan ikke miste fokus, den har intet).
    const onPointerDown = (e) => { if (!ref.current?.contains(e.target)) hide(); };
    window.addEventListener("scroll", show, true);
    window.addEventListener("resize", show);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("scroll", show, true);
      window.removeEventListener("resize", show);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [pos, show, hide]);
  return (
    <span className="ms-1 inline-flex align-middle">
      <span ref={ref} role="img" aria-label={label}
        onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}
        onPointerDown={(e) => { lastPointerRef.current = e.pointerType || "mouse"; }}
        onClick={onClick}
        className={`m-[-2.5px] inline-flex cursor-help p-[4.5px] ${className}`}>
        {children}
      </span>
      {pos && (
        <Portal>
          <span role="tooltip" className={`${tooltipClass({ side: "bottom" })} whitespace-normal`}
            /* #6271: Tailwind 4 writes `-translate-x-1/2` as the `translate`
               property, so `transform: none` alone no longer cancels it. */
            style={{ position: "fixed", left: pos.left, top: pos.top, right: "auto", bottom: "auto", transform: "none", translate: "none", maxWidth: pos.maxWidth, opacity: 1 }}>
            {label}
          </span>
        </Portal>
      )}
    </span>
  );
}

// #1499 Deskriptiv udbruds-markør: vises kun for ryttere der var i (morgen-)udbruddet.
// #6185: holdt hjem = accent-flag; indhentet = dæmpet flag; sat af = rød pil ned.
/** @param {{ result: any, t: any, history?: any }} props */
function BreakawayMarker({ result, t, history = null }) {
  const participation = participationForResult(result, history);
  if (!participation) return null;
  const markerLabel = t(participation.verified ? "detail.breakaway.label" : "detail.breakaway.legacyLabel");
  // #7092: tre læsninger med hver sin ikon-form (morgenudbrud / senere angreb / intet udbrud), se breakawayMarkerEntries.
  return (
    <>
      {breakawayMarkerEntries(participation).map((entry) => {
        const EntryIcon = BREAKAWAY_MARKER_ICON[entry.icon] ?? FlagIcon;
        const label = entry.kind === "morning" ? `${markerLabel}: ${t(entry.labelKey)}` : t(entry.labelKey);
        return (
          <MarkerTip key={entry.kind} label={label} className={BREAKAWAY_MARKER_TONE[entry.tone]}>
            <EntryIcon size={15} aria-hidden="true" />
          </MarkerTip>
        );
      })}
    </>
  );
}
function byRank(a, b) {
  return (a.rank ?? 9999) - (b.rank ?? 9999);
}

// #2081 Discord-ønske: holdfilter (alle / mit hold / vælg hold) — delt af Samlet-
// og etape-fanerne, så filteret følger med når man skifter etape.
function TeamFilterSelect({ value, onChange, teamOptions, hasMyTeam, t, className = "" }) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      aria-label={t("detail.teamFilter.label")}
      className={`px-3 py-2 rounded-cz text-sm font-medium transition-all border max-w-56 cursor-pointer
        focus:outline-hidden focus:ring-1 focus:ring-cz-accent
        ${value !== "all" ? "bg-cz-accent/10 border-cz-accent/30 text-cz-accent-t" : "bg-cz-card border-cz-border text-cz-2"}${className ? ` ${className}` : ""}`}>
      <option value="all">{t("detail.teamFilter.all")}</option>
      {hasMyTeam && <option value="mine">{t("detail.teamFilter.mine")}</option>}
      {teamOptions.map(team => (
        <option key={team.id} value={team.id}>{team.name}</option>
      ))}
    </select>
  );
}

// Etape-tid i spillerens egen tid (HH:MM), som på Dashboard (#9090) — kompakt til stribe-chip + header.
function formatStageTime(date, locale) {
  try {
    return new Intl.DateTimeFormat(locale || "en", { hour: "2-digit", minute: "2-digit" }).format(date);
  } catch { return ""; }
}

// Live countdown-tekst ("in 2h 14m") — genbruger stageScheduleConfig-helpers + i18n.
function countdownText(date, nowMs, t) {
  const parts = countdownParts(date.getTime() - nowMs);
  if (!parts) return t("detail.stageSchedule.startingNow");
  const segments = countdownSegments(parts).map((s) =>
    t(`detail.stageSchedule.countdown${s.unit[0].toUpperCase()}${s.unit.slice(1)}`, { count: s.count }));
  return `${t("detail.stageSchedule.countdownPrefix")} ${segments.join(" ")}`;
}

// #2849 bølge 3 — T3 hero stat-blok (label 10px uppercase · value 20px/650
// data-font tabular · optional 11px sub). Sidste blok i rækken udelader
// højre-rule (spec: "24px padding/margin"-adskillelse mellem blokke).
function HeroStatBlock({ label, value, sub, last = false }) {
  return (
    <div className={`shrink-0 ${last ? "" : "pe-6 me-6 border-e border-cz-border"}`}>
      <div className="font-data text-3xs font-semibold uppercase tracking-widest text-cz-3 mb-1">{label}</div>
      <div className="font-data text-[20px] font-[650] leading-tight text-cz-1 tabular-nums whitespace-nowrap">{value}</div>
      {sub && <div className="font-data text-2xs text-cz-3 mt-0.5 whitespace-nowrap">{sub}</div>}
    </div>
  );
}


/**
 * #7095: races-raekken som loadRace() selecter den (smal projektion + joinet season).
 * @typedef {Pick<import("../types/database.types").Tables<"races">, "id" | "name" | "race_type" | "race_class" | "stages" | "stages_completed" | "edition_year" | "status" | "engine_rules_revision" | "squad"> & { season: { id: string, number: number } | null }} RaceDetailRow
 */

export default function RaceDetailPage() {
  const { t, i18n } = useTranslation("races");
  const { raceId } = useParams();
  const location = useLocation();

  const [race, setRace] = useState(/** @type {RaceDetailRow | null} */ (null)); // #7095: Supabase-raekken med joinet season
  // #9205: et loeb uden felt ved foerste start er aflyst (races.cancelled_at). Hentes for sig
  // og fejl-bloedt: foer migrationen findes kolonnen ikke, og siden maa ikke vaelte af det.
  const [cancelledAt, setCancelledAt] = useState(/** @type {string | null} */ (null));
  // #9357: løbets stempel for holdklassementet pr. etape (afgør kun hvordan holdgabet regnes).
  const [teamClassPerStage, setTeamClassPerStage] = useState(false);
  // #9231: grunden ('no_field' eller 'missed_date'), saa teksten i boksen altid er sand.
  const [cancelReason, setCancelReason] = useState(/** @type {string | null} */ (null));
  const [allResults, setResults] = useState([]);
  // #7031: intet ungdomsklassement i U23-/juniorløb, heller ikke i løb afviklet før reglen.
  const results = useMemo(() => withoutHiddenYouthClassification(allResults, race?.squad), [allResults, race?.squad]);
  // #3519/#4581: whole-race "stage"-type-rækker (smal projektion, ingen embeds) til
  // classificationPointTotals's kumulative trøje-punkt-total — se stagePointsPromise
  // i loadAll for hvorfor denne IKKE kan deles med `results`s per-etape-scope.
  const [stagePointsRows, setStagePointsRows] = useState([]);
  const [stageProfiles, setStageProfiles] = useState([]);
  const [schedule, setSchedule] = useState([]);
  const [incidents, setIncidents] = useState([]);
  const [moments, setMoments] = useState([]);
  const [careerEvents, setCareerEvents] = useState([]);
  const [passages, setPassages] = useState([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  // #2849 bølge 3: adskiller "løbet findes ikke" fra "hentningen fejlede" —
  // tidligere blev BEGGE vist som "Race not found" uden nogen retry-mulighed,
  // hvilket skjulte en ægte netværks-/query-fejl bag en misvisende besked
  // (audit-fund: silent degradation on fetch error).
  const [loadError, setLoadError] = useState(false);
  // #8501 (ejer 27/12): har endagsløbet en højre spalte, står "Din dag" altid øverst i den, og listen viser kun top 10.
  // Er der ikke plads til spalten, står egne ryttere i listen. Samme grænse som `@4xl/page` i spalterne (56rem).
  const [oneDayPageRef, oneDaySideColumn] = useWideContainer(56);
  const [oneDayOwnPlace, setOneDayOwnPlace] = useState(/** @type {import("../components/race/v6/resultListView.ts").OwnRidersPlace} */ ("list")); // #8501: endagsløbets liste viser selv egne ryttere
  const [teamFilter, setTeamFilter] = useState("all"); // "all" | "mine" | teamId
  const [myTeamId, setMyTeamId] = useState(null);
  // #4581: hvilke stage_number'e er der allerede hentet race_results for (initial
  // preload + etapeskift on-demand) — `results` er UNIONEN af disse, aldrig hentet
  // to gange for samme etape i én session. Nulstilles i loadAll ved raceId-skift.
  const [loadedStages, setLoadedStages] = useState(() => new Set());
  // #6570: etaper hvis on-demand-hentning fejlede. Vises som fejl med "Proev igen";
  // hentes ikke automatisk igen foer brugeren beder om det (se shouldStartStageFetch).
  const [failedStages, setFailedStages] = useState(() => new Set());
  const stageFetchInFlightRef = useRef(new Set());
  const [searchParams, setParams] = useSearchParams();
  // #8419: hvor man kom fra, overlever et skift af fane eller etape. Ellers gik "Tilbage" til arkivet.
  const cameFrom = location.state;
  const setSearchParams = useCallback((next, options) => setParams(next, { state: cameFrom, ...options }), [setParams, cameFrom]);
  const [resultView, setResultView] = useState(() => {
    const s = searchParams.get("stage");
    return s ? `stage-${s}` : "samlet";
  });
  // #4581: ?stage= til loadAll's initial-etape-preload, holdt i en ref i stedet for
  // en useCallback-dependency. loadAll skal IKKE genskabes (og dermed genkøre via
  // useEffect(() => { loadAll(); }, [loadAll]) nedenfor) hver gang ?stage= ændrer
  // sig — det sker ved HVERT etapeskift (changeTab skriver ?stage=), hvilket ville
  // udløse en fuld gen-hentning af race/moments/incidents m.m. og underminere
  // etapeskiftets on-demand-design. En ref undgår det uden et eslint-disable-
  // direktiv (#4332-ratchet'en tillader ikke flere i denne fil): den initialiseres
  // synkront ved første render (dækker mount), og holdes i sync ved senere
  // searchParams-ændringer af effekten lige nedenfor — samme "xRef.current = x i
  // useEffect"-mønster som fx RacePointModelSection.jsx/useRealtimeRefetch.js.
  const initialStageParamRef = useRef(searchParams.get("stage"));
  useEffect(() => {
    initialStageParamRef.current = searchParams.get("stage");
  }, [searchParams]);

  // #1500: deep-link til en bestemt etape via ?stage=N. Hold resultView og URL i
  // sync, så et link fra holdresultater åbner den rigtige etape — og fanen kan
  // deles/bogmærkes. Validerings-effekten nedenfor falder tilbage til "samlet"
  // hvis etapen ikke findes når data er hentet.
  const changeResultView = useCallback((tab) => {
    setResultView(tab);
    const next = new URLSearchParams(searchParams);
    if (tab.startsWith("stage-")) next.set("stage", tab.slice("stage-".length));
    else next.delete("stage");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // #4613: sidens FANE (Overblik / Hold / Taktik / Etaper / Resultater) i ?tab=.
  // ?stage= bevares uafhængigt, så et dybt link til en etape (fra dashboard,
  // holdresultater, en delt URL) stadig lander præcis dér — se tabParam nedenfor.
  const changeMainTab = useCallback((tab) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", tab);
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // #4613: fanerne (Overblik/Hold) og hero'ens "valgt N"-tal læser alle samme
  // stage-roles-svar. Hentes ÉN gang her og sendes ned, i stedet for ét kald pr.
  // fane-skift. Hooken svarer null (henter) / false (fejlede) / objekt.
  const { data: stageRoles, reload: reloadStageRoles, refresh: refreshStageRoles } = useStageRoles(raceId);
  // #9951: mangler holdet ryttere, spørges udtagelsen, om de stadig kan vælges (den kender selv låsen).
  const canPickRiders = useCanPickRiders(raceId, lacksRiders(stageRoles));
  // #7778: v6-rammen (bred side, Resultater først for en kørt etape). Slukket = siden som i dag.
  const v6 = useRacePageV6Enabled();

  const loadAll = useCallback(async () => {
    setLoading(true);
    setNotFound(false);
    setLoadError(false);

    // #3197: pool_race:pool_race_id(date_text) blev tidligere hentet med her men
    // ALDRIG rendert nogen steder på siden — ren over-fetch. date_text er en rå
    // "dd/mm"-dato importeret fra et real-world løbskalender-regneark (ingen
    // forbindelse til spillets faktiske kalender, se lib/raceCompletionDate.js);
    // fjernet som del af dato-oprydningen på resultat-fladen.
    const { data: raceRow, error } = await supabase
      .from("races")
      .select("id, name, race_type, race_class, stages, stages_completed, edition_year, status, engine_rules_revision, squad, season:season_id(id, number)")
      .eq("id", raceId)
      .single();

    // #2849 bølge 3: en ægte query-/netværksfejl (error != null) er noget andet
    // end en gyldig "løbet findes ikke" (error null, raceRow null — fx forkert
    // id). Kun sidstnævnte er notFound; førstnævnte får en retry-mulighed.
    if (error) {
      console.warn("RaceDetailPage: races fetch failed:", error.message);
      setLoadError(true);
      setLoading(false);
      return;
    }
    if (!raceRow) {
      setNotFound(true);
      setLoading(false);
      return;
    }

    // #2081 code-review: myTeamId ikke afhængig af raceRow og bruges først ved
    // render — kør den SAMTIDIG med de øvrige uafhængige queries (ikke sekventielt
    // foran race_results) for at undgå en ekstra round-trip i critical path.
    // #9205: fejl-bloed (kolonnen kommer med database/2026-12-05-9205-race-cancelled-no-field.sql).
    const cancelledPromise = (async () => {
      if (!raceId) return null;
      // schema-columns-ok: cancelled_at og cancel_reason tilfoejes af database/2026-12-05-9205-race-cancelled-no-field.sql, applied post-merge.
      const { data, error: cancelError } = await supabase.from("races").select("cancelled_at, cancel_reason").eq("id", raceId).maybeSingle();
      const row = /** @type {{ cancelled_at?: string | null, cancel_reason?: string | null } | null} */ (data);
      return cancelError || !row?.cancelled_at ? null : { at: row.cancelled_at, reason: row.cancel_reason ?? null };
    })();
    // #9357: fejl-bloed som ovenfor (kolonnen kommer med database/2026-12-16-9357-team-class-per-stage.sql).
    // Fejl eller manglende kolonne = ikke stemplet = den hidtidige udregning af holdgabet.
    const teamClassPerStagePromise = (async () => {
      if (!raceId) return false;
      // schema-columns-ok: team_class_per_stage_9357 tilfoejes af database/2026-12-16-9357-team-class-per-stage.sql, applied post-merge.
      const { data, error: stampError } = await supabase.from("races").select("team_class_per_stage_9357").eq("id", raceId).maybeSingle();
      const row = /** @type {{ team_class_per_stage_9357?: boolean | null } | null} */ (data);
      return !stampError && row?.team_class_per_stage_9357 === true;
    })();
    const myTeamPromise = (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return null;
      const { data: myTeam } = await supabase.from("teams").select("id").eq("user_id", user.id).maybeSingle();
      return myTeam?.id ?? null;
    })();

    // #4581: løbssiden hentede tidligere ALLE etapers ALLE klassementer på hvert
    // load (Giro della Penisola 14/18 etaper: 11.947 rækker, 2,43 MB, 12 sekventielle
    // round-trips). Nu hentes kun: (1) en evt. dyb-linket etape (?stage=N, valideret
    // mod stages_completed — se validateInitialStage) og (2) "samlet"-fanens seed-
    // etape (den definitive slut-klassement ELLER den løbende stilling lever begge på
    // stage_number = stages_completed, se overallSeedStageNumber). Yderligere etaper
    // hentes on-demand ved etapeskift (useEffect nedenfor, cachet i loadedStages så
    // samme etape aldrig hentes to gange i én session). `results`/`rows` beholder
    // nøjagtig samme rækkeform som før — kun MÆNGDEN er reduceret.
    //
    // ?stage= læses via initialStageParamRef (deklareret ovenfor ved searchParams),
    // IKKE via searchParams direkte — det holder searchParams UDE af loadAll's
    // dependency-array uden et eslint-disable-direktiv. Skulle searchParams stå i
    // dependency-arrayet, ville et etapeskift (som selv sætter ?stage= via changeTab)
    // retrigge en fuld gen-hentning af race/moments/incidents m.m. og underminere
    // hele on-demand-designet.
    const stageParam = initialStageParamRef.current;
    const initialStage = validateInitialStage(stageParam, { stagesCompleted: raceRow.stages_completed });
    const overallSeedStage = overallSeedStageNumber({ stagesCompleted: raceRow.stages_completed });
    const preloadStages = stagesToPreload({ initialStage, overallSeedStage });

    const rowsPromise = preloadStages.length
      ? Promise.all(preloadStages.map((n) => fetchStageResultRows(raceId, n))).then((parts) => parts.flat())
      : Promise.resolve([]);

    // #3519/#4581 (korrekthedsrettelse): jersey-punkt-totalerne ("Trøjepoint"-
    // kolonnen i klassement-tabellerne, classificationPointTotals) er en KUMULATIV
    // sum af sprint_points/kom_points på tværs af ALLE spillede etaper — ikke kun
    // den enkelte etape #4581s per-etape-preload ovenfor henter. En race_id-scoped
    // per-etape-fetch alene ville derfor vise en FORKERT (kun seed-etapens bidrag)
    // total på "samlet"-fanen. Smal projektion (ingen rytter/hold-embeds, kun de 7
    // felter totalen rent faktisk bruger, se raceClassificationTotals.js) af
    // result_type="stage" ALENE, hele løbet — samme "whole-race, ikke del af
    // #4581s per-etape-scope"-mønster som moments/incidents/passages ovenfor
    // (uændrede). Startes her (ikke i Promise.all-arrayet nedenfor, som PR #4568
    // også rører — se dens momentsPromise-blok) og afventes SEPARAT bagefter, så
    // den stadig kører PARALLELT med resten uden at ændre den eksisterende linje.
    const stagePointsPromise = fetchAllRows(() =>
      supabase
        .from("race_results")
        .select("id, stage_number, result_type, rank, rider_id, team_id, finish_time, bonus_seconds, sprint_points, kom_points")
        .eq("race_id", raceId)
        .eq("result_type", "stage")
        .order("id")
    ).catch((err) => {
      console.warn("race_results (stage point totals) fetch failed:", err.message);
      return [];
    });

    // #1484 Stiliseret terræn-indikator. race_stage_profiles er læsbar for
    // authenticated (siden er auth-gated via ProtectedRoute). Degraderer pænt:
    // en fejl/tom tabel → ingen profil-badges, ingen fejl-UI.
    // Sub-4 (#2448): rute-felterne (Sub-1) hentes med, så etapeprofil-grafen kan
    // tegnes 1:1 fra rækken. race_id følger med, fordi silhuet-syntesens seed
    // bruger den (deterministisk pr. løb+etape). Løb uden rutedata får null/[]
    // og falder tilbage til #1484-piktogrammet — degraderer som før.
    // #6570: elevation_profile (#6594) hentes med, så etapeside 2.0 tegner den
    // rigtige højdeserie; syntesen bruges kun når kolonnen er tom/ikke migreret.
    const profilesPromise = fetchStageProfiles(supabase, raceId);

    // #1597 → S4: etape-kalenderen foldes ind i etape-striben (per-etape-tid) +
    // næste-start-countdown i headeren. Degraderer pænt (tom = ingen tider).
    const schedulePromise = supabase
      .from("race_stage_schedule")
      .select("stage_number, scheduled_at")
      .eq("race_id", raceId)
      .order("stage_number", { ascending: true });

    // S4 (#1176): race_incidents (styrt/mekanisk defekt/DNF). Tabellen committes
    // som .sql men anvendes først af ejeren POST-merge — degradér ærligt: en fejl
    // (tabel findes ikke endnu, RLS afviser) må ALDRIG vælte race-siden, kun logges
    // + falde tilbage til tom liste (samme mønster som profiles/schedule ovenfor,
    // her med et eksplicit warn fordi det er en helt ny tabel under udrulning).
    const incidentsPromise = supabase
      .from("race_incidents")
      // #7411: flag + hold, saa udgaaede kan staa som DNF-raekker i resultattabellen.
      .select("id, stage_number, rider_id, kind, outcome, time_loss_seconds, rider:rider_id(id, firstname, lastname, nationality_code, team:team_id(id, name))")
      .eq("race_id", raceId);

    // S6 (#2355): race_stage_moments (why-rapport + story-tags). Samme degradér-
    // ærligt-mønster som incidents ovenfor — tabellen committes som .sql men
    // anvendes først af ejeren POST-merge, og v3-scoring var allerede ON i prod
    // FØR denne migration, så en fejl her er FORVENTET indtil ejeren har anvendt
    // den. Må ALDRIG vælte race-siden.
    //
    // #4566 (spillerverificeret 1/9): denne query er IKKE stage-scoped (den
    // henter HELE løbet på én gang, i modsætning til useHeroAgonyMoment.js's
    // per-etape-slice) — et 13-etapes løb har allerede ramt 1.345 momenter mod
    // PostgREST's tavse 1.000-rækkers-loft, hvilket tavst slugte etape 11-13's
    // story-tags. fetchAllRows bruges (som race_results/race_stage_passages
    // ovenfor) fordi et langt etapeløb strukturelt kan overstige 1000 rækker;
    // fejl fanges lokalt så den ALDRIG vælter race-siden (samme mønster som
    // passagesPromise).
    const momentsPromise = fetchAllRows(() =>
      supabase
        .from("race_stage_moments")
        .select("id, stage_number, moment_key, params, significance, rider_ids, team_ids")
        .eq("race_id", raceId)
        .order("stage_number", { ascending: true })
        .order("id", { ascending: true })
    ).catch((err) => {
      console.warn("race_stage_moments fetch failed (table may not be migrated yet):", err.message);
      return [];
    });

    // #3398 (Maiden Win Engine): career-firsts for DETTE løb (maiden win/første
    // podium/første trøje/klub-milepæl). Samme degradér-ærligt-mønster —
    // tabellen committes som .sql men anvendes først af ejeren POST-merge.
    const careerEventsPromise = supabase
      .from("rider_career_events")
      .select("id, event_type, rider_id, rider_name, team_name, params, significance")
      .eq("race_id", raceId);

    // Sub-2 (#2770): passage-detaljer (KOM/mellemsprint-krydsninger) pr. etape.
    // Samme degradér-ærligt-mønster som incidents/moments ovenfor — tabellen
    // committes som .sql men anvendes først af ejeren POST-merge. fetchAllRows
    // bruges (som race_results) fordi et langt etapeløb kan overstige 1000
    // passage-rækker; fejl fanges lokalt så den ALDRIG vælter race-siden.
    const passagesPromise = fetchAllRows(() =>
      supabase
        .from("race_stage_passages")
        .select("*")
        .eq("race_id", raceId)
        .order("stage_number")
        .order("waypoint_km")
    ).catch((err) => {
      console.warn("race_stage_passages fetch failed (table may not be migrated yet):", err.message);
      return [];
    });

    const [myTeamId, rows, { data: profiles }, { data: scheduleRows }, { data: incidentRows, error: incidentsError }, momentRows, { data: careerEventRows, error: careerEventsError }, passageRows] = await Promise.all([
      myTeamPromise, rowsPromise, profilesPromise, schedulePromise, incidentsPromise, momentsPromise, careerEventsPromise, passagesPromise,
    ]);
    if (incidentsError) {
      console.warn("race_incidents fetch failed (table may not be migrated yet):", incidentsError.message);
    }
    if (careerEventsError) {
      console.warn("rider_career_events fetch failed (table may not be migrated yet):", careerEventsError.message);
    }
    // Afventes separat (se stagePointsPromise ovenfor for hvorfor den ikke er i
    // Promise.all-arrayet ovenfor) — den er allerede kørt parallelt siden den blev
    // oprettet, dette blokerer kun på det der ikke allerede er landet.
    const stagePointsRowsResult = await stagePointsPromise;

    setMyTeamId(myTeamId);
    const cancelled = await cancelledPromise;
    setCancelledAt(cancelled?.at ?? null);
    setTeamClassPerStage(await teamClassPerStagePromise);
    setCancelReason(cancelled?.reason ?? null);
    setRace(raceRow);
    setResults(withFinishSafetyNet(rows)); // #6185
    setStagePointsRows(stagePointsRowsResult);
    // #4581: nulstiller (ikke tilføjer til) det tidligere loaded-set — et raceId-skift
    // er et helt nyt løb, gamle stage-numre fra det forrige løb må ikke overleve.
    setLoadedStages(new Set(preloadStages));
    setFailedStages(new Set());
    stageFetchInFlightRef.current = new Set();
    setStageProfiles(profiles ?? []);
    setSchedule(scheduleRows ?? []);
    setIncidents(incidentRows ?? []);
    setMoments(momentRows ?? []);
    setCareerEvents((careerEventRows ?? []).filter((e) => !isHiddenYouthCareerEvent(e, raceRow?.squad))); // #7031
    setPassages(passageRows ?? []);
    setLoading(false);
  }, [raceId]);

  useEffect(() => { loadAll(); }, [loadAll]);

  // #4581: etapeskift — hent DEN valgte etapes race_results on-demand, cachet i
  // loadedStages så en etape aldrig hentes to gange i samme session. Kører kun for
  // stage-N-faner ("samlet" har allerede sine data fra loadAll's overallSeedStage-
  // preload). in-flight-refen forhindrer et dobbelt round-trip + duplikerede rækker
  // hvis brugeren klikker væk og tilbage før første hentning er landet.
  // #6570: selve hentningen er delt mellem Resultater-fanens etapeskift og
  // etapeside 2.0's valgte etape. To effekter kan nu starte en hentning, saa en
  // oprydning maa ikke kassere en anden effekts svar: svaret droppes kun hvis
  // siden i mellemtiden er skiftet til et andet loeb.
  const currentRaceIdRef = useRef(raceId);
  useEffect(() => { currentRaceIdRef.current = raceId; }, [raceId]);
  // #6570 (CodeRabbit, PR #6633): kun et svar der faktisk kom tilbage markerer
  // etapen som loaded. En fejl markerer den som failed (fejl + "Proev igen") i
  // stedet for at blive slugt til [] og laase etapen tom resten af besoeget.
  // #6570 (CodeRabbit, PR #6633): in-flight-saettet er hentningens generation.
  // loadAll erstatter det (nyt loeb ELLER "Proev igen" paa samme loeb), saa en
  // hentning rydder kun op i SIT eget saet, og et svar fra en tidligere
  // generation droppes. Ellers kunne et gammelt svar slette den nye generations
  // markering (dobbelt hentning) eller laegge raekker oven i et genindlaest saet.
  const startStageFetch = useCallback((n) => {
    const inFlight = stageFetchInFlightRef.current;
    if (!shouldStartStageFetch(n, { loaded: loadedStages, inFlight, failed: failedStages })) return;
    const forRace = raceId;
    inFlight.add(n);
    settleStageFetch(() => fetchStageResultRows(raceId, n))
      .then((outcome) => {
        if (currentRaceIdRef.current !== forRace || stageFetchInFlightRef.current !== inFlight) return;
        if (!outcome.ok) {
          console.warn("race_results per-stage fetch failed:", outcome.error?.message);
          setFailedStages((prev) => new Set(prev).add(n));
          return;
        }
        // #6185. Dedupe paa id: en dobbelt hentning af samme etape maa aldrig give dobbelte raekker.
        if (outcome.rows.length) setResults((prev) => {
          const seen = new Set(prev.map((r) => r.id).filter((id) => id != null));
          const fresh = withFinishSafetyNet(outcome.rows).filter((r) => {
            const id = /** @type {{ id?: string | null }} */ (r).id;
            return id == null || !seen.has(id);
          });
          return fresh.length ? [...prev, ...fresh] : prev;
        });
        setLoadedStages((prev) => new Set(prev).add(n));
      })
      .finally(() => {
        inFlight.delete(n);
      });
  }, [raceId, loadedStages, failedStages]);
  // "Proev igen": fjern etapen fra failed. startStageFetch skifter identitet, saa
  // effekterne nedenfor starter hentningen igen for den viste etape.
  const retryStageFetch = useCallback((n) => {
    setFailedStages((prev) => {
      if (!prev.has(n)) return prev;
      const next = new Set(prev);
      next.delete(n);
      return next;
    });
  }, []);
  const stageLoadErrorFor = (n) => (
    <ErrorState
      description={t("detail.loadError.stageMessage")}
      action={<Button size="sm" variant="secondary" onClick={() => retryStageFetch(n)}>{t("detail.loadError.retry")}</Button>}
    />
  );

  useEffect(() => {
    if (!resultView.startsWith("stage-")) return;
    startStageFetch(Number(resultView.slice("stage-".length)));
  }, [resultView, startStageFetch]);

  // #6570: etapeside 2.0. Den valgte etape er ?stage=N naar den findes, ellers dagens etape (dansk tid),
  // ellers den senest koerte. Notifikationers ?stage=N lander dermed direkte
  // paa den etape (#5832).
  const v2Total = race?.stages ?? 1;
  const v2Ridden = race?.stages_completed ?? 0;
  const v2DefaultStage = useMemo(
    () => defaultStage({ totalStages: v2Total, stagesCompleted: v2Ridden, schedule, now: new Date(nowMs) }),
    [v2Total, v2Ridden, schedule, nowMs],
  );
  // Kun en etape der faktisk koeres i dag faar "Today"-maerket (ikke fallbacken).
  const v2TodayStage = useMemo(
    () => todaysStages({ totalStages: v2Total, schedule, now: new Date(nowMs) }),
    [v2Total, schedule, nowMs],
  );
  // Etapen guld-knappen "Set tactics for stage N" naevner; null = Tactics-fanen
  // er aabnet direkte og bruger RaceTacticsTabs egen regel.
  const [v2TacticsStage, setV2TacticsStage] = useState(null);
  const v2StageParam = Number(searchParams.get("stage"));
  const v2SelectedStage = Number.isInteger(v2StageParam) && v2StageParam >= 1 && v2StageParam <= v2Total ? v2StageParam : v2DefaultStage;
  useEffect(() => {
    if (v2SelectedStage > v2Ridden) return;
    startStageFetch(v2SelectedStage);
  }, [v2SelectedStage, v2Ridden, startStageFetch]);

  useEffect(() => {
    if (race?.id) logEvent("race_viewed", { race_id: race.id });
  }, [race?.id]);

  // Et 30s-tick rækker til en kalender-countdown (vi viser ikke sekunder).
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // #4581: etaper med faktiske etape-data — afledt af races.stages_completed (samme
  // kilde som backend's "næste etape", skrevet atomisk sammen med etapens resultat-
  // rækker) i stedet for at scanne results.filter(result_type==="stage") som FØR.
  // Den gamle afledning krævede at ALLE etapers rækker allerede var hentet, hvilket
  // var netop den over-fetch #4581 fjerner — se raceResultsSelectors.js.
  const stageNumbers = useMemo(
    () => deriveStageNumbers({ raceType: race?.race_type, stagesCompleted: race?.stages_completed }),
    [race?.race_type, race?.stages_completed],
  );

  const isStageRace = race?.race_type === "stage_race" && stageNumbers.length > 0;
  const { timeline: oneDayTimeline } = useStageTimeline(race?.race_type === "single" && results.length ? raceId : null, 1);
  const oneDayParticipation = useMemo(() => {
    const dayRows = results.filter(row => row.result_type === "gc" || row.result_type === "stage");
    // #6185: "ikke-udbryder foran" efter etape-placeringen, som backfillen (gc kun hvis der ingen etape-raekker er).
    const stageRows = dayRows.filter(row => row.result_type === "stage");
    return historyForStage(oneDayTimeline, 1, dayRows.map(row => row.rider_id).filter(Boolean), stageRows.length ? stageRows : dayRows);
  }, [oneDayTimeline, results]);
  // #6400: startlisten (som historyForStage) til filmens regroup-filter.
  const oneDayStartlist = useMemo(() => results.filter(row => row.result_type === "gc" || row.result_type === "stage").map(row => row.rider_id).filter(Boolean), [results]);
  const oneDayOwnRiderIds = useMemo(() => ownRiderIdsForOneDay(results, myTeamId), [results, myTeamId]); // #6512
  const oneDayResults = useMemo(() => !oneDayParticipation ? results : results.map(row =>
    row.result_type === "gc" || row.result_type === "stage" ? { ...row, ...participationFlagsForResult(row, oneDayParticipation) } : row), [results, oneDayParticipation]);
  // #7411 (+ #7330): endagsloebets udgaaede nederst i maaltavlen som DNF.
  const oneDayDnfRows = useMemo(
    () => dnfRowsForStage(incidents, 1, teamIdByRiderFromRows(stagePointsRows)),
    [incidents, stagePointsRows],
  );


  // stage_number → { profile_type, finale_type } for terræn-indikatoren (#1484).
  const profileByStage = useMemo(() => {
    const out = {};
    for (const p of stageProfiles) out[p.stage_number ?? 1] = p;
    return out;
  }, [stageProfiles]);

  const locale = i18n.language || "en";

  // S4: valgt etape på kommende-fladen (delelig via ?stage=N; default = laveste etape).
  const scheduledStageNums = useMemo(
    () => stageProfiles.map((p) => p.stage_number ?? 1),
    [stageProfiles],
  );
  const stageParam = Number(searchParams.get("stage"));
  const scheduledStage = scheduledStageNums.includes(stageParam) ? stageParam : (scheduledStageNums[0] ?? 1);
  const changeStage = useCallback((n) => {
    const next = new URLSearchParams(searchParams);
    next.set("stage", String(n));
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // Etape-tider til striben + næste-start til headeren (København-tid).
  const stripeTimes = useMemo(() => {
    const out = {};
    for (const s of schedule) {
      const d = new Date(s.scheduled_at);
      if (!Number.isNaN(d.getTime())) out[s.stage_number] = { timeLabel: formatStageTime(d, locale) };
    }
    return out;
  }, [schedule, locale]);

  const nextStart = useMemo(() => {
    const next = schedule.find((s) => (s.stage_number ?? 1) > (race?.stages_completed ?? 0));
    if (!next) return null;
    const d = new Date(next.scheduled_at);
    return Number.isNaN(d.getTime()) ? null : { stageNumber: next.stage_number, date: d };
  }, [schedule, race?.stages_completed]);

  // Kontekst-bevarende tilbage-link (board/dashboard/arkiv).
  // #3102 etape 2: arkivet er en fane i Resultat-hubben nu, ikke på /races.
  // #3954: "board" pegede stadig på det nedlagte "/races" — det ruter videre
  // via RacesLegacyRedirect til /resultater (glemt ved #3102-flytningen), så
  // tilbage fra et løb åbnet på boardet landede i Resultater i stedet for
  // Planlægnings-hubbens Holdudtagelse-fane. Peger nu direkte på fanen, og
  // bevarer dag/scope fra RaceColumn's link-state så man lander på PRÆCIS den
  // dag man kom fra, ikke boardets default-dag.
  const backFrom = location.state?.from;
  const backDay = Number.isFinite(location.state?.day) ? location.state.day : null;
  const backScope = location.state?.scope;
  const backTo = backFrom === "board"
    ? `/planning?tab=selection${backDay != null ? `&day=${backDay}` : ""}${backScope && backScope !== "mine" ? `&scope=${backScope}` : ""}`
    : backFrom === "planning" ? planningPath(location.state?.search)
    : backFrom === "dashboard" ? "/dashboard" : "/resultater?tab=archive";
  const backLabel = backFrom ? t("detail.back") : t("detail.backToLibrary");

  // Endeligt klassement pr. type = rækkerne ved højeste etape-nummer for den type
  // (robust mod fremtidige pr.-etape-snapshots; i dag findes kun det endelige).
  const finalByType = useMemo(() => {
    const out = {};
    for (const c of CLASSIFICATIONS) {
      const rows = results.filter(r => r.result_type === c.key);
      if (!rows.length) { out[c.key] = []; continue; }
      const maxStage = Math.max(...rows.map(r => r.stage_number ?? 1));
      out[c.key] = rows.filter(r => (r.stage_number ?? 1) === maxStage).sort(byRank);
    }
    return out;
  }, [results]);

  // #2081: løbende stilling mens etapeløbet er i gang — fra de fulde dag-rækker
  // ved seneste kørte etape. Når slut-klassementet findes (gc skrevet), viger den.
  const liveStandings = useMemo(() => {
    if (race?.race_type !== "stage_race" || finalByType.gc?.length) return null;
    return buildLiveStandings(results);
  }, [race?.race_type, finalByType, results]);

  // #3519: sprint-/bjergkonkurrence-point-TOTALER pr. rytter — mountain_day/
  // points_day-rækkerne (liveStandings) bærer kun rangen, ikke pointtallet bag
  // den, så en spiller kan ikke se HVOR TÆT/LANGT han er fra podiet. Live =
  // "efter seneste kørte etape" (samme etape som liveStandings.stage); Final =
  // alle etaper (løbet er afgjort). Begge kun relevante mens der er resultater.
  // #4581: bruger stagePointsRows (whole-race "stage"-type-rækker), IKKE results —
  // results er nu per-etape-scoped, og totalen er kumulativ på tværs af etaper.
  const liveClassificationTotals = useMemo(
    () => (liveStandings ? classificationPointTotals(stagePointsRows, profileByStage, liveStandings.stage) : null),
    [stagePointsRows, profileByStage, liveStandings],
  );
  const finalClassificationTotals = useMemo(
    () => classificationPointTotals(stagePointsRows, profileByStage, null),
    [stagePointsRows, profileByStage],
  );

  // #6384: tidsforskel i ungdoms- og holdklassementet (afledt, se raceClassificationGaps.js).
  const rulesRevision = race?.engine_rules_revision ?? null;
  const liveByTypeWithGaps = useMemo(
    () => (liveStandings ? withClassificationGaps(liveStandings.byType, { stageRows: stagePointsRows, uptoStage: liveStandings.stage, revision: rulesRevision, teamClassPerStage }) : null),
    [liveStandings, stagePointsRows, rulesRevision, teamClassPerStage],
  );
  const finalByTypeWithGaps = useMemo(
    () => withClassificationGaps(finalByType, { stageRows: stagePointsRows, uptoStage: null, revision: rulesRevision, teamClassPerStage }),
    [finalByType, stagePointsRows, rulesRevision, teamClassPerStage],
  );

  // #2081: "mit hold" løses til den faktiske team_id (kan være ukendt hvis ikke logget
  // ind endnu ved første render) — "all" og en eksplicit team_id går uændret igennem.
  const resolvedTeamFilter = teamFilter === "mine" ? myTeamId : (teamFilter === "all" ? null : teamFilter);

  // Holdfilter-valgmuligheder: unikke {id, name} par fundet i de indlæste resultater.
  const teamOptions = useMemo(() => {
    const byId = new Map();
    for (const r of results) {
      const id = r.team_id;
      const name = resultTeamName(r);
      if (id != null && name && !byId.has(String(id))) byId.set(String(id), { id, name });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [results]);

  // S6 (#2355): why-rapport-momenter refererer kun til rider_id/team_id (samme
  // let-payload-mønster som race_incidents) — navnene slås op klient-side af
  // de rytter/hold-embeds vi allerede har hentet med resultaterne. Manglende
  // opslag → riderId/teamId vises råt (degraderer læseligt, aldrig et kast).
  const riderNameById = useMemo(() => {
    const out = new Map();
    for (const r of results) {
      if (r.rider_id && r.rider && !out.has(r.rider_id)) {
        out.set(r.rider_id, `${r.rider.firstname ?? ""} ${r.rider.lastname ?? ""}`.trim());
      }
    }
    return out;
  }, [results]);

  // #2356 (S2: race-recap v2) — samme opslags-mønster som riderNameById lige
  // ovenfor, blot for hold (moments refererer kun team_id, aldrig navnet).
  const teamNameById = useMemo(() => {
    const out = new Map();
    for (const r of results) {
      const id = r.team_id;
      const name = resultTeamName(r);
      if (id != null && name && !out.has(String(id))) out.set(String(id), name);
    }
    return out;
  }, [results]);

  function filterRowsByTeam(rows) {
    if (resolvedTeamFilter == null) return rows;
    return (rows || []).filter(r => String(r.team_id) === String(resolvedTeamFilter));
  }

  // Endagsløbets måltavle: klassementets rækker, ellers etapens.
  const oneDayFinishRows = finalByType.gc?.length ? finalByType.gc : results.filter(r => r.result_type === "stage").sort(byRank);
  // #7778/#7865: holdvælgeren i tabellens hoved; knappen "Mit hold" og vælgeren er ét valg.
  const v6TeamFilterSelect = <TeamFilterSelect value={teamFilter} onChange={setTeamFilter} teamOptions={teamOptions} hasMyTeam={myTeamId != null} t={t}
    className="max-sm:max-w-[min(100%,14rem)] [@media(max-width:640px),(pointer:coarse)]:min-h-11" />;
  const v6SharedMine = { on: mineOnlyFromTeamFilter(teamFilter), set: (on) => setTeamFilter(teamFilterAfterMineToggle(teamFilter, on)) };

  // #2081 code-review: samme TeamFilterSelect-wiring optrådte identisk i både
  // etapeløbs- og enkeltdagsløbs-render-grenen — udtrukket én gang her.
  const teamFilterBar = (
    <div className="flex justify-end">
      <TeamFilterSelect value={teamFilter} onChange={setTeamFilter} teamOptions={teamOptions} hasMyTeam={myTeamId != null} t={t} />
    </div>
  );

  // Sørg for at active tab altid er gyldig når data skifter.
  useEffect(() => {
    if (!isStageRace) return;
    const valid = ["samlet", ...stageNumbers.map(n => `stage-${n}`)];
    if (!valid.includes(resultView)) setResultView("samlet");
  }, [isStageRace, stageNumbers, resultView]);

  // #2288 F / #4613 — dashboard-CTA'er (TeamSelectionCtaCard, "Naeste traek")
  // linker til /races/:id#selection. Udtagelsen bor nu paa Hold-fanen, saa
  // linket skal AABNE den fane, ikke bare scrolle: et scroll til et anker der
  // ligger i en ikke-valgt fane rammer ingenting. Fanen vaelges (og ?tab=
  // skrives, saa tilbage-knappen opfoerer sig), og derefter scrolles der.
  useEffect(() => {
    if (loading || location.hash !== "#selection") return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("tab", "team");
      return next;
    }, { replace: true });
    const id = requestAnimationFrame(() => {
      document.getElementById("race-selection-anchor")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => cancelAnimationFrame(id);
  }, [loading, location.hash, setSearchParams]);


  // Full-bleed-ruten får ingen Layout-padding — loading/fejl/not-found-grenene
  // sætter derfor selv side-padding, nu efter T3-kort-revisionens ydre
  // container-opskrift (#2849 bølge 5c: pt-4 md:pt-6, samme som kortet nedenfor).
  const pageWidth = v6 ? "max-w-[1600px]" : "max-w-5xl";
  if (loading) return (
    <div aria-busy="true" className="mx-auto max-w-[1600px] px-4 pt-4 md:px-8 md:pt-6">
      <Skeleton className="mb-3 h-4 w-24" />
      <section className="overflow-hidden rounded-cz border border-cz-border border-t-2 border-t-cz-accent bg-cz-card">
        <div className="grid items-center gap-2 px-4 pb-3 pt-3.5 md:px-5 xl:grid-cols-[minmax(0,1fr)_23rem]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Skeleton className="h-9 w-64 max-w-full" />
            <Skeleton className="h-5 w-40" />
          </div>
          <div className="flex flex-col gap-2 sm:flex-row xl:justify-end">
            <Skeleton className="h-11 w-40" />
            <Skeleton className="h-11 w-40" />
          </div>
        </div>
        <div className="grid min-h-24 grid-cols-2 gap-4 border-t border-cz-border px-4 py-2.5 sm:flex sm:min-h-16 md:px-5">
          {[1, 2, 3, 4].map(slot => <Skeleton key={slot} className="h-9 w-20" />)}
        </div>
      </section>
    </div>
  );

  if (loadError) return (
    <div className="max-w-5xl mx-auto pt-4 md:pt-6 px-4 md:px-8">
      <Link to={backTo} className="inline-flex items-center gap-1 text-xs font-medium text-cz-2 hover:text-cz-1 transition-colors mb-3"><ChevronLeftIcon size={13} aria-hidden="true" />{backLabel}</Link>
      <ErrorState
        description={t("detail.loadError.message")}
        action={<Button size="sm" variant="secondary" onClick={loadAll}>{t("detail.loadError.retry")}</Button>}
      />
    </div>
  );

  if (notFound || !race) return ( // #7095: !race snaever race til RaceDetailRow nedenfor
    <div className="max-w-5xl mx-auto pt-4 md:pt-6 px-4 md:px-8">
      <Link to={backTo} className="inline-flex items-center gap-1 text-xs font-medium text-cz-2 hover:text-cz-1 transition-colors mb-3"><ChevronLeftIcon size={13} aria-hidden="true" />{backLabel}</Link>
      {/* #4625/#4628: EmptyState kræver en vej videre (TASTE fork 4) — en tom
          flade der kun beskriver hvad der mangler var 6 af de 10 værste audit-fund. */}
      <EmptyState
        icon={<FlagIcon size={26} aria-hidden="true" />}
        title={t("empty.raceNotFound")}
        description={t("empty.raceNotFoundHint")}
        action={
          <Link to="/resultater?tab=archive" className={buttonClass({ variant: "secondary", size: "sm" })}>
            {t("detail.backToLibrary")}
          </Link>
        }
      />
    </div>
  );

  const hasAnyResults = results.length > 0;
  const ds = deriveRaceStatus(race.status, race.stages_completed, race.stages);

  // #4613 (variant A, ejer-godkendt 6/9): løbets FASE styrer både hero'ens
  // nøgletal og hvilke faner der overhovedet findes. Se lib/racePageTabs.js.
  const phase = racePhase({
    status: race.status,
    stagesCompleted: race.stages_completed,
    stages: race.stages,
    hasResults: hasAnyResults,
    // #6959: start passeret (også i en pause uden kørt etape) = løbet er i gang for både trup og taktik.
    firstStageScheduledAt: /** @type {Array<{stage_number: number, scheduled_at?: string | null}>} */ (schedule).find((s) => s.stage_number === 1)?.scheduled_at ?? null,
    now: nowMs,
  });

  const totalStages = race.stages ?? 1;
  const ridden = race.stages_completed ?? 0;
  const runningStage = Math.min(totalStages, ridden + 1);
  // Ejer 24/10: "kører" kun mens etapen faktisk køres. Mellem to etaper (næste start
  // ligger ude i fremtiden) siger chippen hvornår den næste etape starter.
  const nextStageLater = nextStart && nextStart.stageNumber === runningStage && nextStart.date.getTime() > nowMs;
  const focusStage = phase === "before" ? scheduledStage : runningStage;
  // #7862 (valg 13): under v6 følger Hold-fanen etapestriben (den valgte etape).
  const teamStage = v6 ? v2SelectedStage : focusStage;
  const focusProfile = profileByStage[teamStage] ?? null;
  // #4979: Hold-fanens profil-raekke findes FOER og UNDER loebet, hvor der er en
  // etape man udtager til eller koerer. EFTER loebet er fanen en historik over
  // alle etaper ("etape for etape"), og een vilkaarlig etapeprofil oeverst ville
  // vaere stoej der ikke svarer paa fanens spoergsmaal.
  const teamTabProfile = phase === "after" ? null : focusProfile;
  // #7865: v6's hoved er løbets og står stille, når etapestriben skifter etape.
  const heroStage = v6 ? runningStage : focusStage;
  const heroProfile = profileByStage[heroStage] ?? null;
  // Hovedets ene guld-knap og låse-fristen (#7778 valg 8): løbets næste åbne etape.
  // stageRoles er null (henter), false (fejlede) eller svaret; kun svaret har ryttere.
  const v6Roles = /** @type {{ riders?: any[], overrides?: any[], enabled?: boolean, special_roles_allowed?: boolean, start_outlook?: { starts?: boolean } | null } | null | false} */ (stageRoles);
  const v6Cta = v6 ? tacticsCta({
    stagesCompleted: ridden,
    totalStages,
    raceFinished: phase === "after",
    schedule,
    stageRoles: v6Roles,
    nowMs,
    canPickRiders,
  }) : null;

  // Holdets egne tal i hero'en. `stageRoles` kan være null (henter) eller false
  // (hentningen fejlede) — begge giver en blok der UDELADES frem for at lyve.
  const squadRiders = stageRoles && stageRoles !== true ? (stageRoles.riders ?? []) : [];
  const gcRows = finalByType.gc?.length ? finalByType.gc : (liveStandings?.byType?.gc ?? []);
  const gcRankByRider = new Map(gcRows.filter((r) => r.rider_id).map((r) => [r.rider_id, r.rank]));
  const myGcRows = myTeamId != null
    ? gcRows.filter((r) => String(r.team_id) === String(myTeamId))
    : [];
  const bestGc = myGcRows.length
    ? myGcRows.reduce((a, b) => ((a.rank ?? 9999) <= (b.rank ?? 9999) ? a : b))
    : null;
  const myStageWins = myTeamId != null
    ? results.filter((r) => r.result_type === "stage" && r.rank === 1
        && String(r.team_id) === String(myTeamId))
    : [];
  const abandonedCount = squadRiders.filter((r) => r.abandoned).length;
  // #7778 udgave E: kun under v6 og kun før løbet er slut (bagefter står "Your best").
  const v6OverallStat = v6 && phase !== "after" ? v6Overall(gcRows, myTeamId) : null;

  // profileLabelKey/finaleLabelKey returnerer nøglen UDEN namespace-præfiks
  // ("profileType.rolling"), men strengene bor under `detail.` i races.json.
  // Uden præfikset renderede hero'en den rå nøgle ("profileType.rolling") som
  // terræn-værdi. Samme opslag som TerrainTypeGlyph/StageDetailPanel gør.
  const terrainKey = heroProfile ? profileLabelKey(heroProfile.profile_type) : null;
  const terrainValue = terrainKey ? t(`detail.${terrainKey}`) : null;
  const finaleKey = heroProfile ? finaleLabelKey(heroProfile.finale_type) : null;

  // #4613: hero stat-rækken følger fasen (mockup A). Blokke uden ærlig værdi
  // udelades helt — en tom blok med "—" er støj, ikke information.
  const statBlocks = phase === "after"
    ? [
      // #9205: et aflyst løb blev aldrig kørt; vis "Aflyst", aldrig "alle etaper kørt".
      ...(cancelledAt ? [{
        label: t("detail.stat.status"),
        value: t("detail.cancelledStatus"),
      }] : race.race_type === "stage_race" ? [{
        label: t("racePage.hero.stagesLabel"),
        value: `${totalStages} / ${totalStages}`,
        sub: t("racePage.hero.allRidden"),
      }] : [{
        label: t("detail.stat.status"),
        value: t(`status.${ds}`),
      }]),
      ...(bestGc ? [{
        label: t("racePage.hero.yourBest"), spoiler: true, // #7859
        value: `#${bestGc.rank ?? "—"}`,
        sub: riderName(bestGc),
      }] : []),
      ...(myStageWins.length ? [{
        label: t("racePage.hero.stageWins"), spoiler: true,
        value: String(myStageWins.length),
        sub: myStageWins.map((r) => t("racePage.team.stageShort", { number: r.stage_number ?? 1 })).join(" · "),
      }] : []),
      // #9205: et aflyst løb har ingen i mål, heller ikke når holdet havde ryttere udtaget.
      ...(squadRiders.length && !cancelledAt ? [{
        label: t("racePage.hero.finishers"), spoiler: true,
        value: `${squadRiders.length - abandonedCount} / ${squadRiders.length}`,
        sub: abandonedCount > 0 ? t("racePage.hero.abandons", { count: abandonedCount }) : null,
      }] : []),
      ...(race.season?.number != null ? [{ label: t("detail.stat.season"), value: String(race.season.number) }] : []),
    ]
    : [
      ...(race.race_type === "stage_race" ? [{
        label: t("racePage.hero.stageLabel"),
        value: `${heroStage} / ${totalStages}`,
        sub: phase === "during" ? (nextStageLater ? t("racePage.hero.nextStageSub") : t("racePage.hero.racingNow")) : t("racePage.hero.notStarted"),
      }] : [{
        label: t("detail.stat.status"),
        value: t(`status.${ds}`),
      }]),
      ...(terrainValue ? [{
        label: t("racePage.hero.terrain"),
        value: terrainValue,
        sub: finaleKey ? t(`detail.${finaleKey}`) : null,
      }] : []),
      ...(squadRiders.length ? [{
        label: t("racePage.hero.selected"),
        value: String(squadRiders.length),
        sub: t(phase === "during" ? "racePage.hero.squadFrozen" : "racePage.hero.squadLockedIn"),
      }] : []),
      // #7778 udgave E: "Samlet" = holdets bedste plads i klassementet og afstanden til
      // føreren; kun når holdet står i klassementet (v6Overall), ellers udelades tallet.
      ...(v6OverallStat ? [{
        label: t("stagePageV2.yourDay.overall"), spoiler: true, // #7859
        value: `#${v6OverallStat.rank}`,
        sub: v6OverallStat.gap ? t("racePageV6.hero.gapToLead", { gap: v6OverallStat.gap }) : (v6OverallStat.rank === 1 ? t("stagePageV2.favourites.leadsOverall") : null),
      }] : []),
      // #7865: med v6's guld-knap står fristen ved knappen i samme række (ikke to gange).
      ...(nextStart && !v6Cta ? [{
        label: race.race_type === "stage_race"
          ? t("racePage.hero.stageLocks", { number: nextStart.stageNumber })
          : t("racePage.hero.locks"),
        value: formatStageTime(nextStart.date, locale),
        sub: countdownText(nextStart.date, nowMs, t),
      }] : []),
    ];

  // Status-chippen i hero'ens højre hjørne: ÉN sætning om hvor løbet er.
  const statusChip = phase === "during" && race.race_type === "stage_race"
    ? (nextStageLater
      ? { live: false, text: t("racePage.hero.chipNextStage", { number: runningStage, time: formatStageTime(nextStart.date, locale) }) }
      : { live: true, text: t("racePage.hero.chipStageOnRoad", { number: runningStage }) })
    : phase === "during"
      ? { live: true, text: t("racePage.hero.chipRacing") }
      : phase === "after"
        ? { live: false, text: cancelledAt ? t("detail.cancelledStatus") : t("racePage.hero.chipFinished") }
        : { live: false, text: nextStart ? t("racePage.hero.chipStartsAt", { time: formatStageTime(nextStart.date, locale) }) : t("racePage.hero.chipNotStarted") };

  const selectedStageIndexForPanel = scheduledStageNums.indexOf(scheduledStage) >= 0
    ? scheduledStageNums.indexOf(scheduledStage)
    : 0;

  // #6570: fanernes indhold som funktion af fanen, saa etapeside 2.0 kan
  // genbruge Standings/Team/Tactics UAENDRET som slots.
  // tacticsStage: etapen Tactics-fanen skal aabne paa.
  // #7865: v6Stage = v6's etapestribe styrer editoren (ingen egen vælger, ingen genstart
  // pr. etape, så kladden overlever et etapeskift); hideOrdersRecap = ordre-oversigten
  // står i v6's Taktik, ikke under Stillinger. #7861: hideFilm = filmen og referatet står i v6's Historie.
  const renderTabContent = (tab, { tacticsStage = null, v6Stage = null, hideOrdersRecap = false, hideFilm = false, v6OneDay = /** @type {{ withRowWhy: Function, yourDay: any } | null} */ (null) } = {}) => (
    <>
          {tab === "team" && (
            <RaceTeamTab
              raceId={race.id}
              phase={phase}
              stageRoles={stageRoles}
              onReload={reloadStageRoles}
              onSelectionSaved={refreshStageRoles}
              gcRankByRider={gcRankByRider}
              /* #4979: profilen over Hold-fanens kort foelger hero'ens etape
                 ("Stage N locks") — foer loebet den valgte, under loebet den
                 koerende. Etaper-fanen har sin egen fulde profil; de to faner
                 er aldrig synlige samtidig. */
              stageProfile={teamTabProfile}
              stageProfileLabel={totalStages > 1 ? t("detail.tabStage", { number: teamStage }) : null}
              hasClassifications={race.race_type === "stage_race"}
              selectedStageIndex={selectedStageIndexForPanel}
              selectedStageBucket={terrainBucket(profileByStage[scheduledStage]?.profile_type)}
              selectedStageProfileType={profileByStage[scheduledStage]?.profile_type ?? null}
              selectedStageFinaleType={profileByStage[scheduledStage]?.finale_type ?? null}
              /* #5419: Hold-fanens EGEN etape-stribe (FØR løbet, holdudtagelsen) —
                 genbruger Etaper-fanens StageStripe (samme `changeStage`/?stage=,
                 samme udseende) i stedet for at tvinge et hop via Etaper-fanen
                 for at se rute-match/FitBar for en anden etape. Kun navigation:
                 stages/onSelect ændrer INTET af hvad der gemmes. */
              stageStripeStages={stageProfiles}
              stageStripeActiveStage={scheduledStage}
              onSelectStage={changeStage}
              // #7862: under v6 er hovedkortets etapestribe den ene vælger; fanens egen stribe udgår.
              hideStageStripe={v6}
              // #7862 (valg 13): rollerne under løbet følger den valgte etape (etapens holdplan).
              roleStage={v6 && phase === "during" ? v2SelectedStage : null}
              stageStripeTimes={stripeTimes}
            />
          )}

          {tab === "tactics" && (
            <RaceTacticsTab
              key={v6Stage != null ? "v6" : tacticsStage ?? "default"}
              raceId={race.id}
              profileByStage={profileByStage}
              initialStage={v6Stage != null ? null : tacticsStage}
              stage={v6Stage}
              hideStagePicker={v6Stage != null && race.race_type === "stage_race"}
            />
          )}

          {/* #7541: et løb der ikke er kørt endnu mangler ikke resultater; den
              gamle "ikke importeret"-tekst gælder kun et løb med kørte etaper. isStageRace
              kræver kørte etaper, så løbstypen læses direkte her. Fasen (racePhase) skiller et
              løb hvis etape 1 er gået i gang uden gemte resultater fra et der ikke er startet. */}
          {tab === "results" && !hasAnyResults && phase === "before" && (
            <EmptyState
              icon={<FlagIcon size={26} aria-hidden="true" />}
              title={t("empty.notStartedRace")}
              description={t(race.race_type === "stage_race" ? "empty.notStartedStageRaceHint" : "empty.notStartedOneDayHint")}
              action={null}
            />
          )}

          {tab === "results" && !hasAnyResults && phase !== "before" && (
            <EmptyState
              icon={<FlagIcon size={26} aria-hidden="true" />}
              title={t("empty.noResultsImportedRace")}
              description={t("empty.noResultsImportedRaceHint")}
              action={
                <Link to="/resultater?tab=archive" className={buttonClass({ variant: "secondary", size: "sm" })}>
                  {t("empty.noResultsImportedRaceCta")}
                </Link>
              }
            />
          )}

          {/* #3914: LØB MED RESULTATER — resultatet vises DIREKTE (etape-stribe,
              klassement-sub-faner og tabel), nu inde i Resultater-fanen. */}
          {tab === "results" && hasAnyResults && isStageRace && (
            <div id="race-results-anchor" className="flex flex-col gap-[14px] scroll-mt-4">
              <StageStripe
                stages={stageNumbers.map((n) => profileByStage[n] || { stage_number: n, profile_type: "flat" })}
                activeStage={resultView === "samlet" ? "overall" : Number(resultView.slice("stage-".length))}
                showOverall
                onSelect={(v) => changeResultView(v === "overall" ? "samlet" : `stage-${v}`)}
              />
              {teamFilterBar}

              {resultView === "samlet" && (
                <div className="grid grid-cols-1 lg:grid-cols-[1.55fr_1fr] gap-[14px] items-start">
                  <SectionStack>
                    {liveStandings
                      ? <LiveOverallTab byType={liveByTypeWithGaps} stage={liveStandings.stage} filterRows={filterRowsByTeam} myTeamId={resolvedTeamFilter} myOwnTeamId={myTeamId} moments={moments} pointsTotals={liveClassificationTotals} />
                      : <OverallTab finalByType={finalByTypeWithGaps} filterRows={filterRowsByTeam} myTeamId={resolvedTeamFilter} myOwnTeamId={myTeamId} moments={moments} pointsTotals={finalClassificationTotals} />}
                  </SectionStack>
                  <SectionStack>
                    <RaceRecap results={results} scopeType="overall" incidents={incidents} />
                    <WhyPanel moments={moments} stageNumber={stageNumbers[stageNumbers.length - 1]} mode="finalOnly" riderNameById={riderNameById} t={t} />
                    <DnfSection incidents={incidents} scopeType="overall" raceType={race.race_type} t={t} />
                  </SectionStack>
                </div>
              )}
              {/* #4581: etapens race_results hentes on-demand ved skift (se effekten
                  ovenfor) — mens den er undervejs viser vi kortets kanoniske
                  sektions-loading (docs/design/PAGE_TEMPLATES.md: skeleton-linjer
                  inde i en Section, aldrig en spinner) i stedet for et tomt/forkert
                  resultat. */}
              {stageNumbers.map(n => resultView === `stage-${n}` && (
                stageFetchState(n, { loaded: loadedStages, failed: failedStages }) === "failed"
                  ? <div key={n}>{stageLoadErrorFor(n)}</div>
                  : loadedStages.has(n)
                  ? <StageTab key={n} stage={n} results={results} stagePointsRows={stagePointsRows} profile={profileByStage[n]} profileByStage={profileByStage}
                      filterRows={filterRowsByTeam} myTeamId={resolvedTeamFilter} myOwnTeamId={myTeamId} incidents={incidents}
                      moments={moments} riderNameById={riderNameById} teamNameById={teamNameById}
                      raceId={race.id} raceName={race.name} raceSquad={race.squad} passages={passages} stageRoles={stageRoles} rulesRevision={rulesRevision} teamClassPerStage={teamClassPerStage} t={t} hideOrdersRecap={hideOrdersRecap} hideFilm={hideFilm} />
                  : <Section key={n}><SkeletonLines lines={6} /></Section>
              ))}
            </div>
          )}

          {/* Enkeltdagsløb — ingen etape-stribe, bare måltavlen (+ holdklassement) */}
          {/* #8501: i v6 har et kørt endagsløb samme liste som en etape: top 10, egne ryttere
              (også udgåede), søgning og filtre. Ruten står øverst i samme bredde som før. */}
          {tab === "results" && hasAnyResults && !isStageRace && v6OneDay && (
            <div id="race-results-anchor" ref={oneDayPageRef} className="@container/page scroll-mt-4">
              {/* Under 56rem (fx 1024 px med menuen) får listen hele bredden, og kortene står under den, to ved siden af hinanden, når der er plads. */}
              <div className="grid grid-cols-1 gap-[14px] items-start @4xl:grid-cols-[minmax(0,1fr)_clamp(320px,36cqw,400px)] @4xl:grid-rows-[auto_1fr]">
                <div className="min-w-0">
                  <StageProfileSlot profile={profileByStage[1]} passages={passages} tier="compact" hasClassifications={false} />
                </div>
                <div className="min-w-0 flex flex-col gap-[14px] @4xl:col-start-1 @4xl:row-start-2">
                  {v6OneDay.withRowWhy((rowWhy) => (
                    <ResultTable
                      title={t("detail.tableResult")}
                      rows={filterRowsByTeam(oneDayFinishRows)}
                      highlightTeamId={resolvedTeamFilter}
                      myOwnTeamId={myTeamId}
                      moments={moments}
                      stageNumber={1}
                      raceId={race.id}
                      participationHistory={oneDayParticipation}
                      dnfRows={filterRowsByTeam(oneDayDnfRows)}
                      headerControl={v6TeamFilterSelect}
                      searchable
                      sharedMine={v6SharedMine}
                      rowWhy={oneDaySideColumn ? null : rowWhy}
                      ownBelow={!oneDaySideColumn}
                      onOwnPlace={setOneDayOwnPlace}
                    />
                  ))}
                </div>
                {/* På telefon kommer holdkonkurrencen lige efter listen. */}
                <div className="min-w-0 flex flex-col gap-[14px] @2xl:@max-4xl:grid @2xl:@max-4xl:grid-cols-2 @2xl:@max-4xl:items-start @4xl:col-start-2 @4xl:row-start-1 @4xl:row-span-2">
                  {(oneDaySideColumn || oneDayOwnPlace === "top") && v6OneDay.yourDay}
                  {finalByType.team?.length > 0 && (
                    <ResultTable title={t("detail.classification.team")} rows={filterRowsByTeam(finalByType.team)} highlightWinner highlightTeamId={resolvedTeamFilter} myOwnTeamId={myTeamId} />
                  )}
                  <WhyPanel moments={moments} stageNumber={1} mode="full" riderNameById={riderNameById} t={t} />
                  <DnfSection incidents={incidents} scopeType="overall" raceType={race.race_type} t={t} />
                  {!oneDaySideColumn && oneDayOwnPlace === "bottom" && v6OneDay.yourDay}
                </div>
              </div>
            </div>
          )}
          {tab === "results" && hasAnyResults && !isStageRace && !v6OneDay && (
            <div id="race-results-anchor" className="flex flex-col gap-[14px] scroll-mt-4">
              {/* #2810: løbet er kørt — ruten er kontekst, ikke beslutningsgrundlag.
                  Den store graf hører hjemme på Etaper-fanen. */}
              <StageProfileSlot profile={profileByStage[1]} passages={passages} tier="compact" hasClassifications={false} />
              {teamFilterBar}
              <div className="grid grid-cols-1 lg:grid-cols-[1.55fr_1fr] gap-[14px] items-start">
                <SectionStack>
                  <ResultTable
                    title={t("detail.tableResult")}
                    rows={filterRowsByTeam(oneDayFinishRows)}
                    highlightTeamId={resolvedTeamFilter}
                    myOwnTeamId={myTeamId}
                    moments={moments}
                    stageNumber={1}
                    raceId={race.id}
                    participationHistory={oneDayParticipation}
                    dnfRows={filterRowsByTeam(oneDayDnfRows)}
                  />
                  {finalByType.team?.length > 0 && (
                    <ResultTable title={t("detail.classification.team")} rows={filterRowsByTeam(finalByType.team)} highlightWinner highlightTeamId={resolvedTeamFilter} myOwnTeamId={myTeamId} />
                  )}
                </SectionStack>
                <SectionStack>
                  {/* #6512: endagsløb får samme "story of the stage" + løbsfilm som etapefanen (tidslinjen hentes allerede ovenfor). */}
                  {!hideFilm && <StoryOfTheStageSection
                    timeline={oneDayTimeline}
                    raceId={race.id} stageNumber={1} profile={profileByStage[1]}
                    riderNameById={riderNameById} teamNameById={teamNameById}
                    stageLabel={race.name} startlist={oneDayStartlist}
                    ownRiderIds={oneDayOwnRiderIds} effortByRider={undefined} onToggleFinalKm={undefined}
                  />}
                  {!hideOrdersRecap && (oneDayTimeline?.timeline_version ?? 1) >= 2 && <StageOrdersRecap raceId={race.id} stageNumber={1} riderIds={oneDayOwnRiderIds ?? []} nameOf={(id) => riderNameById?.get?.(id) ?? null} profileType={profileByStage[1]?.profile_type ?? null} stageRoles={stageRoles} ranAt={oneDayTimeline?.created_at ?? null} />}
                  {/* #4373: endagsløb har præcis ÉN etape, så dens profil ER
                      løbets disciplin — en enkeltstart må ikke omtales som spurt. */}
                  {!hideFilm && <RaceRecap results={oneDayResults} scopeType="overall" incidents={incidents} profileType={profileByStage[1]?.profile_type ?? null} timelineEvents={oneDayTimeline?.events} teamNameById={teamNameById} startlist={oneDayStartlist} />}
                  <WhyPanel moments={moments} stageNumber={1} mode="full" riderNameById={riderNameById} t={t} />
                  <DnfSection incidents={incidents} scopeType="overall" raceType={race.race_type} t={t} />
                </SectionStack>
              </div>
            </div>
          )}
    </>
  );

  // #6570: etapeside 2.0.
  const v2IsStageRace = race.race_type === "stage_race";
  const changeV2Tab = (tab) => {
    // Standings aabner paa den etape man kom fra, hvis den er koert.
    if (tab === "standings" && v2IsStageRace && v2SelectedStage <= ridden) setResultView(`stage-${v2SelectedStage}`);
    setV2TacticsStage(null);
    changeMainTab(tab);
  };
  // Guld-knappen naevner en bestemt etape; Tactics aabner paa praecis den.
  const openV2Tactics = (stageNumber) => {
    changeV2Tab("tactics");
    setV2TacticsStage(stageNumber);
  };
  // #7330: valgte etapes udgaaede, saa egne ikke forsvinder fra "Your riders".
  const v2DnfRows = dnfRowsForStage(incidents, v2SelectedStage, teamIdByRiderFromRows(stagePointsRows));
  // #7778: samme props til etapeside 2.0 og v6-rammen (v6 genbruger fanernes indhold uændret).
  const stagePageProps = {
    isStageRace: v2IsStageRace,
    totalStages,
    stagesCompleted: ridden,
    raceFinished: phase === "after",
    selectedStage: v2SelectedStage,
    todayStage: v2TodayStage,
    onSelectStage: changeStage,
    onChangeTab: changeV2Tab,
    onOpenTactics: openV2Tactics,
    profileByStage,
    schedule,
    // #9205: et aflyst løb har ingen kommende starttid; etapestriben siger "Aflyst".
    timeLabelFor: cancelledAt ? () => t("detail.cancelledStatus") : (d) => formatStageTime(d, locale),
    results,
    stagePointRows: stagePointsRows,
    stageLoaded: loadedStages.has(v2SelectedStage),
    stageErrorSlot: stageFetchState(v2SelectedStage, { loaded: loadedStages, failed: failedStages }) === "failed" ? stageLoadErrorFor(v2SelectedStage) : null,
    myTeamId,
    stageRoles,
    canPickRiders,
    onRolesChanged: refreshStageRoles,
    careerEvents,
    dnfRows: v2DnfRows,
    standingsSlot: renderTabContent("results", { hideOrdersRecap: v6, hideFilm: v6 }),
    teamSlot: renderTabContent("team"),
    tacticsSlot: renderTabContent("tactics", { tacticsStage: v2TacticsStage }),
    nowMs,
    raceId,
    emptyStageSlot: (
      <EmptyState
        icon={<FlagIcon size={26} aria-hidden="true" />}
        title={t("racePage.stages.emptyTitle")}
        description={t("racePage.stages.emptyHint")}
        action={<Button size="sm" variant="secondary" onClick={() => changeV2Tab("team")}>{t("stagePageV2.tab.team")}</Button>}
      />
    ),
  };
  const stagePageV2El = <StagePageV2 {...stagePageProps} activeTab={resolveV2Tab(searchParams.get("tab"))} />;

  // #7778: v6-rammen. En kørt etape åbner på Resultater (valg 5); ?tab= vinder, når den er gyldig.
  const v6Tab = resolveV6Tab(searchParams.get("tab"), { ridden: v2SelectedStage <= ridden, isStageRace: v2IsStageRace });
  // Resultatlisten for en kørt etape: den eksisterende tabel (StageTab) i v6-layoutet.
  const renderV6Results = (n, { profileSlot, withRowWhy, yourDay }) => (
    stageFetchState(n, { loaded: loadedStages, failed: failedStages }) === "failed"
      ? stageLoadErrorFor(n)
      : <StageTab key={n} stage={n} results={results} stagePointsRows={stagePointsRows} profile={profileByStage[n]} profileByStage={profileByStage}
          filterRows={filterRowsByTeam} myTeamId={resolvedTeamFilter} myOwnTeamId={myTeamId} incidents={incidents}
          moments={moments} riderNameById={riderNameById} teamNameById={teamNameById}
          raceId={race.id} raceName={race.name} raceSquad={race.squad} passages={passages} stageRoles={stageRoles} rulesRevision={rulesRevision} teamClassPerStage={teamClassPerStage} t={t}
          v6Layout={{
            profileSlot,
            withRowWhy,
            yourDay,
            loaded: loadedStages.has(n),
            teamFilter: v6TeamFilterSelect,
            mine: v6SharedMine,
          }} />
  );
  // valg 3: bred side, loft 1600 px. #7865: de genbrugte faner står på max-w-5xl inde i RacePageV6.
  const heroMeta = [
    showsStageCount(race.race_type) ? t("raceType.stages", { count: race.stages }) : null,
    race.season?.number != null ? t("library.seasonOption", { number: race.season.number }) : null,
  ].filter(Boolean).join(" · ");
  const heroTags = (
    <>
      <RaceLevelBadge squad={race.squad} />{/* #8853 */}
      {race.race_class && <CategoryTag>{t(`classOption.${race.race_class}`)}</CategoryTag>}
      <CategoryTag>{race.race_type === "stage_race" ? t("raceType.stageRace") : t("raceType.oneDayShort")}</CategoryTag>
    </>
  );
  // #7778 udgave E: hoved og etapestribe er ét kort (RacePageV6). Ingen statuschip og
  // ingen sætning øverst (valg 22): status står som ord i talrækken og i etapens celle.
  // Fristen og den ene guld-knap står i talrækkens række (valg 8).
  const v6Hero = v6 ? {
    name: race.name,
    tags: heroTags,
    meta: heroMeta,
    stats: statBlocks,
    action: v6Cta ? {
      lock: v6Cta.locksAt
        ? t(race.race_type === "stage_race" ? "racePageV6.hero.stageLocks" : "racePageV6.hero.locks", {
          number: v6Cta.stage, time: formatStageTime(v6Cta.locksAt, locale), countdown: countdownText(v6Cta.locksAt, nowMs, t),
        })
        : t("racePageV6.hero.notScheduled", { number: v6Cta.stage }),
      stage: v6Cta.stage,
      stageRace: race.race_type === "stage_race",
      // #9951: uden de gemte planer her; RacePageV6 henter dem og sætter den endelige tilstand.
      state: v6Cta.needsRiders ? "riders" : tacticsButtonState({ stage: v6Cta.stage, savedStages: null, riders: v6Roles ? (v6Roles.riders ?? []) : [], overrides: v6Roles ? (v6Roles.overrides ?? []) : [], specialRolesAllowed: v6Roles ? v6Roles.special_roles_allowed === true : false }),
      onClick: () => (v6Cta.needsRiders ? changeV2Tab("team") : openV2Tactics(v6Cta.stage)),
    } : null,
  } : null;
  // Udgave E: et klik i striben fra Stillinger eller Hold åbner etapen på dens fane i ét skridt.
  const openV6Stage = (n, tab) => {
    const next = new URLSearchParams(searchParams);
    next.set("stage", String(n));
    next.set("tab", tab);
    setV2TacticsStage(null);
    setSearchParams(next, { replace: true });
  };

  return (
    // #2253: translate="no" — race-resultat-listerne opdaterer live under løb;
    // browser-oversættere der muterer tekst-noderne er samme crash-klasse som de
    // Sentry-dokumenterede NotFoundError-flader. Se PR #2272.
    <div translate="no">
      {/* #2849 bølge 5c: T3-revision (ejer 24/7, 2. iteration) — hero'en er et KORT,
          ikke et full-bleed bånd. Layout's full-bleed-route-bucket giver stadig denne
          rute ingen padding/cap; siden ejer selv back-link + kort-ramme + indre
          max-w-5xl. Løb har ingen portrætter → intet identitets-slot (spec: entity
          pages without portraits omit the slot). Navn FØRST, tags/meta UNDER (samme
          princip som RiderProfileHero: navnet er sidens vigtigste ord, tags er
          metadata). */}
      <div className={`${pageWidth} mx-auto pt-4 md:pt-6 px-4 md:px-8`}>
        <Link to={backTo} className="inline-flex items-center gap-1 text-xs font-medium text-cz-2 hover:text-cz-1 transition-colors mb-3">
          <ChevronLeftIcon size={13} aria-hidden="true" />
          {backLabel}
        </Link>

        {/* #9205: et aflyst loeb blev aldrig koert. Sig det rent ud oeverst, foer alt andet. */}
        {cancelledAt && (
          <section role="status" className="mb-3 bg-cz-card border border-cz-border border-l-2 border-l-cz-danger rounded-cz px-4 md:px-6 py-4">
            <h2 className="font-display text-xl uppercase text-cz-1">{t("detail.cancelledTitle")}</h2>
            <p className="mt-1 text-sm text-cz-2">{t(cancelReason === "missed_date" ? "detail.cancelledBodyMissedDate" : "detail.cancelledBody")}</p>
          </section>
        )}

        {/* #7778 udgave E: under v6 tegnes hovedet af RacePageV6 som ét kort med
            etapestriben som bund (V6RaceHeroCard). Slukket = hovedet som i dag. */}
        {!v6 && (
          <section className="bg-cz-card border border-cz-border border-t-2 border-t-cz-accent rounded-cz overflow-hidden px-4 md:px-6 pt-5 pb-5">
            <div className="flex items-start justify-between gap-4 flex-wrap sm:flex-nowrap">
              <div className="min-w-0">
                <h1 className="font-display text-[40px] leading-[.92] uppercase text-cz-1 wrap-break-word">{race.name}</h1>
                <div className="flex items-center gap-2 flex-wrap mt-2.5">
                  {heroTags}
                  {/* #7566: et endagsløb gentager ikke typen fra mærket ved siden af. */}
                  <span className="font-data text-2xs uppercase tracking-[.08em] text-cz-3">{heroMeta}</span>
                </div>
              </div>
              {/* #4613: hero'ens højre hjørne bærer nu løbets TILSTAND, ikke en
                  genvejs-knap. Fanerne lige nedenfor har overtaget navigationen,
                  så "Hop til resultater"/"Gennemgå taktik" var to knapper der
                  pegede på noget der nu er ét klik væk. Chippen er ren visning —
                  sidens ENE guld-primær bor i den aktive fane. */}
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-data text-2xs font-semibold uppercase tracking-[.08em] whitespace-nowrap flex-none ${
                  statusChip.live
                    ? "border-cz-danger/30 bg-cz-danger/10 text-cz-danger"
                    : "border-cz-border bg-cz-subtle text-cz-2"
                }`}
              >
                {statusChip.live && <span className="inline-block w-1.5 h-1.5 rounded-full bg-cz-danger" aria-hidden="true" />}
                {statusChip.text}
              </span>
            </div>
            <div className="flex mt-5 pt-4 border-t border-cz-border overflow-x-auto">
              {statBlocks.map((b, i) => (
                <HeroStatBlock key={b.label} label={b.label} value={b.value} sub={b.sub} last={i === statBlocks.length - 1} />
              ))}
            </div>
          </section>
        )}
      </div>

      <div className={`${pageWidth} mx-auto ${v6 ? "pt-0" : "pt-5"} px-4 md:px-8 pb-24 md:pb-16`}>
        <div className="flex flex-col gap-[14px]">

          {/* Udgave E: mens v6-rammen hentes, står hovedkortet allerede (striben med
              sin højde reserveret), så hovedet ikke hopper. */}
          <Suspense fallback={v6Hero ? <V6RaceHeroCard hero={v6Hero} strip={v2IsStageRace && totalStages >= 2 ? <div aria-hidden="true" className={V6_STRIP_RESERVED_CLASS} /> : null} /> : null}>
            {v6
              ? <RacePageV6 {...stagePageProps} activeTab={v6Tab} renderResults={renderV6Results} renderOneDayResults={(slots) => renderTabContent("results", { v6OneDay: slots })} tacticsStageRequest={v2TacticsStage} loadStage={startStageFetch}
                  stageStateFor={(n) => stageFetchState(n, { loaded: loadedStages, failed: failedStages })} stageErrorFor={stageLoadErrorFor}
                  renderTactics={(n) => renderTabContent("tactics", { v6Stage: n })}
                  hero={v6Hero} onOpenStage={openV6Stage} whenLabelFor={(d) => v6WhenLabel(d, nowMs, locale)} />
              : stagePageV2El}
          </Suspense>
        </div>
      </div>
    </div>
  );
}

// #1311 Tekst-recap: skabelon-fortælling udledt af persisterede race_results (ren
// præsentation, ingen ny sim-mekanik). Renderer intet hvis intet kan udledes ærligt.
// S4 (#1176): incidents er optional — [] (flag off/tabel ikke migreret) giver
// samme output som før S4 (ingen abandon/notableCrash-momenter).
/**
 * @param {{
 *   results: any[], scopeType: string, stageNumber?: number | null, incidents: any[],
 *   profileType?: string | null, timelineEvents?: any[] | null,
 *   teamNameById?: Map<string, string> | null, startlist?: any[] | null,
 *   onSeeList?: (() => void) | null,
 * }} props
 */
function RaceRecap({ results, scopeType, stageNumber, incidents, profileType = null, timelineEvents = null, teamNameById = null, startlist = null, onSeeList = null }) {
  const { t } = useTranslation("races");
  const moments = useMemo(
    // buildRaceRecap er utypet JS (null-defaults inferes som "kun null"); argumentet castes.
    () => buildRaceRecap(/** @type {any} */ ({ results, scope: { type: scopeType, stageNumber }, incidents, profileType, timelineEvents, teamNameById, startlist })),
    [results, scopeType, stageNumber, incidents, profileType, timelineEvents, teamNameById, startlist],
  );
  if (!moments.length) return null;
  return (
    <Section>
      <SectionHeader title={
        <span className="inline-flex items-center gap-2">
          <FlagIcon size={14} className="text-cz-3" aria-hidden="true" />
          {t("detail.recap.title")}
        </span>
      } />
      <ul className="space-y-1.5">
        {moments.map((m, i) => (
          <li key={`${m.key}-${i}`} className="text-cz-1 text-sm leading-relaxed">
            {m.key === "withdrawalGroup" ? <WithdrawalGroupLine moment={m} t={t} onSeeList={onSeeList} /> : t(`detail.recap.${m.key}`, m.params)}
          </li>
        ))}
      </ul>
    </Section>
  );
}

// #2356 (S2: race-recap v2) — sekunder → "M:SS", samme afrunding som
// raceRecap.js's private formatClock (duplikeret bevidst, ren præsentation).
function formatMarginSeconds(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

// #2356: params pr. moment_key til report.headline.*/lede.*/beat.* — samme
// switch-mønster som WhyPanel nedenfor, blot for de flere skabelon-familier
// raceReport.js's plan producerer. Fog-gate: interpolerer UDELUKKENDE navne
// (opslået lokalt) + de samme allerede-offentlige numeriske felter WhyPanel/
// StoryTagBadges/raceRecap.js allerede bruger (count, gapSeconds→marginText,
// rank) — aldrig et rå komponent-tal.
function headlineParamsFor(moment, { riderName, teamName, raceName }) {
  const p = moment.params || {};
  switch (moment.moment_key) {
    case "close_win":
    case "solo_win":
      return { rider: riderName(p.riderId), marginText: formatMarginSeconds(p.gapSeconds) };
    // #4373: holdtidskørslen er holdets præstation, ikke rytterens alene.
    case "ttt_win":
      return { rider: riderName(p.riderId), team: teamName(moment.team_ids?.[0]) };
    case "final_gc": {
      const [first] = p.riderIds || [];
      return { rider: riderName(first), race: raceName || "" };
    }
    case "sprint_win":
    case "breakaway_survived":
    case "gc_takeover":
    default:
      return { rider: riderName(p.riderId) };
  }
}

function ledeParamsFor(winMoment, ledeKey, { riderName, teamName }) {
  const p = winMoment.params || {};
  const base = { rider: riderName(p.riderId), team: teamName(winMoment.team_ids?.[0]) };
  return ledeKey === "solo" ? { ...base, marginText: formatMarginSeconds(p.gapSeconds) } : base;
}

function beatParamsFor(moment, { riderName, teamName }) {
  const p = moment.params || {};
  switch (moment.moment_key) {
    case "breakaway_caught":
    case "breakaway_survived":
      return { count: p.count ?? 0 };
    case "helper_shift":
      return { team: teamName(p.teamId), captain: riderName(p.captainId), count: p.helperIds?.length ?? 0 };
    case "gc_takeover":
      return { rider: riderName(p.riderId), previousLeader: riderName(p.previousLeaderId) };
    case "team_day":
      return { team: teamName(p.teamId), count: p.count ?? 0 };
    case "form_peak":
    case "favorite_off_day":
    case "tag_aggression_no_cost":
    case "tag_saved_effort":
    case "tag_gave_everything":
    default:
      return { rider: riderName(p.riderId) };
  }
}

// #2356 (S2: race-recap v2) — dramaturgisk etaperapport oven på de persisterede
// race_stage_moments (raceReport.js VÆLGER/ORDNER/VARIERER, denne komponent
// interpolerer). Erstatter v1 (RaceRecap) på etape-fanen NÅR momenter findes for
// etapen; degraderer ærligt til v1 for gamle/PCM-løb (buildRaceReport → null,
// spec A4 "v1-koden genbruges som fallback-udleder"). "Dit hold" er klient-side
// personalisering — ingen ny persistering, ingen data forlader klienten.
/**
 * @param {{
 *   raceId: any, raceName: any, stageNumber: number, moments: any[], results: any[], incidents: any[],
 *   myTeamId: any, riderNameById: Map<any, string>, teamNameById: Map<string, string>,
 *   timelineEvents?: any[] | null, profileType?: string | null, startlist?: any[] | null,
 *   ownAbandons?: { abandons: any[], ridersLeft: number } | null, ownTeamId?: any, t: any,
 * }} props
 */
function RaceReportPanel({ raceId, raceName, stageNumber, moments, results, incidents, myTeamId, riderNameById, teamNameById, timelineEvents = null, profileType = null, startlist = null, ownAbandons = null, ownTeamId = null, t }) {
  const report = useMemo(
    () => buildRaceReport({ raceId, stageNumber, moments, timelineEvents, teamNameById, startlist }),
    [raceId, stageNumber, moments, timelineEvents, teamNameById, startlist],
  );
  // #7411: referatet v2 bygges af race_stage_moments, som ikke kender udgaaede.
  // Den samlede linje laegges paa her fra race_incidents (samme kilde som v1).
  const withdrawalGroup = useMemo(
    () => withdrawalGroupMoment(incidents, { type: "stage", stageNumber }),
    [incidents, stageNumber],
  );

  const riderName = (id) => (id ? riderNameById.get(id) || "—" : "—");
  const teamName = (id) => (id ? teamNameById.get(String(id)) || "—" : "—");

  // #7411: blokken nedenfor foelger holdfilteret (myTeamId). Egne udgaaede
  // haenger kun paa den, naar filteret ER spillerens eget hold; ellers faar de
  // deres egen "Your team"-blok, saa de ses ogsaa under "All teams".
  // Filtreres der paa et andet hold, staar egne udgaaede i deres egen blok under det.
  const blockIsMine = myTeamId != null && ownTeamId != null && String(myTeamId) === String(ownTeamId);
  const blockAbandons = blockIsMine ? ownAbandons : null;

  const myTeamBlock = useMemo(() => {
    if (myTeamId == null || !report) return null;
    const stageRows = (results || []).filter((r) =>
      r.result_type === "stage" && (r.stage_number ?? 1) === stageNumber
      && String(r.team_id) === String(myTeamId)
    );
    // #7411: et hold hvis ryttere alle udgik, stillede stadig til start.
    if (!stageRows.length) return { none: !blockAbandons };
    const best = [...stageRows].sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999))[0];
    const inBreakRow = stageRows.find((r) => r.in_breakaway);
    const helperShift = (moments || []).find((mo) =>
      mo.moment_key === "helper_shift" && (mo.stage_number ?? 1) === stageNumber
      && (mo.team_ids || []).map(String).includes(String(myTeamId))
    );
    return {
      none: false,
      bestRider: riderName(best.rider_id ?? best.rider?.id),
      bestRank: best.rank,
      inBreakRider: inBreakRow ? riderName(inBreakRow.rider_id ?? inBreakRow.rider?.id) : null,
      helperShift,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- riderName lukker over riderNameById (prop), ikke state
  }, [results, moments, myTeamId, stageNumber, report, blockAbandons]);

  if (!report) {
    return (
      <>
        <RaceRecap results={results} scopeType="stage" stageNumber={stageNumber} incidents={incidents} profileType={profileType} timelineEvents={timelineEvents} teamNameById={teamNameById} startlist={startlist} />
        {ownAbandons && (
          <Section>
            <SectionHeader title={t("detail.report.yourTeam.title")} />
            <ul className="space-y-1">
              <OwnAbandonLines ownAbandons={ownAbandons} stageNumber={stageNumber} t={t} />
            </ul>
          </Section>
        )}
      </>
    );
  }

  const ctx = { riderName, teamName, raceName };
  const headlineKey = report.headline.moment.moment_key;
  const ledeKey = report.lede.key;

  return (
    <Section>
      <SectionHeader title={
        <span className="inline-flex items-center gap-2">
          <FlagIcon size={14} className="text-cz-3" aria-hidden="true" />
          {t("detail.report.title", { number: stageNumber })}
        </span>
      } />
      <h3 className="text-cz-1 font-bold text-[15px] leading-snug">
        {t(`detail.report.headline.${headlineKey}.v${report.headline.variant + 1}`, headlineParamsFor(report.headline.moment, ctx))}
      </h3>
      <p className="text-cz-2 text-sm leading-relaxed mt-1">
        {t(`detail.report.lede.${ledeKey}.v${report.lede.variant + 1}`, ledeParamsFor(report.lede.winMoment, ledeKey, ctx))}
      </p>
      {(report.beats.length > 0 || withdrawalGroup) && (
        <ul className="space-y-1.5 mt-2">
          {report.beats.map((b) => (
            <li key={b.moment.moment_key} className="text-cz-1 text-sm leading-relaxed">
              {t(`detail.report.beat.${b.beatKey}.v${b.variant + 1}`, b.params ?? beatParamsFor(b.moment, ctx))}
            </li>
          ))}
          {withdrawalGroup && (
            <li className="text-cz-1 text-sm leading-relaxed">
              <WithdrawalGroupLine moment={withdrawalGroup} t={t} />
            </li>
          )}
        </ul>
      )}
      {myTeamBlock && (
        <div className="mt-3 pt-3 border-t border-cz-border space-y-1">
          <div className="text-3xs font-bold uppercase tracking-wide text-cz-3">{t("detail.report.yourTeam.title")}</div>
          {myTeamBlock.none ? (
            <p className="text-cz-2 text-sm">{t("detail.report.yourTeam.none")}</p>
          ) : (
            <ul className="space-y-1">
              {myTeamBlock.bestRider != null && (
                <li className="text-cz-1 text-sm tabular-nums">{t("detail.report.yourTeam.bestResult", { rider: myTeamBlock.bestRider, rank: myTeamBlock.bestRank })}</li>
              )}
              {myTeamBlock.inBreakRider && (
                <li className="text-cz-1 text-sm">{t("detail.report.yourTeam.inBreak", { rider: myTeamBlock.inBreakRider })}</li>
              )}
              {myTeamBlock.helperShift && (
                <li className="text-cz-1 text-sm">
                  {t("detail.report.yourTeam.helperWork", {
                    count: myTeamBlock.helperShift.params?.helperIds?.length ?? 0,
                    captain: riderName(myTeamBlock.helperShift.params?.captainId),
                  })}
                </li>
              )}
              <OwnAbandonLines ownAbandons={blockAbandons} stageNumber={stageNumber} t={t} />
            </ul>
          )}
        </div>
      )}
      {ownAbandons && !blockAbandons && (
        <div className="mt-3 pt-3 border-t border-cz-border space-y-1">
          <div className="text-3xs font-bold uppercase tracking-wide text-cz-3">{t("detail.report.yourTeam.title")}</div>
          <ul className="space-y-1">
            <OwnAbandonLines ownAbandons={ownAbandons} stageNumber={stageNumber} t={t} />
          </ul>
        </div>
      )}
    </Section>
  );
}

// S4 (#1176): kompakt DNF-liste — supplerer referatets (maks 2) abandon-momenter
// med den FULDE liste af udgåede for den valgte etape/hele løbet (navn, etape,
// årsag). Dormant hvis incidents=[] (flag off/tabel ikke migreret endnu) —
// ingen fejl-UI, bare intet render (samme mønster som RaceRecap).
//
// #4520: eksplicit kind→nøgle-map. Den gamle binære "crash ellers mechanical"
// mærkede #4418's ikke-startere (kind='injury') som mekanisk defekt.
// #6938: illness (startede ikke) og withdrawal (hjaelper steg af).
// #7411: kortet bor nu i raceRecap.js (incidentReasonKey) og kender ogsaa
// time_limit, som foer faldt igennem til "Styrt".
const DNF_LIST_ID = "race-dnf-list";

// Listen kan vaere ved at mounte (fx efter et faneskift fra Overblik): proev
// igen et kort stykke tid i stedet for at klikket stille goer ingenting.
function scrollToDnfList(attempt = 0) {
  if (typeof document === "undefined") return;
  const el = document.getElementById(DNF_LIST_ID);
  if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  else if (attempt < 20) setTimeout(() => scrollToDnfList(attempt + 1), 100);
}

// #7411: referatets samlede linje naar flere stiger af, med et link til listen.
// onSeeList: hvor listen ikke er mountet (Overblik), aabner kalderen foerst Resultater.
/** @param {{ moment: any, t: any, onSeeList?: (() => void) | null }} props */
function WithdrawalGroupLine({ moment, t, onSeeList = null }) {
  return (
    <>
      {t("detail.recap.withdrawalGroup", moment.params)}{" "}
      <button type="button" onClick={() => { onSeeList?.(); scrollToDnfList(); }}
        className="text-cz-accent-t text-sm font-medium hover:underline">
        {t("detail.recap.seeList")}
      </button>
    </>
  );
}

// #7411: "Dit hold" paa etapen: hvem der udgik og hvor mange der er tilbage.
/** @param {{ ownAbandons: { abandons: any[], ridersLeft: number } | null | undefined, stageNumber: number, t: any }} props */
function OwnAbandonLines({ ownAbandons, stageNumber, t }) {
  if (!ownAbandons) return null;
  return (
    <>
      {ownAbandons.abandons.map((a) => (
        <li key={`out-${a.riderId ?? a.rider}`} className="text-cz-1 text-sm">
          {t("detail.report.yourTeam.out", { rider: a.rider, number: stageNumber, kind: a.kind })}
        </li>
      ))}
      <li className="text-cz-2 text-sm tabular-nums">{t("detail.report.yourTeam.ridersLeft", { count: ownAbandons.ridersLeft })}</li>
    </>
  );
}

/** @param {{ incidents: any[], scopeType: string, stageNumber?: number | null, raceType?: string | null, t: any }} props */
function DnfSection({ incidents, scopeType, stageNumber, raceType, t }) {
  const rows = useMemo(() => {
    const abandons = (incidents || []).filter((inc) => inc.outcome === "abandon");
    const scoped = scopeType === "stage"
      ? abandons.filter((inc) => (inc.stage_number ?? 1) === stageNumber)
      : abandons;
    return [...scoped].sort((a, b) => (a.stage_number ?? 1) - (b.stage_number ?? 1));
  }, [incidents, scopeType, stageNumber]);

  if (!rows.length) return null;

  return (
    <Section id={DNF_LIST_ID} className="scroll-mt-4">
      <SectionHeader title={t("detail.incidents.title")} />
      <ul className="space-y-1.5">
        {rows.map((inc) => {
          const name = inc.rider ? `${inc.rider.firstname ?? ""} ${inc.rider.lastname ?? ""}`.trim() : null;
          return (
            <li key={inc.id} className="text-sm flex items-center justify-between gap-3">
              <RiderLink id={inc.rider?.id} className="text-cz-1 hover:text-cz-accent-t transition-colors min-w-0">
                {name || "—"}
              </RiderLink>
              <span className="text-cz-3 text-xs shrink-0 font-mono">
                {showsDnfStagePrefix(scopeType, raceType) && `${t("detail.tabStage", { number: inc.stage_number ?? 1 })} · `}
                {t(`detail.incidents.${incidentReasonKey(inc.kind)}`)}
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

// S6 (#2355): why-rapport — de Tier1 komponent-afledte beats v1-referatet
// ALDRIG kunne vise (helper-ofring, favorit-nedtur, formtop, GC-lederskifte).
// mode="full" (etape-fane): alle 5 beat-nøgler for DENNE etape. mode="finalOnly"
// ("samlet"-fanen på et etapeløb): kun final_gc — de øvrige beats er etape-
// specifikke og ville virke løsrevet uden etape-kontekst på oversigten.
// Dormant (renderer intet) hvis moments=[] (tabel ikke migreret/tom) — samme
// ærlig-degraderings-regel som RaceRecap/DnfSection.
function WhyPanel({ moments, stageNumber, mode = "full", riderNameById, t }) {
  const beats = useMemo(() => {
    if (mode === "finalOnly") return (moments || []).filter((m) => m.moment_key === "final_gc");
    return whyBeatsForStage(moments, stageNumber);
  }, [moments, stageNumber, mode]);

  const rendered = useMemo(() => {
    const riderName = (id) => (id ? riderNameById.get(id) || "—" : "—");
    return beats.map((m) => {
      const p = m.params || {};
      switch (m.moment_key) {
        case "gc_takeover":
          return { key: `${m.moment_key}-${m.stage_number}`, text: t("detail.why.gcTakeover", { rider: riderName(p.riderId), previousLeader: riderName(p.previousLeaderId) }) };
        case "final_gc": {
          const [first, second, third] = p.riderIds || [];
          return { key: `${m.moment_key}-${m.stage_number}`, text: t("detail.why.finalGc", { first: riderName(first), second: riderName(second), third: riderName(third) }) };
        }
        case "helper_shift":
          return { key: `${m.moment_key}-${m.stage_number}`, text: t("detail.why.helperShift", { captain: riderName(p.captainId), count: p.helperIds?.length ?? 0 }) };
        case "favorite_off_day":
          return { key: `${m.moment_key}-${m.stage_number}`, text: t("detail.why.favoriteOffDay", { rider: riderName(p.riderId), reason: p.reason }) };
        case "form_peak":
          return { key: `${m.moment_key}-${m.stage_number}`, text: t("detail.why.formPeak", { rider: riderName(p.riderId) }) };
        default:
          return null;
      }
    }).filter(Boolean);
  }, [beats, riderNameById, t]);

  if (!rendered.length) return null;

  return (
    <Section>
      <SectionHeader title={
        <span className="inline-flex items-center gap-2">
          <FlagIcon size={14} className="text-cz-3" aria-hidden="true" />
          {t("detail.why.title")}
        </span>
      } />
      <ul className="space-y-1.5">
        {rendered.map((r) => (
          <li key={r.key} className="text-cz-1 text-sm leading-relaxed">{r.text}</li>
        ))}
      </ul>
    </Section>
  );
}

// S6 (#2355): story-tag-badges — kompakte per-rytter-mærker ("offer", "peak",
// "outsider" ...) med den fulde forklaring i title-tooltippet (samme mønster
// som BreakawayMarker). stageNumber=null aggregerer på tværs af HELE løbet
// (bruges på "samlet"-fanen). Maks 2 badges pr. række — flere ville støje mere
// end de forklarer.
//
// #3336: t()-kaldene sendte INGEN interpolations-variabler, så en ICU-
// parametreret storyTags-streng (fx tag_favorite_collapse.tooltip's
// {reason, select, ...}) aldrig kunne modtage sin faktiske værdi — badgen
// for en favorit-nedtur viste derfor altid den samme jour_sans-tekst uanset
// tag.params.reason. tag.params (rå moment-params fra raceStageMoments.js)
// sendes nu med, så enhver fremtidig/eksisterende ICU-parametreret tag-streng
// interpolerer korrekt.
const MAX_STORY_TAGS_PER_ROW = 2;
/** `linked`: mærkerne står uden for navnets link (linjen under navnet på telefon) og åbner selv rytteren. */
function StoryTagBadges({ moments, riderId, stageNumber, t, linked = false }) {
  const navigate = useNavigate();
  const tags = storyTagsForRider(moments, riderId, stageNumber).slice(0, MAX_STORY_TAGS_PER_ROW);
  if (!tags.length) return null;
  const badges = (
    <span className="inline-flex items-center gap-1 ms-1.5 align-middle">
      {tags.map((tag) => (
        <span
          key={tag.moment_key}
          title={t(`detail.storyTags.${tag.moment_key}.tooltip`, tag.params || {})}
          className="inline-flex items-center rounded-full border border-cz-border bg-cz-subtle px-1.5 py-0.5 text-3xs font-semibold uppercase tracking-wide text-cz-3"
        >
          {t(`detail.storyTags.${tag.moment_key}.label`, tag.params || {})}
        </span>
      ))}
    </span>
  );
  // Navnet lige over er linket til samme rytter for tastatur og skærmlæser; her er det kun trykket.
  return linked ? <span className="cursor-pointer" onClick={() => navigate(`/riders/${riderId}`)}>{badges}</span> : badges;
}

// #4598 (ejer-design 2/9): dagsform som en lille linje under rytteren, KUN for
// spillerens EGET hold (isMine, se ResultEntityCell/ResultTable's isMine-
// beregning) — aldrig for andres ryttere, aldrig som tal. Egen komponent
// (ikke StoryTagBadges ovenfor) fordi designet er en linje UNDER navnet, ikke
// en inline badge, og fordi dayform_line ikke er et 'tag_'-moment (vises for
// ALLE 11 trin, også 0, modsat story-tags der kun fyrer ved markant udfald).
// Samme lille, dæmpede typografi (text-3xs/text-cz-3) som story-tags ovenfor,
// men som prosa-sætning, ikke en uppercase-pille.
function DayformLine({ moments, riderId, stageNumber, raceId, t }) {
  const found = dayformLineMoment(moments, riderId, stageNumber);
  if (!found) return null;
  const key = dayformLineI18nKey({ raceId, stageNumber, riderId, band: found.band });
  if (!key) return null;
  return <span className="block text-3xs text-cz-3 mt-0.5 leading-snug whitespace-normal">{t(key)}</span>;
}

// #3519: mountain/points-klassementerne er point-baserede (ikke tids-baserede)
// — rangordenen alene fortæller ikke en spiller HVOR TÆT/LANGT han er fra
// podiet. pointsTotals={mountain,sprint} (raceClassificationTotals.js) bærer
// de faktiske løbende totaler; denne helper vælger den rigtige Map pr.
// klassement-nøgle (gc/young/team har ingen point-total at vise → undefined).
function pointsTotalMapForKey(pointsTotals, key) {
  if (!pointsTotals) return undefined;
  if (key === "mountain") return pointsTotals.mountain;
  if (key === "points") return pointsTotals.sprint;
  return undefined;
}

function OverallTab({ finalByType, filterRows, myTeamId, myOwnTeamId, moments, pointsTotals }) {
  const { t } = useTranslation("races");
  const any = CLASSIFICATIONS.some(c => finalByType[c.key]?.length > 0);
  if (!any) return (
    <EmptyState title={t("detail.noOverall")} />
  );
  return (
    <SectionStack>
      {CLASSIFICATIONS.map(c => {
        const rows = filterRows(finalByType[c.key]);
        if (!rows?.length) return null;
        return <ResultTable key={c.key} title={t(`detail.classification.${c.key}`)} rows={rows} highlightWinner={c.key === "team"} highlightTeamId={myTeamId} myOwnTeamId={myOwnTeamId} moments={moments} pointsTotalByRider={pointsTotalMapForKey(pointsTotals, c.key)} />;
      })}
    </SectionStack>
  );
}

// #2081: løbende klassementer for et igangværende etapeløb — samme tabeller som
// det endelige klassement, med eksplicit "stillingen efter etape N"-ramme så
// ingen forveksler den med slutresultatet.
function LiveOverallTab({ byType, stage, filterRows, myTeamId, myOwnTeamId, moments, pointsTotals }) {
  const { t } = useTranslation("races");
  return (
    <SectionStack>
      <Section>
        <SectionHeader title={t("detail.liveStandings.title", { number: stage })} />
        <p className="text-[13px] text-cz-2">{t("detail.liveStandings.note")}</p>
      </Section>
      {CLASSIFICATIONS.map(c => {
        const rows = filterRows(byType[c.key]);
        if (!rows?.length) return null;
        return <ResultTable key={c.key} title={t(`detail.classification.${c.key}`)} rows={rows} highlightWinner={c.key === "team"} highlightTeamId={myTeamId} myOwnTeamId={myOwnTeamId} moments={moments} pointsTotalByRider={pointsTotalMapForKey(pointsTotals, c.key)} />;
      })}
    </SectionStack>
  );
}

/**
 * #7778: v6-layoutet (layout B) for Resultater på en kørt etape. null = etapefanen som i dag.
 * @typedef {{ profileSlot: any, withRowWhy: Function, yourDay: any, loaded: boolean, teamFilter: any, mine?: { on: boolean, set: (on: boolean) => void } | null }} StageTabV6Layout
 */
function StageTab({ stage, results, stagePointsRows, profile, profileByStage, filterRows, myTeamId, myOwnTeamId, incidents, moments, riderNameById, teamNameById, raceId, raceName, raceSquad = /** @type {string | undefined} */ (undefined), passages, stageRoles = null, teamClassPerStage = false, rulesRevision = /** @type {string | null} */ (null), t, v6Layout = /** @type {StageTabV6Layout | null} */ (null), hideOrdersRecap = false, hideFilm = false }) {
  // #7031: U23-/juniorløb har ingen Ungdom-fane.
  const classTabs = raceHasYouthClassification(raceSquad) ? STAGE_CLASS_TABS : STAGE_CLASS_TABS.filter((k) => k !== "young");
  const [classTab, setClassTab] = useState("stage");
  const [ownPlace, setOwnPlace] = useState(/** @type {import("../components/race/v6/resultListView.ts").OwnRidersPlace} */ ("list")); // #8501: listen viser selv egne ryttere
  // #6080: egne ryttere + egne indsats-ordrer til mellemtider/tidstab.
  const ownRiderIds = useMemo(() => ownRiderIdsForStage(results, stage, myOwnTeamId), [results, stage, myOwnTeamId]);
  const [finalKmOpen, setFinalKmOpen] = useState(false);

  const { timeline } = useStageTimeline(raceId, stage);
  // v4: holdets ordre-effort vinder over stage-roles (samme forrang som raceRunner).
  const isV4Timeline = (timeline?.timeline_version ?? 1) >= 2 && ownRiderIds.length > 0;
  const [teamOrders, setTeamOrders] = useState(null);
  useEffect(() => {
    if (!isV4Timeline) return undefined;
    let live = true;
    fetchTeamOrders({ raceId }).then((o) => { if (live) setTeamOrders(o); }).catch(() => {});
    return () => { live = false; };
  }, [raceId, isV4Timeline]);
  const effortByRider = useMemo(
    () => effectiveEffortByRider(stageRoles, teamOrders, stage, { v4: isV4Timeline, ranAt: timeline?.created_at ?? null }),
    [stageRoles, teamOrders, stage, isV4Timeline, timeline?.created_at],
  );
  const participationHistory = useMemo(() => {
    const stageRows = (results || []).filter((row) => row.result_type === "stage" && row.stage_number === stage);
    return historyForStage(timeline, stage, stageRows.map((row) => row.rider_id).filter(Boolean), stageRows); // #6185
  }, [timeline, stage, results]);
  const stageStartlist = useMemo(() => (results || []).filter((row) => row.result_type === "stage" && row.stage_number === stage).map((row) => row.rider_id).filter(Boolean), [results, stage]); // #6400
  const reportResults = useMemo(() => !participationHistory ? results : (results || []).map((row) => {
    if (row.result_type !== "stage" || row.stage_number !== stage) return row;
    return { ...row, ...participationFlagsForResult(row, participationHistory) };
  }), [results, stage, participationHistory]);
  // #6384: ungdom/hold får tidsforskel til føreren, afledt af GC-gab og etapetider.
  const classRows = useMemo(() => {
    const base = classificationRowsForStage(results, stage, classTab);
    if (classTab !== "young" && classTab !== "team") return base;
    const byType = withClassificationGaps(
      { gc: classificationRowsForStage(results, stage, "gc"), young: classTab === "young" ? base : [], team: classTab === "team" ? base : [] },
      { stageRows: stagePointsRows, uptoStage: stage, revision: rulesRevision, teamClassPerStage },
    );
    return classTab === "young" ? byType.young : byType.team;
  }, [results, stage, classTab, stagePointsRows, rulesRevision, teamClassPerStage]);
  const rows = filterRows(classRows);

  // #7411: etapens udgaaede (race_incidents) nederst i etapens maaltavle som DNF,
  // i stedet for at de forsvinder. Kun i "stage"-linsen: klassementerne viser
  // stillingen, ikke etapens udfald. Holdet tages fra rytterens egne etaperaekker.
  const teamIdByRider = useMemo(() => teamIdByRiderFromRows(stagePointsRows), [stagePointsRows]);
  const stageDnfRows = useMemo(
    () => (classTab === "stage" ? dnfRowsForStage(incidents, stage, teamIdByRider) : []),
    [classTab, incidents, stage, teamIdByRider],
  );
  const dnfRows = filterRows(stageDnfRows);
  const ownAbandons = useMemo(
    () => ownStageAbandons({ incidents, results, stageNumber: stage, myTeamId: myOwnTeamId, teamIdByRider }),
    [incidents, results, stage, myOwnTeamId, teamIdByRider],
  );

  // #3519: point-totaler "efter etape {stage}" for mountain/points-sub-fanen —
  // samme SSOT-genbrug som Overall-fanerne (raceClassificationTotals.js).
  // #4581: stagePointsRows (whole-race "stage"-type-rækker), IKKE results — se
  // samme begrundelse ved liveClassificationTotals/finalClassificationTotals ovenfor
  // i RaceDetailPage. "Efter etape {stage}" er kumulativt (stage 1..stage), hvilket
  // results (nu per-etape-scoped) ikke længere garanteret dækker.
  const stagePointsTotals = useMemo(
    () => classificationPointTotals(stagePointsRows, profileByStage, stage),
    [stagePointsRows, profileByStage, stage],
  );

  // #4598 (ejer-design 2/9): instrumentering — hvor mange EGNE dayform-
  // replikker findes for DENNE etape (uafhængig af classTab, da linjen kun
  // vises i "stage"-sub-fanens rytterrækker, men "set resultatsiden med
  // mindst én egen replik" er et etape-niveau-signal). team_ids er hvordan
  // raceNarrative.js knytter momentet til et hold (se dayform_line-pushet).
  const myDayformLineCount = useMemo(() => {
    if (myOwnTeamId == null) return 0;
    return momentsForStage(moments, stage).filter(
      (m) => m.moment_key === "dayform_line" && (m.team_ids || []).map(String).includes(String(myOwnTeamId))
    ).length;
  }, [moments, stage, myOwnTeamId]);
  useEffect(() => {
    if (myDayformLineCount > 0) logEvent("feature_dayform_line_viewed", { count: myDayformLineCount, stage });
  }, [myDayformLineCount, stage]);

  // Sub-2 (#2770): passage-grupper (KOM/mellemsprint) for DENNE etape — kun
  // relevante i "stage"-sub-fanen (måltavlen), ikke under de øvrige klassement-
  // linser (gc/points/mountain/young/team ser samme etape gennem et andet filter).
  const passageGroups = useMemo(
    () => (classTab === "stage" ? groupPassagesForStage(passages, stage) : []),
    [passages, stage, classTab],
  );
  // #7862 (ejer 16/11): i v6 er mellemspurter og bjergspurter et klassementvalg
  // ("Sprints & climbs") i stedet for en liste under måltavlen.
  const isV6 = v6Layout != null;
  const v6PassageGroups = useMemo(() => (isV6 ? groupPassagesForStage(passages, stage) : []), [isV6, passages, stage]);
  const v6ClassTabs = v6PassageGroups.length > 0 ? [...classTabs, "passages"] : classTabs;

  // #3396/#3914: "The Final Kilometre" er nu skjult bag en stille knap i
  // StoryOfTheStageSection ("ved siden af Watch the race film") i stedet for
  // altid-øverst. Rows/availability udledes lokalt for DENNE etape — uafhængig
  // af classTab (playbacken viser altid etapens egen målrækkefølge, ikke det
  // valgte klassement-sub-view).
  const finalKmRows = useMemo(
    () => results.filter(r => r.result_type === "stage" && (r.stage_number ?? 1) === stage),
    [results, stage],
  );
  const finalKmPlayback = useMemo(
    () => buildFinalKilometrePlayback({ rows: finalKmRows, moments, stageNumber: stage, profileType: profile?.profile_type ?? null }),
    [finalKmRows, moments, stage, profile],
  );

  // #2081: dag-rækkerne er nu FULDE klassementer (rank 1..N pr. etape) — trøje-
  // bæreren er eksplicit rank 1 (legacy-etaper har kun rank-1-rækker; samme filter).
  const jerseys = jerseyHoldersForStage(results, stage, JERSEYS);

  const title = classTab === "stage"
    ? t("detail.stageFinishOrder", { number: stage })
    : `${t(`detail.classTab.${classTab}`)} — ${t("detail.liveStandings.title", { number: stage })}`;
  const stageLabel = t("detail.tabStage", { number: stage });

  // #7778 (layout B): listen til venstre; profil (fast højde) og trøjerne til højre.
  // Mobil først (valg 19): én kolonne i DOM-rækkefølge profil, liste, trøjer, så
  // profilen står over listen. #8501 (D1): egne ryttere står i listen, ikke i et kort.
  // Fra containerens 56rem står profilen og trøjerne i højre kolonne og listen spænder over begge rækker. Container query, ikke viewport:
  // layoutet følger den plads siden faktisk har ved siden af app-sidebaren.
  if (v6Layout) {
    return (
      <div className="@container/page">
        <div className={`grid grid-cols-1 gap-[14px] items-start @4xl:grid-cols-[minmax(0,1fr)_minmax(320px,400px)] ${v6Layout.profileSlot ? "@4xl:grid-rows-[auto_1fr]" : ""}`}>
          {v6Layout.profileSlot && <div className="min-w-0 @4xl:col-start-2 @4xl:row-start-1">{v6Layout.profileSlot}</div>}
          <div className={`min-w-0 flex flex-col gap-[14px] @4xl:col-start-1 @4xl:row-start-1 ${v6Layout.profileSlot ? "@4xl:row-span-2" : ""}`}>
            {/* #8253: klassementet er en linse på samme liste, ikke en fane til: Segmented (TASTE),
                så rækken under sidens understregede faner ser underordnet ud. Ruller vandret på mobil.
                #7862: "Spurter og stigninger" er en ekstra linse, når etapen har passager. */}
            <div className="max-w-full overflow-x-auto [scrollbar-width:none]" data-v6-class-switch>
              <Segmented label={t("detail.classTab.ariaLabel")} value={classTab} onChange={setClassTab}
                options={v6ClassTabs.map(key => ({ value: key, label: t(`detail.classTab.${key}`) }))} className="whitespace-nowrap" />
            </div>
            {v6Layout.loaded && classTab === "passages"
              ? <PassageList groups={v6PassageGroups} t={t} />
              : v6Layout.loaded
              ? v6Layout.withRowWhy((rowWhy) => (
                // Hvorfor? handler om etapen, så knappen står kun i etapens målrækkefølge.
                <ResultTable title={title} rows={rows} highlightWinner={classTab === "team"} highlightTeamId={myTeamId} myOwnTeamId={myOwnTeamId} moments={moments} stageNumber={stage} pointsTotalByRider={pointsTotalMapForKey(stagePointsTotals, classTab)} raceId={raceId} participationHistory={participationHistory} dnfRows={dnfRows} headerControl={v6Layout.teamFilter} searchable sharedMine={v6Layout.mine ?? null} rowWhy={classTab === "stage" ? rowWhy : null} onOwnPlace={setOwnPlace} />
              ))
              : <Section><SkeletonLines lines={10} /></Section>}
          </div>
          <div className={`min-w-0 flex flex-col gap-[14px] @4xl:col-start-2 ${v6Layout.profileSlot ? "@4xl:row-start-2" : "@4xl:row-start-1"}`}>
            {/* #8501: Samlet, Point, et andet hold eller hele feltet: egne etapeplaceringer står her. */}
            {/* #8501: under en søgning står kortet nederst i sidespalten, så trøjerne ikke flytter sig, mens man skriver. */}
            {v6Layout.loaded && (classTab !== "stage" || ownPlace !== "list") && <div className={classTab === "stage" && ownPlace === "bottom" ? "@4xl:order-last" : undefined}>{v6Layout.yourDay}</div>}
            {/* #7862: trøjerne efter etapen i højre kolonne (wireframe v6c), som dagens side har dem. */}
            {v6Layout.loaded && <V6JerseysCard jerseys={jerseys} teamLeader={classificationRowsForStage(results, stage, "team")[0] ?? null} t={t} />}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-[14px]">
      {/* #3985: etapenummer + terræn-badge i fanens metadata-linje — synligt
          UDEN at folde "Etapeprofil"-sektionen ud (den blev default-lukket af
          #3914). Egen linje ovenfor sub-fanerne, samme sted spilleren kiggede
          FØR #3914 (dengang stod den fulde profilgraf altid åben her). */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-data text-3xs uppercase tracking-[.08em] text-cz-3">{stageLabel}</span>
        <StageTerrainTag profileType={profile?.profile_type} />
      </div>

      {/* #3914 (bølge 3): resultatet FØRST — klassement-sub-faner + tabel før
          alt andet på etape-fanen. #2849 bølge 5c: sub-fanerne sidder flush på
          sidens baggrund (ikke i en card-kolonne), samme border-b + guld-
          underline-opskrift som RiderProfileTabs (delt Tabs/TabList/Tab-komponent,
          tabsStyles.js — identisk recipe, intet nyt CSS). #2081: samme etape,
          forskellig klassement-linse. Fast kardinalitet (6) → ui/Tabs (#2849 bølge 3). */}
      <Tabs value={classTab} onChange={setClassTab}>
        <TabList label={t("detail.classTab.ariaLabel")}>
          {classTabs.map(key => (
            <Tab key={key} value={key}>{t(`detail.classTab.${key}`)}</Tab>
          ))}
        </TabList>
      </Tabs>

      <div className="grid grid-cols-1 lg:grid-cols-[1.55fr_1fr] gap-[14px] items-start">
        <SectionStack>
          <ResultTable title={title} rows={rows} highlightWinner={classTab === "team"} highlightTeamId={myTeamId} myOwnTeamId={myOwnTeamId} moments={moments} stageNumber={stage} pointsTotalByRider={pointsTotalMapForKey(stagePointsTotals, classTab)} raceId={raceId}  participationHistory={participationHistory} dnfRows={dnfRows} />
          {passageGroups.length > 0 && <PassageList groups={passageGroups} t={t} />}
        </SectionStack>
        <SectionStack>
          {/* #3859 (bølge 2, mockup godkendt 17/8) + #3914 (bølge 3): "The story
              of the stage" — 3-5 kuraterede nøgle-events + gold "Watch the race
              film", nu MED en stille "The Final Kilometre"-knap ved siden af.
              Gater selv på tidslinje-data OG Final Kilometre-availability
              (renderer kun helt intet hvis INGEN af de to findes). */}
          {!hideFilm && <StoryOfTheStageSection
            timeline={timeline}
            raceId={raceId} stageNumber={stage} profile={profile}
            riderNameById={riderNameById} teamNameById={teamNameById}
            stageLabel={stageLabel}
            finalKmAvailable={finalKmPlayback.available}
            finalKmOpen={finalKmOpen}
            onToggleFinalKm={() => setFinalKmOpen(o => !o)}
            ownRiderIds={ownRiderIds} effortByRider={effortByRider} startlist={stageStartlist}
          />}
          {!hideFilm && finalKmOpen && finalKmPlayback.available && (
            <Suspense fallback={null}>
              <FinalKilometrePlayback rows={finalKmRows} moments={moments} stageNumber={stage} stageLabel={stageLabel} />
            </Suspense>
          )}
          {!hideFilm && <RaceReportPanel
            raceId={raceId} raceName={raceName} stageNumber={stage} moments={moments}
            results={reportResults} incidents={incidents} myTeamId={myTeamId}
            riderNameById={riderNameById} teamNameById={teamNameById} timelineEvents={timeline?.events}
            profileType={profile?.profile_type ?? null} startlist={stageStartlist} ownAbandons={ownAbandons} ownTeamId={myOwnTeamId} t={t}
          />}
          {!hideFilm && <StageSplitTimes events={timeline?.events} ownRiderIds={ownRiderIds} effortByRider={effortByRider} riderNameById={riderNameById} teamNameById={teamNameById} climbs={profile?.climbs} t={t} />}
          {isV4Timeline && !hideOrdersRecap && <StageOrdersRecap raceId={raceId} stageNumber={stage} riderIds={ownRiderIds} nameOf={(id) => riderNameById?.get?.(id) ?? null} profileType={profile?.profile_type ?? null} stageRoles={stageRoles} ranAt={timeline?.created_at ?? null} teamOrders={teamOrders} />}
          <WhyPanel moments={moments} stageNumber={stage} mode="full" riderNameById={riderNameById} t={t} />
          <DnfSection incidents={incidents} scopeType="stage" stageNumber={stage} t={t} />
          {jerseys.length > 0 && (
            <Section>
              <SectionHeader title={t("detail.jerseysAfterStage")} />
              <div className="flex flex-wrap gap-2">
                {jerseys.map(j => (
                  <div key={j.dayType}
                    className="flex items-center gap-2 rounded-full border border-cz-border bg-cz-subtle ps-2 pe-3 py-1">
                    <span className="text-3xs font-bold uppercase px-1.5 py-0.5 rounded-full"
                      style={{ backgroundColor: j.bg, color: j.fg }}>
                      {t(`detail.jersey.${j.dayType}`)}
                    </span>
                    <RiderLink id={j.holder.rider?.id}
                      className="text-cz-1 text-xs font-medium hover:text-cz-accent-t transition-colors">
                      {j.holder.rider?.nationality_code && (
                        <Flag code={j.holder.rider.nationality_code} className="me-1" />
                      )}
                      {riderName(j.holder)}
                    </RiderLink>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </SectionStack>
      </div>

      {/* #3914 (bølge 3, point 3 i kontrakten): fuld profilgraf flyttet NED i
          en foldet (default lukket) sektion — resultatet er etapens vigtigste
          indhold nu, ikke ruten. */}
      {/* #2810: kørt etape → den lille graf. Den store bor på den kommende etape,
          hvor stigningernes navn/længde/gradient er det man planlægger efter. */}
      <CollapsibleSection title={t("detail.stageProfile.sectionTitle")} defaultOpen={false}>
        <StageProfileSlot profile={profile} passages={passages} tier="compact" />
      </CollapsibleSection>
    </div>
  );
}

// #7862: v6's trøjekort i højre kolonne: trøjen, bæreren og hans hold, og holdklassementets
// fører. Samme kilde som dagens trøje-badges (jerseyHoldersForStage); intet kort uden trøjer.
function V6JerseysCard({ jerseys, teamLeader, t }) {
  const team = teamLeader ? resultEntity(teamLeader) : null;
  if (!jerseys.length && !team?.name) return null;
  return (
    <Section>
      <SectionHeader title={t("detail.jerseysAfterStage")} />
      <table data-sort-exempt="Troejerne staar i spillets faste raekkefoelge" className="w-full text-sm" data-v6-jerseys="">
        <tbody className="divide-y divide-cz-border">
          {jerseys.map((j) => (
            <tr key={j.dayType}>
              {/* Trøjens navn som ren tekst (wireframe v6c, TASTE: ingen piller, ét guld pr. view). */}
              <td className="py-2 pe-3 align-middle whitespace-nowrap text-xs text-cz-2">{t(`detail.jersey.${j.dayType}`)}</td>
              <td className="py-2 pe-2 align-middle">
                <RiderLink id={j.holder.rider?.id ?? j.holder.rider_id} className="text-cz-1 hover:text-cz-accent-t transition-colors">
                  {j.holder.rider?.nationality_code && <Flag code={j.holder.rider.nationality_code} className="me-1" title={undefined} />}
                  {riderName(j.holder)}
                </RiderLink>
              </td>
              <td className="py-2 text-right align-middle text-xs text-cz-3">
                {(resultTeamName(j.holder)) && (
                  <TeamLink id={j.holder.team_id} className="hover:text-cz-accent-t transition-colors" tab={undefined}>
                    {resultTeamName(j.holder)}
                  </TeamLink>
                )}
              </td>
            </tr>
          ))}
          {team?.name && (
            <tr>
              <td className="py-2 pe-3 align-middle whitespace-nowrap text-xs text-cz-2">{t("detail.classTab.team")}</td>
              <td className="py-2 align-middle" colSpan={2}>
                <TeamLink id={team.linkId} className="text-cz-1 hover:text-cz-accent-t transition-colors" tab={undefined}>{team.name}</TeamLink>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </Section>
  );
}

// Sub-2 (#2770): passage-liste — KOM/mellemsprint-krydsninger UNDER etapens
// måltavle. Kompakt blok pr. waypoint (samme kort-stil som DnfSection/WhyPanel
// ovenfor), ikke en ny tabel — waypoints har typisk 3-6 pointerende ryttere,
// en fuld tabel ville være overkill. Top-3 pr. waypoint (matcher hvor mange
// der reelt scorer i racePassages.js's skalaer for de fleste kategorier).
const PASSAGE_TOP_N = 3;

// #7860: spurten har kun et engelsk navn i data, så den kaldes det samme som i
// tabellen med mellemtider. En stigning har sit eget navn og vises med det.
function passageHeading(g, t) {
  const isClimb = g.waypoint_kind === "kom";
  return [
    (isClimb && g.waypoint_name) || t(`detail.passages.${g.waypoint_kind}`),
    isClimb && g.climb_category ? t("detail.passages.climbCategory", { cat: g.climb_category }) : null,
    `km ${formatNumber(g.waypoint_km)}`,
  ].filter(Boolean).join(", ");
}

function PassageList({ groups, t }) {
  return (
    <Section>
      <SectionHeader title={t("detail.passages.title")} />
      <div className="space-y-4">
        {groups.map((g) => (
          <div key={`${g.waypoint_kind}:${g.waypoint_index}`}>
            <p className="text-cz-1 text-sm font-semibold mb-1">
              {passageHeading(g, t)}
            </p>
            <ul className="space-y-0.5">
              {g.results.slice(0, PASSAGE_TOP_N).map((r) => (
                <li key={`${r.rider_id}-${r.passage_rank}`} className="text-cz-1 text-sm flex items-baseline gap-2">
                  <span className="text-cz-3 font-mono text-xs w-4 shrink-0">{r.passage_rank}.</span>
                  <RiderLink id={r.rider_id} className="hover:text-cz-accent-t transition-colors truncate">
                    {r.rider_name || "—"}
                  </RiderLink>
                  <span className="text-cz-3 text-xs shrink-0 ms-auto font-mono">
                    {r.points > 0 && t(g.waypoint_kind === "kom" ? "detail.passages.komPoints" : "detail.passages.sprintPoints", { count: r.points })}
                    {r.points > 0 && r.bonus_seconds > 0 && " · "}
                    {r.bonus_seconds > 0 && t("detail.passages.bonusSeconds", { count: r.bonus_seconds })}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  );
}

// #1485 Holdklassement-række: holdet ER entiteten (ingen rytter, ingen flag/breakaway).
// highlightWinner = true på holdklassementet → rank 1 får accent + "Winner"-markør,
// så man kan SE hvem der vandt holdkonkurrencen i stedet for at grave i en tabel.
// #3914 (kontrakt-punkt 4): "You"-badge — samme mønster/CSS-tokens som
// StandingsPage's egen dig-markering (--me-badge-bg/--me-badge-fg), kun for
// rytter-rækker (holdklassementets rækker ER holdet, ringen på <tr> alene
// bærer "dette er dit hold"-signalet der, uden en forvirrende "You"-tekst).
/** @param {{ t: any, line?: boolean }} props  line = på linjen med holdet i telefonens form (13 px høj). */
function YouBadge({ t, line = false }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-1.5 text-3xs font-bold uppercase ${line ? "pointer-events-none leading-[1.3]" : "ms-1.5 py-0.5 align-middle"}`}
      style={{ backgroundColor: "rgb(var(--me-badge-bg))", color: "rgb(var(--me-badge-fg))" }}
    >
      {t("detail.youBadge")}
    </span>
  );
}

// #8501: et langt navn bryder mellem ordene i stedet for at gøre tabellen bredere end
// telefonen. Flaget følger første ord, og DIG-mærket følger sidste ord (#6384). I telefonens form står
// DIG på linjen med holdet (NameSubline), så hele navnet har linjen for sig selv.
function WrappingName({ name, nation, isMine, t }) {
  const { first, middle, last } = splitNameForWrap(name);
  const flag = nation && <Flag code={nation} className="me-1" />;
  const badge = isMine && <span className="hidden @min-[32rem]/results:inline"><YouBadge t={t} /></span>;
  return last
    ? <><span className="whitespace-nowrap">{flag}{first.trimEnd()}</span>{first.endsWith(" ") ? " " : ""}{middle}<span className="whitespace-nowrap">{last}{badge}</span></>
    : <span className="whitespace-nowrap">{flag}{first}{badge}</span>;
}

function ResultEntityCell({ row, highlightWinner, isMine, t, moments, stageNumber, raceId, participationHistory = null, wrapName = false, tightName = false }) {
  const entity = resultEntity(row);
  const isWinner = highlightWinner && row.rank === 1;
  if (entity.kind === "team") {
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2">
        <TeamLink id={entity.linkId}
          className={`hover:text-cz-accent-t transition-colors ${isWinner ? "text-cz-accent-t font-semibold" : "text-cz-1"}`}>
          {entity.name || "—"}
        </TeamLink>
        {isWinner && (
          <span className="inline-flex items-center gap-1 text-3xs uppercase tracking-wide text-cz-accent-t"
            aria-label={t("detail.team.winner")}>
            <FlagIcon size={11} aria-hidden="true" />{t("detail.team.winner")}
          </span>
        )}
      </span>
    );
  }
  return (
    <RiderLink id={entity.linkId}
      className={`cursor-pointer hover:text-cz-accent-t transition-colors block ${wrapName ? `${NAME_LINE} ${NAME_TAP} ${nameKeepsLine(entity.name, tightName)}` : ""}`}>
      <span className="text-cz-1">
        {/* #6384: navn + DIG-mærke i én nowrap-gruppe, så mærket aldrig står alene på
            mobil; historie-mærkerne efter må stadig bryde. */}
        {wrapName ? <span className={isMine ? "font-semibold" : undefined}><WrappingName name={entity.name || "—"} nation={entity.nationality} isMine={isMine} t={t} /></span> : <span className="whitespace-nowrap">
          {entity.nationality && (<Flag code={entity.nationality} className="me-1" />)}
          {entity.name || "—"}
          {isMine && <YouBadge t={t} />}
        </span>}
        <span className={wrapName ? "hidden whitespace-normal @min-[32rem]/results:contents" : "contents"}>
          {wrapName && <wbr />}
          <BreakawayMarker result={row} t={t} history={participationHistory} />
          {entity.linkId && <StoryTagBadges moments={moments} riderId={entity.linkId} stageNumber={stageNumber} t={t} />}
        </span>
      </span>
      {/* #4598: dagsform-replikken, KUN eget hold (isMine), KUN på en konkret
          etape (stageNumber != null — "samlet"-fanen aggregerer på tværs af
          etaper og har ingen ENKELT dagsform at vise). */}
      {isMine && stageNumber != null && entity.linkId && (
        <DayformLine moments={moments} riderId={entity.linkId} stageNumber={stageNumber} raceId={raceId} t={t} />
      )}
    </RiderLink>
  );
}

// #2849 bølge 3 — kanonisk section-card header (SectionHeader) + WRAP/SCROLLER
// (dataTableStyles) i stedet for en bespoke border-b-header og `overflow-hidden`
// UDEN scroller. Audit-fund: tabellen manglede en horizontal-scroll-wrapper, så
// et bredt felt (5 kolonner: rank/rytter/hold/tid/point) kunne klippes af på
// mobil i stedet for at scrolle — body må ALDRIG scrolle horisontalt ved 375px.
// #8501: linjen under navnet, når tabellen er smal: holdet og ved en udgået årsagen. Lange navne
// bryder i stedet for at blive skåret af.
/** #8501: samme højde som søgefeltet og filtrene, så listen ikke flytter sig, når de er hentet. */
function V6ResultsControlsSpace() {
  return <div aria-hidden="true" className="@container"><div className="mb-3 min-h-11 max-sm:min-h-24 sm:pointer-fine:min-h-[38px] sm:@max-[41rem]:mb-4 sm:@max-[33rem]:min-h-24 sm:pointer-fine:@max-[33rem]:min-h-21" /></div>;
}

// #8501 (ejer 28/12): resultatlistens to former følger listens egen bredde (@container/results), ikke skærmens.
// Telefon (under 32rem): 44 px pr. række, hele navnet på første linje, hold og DIG på anden. Tabel: 33 px og én
// værdi pr. celle (TABLE_STANDARD), også på en bred computer. På en tablet er rækkerne som før (36 px, dine egne
// 44 px på grund af knappen). Rækker med én linje (Hold) er heller ikke højere end før.
const RESULT_CELL = "h-11 py-1 @min-[32rem]/results:h-9 @min-[32rem]/results:not-pointer-coarse:h-[33px]";
/** En tabel i et smalt kort (Holdkonkurrence i højre spalte): mindre luft, så point og overskrift ikke skæres af. */
const NARROW_CARD = "@max-[26rem]/results:[&_:is(td,th)]:px-1.5 @max-[26rem]/results:[&_tr>*:first-child]:ps-3 @max-[26rem]/results:[&_tr>*:last-child]:pe-3";
const SINGLE_LINE_CELL = "h-9 py-1 @min-[32rem]/results:not-pointer-coarse:h-[33px]";
// Linjehøjder er forhold (18/14 og 15/12), så linjer aldrig overlapper, når spilleren har gjort browserens tekst større.
const NAME_LINE = "leading-[calc(18/14)] @min-[32rem]/results:leading-5";
/** Telefon: navn og hold deler rækkens 44 px mellem sig uden at overlappe. Fladen ligger bag teksten, så ikon og mærker stadig kan trykkes. */
const TAP_AREA = "before:absolute before:inset-x-0 before:-z-1 before:content-[''] @min-[32rem]/results:before:hidden";
const NAME_TAP = `relative isolate ${TAP_AREA} before:-top-[5px] before:bottom-0`;
/** Navnet får plads før de andre kolonner (TASTE P21): i tabellen bryder kun et navn på over 24 tegn (det længste i spillet har 23). Har den smalleste tabel også en Hvorfor?-kolonne (`tight`), bryder navne på 13-16 tegn, før listen ruller til siden. */
const nameKeepsLine = (name, tight) => {
  const length = (name ?? "").length;
  if (length <= (tight ? 12 : 16)) return "@min-[32rem]/results:whitespace-nowrap";
  if (length <= 16) return "@min-[34rem]/results:whitespace-nowrap";
  return length <= 24 ? "@min-[36rem]/results:whitespace-nowrap" : "";
};
/** Den brede liste ved siden af højre spalte: her står "Hvorfor?" ved navnet i stedet for i egen kolonne. */
const WHY_COLUMN = "hidden @min-[32rem]/results:table-cell @4xl/page:@2xl/results:hidden";

/** #8501: "Hvorfor?" lige efter navnet på en bred computer, uden for navnets link, så rækken forbliver én linje. */
/** @param {{ after?: import("react").ReactNode, children: import("react").ReactNode }} props */
function BesideName({ after = null, children }) {
  return after ? <div className="@4xl/page:@2xl/results:flex @4xl/page:@2xl/results:items-center @4xl/page:@2xl/results:gap-x-1"><div className="min-w-0">{children}</div>{after}</div> : children;
}

/** @param {{ teamId?: string | null, teamName?: string | null, badge?: import("react").ReactNode, reason?: string | null, button?: import("react").ReactNode }} props */
function NameSubline({ teamId = null, teamName = null, badge = null, reason = null, button = null }) {
  if (!teamName && !badge && !reason && !button) return null;
  return (
    <span className="relative isolate flex flex-wrap items-center gap-x-[7px] text-xs [&_[role=img]]:my-[-4.5px] leading-[1.25] text-cz-3 @min-[32rem]/results:hidden">
      {/* Trykfladen er hele linjen i navnets bredde, som før, og går ned til rækkens kant. Mærkerne ligger over den, og et udbrudsflag gør ikke linjen højere. */}
      {teamName && <TeamLink id={teamId} className={`hover:text-cz-accent-t transition-colors ${TAP_AREA} before:top-0 before:-bottom-[5px]`}>{teamName}</TeamLink>}
      {badge}
      {reason && teamName && !badge && <span aria-hidden="true">·</span>}
      {reason && <span>{reason}</span>}
      {button}
    </span>
  );
}

/** Holder pladsen til "Hvorfor?" fra start, så navnene ikke flytter sig, når løbets historie er hentet. */
function WhyWidth({ t, className = "" }) {
  return <span aria-hidden="true" className={`invisible block h-0 overflow-hidden font-sans text-xs font-semibold normal-case tracking-normal whitespace-nowrap ${className}`}>{t("stagePageV2.why.button")}</span>;
}

/**
 * @param {{
 *   title: any, rows: any[], highlightWinner?: boolean, highlightTeamId?: any, myOwnTeamId?: any,
 *   defaultLimit?: number, moments?: any[], stageNumber?: number | null,
 *   pointsTotalByRider?: any, raceId?: string,
 *   participationHistory?: import("../lib/raceParticipationMarkers.ts").StageParticipationHistory | null,
 *   dnfRows?: any[],
 *   headerControl?: any,
 *   searchable?: boolean,
 *   sharedMine?: { on: boolean, set: (on: boolean) => void } | null,
 *   ownBelow?: boolean,
 *   onOwnPlace?: ((place: import("../components/race/v6/resultListView.ts").OwnRidersPlace) => void) | null,
 *   rowWhy?: import("../components/race/v6/V6RowWhy.tsx").V6RowWhyApi | null,
 * }} props
 */
function ResultTable({ title, rows: allRows, highlightWinner = false, highlightTeamId = null, myOwnTeamId = null, defaultLimit = 10, moments = [], stageNumber = null, pointsTotalByRider = undefined, raceId = undefined, participationHistory = null, dnfRows: allDnfRows = [], headerControl = null, searchable = false, sharedMine = null, rowWhy = null, ownBelow = true, onOwnPlace = null }) {
  const { t, i18n } = useTranslation("races");
  const [openHere, setOpenHere] = useState(false);
  // #8501: i v6 huskes "Vis alle" på kontoen, så hele feltet står åbent på næste etape og enhed.
  const [openAlways, setOpenAlways] = useUiPref("race_results_all", false, searchable);
  const expanded = searchable ? openAlways : openHere;
  const setExpanded = searchable ? setOpenAlways : setOpenHere;
  const listToggleRef = useRef(/** @type {HTMLButtonElement | null} */ (null));
  // #7860: søgning og "Mit hold" kun i v6 (searchable). Uden filter er listen uændret;
  // kolonnerne afgøres af hele listen, så de ikke hopper mens man søger.
  // #7865: med sharedMine er "Mit hold" holdvælgerens valg (ét valg, ikke to filtre).
  const [localControls, setLocalControls] = useState(EMPTY_RESULTS_CONTROLS);
  const mineControls = sharedMineControls(localControls, sharedMine);
  // #7862: nationsfilter og søgning på nation (navnet på brugerens sprog og engelsk). Har
  // listen under to nationer (fx holdklassementet), står vælgeren ikke, og valget gælder ikke.
  const lang = i18n.language;
  const nations = useMemo(
    () => (searchable ? resultNations([...allRows, ...(allDnfRows || [])], (c) => getCountryName(c, lang)) : []),
    [searchable, allRows, allDnfRows, lang],
  );
  const controls = { ...mineControls.filter, nation: effectiveNation(mineControls.filter.nation, nations) };
  const nationNames = (c) => [getCountryName(c, lang), getCountryName(c, "en")];
  const filtering = searchable && isFiltering(controls);
  const rows = filtering ? filterResultRows(allRows, controls, myOwnTeamId, nationNames) : allRows;
  const dnfRows = filtering ? filterResultRows(allDnfRows, controls, myOwnTeamId, nationNames) : allDnfRows;
  const allCount = allRows.length + (allDnfRows?.length ?? 0);
  // #3913: points_earned er PRÆMIEpoint for at ramme podiet i DENNE klassement
  // (fx top-3 i point- eller bjergkonkurrencen), ikke antallet af trøje-point
  // rytteren faktisk har samlet i jagten på trøjen. Uden kolonneoverskrifter
  // læste spillere dette tal som trøje-stillingen — se #3913. Kolonnen hedder
  // nu eksplicit "Præmiepoint" og er nedtonet i styling.
  const showPoints = allRows.some(r => (r.points_earned ?? 0) > 0);
  // #3519: mountain/points-klassementernes FAKTISKE løbende total (sprint_points/
  // kom_points summeret pr. rytter, raceClassificationTotals.js) — DETTE er
  // tallet der forklarer rangordenen i point-/bjergkonkurrencen, altså trøje-
  // point. Vises nu som "Trøjepoint", med den fremhævede accent-styling der
  // tidligere fejlagtigt sad på præmiepoint-kolonnen (#3913).
  const showPointsTotal = pointsTotalByRider != null && allRows.some(r => (pointsTotalByRider.get(r.rider_id) ?? 0) > 0);
  // Gap-kolonne kun når motoren har skrevet tider (stage/gc fra Race Engine v2);
  // gamle PCM-løb og point/bjerg/ungdom/hold-klassementer har tom finish_time.
  const showTime = allRows.some(r => r.finish_time);
  // Holdklassement (rider_id=null) har ingen rytter-team-kolonne at vise.
  const showTeamCol = allRows.some(r => resultEntity(r).kind === "rider");
  // #2081 (Discord-ønske): top-10 default + "Show all N"-knap, når feltet er stort.
  // #7411: udgaaede (DNF) staar nederst og taeller med i "Show all N"; i den
  // foldede visning erstattes de af én linje, der folder tabellen ud.
  const dnfCount = dnfRows?.length ?? 0;
  // DNS (skadet/syg, startede ikke) taelles for sig: de "udgik" ikke af loebet.
  const dnsCount = (dnfRows || []).filter((d) => d.status === "dns").length;
  const didNotFinishCount = dnfCount - dnsCount;
  const totalCount = rows.length + dnfCount;
  // #7860: et filtreret udsnit vises helt. #8501 (ejer 25/12, D1): i v6 (searchable) viser listen
  // top 10 og derefter dine egne ryttere med rigtig placering, også udgåede. "Vis alle" åbner
  // hele listen, som ruller i tabellens egen boks (SCROLLER).
  const teamChosen = highlightTeamId != null;
  const isOwn = (r) => myOwnTeamId != null && String(r.team_id) === String(myOwnTeamId);
  const view = searchable
    ? resultListView({ rows, dnfRows: dnfRows ?? [], ownTeamId: ownBelow ? myOwnTeamId : null, expanded, filtering: filtering || teamChosen, limit: defaultLimit })
    : null;
  const ownPlace = view == null ? "list" : ownRidersPlace({ allRows, dnfRows: allDnfRows ?? [], ownTeamId: myOwnTeamId, expanded, filtering, chosenTeamId: highlightTeamId, limit: defaultLimit });
  useLayoutEffect(() => { onOwnPlace?.(ownPlace); }, [onOwnPlace, ownPlace]);
  const collapsible = !searchable && totalCount > defaultLimit;
  const collapsed = collapsible && !expanded;
  const visibleRows = view ? view.rows : collapsed ? rows.slice(0, defaultLimit) : rows;
  const visibleDnfRows = view ? view.dnfRows : collapsed ? [] : (dnfRows ?? []);
  // Egne udgåede får årsagen "træt" med, når løbets hændelse siger det (som kortet "Din dag" gjorde).
  const ownReasons = new Map((rowWhy ? rowWhy.withReasons((dnfRows ?? []).filter(isOwn)) : []).map((d) => [d.id, d.reasonKey]));
  const trailingCols = (showTime ? 1 : 0) + (showPointsTotal ? 1 : 0) + (showPoints ? 1 : 0);
  const leadCols = 2 + (showTeamCol ? 1 : 0);
  const isRiderList = showTeamCol;
  // Kolonnen til "Hvorfor?" står fra start, når dine ryttere er med, så listen ikke skifter bredde undervejs.
  const whyCol = rowWhy?.available === true && (allRows.some(isOwn) || (allDnfRows ?? []).some(isOwn));
  const allCols = leadCols + trailingCols + (whyCol ? 1 : 0);
  // Linjen, når ingen af dine ryttere er med: kun i hele feltets liste (intet filter valgt).
  const noOwnRiders = ownBelow && view != null && (view.collapsed || !view.collapsible) && isRiderList && myOwnTeamId != null && !filtering && !teamChosen && !allRows.some(isOwn) && !(allDnfRows ?? []).some(isOwn);
  const ownCount = view ? view.ownRows.length + view.ownDnfRows.length : 0;
  const toggleList = () => {
    // Foldes en lang liste sammen, bliver knappen på skærmen i stedet for at ryge ud foroven.
    if (expanded) requestAnimationFrame(() => listToggleRef.current?.scrollIntoView({ block: "nearest" }));
    setExpanded(!expanded);
  };
  const hideFromTop = () => {
    // Knappen forsvinder med trykket, så fokus går til "Vis alle" under listen, uden at siden ruller.
    requestAnimationFrame(() => listToggleRef.current?.focus({ preventScroll: true }));
    setExpanded(false);
  };
  const outText = [
    didNotFinishCount > 0 ? t("detail.incidents.dnfCollapsed", { count: didNotFinishCount }) : null,
    dnsCount > 0 ? t("detail.incidents.dnsCollapsed", { count: dnsCount }) : null,
  ].filter(Boolean).join(" · ");
  // Sætningen fra "Hvorfor?" står under rytterens række i hele tabellens bredde.
  const whyRow = (line, tinted) => (
    <tr className={`border-t-0! ${tinted ? "bg-cz-accent/5 cz-me-bar" : "cz-me"}`}>
      <td colSpan={allCols} className="ps-11 pe-3 sm:ps-16 sm:pe-4 pt-1 pb-3">{line}</td>
    </tr>
  );
  // I v6 afgør tabellens egen bredde, om holdet har sin egen kolonne eller står under navnet, også ved siden
  // af højre spalte. Navne og hold brydes kun mellem ord.
  const wideCell = searchable ? "@min-[32rem]/results:table-cell" : "sm:table-cell";
  const cell = !searchable ? "py-2" : isRiderList ? RESULT_CELL : SINGLE_LINE_CELL;
  // Mindre luft mellem kolonnerne, undtagen i den brede liste ved siden af højre spalte, så navn og hold bliver på én linje.
  const tight = searchable ? "@max-[32rem]/results:[&_tr>*:first-child]:ps-2 @max-[32rem]/results:[&_tr>*:first-child]:pe-1 @max-[32rem]/results:[&_tr>*:last-child]:pe-2 @min-[32rem]/results:@max-[36rem]/results:[&_:is(td,th)]:px-1 @min-[36rem]/results:@max-2xl/results:[&_:is(td,th)]:px-1.5 @min-[32rem]/results:@max-2xl/results:[&_tr>*:first-child]:ps-3 @min-[32rem]/results:@max-2xl/results:[&_tr>*:last-child]:pe-3 @max-4xl/page:@min-[36rem]/results:[&_:is(td,th)]:px-1.5 @max-4xl/page:@min-[32rem]/results:[&_tr>*:first-child]:ps-3 @max-4xl/page:@min-[32rem]/results:[&_tr>*:last-child]:pe-3" : NARROW_CARD;
  // Trøjepoint og præmiepoint må ikke forveksles eller læses som penge (#3913), så de hele ord står i hver tabelform.
  const shortHead = searchable ? "@min-[32rem]/results:hidden" : "sm:hidden";
  const fullHead = searchable ? "@min-[32rem]/results:inline" : "sm:inline";
  // "Puntos de premio" og "Points de gains" må stå på to linjer, hvor pladsen er mindst i hver tabelform, så listen ikke ruller til siden.
  const headBreaks = searchable ? "@min-[32rem]/results:@max-[36rem]/results:whitespace-normal @2xl/results:@max-[46rem]/results:whitespace-normal" : "";
  const teamText = searchable ? "leading-[1.25] @max-2xl/results:whitespace-normal" : "";
  const resultRow = (r) => {
    const isWinner = highlightWinner && r.rank === 1;
    const rowTeamId = r.team_id;
    const rowTeamName = resultTeamName(r);
    const isMyTeam = highlightTeamId != null && String(rowTeamId) === String(highlightTeamId);
    // #3914 (kontrakt-punkt 4): egen-hold-fremhævning, UAFHÆNGIG af
    // filteret ovenfor (highlightTeamId) — den kan være null (intet
    // filter valgt) eller pege på et andet hold end mit eget, og
    // spilleren skal altid kunne se hvor HANS ryttere ligger. Ring i
    // stedet for solid baggrund så den ikke kolliderer visuelt med
    // vinder-/filter-tint (samme --me-ring-token som StandingsPage).
    const isMine = myOwnTeamId != null && String(rowTeamId) === String(myOwnTeamId);
    const rider = resultEntity(r).kind === "rider";
    const why = isMine && rider && rowWhy
      ? rowWhy.forRow({ key: String(r.id), riderId: r.rider_id ?? null, name: riderName(r), rank: r.rank ?? null }) : null;
    return (
    <Fragment key={r.id}>
    <tr
      className={`transition-colors ${isWinner ? "bg-cz-accent/10" : isMyTeam ? "bg-cz-accent/5" : "hover:bg-cz-subtle"}${isMine ? ((isWinner || isMyTeam) ? " cz-me-bar" : " cz-me") : ""}`}
    >
      <td className={`ps-3 pe-1 sm:px-4 ${cell} w-8 sm:w-10 font-mono ${searchable && isMine ? "text-sm font-semibold" : "text-xs"} ${isWinner ? "text-cz-accent-t" : searchable && isMine ? "text-cz-1" : "text-cz-3"}`}>{r.rank ?? "—"}</td>
      <td className={`ps-1 ${searchable ? "pe-1" : "pe-2"} sm:px-2 ${cell}`}>
        <BesideName after={why?.button("name")}><ResultEntityCell row={r} highlightWinner={highlightWinner} isMine={isMine} t={t} moments={moments} stageNumber={stageNumber} raceId={raceId} participationHistory={participationHistory} wrapName={searchable} tightName={whyCol} /></BesideName>
        {searchable ? rider && <NameSubline teamId={rowTeamId} teamName={rowTeamName ?? "—"}
          badge={<>
            {isMine && <YouBadge t={t} line />}
            <BreakawayMarker result={r} t={t} history={participationHistory} />
            {r.rider_id && <StoryTagBadges linked moments={moments} riderId={r.rider_id} stageNumber={stageNumber} t={t} />}
          </>}
          button={showTime ? null : why?.button("under")} /> : showTeamCol && resultEntity(r).kind === "rider" && (
          // #6684 (D-047, ejer-go 15/10): på mobil står holdet under rytteren i
          // stedet for i egen kolonne, så tid og point kan stå uden vandret scroll.
          <span className="mt-0.5 block max-w-[11rem] truncate text-xs text-cz-3 sm:hidden" title={rowTeamName ?? undefined}>
            <TeamLink id={rowTeamId} className="hover:text-cz-accent-t transition-colors">
              {rowTeamName ?? "—"}
            </TeamLink>
          </span>
        )}
      </td>
      {showTeamCol && (
        <td className={`hidden ${wideCell} ps-1 pe-2 sm:px-2 ${cell} text-cz-3 text-xs whitespace-nowrap ${teamText}`}>
          {resultEntity(r).kind === "rider" && (
            // #6384: loft over holdnavnet på mobil, så tid-kolonnen kan stå uden at
            // tabellen scroller; fuldt navn i title.
            <span className={`block max-w-[6.5rem] truncate sm:max-w-none ${teamText}`} title={rowTeamName ?? undefined}>
              <TeamLink id={rowTeamId} className="hover:text-cz-accent-t transition-colors">
                {rowTeamName ?? "—"}
              </TeamLink>
            </span>
          )}
        </td>
      )}
      {showTime && (
        <td className={`ps-1 pe-1.5 sm:px-3 ${cell} text-right text-cz-2 font-mono text-xs whitespace-nowrap tabular-nums`}>
          {searchable ? <span className={`block ${why ? "min-h-[1.125rem] leading-[1.5] @min-[32rem]/results:min-h-0" : ""}`}>{r.finish_time || ""}</span> : r.finish_time || ""}
          {why?.button("time")}
        </td>
      )}
      {showPointsTotal && (
        <td className={`ps-1 pe-3 sm:px-4 ${cell} text-right text-cz-accent-t font-mono text-xs whitespace-nowrap tabular-nums`}>
          {(pointsTotalByRider.get(r.rider_id) ?? 0) > 0
            ? t("detail.passages.points", { count: pointsTotalByRider.get(r.rider_id) })
            : ""}
        </td>
      )}
      {showPoints && (
        <td className={`ps-1 pe-3 sm:px-4 ${cell} text-right text-cz-3 font-mono text-xs whitespace-nowrap tabular-nums`}>
          {(r.points_earned ?? 0) > 0 ? `${formatNumber(r.points_earned)} pt` : ""}
        </td>
      )}
      {whyCol && <td className={`${WHY_COLUMN} py-0! ps-1 pe-3 text-right`}>{why?.button("column")}</td>}
    </tr>
    {why?.line && whyRow(why.line, isMyTeam)}
    </Fragment>
    );
  };
  const dnfRow = (d) => {
    const isMine = myOwnTeamId != null && String(d.team_id) === String(myOwnTeamId);
    const reason = t(`detail.incidents.${ownReasons.get(d.id) ?? d.reasonKey}`);
    const isDns = d.status === "dns";
    const teamName = d.team_name || null;
    const teamLink = teamName && <TeamLink id={d.team_id} className="hover:text-cz-accent-t transition-colors">{teamName}</TeamLink>;
    const why = isMine && rowWhy
      ? rowWhy.forRow({ key: String(d.id), riderId: d.rider_id ?? null, name: d.name ?? "", rank: null, status: isDns ? "dns" : "dnf", reasonKey: ownReasons.get(d.id) ?? d.reasonKey }) : null;
    return (
      <Fragment key={d.id}>
      <tr data-dnf={isDns ? undefined : "true"} data-dns={isDns ? "true" : undefined} className={`hover:bg-cz-subtle transition-colors${isMine ? " cz-me" : ""}`}>
        <td className={`ps-3 pe-1 sm:px-4 ${cell} w-8 sm:w-10 font-mono font-semibold ${searchable && isMine ? "text-2xs text-cz-1" : "text-3xs text-cz-3"}`}
          title={isDns ? t("detail.incidents.dnsTitle") : undefined}>
          {isDns ? t("detail.incidents.dns") : t("detail.incidents.dnf")}
        </td>
        <td className={`ps-1 ${searchable ? "pe-1" : "pe-2"} sm:px-2 ${cell}`}>
          {/* I den smalle tabel er tiden tom ved en udgået, så navn og årsag må bruge dens plads, før de bryder. */}
          <div className={searchable && trailingCols > 1 ? "@max-[32rem]/results:w-[calc(100%+3rem)]" : undefined}>
          <BesideName after={why?.button("name")}><RiderLink id={d.rider_id} className={`cursor-pointer hover:text-cz-accent-t transition-colors block ${searchable ? `${NAME_LINE} ${NAME_TAP} ${nameKeepsLine(d.name, whyCol)}` : ""}`}>
            {searchable ? <span className={isMine ? "font-semibold text-cz-1" : "text-cz-2"}><WrappingName name={d.name || "—"} nation={d.rider?.nationality_code} isMine={isMine} t={t} /></span> : <span className="whitespace-nowrap text-cz-2">
              {d.rider?.nationality_code && (<Flag code={d.rider.nationality_code} className="me-1" />)}
              {d.name || "—"}
              {isMine && <YouBadge t={t} />}
            </span>}
          </RiderLink></BesideName>
          {searchable ? <NameSubline teamId={d.team_id} teamName={showTeamCol ? teamName : null} badge={isMine && <YouBadge t={t} line />} reason={trailingCols > 0 ? reason : null} /> : showTeamCol && teamName && (
            <span className="mt-0.5 block max-w-[11rem] truncate text-xs text-cz-3 sm:hidden" title={teamName}>
              <TeamLink id={d.team_id} className="hover:text-cz-accent-t transition-colors">{teamName}</TeamLink>
            </span>
          )}
          </div>
          {/* Ingen tider eller point (fx Mit hold, når alle dine udgik): knappen står ved årsagen. */}
          {trailingCols === 0 && <span className="mt-0.5 flex items-center justify-between gap-x-2 pe-0.5 text-xs text-cz-3"><span>{reason}</span>{why?.button("out")}</span>}
        </td>
        {showTeamCol && !(searchable && trailingCols > 0) && (
          <td className={`hidden ${wideCell} ps-1 pe-2 sm:px-2 ${cell} text-cz-3 text-xs whitespace-nowrap ${teamText}`}>
            {teamName && (
              <span className={`block max-w-[6.5rem] truncate sm:max-w-none ${teamText}`} title={teamName}>
                {teamLink}
              </span>
            )}
          </td>
        )}
        {trailingCols > 0 && (searchable ? <>
          {/* Hold og årsag deler pladsen fra Hold til sidste tal, så en lang årsag bliver på én linje uden at gøre
              kolonnerne bredere. Kun det længste hold sammen med den længste årsag bryder. */}
          <td colSpan={trailingCols + (showTeamCol ? 1 : 0)} className={`hidden ${wideCell} ps-1 pe-1.5 sm:ps-2 sm:pe-3 ${cell} text-cz-3 text-xs leading-[1.25]`}>
            <span className="flex w-0 min-w-full flex-wrap items-center justify-between gap-x-3">
              {showTeamCol && teamLink}
              <span className="ms-auto text-right">{reason}</span>
            </span>
          </td>
          <td colSpan={trailingCols} className={`@min-[32rem]/results:hidden ps-1 pe-1.5 ${cell} text-right text-xs`}>{why?.button("out")}</td>
        </> : (
          // Aarsagen maa bryde paa telefon, saa den ikke goer tabellen bredere end tidskolonnen (#6684).
          <td colSpan={trailingCols} className={`ps-1 pe-1.5 sm:px-3 ${cell} text-right text-cz-3 text-xs sm:whitespace-nowrap`}>{reason}</td>
        ))}
        {whyCol && <td className={`${WHY_COLUMN} py-0! ps-1 pe-3 text-right`}>{why?.button("column")}</td>}
      </tr>
      {why?.line && whyRow(why.line, false)}
      </Fragment>
    );
  };
  // På telefon ruller hele listen med siden; så står "Skjul" også øverst, ikke kun under sidste rytter.
  // Skjult, når listen ruller i sin egen boks (samme grænse som SCROLLER); ellers er knappen nederst langt væk.
  const hideAtTop = view?.collapsible && expanded && (
    <button type="button" onClick={hideFromTop}
      className="inline-flex min-h-11 items-center gap-0.5 text-xs font-medium text-cz-accent-t hover:underline shrink-0 [@media(min-width:641px)_and_(min-height:600px)]:hidden">
      {t("detail.showLess")}
      <ChevronDownIcon size={13} aria-hidden="true" className="rotate-180" />
    </button>
  );
  const showAllButton = collapsible && (
    <button type="button" onClick={() => setExpanded(!expanded)}
      aria-pressed={expanded}
      // #7778: i v6 (headerControl) får knappen samme 44 px-trykflade på touch som holdfilteret.
      className={`inline-flex items-center gap-0.5 text-xs font-medium text-cz-accent-t hover:underline shrink-0${headerControl ? " [@media(max-width:640px),(pointer:coarse)]:min-h-11" : ""}`}>
      {expanded ? t("detail.showLess") : t("detail.showAll", { count: totalCount })}
      <ChevronDownIcon size={13} aria-hidden="true"
        className={`transition-transform duration-150 ${expanded ? "rotate-180" : ""}`} />
    </button>
  );
  return (
    <Section>
      <SectionHeader
        title={title}
        // #7778: v6 sætter holdfilteret i tabellens hoved (ingen løsreven række over listen).
        action={headerControl
          ? <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-2">{headerControl}{showAllButton}{hideAtTop}</span>
          : showAllButton}
      />
      {/* #7865: står også, når et aktivt Mit hold-valg tømmer listen, så det kan slås fra igen. */}
      {searchable && (allCount > 0 || isFiltering(mineControls.shown)) && (
        <Suspense fallback={<V6ResultsControlsSpace />}>
          <V6ResultsControls state={{ ...mineControls.shown, nation: controls.nation }} onChange={(next) => setLocalControls(mineControls.change(next))} counting={filtering} hasMyTeam={myOwnTeamId != null} shown={totalCount} total={allCount} nations={nations} />
        </Suspense>
      )}
      {totalCount === 0 ? (
        searchable && isFiltering(mineControls.shown) ? <Suspense fallback={null}><V6ResultsNoMatch /></Suspense> : <p className="text-center text-cz-3 text-sm py-6">{t("detail.noResults")}</p>
      ) : (
        <div className={`@container/results ${searchable ? "max-sm:-mx-4 max-sm:last:-mb-4" : ""}`}><div className={`${WRAP} ${searchable ? "max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0" : ""}`}>
          {/* #8501: foldet står top 10 og alle dine ryttere uden lodret rul; kun hele listen ruller i boksen. */}
          <div className={view?.collapsed ? "overflow-x-auto" : SCROLLER}>
            <table data-sort-exempt="Loebsresultat, sorteret paa placering (rank)" className={`w-full text-sm ${tight}`}>
              {(showPoints || showPointsTotal || searchable) && (
                // #3913: kun de to point-kolonner har brug for en overskrift —
                // det er dem der ellers er umulige at kende fra hinanden.
                // Rank/navn/hold/tid er selvforklarende ved deres placering.
                // #7862: i v6 (searchable) har alle kolonner overskrift (wireframe v6c, TASTE).
                <thead>
                  <tr className="text-3xs uppercase tracking-wide text-cz-3">
                    <th className="ps-3 pe-1 sm:px-4 py-1 text-left font-medium" scope="col">{searchable ? t("detail.table.colPos") : ""}</th>
                    <th className="ps-1 pe-2 sm:px-2 py-1 text-left font-medium" scope="col">{searchable ? t(rows[0] && resultEntity(rows[0]).kind !== "rider" ? "detail.table.colTeam" : "detail.table.colRider") : ""}</th>
                    {showTeamCol && <th className={`hidden ${wideCell} ps-1 pe-2 sm:px-2 py-1 text-left font-medium`} scope="col">{searchable ? t("detail.table.colTeam") : ""}</th>}
                    {showTime && <th className="ps-1 pe-1.5 sm:px-3 py-1 text-right font-medium" scope="col">{searchable ? t("detail.table.colTime") : ""}{whyCol && <WhyWidth t={t} className="@min-[32rem]/results:hidden" />}</th>}
                    {showPointsTotal && (
                      <th className={`ps-1 pe-3 sm:px-4 py-1 text-right font-medium whitespace-nowrap ${headBreaks}`} scope="col">
                        <abbr className={`no-underline ${shortHead}`} title={t("detail.table.jerseyPoints")}>{t("detail.table.jerseyPointsShort")}</abbr>
                        <span className={`hidden ${fullHead}`}>{t("detail.table.jerseyPoints")}</span>
                      </th>
                    )}
                    {showPoints && (
                      <th className={`ps-1 pe-3 sm:px-4 py-1 text-right font-medium whitespace-nowrap ${headBreaks}`} scope="col">
                        {/* #6684: kort overskrift paa telefon, saa begge pointkolonner kan staa uden vandret scroll */}
                        <abbr className={`no-underline ${shortHead}`} title={t("detail.table.prizePoints")}>{t("detail.table.prizePointsShort")}</abbr>
                        <span className={`hidden ${fullHead}`}>{t("detail.table.prizePoints")}</span>
                      </th>
                    )}
                    {whyCol && <th className={`${WHY_COLUMN} py-1 ps-1 pe-3`} scope="col"><span className="sr-only">{t("stagePageV2.why.button")}</span><WhyWidth t={t} /></th>}
                  </tr>
                </thead>
              )}
              <tbody className="divide-y divide-cz-border">
                {visibleRows.map(resultRow)}
                {visibleDnfRows.map(dnfRow)}
                {collapsed && dnfCount > 0 && (
                  <tr>
                    <td colSpan={leadCols + trailingCols} className="ps-3 pe-3 sm:px-4 py-2">
                      <button type="button" onClick={() => setExpanded(true)}
                        className="text-xs font-medium text-cz-accent-t hover:underline">
                        {outText}
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
              {(ownCount > 0 || noOwnRiders) && (
                // #8501: "your_day" er målingens navn fra kortet "Din dag", så tallene kan sammenlignes.
                <tbody data-own-rows="" data-race-section="your_day" className="divide-y divide-cz-border border-t border-cz-border">
                  <tr>
                    <th colSpan={allCols} scope="rowgroup" className="bg-cz-subtle ps-3 pe-3 sm:px-4 py-1.5 text-left text-xs font-medium text-cz-2">
                      {isRiderList ? t("stagePageV2.yourDay.yourRiders") : t("detail.teamFilter.mine")}
                    </th>
                  </tr>
                  {view?.ownRows.map(resultRow)}
                  {view?.ownDnfRows.map(dnfRow)}
                  {noOwnRiders && (
                    <tr><td colSpan={allCols} className="ps-3 pe-3 sm:px-4 py-2.5 text-sm text-cz-3">{t("stagePageV2.yourDay.noRiders")}</td></tr>
                  )}
                </tbody>
              )}
            </table>
          </div>
          {view?.collapsible && (
            <button ref={listToggleRef} type="button" onClick={toggleList} aria-expanded={expanded}
              className="flex min-h-11 w-full scroll-mb-24 flex-wrap items-center justify-center gap-x-1 border-t py-1.5 border-cz-border px-3 text-sm font-medium text-cz-1 transition-colors hover:bg-cz-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cz-accent">
              {expanded ? t("detail.showLess") : t("detail.showAll", { count: totalCount })}
              <ChevronDownIcon size={14} aria-hidden="true" className={`transition-transform duration-150 motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`} />
              {/* Hvor mange der udgik, siges også, mens listen er foldet (navnene åbnes med Vis alle). */}
              {!expanded && outText && <span className="basis-full text-xs font-normal text-cz-3">{outText}</span>}
            </button>
          )}
        </div></div>
      )}
    </Section>
  );
}
