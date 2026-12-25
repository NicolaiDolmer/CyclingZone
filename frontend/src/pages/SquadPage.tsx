// SquadPage: U23 team- og Junior team-siden (#5519, roadbook-løftet "U23 team
// and junior team become real squads").
//
// Bygget efter den ejer-godkendte hi-fi 2/9 (docs/design/youth-tiers/HANDOFF.md,
// artboard 3a + 3c): to Klubhus-menupunkter efter My Team, og "all three squad
// pages share the My Team template". T2 (docs/design/PAGE_TEMPLATES.md): samme
// 1600px-container, samme PageHeader, samme meta-linje, samme underline-faner og
// samme DataTable som My Team. Ingen egen bredde, radius eller typografi.
//
// Faner (HANDOFF pkt. 2): Squad · Calendar · Results · Standings · Development.
//   • Squad og Development viser ægte data: truppen afgøres server-side
//     (GET /api/youth-squads → effectiveSquad), visningen er My Teams.
//   • Calendar og Results viser holdets ungdomsløb (YouthRacesTab, #5843);
//     tom tilstand kun når holdet ingen ungdomspulje/løb har. Standings er tom
//     indtil det første løb er kørt (TASTE P11).
//
// Bag kontakten youth_squad_pages: slukket svarer serveren 409, og siden sender
// videre til My Team, så en gammel URL aldrig viser en halv side.
//
// #5631 (spillere i beta-forummet 24/9: "I would also like the U23 and Junior
// tabs to be the same as the 'My Team' tab"):
//   • Squad-fanen har My Teams to kolonne-tilstande (Overview / Abilities).
//   • Stats-fanen er My Teams egen (TeamStatsTab), på truppens ryttere.
//   • Standings viser holdets ungdomsgruppe (GET /api/rankings/youth/standings),
//     og er tom indtil det første ungdomsløb er kørt.
//   • Development har én linje om hvad fanen viser.
//
// #8931 (bag kontakten youth_join): et hold uden plads i truppens gruppe får fanen "Join" først
// og åben. Løbsvalget ("Enter races / Train only") er der som før, undtagen mens holdet venter i
// køen. Fanen vælges én gang, når siden vises, så et sent svar ikke skifter indhold under manageren.
// Slukket er siden som før.
//
// Hard rule 31: nye frontend-filer skrives i .ts/.tsx.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useLocation, useParams, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { useScouting } from "../lib/useScouting.js";
import { useTitlesTabCounts } from "../lib/useTitlesTabCounts.ts"; // #9447
import { TabCount } from "../components/ui/Tabs.jsx";
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear.js";
import { getRiderMarketValue } from "../lib/marketValues.js";
import { formatNumber } from "../lib/intl.js";
import { isYouthSquad, type YouthSquad } from "../lib/youthSquadPages.ts";
import { HeroStats, PageLoader } from "../components/ui/index.js";
import { buttonClass } from "../components/ui/buttonStyles.js";
import TeamDevelopmentTab from "../components/TeamDevelopmentTab.jsx";
import TeamStatsTab from "../components/TeamStatsTab.jsx";
import { ErrorState, PageHeader, Tab, TabList, Tabs } from "../components/squad/squadUi.ts";
import { useYouthSquad } from "../components/squad/useYouthSquad.ts";
import YouthSquadTable from "../components/squad/YouthSquadTable.tsx";
import YouthStandingsTab from "../components/squad/YouthStandingsTab.tsx";
import { YouthSquadEmptyState } from "../components/squad/SquadEmptyStates.tsx";
import YouthRacesTab from "../components/squad/YouthRacesTab.tsx";
import { YouthRaceOptOutControl, YouthRaceOptOutError, YouthRaceOptOutNote } from "../components/squad/YouthRaceOptOut.tsx";
import { useYouthRaceOptOut } from "../components/squad/YouthRaceOptOutState.ts";
import YouthJoinTab from "../components/squad/YouthJoinTab.tsx";
import { useYouthSeat } from "../data/useYouthSeat.ts";
import { canChooseRaces, hasNoPlace, joinView } from "../components/squad/youthJoinModel.ts";
import { shortRaceDay } from "../lib/shortRaceDay.ts";

type SquadTabKey = "join" | "squad" | "calendar" | "results" | "standings" | "development" | "stats";
// HANDOFF-rækkefølgen (#5519) + Stats sidst, efter Development som på My Team.
const TAB_ORDER: SquadTabKey[] = ["squad", "calendar", "results", "standings", "development", "stats"];
const asTab = (key: string | null) => (key === "join" ? "join" : TAB_ORDER.find((k) => k === key) ?? null);

export default function SquadPage() {
  const { squad } = useParams();
  if (!isYouthSquad(squad)) return <Navigate to="/team" replace />;
  // key: skift mellem U23 og Junior nulstiller fane og data.
  return <YouthSquadView key={squad} squad={squad} />;
}

function YouthSquadView({ squad }: { squad: YouthSquad }) {
  const { t, i18n } = useTranslation("squad");
  const { t: tTeam } = useTranslation("team");
  const titlesTabCounts = useTitlesTabCounts();
  const scouting = useScouting();
  const seasonYear = useActiveSeasonYear();
  const { status, team, riders, cap, reload } = useYouthSquad(squad);
  // Med fanen Deltag står et valg i adressen (?tab=, som på My Team), så "tilbage" fra en rytter lander samme sted.
  const [params, setParams] = useSearchParams();
  const [stateTab, setStateTab] = useState<SquadTabKey | null>(null);
  const pickedTab = asTab(params.get("tab")) ?? stateTab;
  const [firstTab, setFirstTab] = useState<"join" | "squad" | null>(null);
  const [joining, setJoining] = useState(false);
  // #5944: løbsvalget; et gemt skift genindlæser kalenderen (racesVersion).
  const [racesVersion, setRacesVersion] = useState(0);
  const bumpRaces = useCallback(() => setRacesVersion((v) => v + 1), []);
  // Løbsvalget og pladsen hænger sammen: et skift i det ene genindlæser det andet.
  const { seat, reload: reloadSeat, ...join } = useYouthSeat(squad, bumpRaces);
  const onOptOutSaved = useCallback(() => { bumpRaces(); void reloadSeat(); }, [bumpRaces, reloadSeat]);
  const optOut = useYouthRaceOptOut(squad, onOptOutSaved);
  const { reload: reloadOptOut } = optOut;
  const { act } = join;
  const onJoinAct = useCallback(async (action: "join" | "withdraw") => {
    setJoining(true);
    try {
      await act(action);
      await reloadOptOut();
    } finally {
      setJoining(false);
    }
  }, [act, reloadOptOut]);
  const joinOpen = (pickedTab ?? firstTab) === "join";
  const joinTab = useMemo(() => joinView(seat, {
    withdrawn: join.withdrawn,
    open: joinOpen,
    day: (iso, endsSentence) => shortRaceDay(iso, i18n.language, { endsSentence }),
  }), [seat, join.withdrawn, joinOpen, i18n.language]);
  // Er siden først vist, går den aldrig tilbage til at vente på pladsen.
  const shown = status !== "loading" && (firstTab !== null || !join.holdPage);
  if (shown && firstTab === null) setFirstTab(joinTab ? "join" : "squad");
  const wanted = pickedTab ?? firstTab ?? "squad";
  const tab: SquadTabKey = wanted === "join" && !joinTab ? "squad" : wanted;
  // Adressen vinder over stateTab, så et valg skal stå dér, når den allerede nævner en fane.
  const tabInUrl = params.has("tab");
  const writeTab = useCallback((next: SquadTabKey) => {
    setParams((prev) => { const to = new URLSearchParams(prev); to.set("tab", next); return to; }, { replace: true });
  }, [setParams]);
  const setTab = (next: SquadTabKey) => { if (joinTab || tabInUrl) writeTab(next); else setStateTab(next); };
  // Kom Deltag til, mens manageren var på en anden fane, skal "tilbage" lande dér og ikke på Deltag.
  const cameLate = joinTab !== null && firstTab === "squad" && !tabInUrl;
  // Er manageren på vej til en anden side, står den allerede i adressen og må ikke overskrives.
  const { pathname } = useLocation();
  useEffect(() => { if (cameLate && window.location.pathname === pathname) writeTab(tab); }, [cameLate, tab, writeTab, pathname]);
  // Giver køen pladsen, mens siden er åben, har serveren også skiftet holdet til Kør løb.
  const seatStatus = seat?.status;
  const lastStatus = useRef(seatStatus);
  useEffect(() => {
    if (lastStatus.current === "waiting" && seatStatus === "seated") { bumpRaces(); void reloadOptOut(); }
    lastStatus.current = seatStatus;
  }, [seatStatus, bumpRaces, reloadOptOut]);
  // Er løbsvalget først vist, forsvinder det ikke, mens pladsen hentes.
  const [optOutSeen, setOptOutSeen] = useState(false);
  const showOptOut = shown && optOut.status === "ready" && (optOutSeen || !join.pending) && canChooseRaces(seat);
  if (showOptOut && !optOutSeen) setOptOutSeen(true);
  const optOutControl = (variant: "header" | "mobile") => showOptOut && (
    <YouthRaceOptOutControl variant={variant} trainOnly={optOut.trainOnly} saving={optOut.saving}
      onChange={(mode) => { void optOut.setMode(mode); }} />
  );

  // Er Deltag tændt, ventes der kort på pladsen. Kommer svaret senere, kommer fanen, men siden skifter ikke.
  if (!shown) return <PageLoader />;
  if (status === "disabled") return <Navigate to="/team" replace />;

  const title = team?.name
    ? t(`page.title.${squad}`, { team: team.name })
    : t(`page.fallbackTitle.${squad}`);

  const totalSalary = riders.reduce((sum, r) => sum + (Number(r.salary) || 0), 0);
  const totalValue = riders.reduce((sum, r) => sum + getRiderMarketValue(r), 0);

  const tabLabel: Record<SquadTabKey, string> = {
    join: t("join.tab"),
    squad: tTeam("tabs.squad", { count: riders.length }),
    calendar: t("tabs.calendar"),
    results: t("tabs.results"),
    standings: t("tabs.standings"),
    development: tTeam("tabs.development"),
    stats: tTeam("tabs.stats"),
  };

  return (
    <div className="max-w-[1600px] mx-auto" data-testid={`squad-page-${squad}`}>
      <PageHeader title={title} subtitle={t(`page.subtitle.${squad}`)} actions={optOutControl("header")} />

      {status === "error" ? (
        <ErrorState
          title={t("error.title")}
          description={t("error.description")}
          action={
            <button type="button" onClick={() => { void reload(); }}
              className={buttonClass({ variant: "secondary", size: "sm" })}>
              {t("error.retry")}
            </button>
          }
        />
      ) : (
        <>
          {/* #8278 (rettelse 8): samme HeroStats som My Team (TeamPage.jsx).
              #5631: truppens loft (SQUAD_CAPS, live siden #5626) vises altid,
              også ved en tom trup (0/12); løn og trupværdi kun når der er
              ryttere at summere. */}
          <HeroStats
            flush
            className="-mt-2 mb-5 border-t border-cz-border pt-4"
            items={[
              { label: t("page.stats.riders"), value: `${riders.length}/${cap}` },
              ...(riders.length > 0
                ? [
                    { label: tTeam("page.stats.salaryPerSeason"), value: formatNumber(totalSalary) },
                    { label: t("page.stats.squadValue"), value: formatNumber(totalValue) },
                  ]
                : []),
            ]}
          />

          {optOutControl("mobile")}
          {optOut.saveError && <YouthRaceOptOutError message={t("optOut.saveError")} />}
          {showOptOut && optOut.trainOnly && !hasNoPlace(seat) && !joining && (
            <YouthRaceOptOutNote squad={squad} effectiveFromDay={optOut.effectiveFromDay} />
          )}

          <Tabs value={tab} onChange={(next) => setTab(next as SquadTabKey)} className="mb-5">
            <TabList label={t("tabs.ariaLabel")}>
              {(joinTab ? ["join" as const, ...TAB_ORDER] : TAB_ORDER).map((key) => (
                <Tab key={key} value={key}>
                  {/* #9447: bag titles_tabcounts_9447 står antallet dæmpet mod truploftet. */}
                  {key === "squad" && titlesTabCounts
                    ? <>{tTeam("tabs.squadName")}<TabCount value={`${riders.length}/${cap}`} muted /></>
                    : tabLabel[key]}
                </Tab>
              ))}
            </TabList>
          </Tabs>

          {!joinTab && join.failed && <YouthRaceOptOutError message={t(`join.failed.${join.failed}`)} />}
          {tab === "join" && joinTab && seat && (
            <YouthJoinTab seat={seat} view={joinTab} saving={join.saving} failed={join.failed} onAct={onJoinAct} />
          )}
          {tab === "squad" && (
            <>
              {/* #5519/#5519-beta: spørgsmål 23/9 ("only academy riders appear
                  on U23/Junior") — seniorryttere bliver IKKE flyttet automatisk
                  ved aldersovergang, kun manager-initieret Move squad gør det.
                  Samme stil som development.hint. Vises altid, også tom trup. */}
              <p className="mb-3 text-[13px] text-cz-2">{t("page.seniorsStayHint")}</p>
              {riders.length === 0
                ? <YouthSquadEmptyState squad={squad} />
                : <YouthSquadTable riders={riders} scouting={scouting} seasonYear={seasonYear} label={tabLabel.squad} />}
            </>
          )}
          {tab === "development" && (riders.length === 0
            ? <YouthSquadEmptyState squad={squad} />
            : (
              <div>
                <p className="mb-3 text-[13px] text-cz-2">{t("development.hint")}</p>
                <TeamDevelopmentTab riders={riders} scouting={scouting} seasonYear={seasonYear} />
              </div>
            ))}
          {tab === "stats" && (riders.length === 0
            ? <YouthSquadEmptyState squad={squad} />
            : <TeamStatsTab riders={riders} />)}
          {tab === "standings" && <YouthStandingsTab squad={squad} myTeamId={team?.id ?? null} />}
          {(tab === "calendar" || tab === "results") && (
            <YouthRacesTab key={racesVersion} squad={squad} tab={tab} trainOnly={optOut.trainOnly}
              onJoin={joinTab && hasNoPlace(seat) ? () => setTab("join") : undefined} />
          )}
        </>
      )}
    </div>
  );
}
