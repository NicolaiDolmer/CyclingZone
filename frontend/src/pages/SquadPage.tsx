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
// Hard rule 31: nye frontend-filer skrives i .ts/.tsx.
import { useCallback, useState } from "react";
import { Navigate, useParams } from "react-router";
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

type SquadTabKey = "squad" | "calendar" | "results" | "standings" | "development" | "stats";
// HANDOFF-rækkefølgen (#5519) + Stats sidst, efter Development som på My Team.
const TAB_ORDER: SquadTabKey[] = ["squad", "calendar", "results", "standings", "development", "stats"];

export default function SquadPage() {
  const { squad } = useParams();
  if (!isYouthSquad(squad)) return <Navigate to="/team" replace />;
  // key: skift mellem U23 og Junior nulstiller fane og data.
  return <YouthSquadView key={squad} squad={squad} />;
}

function YouthSquadView({ squad }: { squad: YouthSquad }) {
  const { t } = useTranslation("squad");
  const { t: tTeam } = useTranslation("team");
  const titlesTabCounts = useTitlesTabCounts();
  const scouting = useScouting();
  const seasonYear = useActiveSeasonYear();
  const { status, team, riders, cap, reload } = useYouthSquad(squad);
  const [tab, setTab] = useState<SquadTabKey>("squad");
  // #5944: løbsvalget; et gemt skift genindlæser kalenderen (racesVersion).
  const [racesVersion, setRacesVersion] = useState(0);
  const bumpRaces = useCallback(() => setRacesVersion((v) => v + 1), []);
  const optOut = useYouthRaceOptOut(squad, bumpRaces);
  const optOutControl = (variant: "header" | "mobile") => optOut.status === "ready" && (
    <YouthRaceOptOutControl variant={variant} trainOnly={optOut.trainOnly} saving={optOut.saving}
      onChange={(mode) => { void optOut.setMode(mode); }} />
  );

  if (status === "loading") return <PageLoader />;
  if (status === "disabled") return <Navigate to="/team" replace />;

  const title = team?.name
    ? t(`page.title.${squad}`, { team: team.name })
    : t(`page.fallbackTitle.${squad}`);

  const totalSalary = riders.reduce((sum, r) => sum + (Number(r.salary) || 0), 0);
  const totalValue = riders.reduce((sum, r) => sum + getRiderMarketValue(r), 0);

  const tabLabel: Record<SquadTabKey, string> = {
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
          {optOut.status === "ready" && optOut.trainOnly && (
            <YouthRaceOptOutNote squad={squad} effectiveFromDay={optOut.effectiveFromDay} />
          )}

          <Tabs value={tab} onChange={(next) => setTab(next as SquadTabKey)} className="mb-5">
            <TabList label={t("tabs.ariaLabel")}>
              {TAB_ORDER.map((key) => (
                <Tab key={key} value={key}>
                  {/* #9447: bag titles_tabcounts_9447 står antallet dæmpet mod truploftet. */}
                  {key === "squad" && titlesTabCounts
                    ? <>{tTeam("tabs.squadName")}<TabCount value={`${riders.length}/${cap}`} muted /></>
                    : tabLabel[key]}
                </Tab>
              ))}
            </TabList>
          </Tabs>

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
            <YouthRacesTab key={racesVersion} squad={squad} tab={tab} trainOnly={optOut.trainOnly} />
          )}
        </>
      )}
    </div>
  );
}
