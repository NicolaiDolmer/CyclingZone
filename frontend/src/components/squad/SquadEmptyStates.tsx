// #5519: de tomme tilstande på U23 team- og Junior team-siden.
//
// TASTE P6 / fork 4: stroke-ikon, titel som HANDLING, én sætning med et
// konkret faktum, én sekundær sm-knap der fører derhen. Aldrig guld her:
// sidens eneste guld-knap (Set tactics, HANDOFF pkt. 7) kommer først med
// ungdomsløbene.
//
// Calendar og Results viser ungdomsløbene siden #5843 (YouthRacesTab); tom
// tilstand kun når holdet ingen ungdomspulje eller løb har. Standings er tom
// indtil første løb er kørt. Ingen tal, ingen tomme tabeller og intet løfte om
// en dato (TASTE P11), kun hvor man kan følge med: roadmappen.
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { BikeIcon, CalendarIcon, FlagIcon, PodiumIcon } from "../ui/index.js";
import { buttonClass } from "../ui/buttonStyles.js";
import { EmptyState } from "./squadUi.ts";
import type { YouthSquad } from "../../lib/youthSquadPages.ts";
import { hasNoPlace, riderShortage, type YouthSeat } from "./youthJoinModel.ts";
import { youthJoinHref } from "./youthRoutes.ts";

const SECONDARY_SM = `${buttonClass({ variant: "secondary", size: "sm" })} inline-flex`;

export function YouthSquadEmptyState({ squad }: { squad: YouthSquad }) {
  const { t } = useTranslation("squad");
  return (
    <EmptyState
      icon={<BikeIcon size={26} aria-hidden="true" />}
      title={t("empty.squad.title")}
      description={t(`empty.squad.description.${squad}`)}
      action={<Link to="/academy" className={SECONDARY_SM}>{t("empty.squad.action")}</Link>}
    />
  );
}

export type YouthRaceTab = "calendar" | "results" | "standings";

const RACE_ICON: Record<YouthRaceTab, typeof CalendarIcon> = {
  calendar: CalendarIcon,
  results: FlagIcon,
  standings: PodiumIcon,
};

// #5843: noPool = holdet har ingen pulje for truppen. Samme flade og ikon, men
// en tekst der siger hvorfor, så en tom fane kan skelnes fra "ingen løb endnu".
// #8931: onJoin = holdet kan få en gruppe; knappen fører til fanen Deltag i stedet for roadmappen.
// #9955: seat = holdets plads. Mangler truppen ryttere, siger teksten hvor mange; uden onJoin er
// vejen til Deltag et link (siden Ungdomsløb har ikke fanen selv).
export function YouthRacesEmptyState({ squad, tab, noPool = false, seat = null, onJoin }: { squad: YouthSquad; tab: YouthRaceTab; noPool?: boolean; seat?: YouthSeat | null; onJoin?: () => void }) {
  const { t } = useTranslation("squad");
  const Icon = RACE_ICON[tab];
  const shortage = noPool ? riderShortage(seat) : null;
  const action = () => {
    if (noPool && onJoin) return <button type="button" onClick={onJoin} className={SECONDARY_SM}>{t("join.tab")}</button>;
    if (noPool && hasNoPlace(seat)) return <Link to={youthJoinHref(squad)} className={SECONDARY_SM}>{t("join.tab")}</Link>;
    return <Link to="/roadmap" className={SECONDARY_SM}>{t("empty.races.action")}</Link>;
  };
  const noPoolTitle = shortage ? t(shortage.title.key, shortage.title.params ?? {}) : t("youthRaces.noPool.title");
  const noPoolText = [t(`youthRaces.noPool.${squad}`), ...(shortage ? [t(shortage.needs.key, shortage.needs.params ?? {})] : [])].join(" ");
  return (
    <EmptyState
      icon={<Icon size={26} aria-hidden="true" />}
      title={noPool ? noPoolTitle : t("empty.races.title")}
      description={noPool ? noPoolText : t(`empty.races.${tab}.${squad}`)}
      action={action()}
    />
  );
}
