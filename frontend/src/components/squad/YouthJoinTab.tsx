// #8931: fanen "Deltag" på U23 team- og Junior team-siden (ejerens valg 23/12, forslag 2).
//
// Første fane og åben, så længe holdet ikke har en plads, og til det har kørt sit første løb.
// Venstre: svaret, den ene knap og løbene. Højre: rivalerne, eller vejene til flere ryttere.
// Hvad der vises i hver tilstand, står i youthJoinModel.ts.
import { useEffect, useRef, type ReactNode } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { AcademyIcon, ChevronRightIcon, ExchangeIcon, GavelIcon, Section } from "../ui/index.js";
import { buttonClass } from "../ui/buttonStyles.js";
import { formatClock24 } from "../../lib/intlLocale.ts";
import { shortRaceDay } from "../../lib/shortRaceDay.ts";
import RiderNameCell from "../rider/RiderNameCell";
import { SectionAction, SectionHeader, TeamLink } from "./squadUi.ts";
import { youthRacesHref } from "./youthRoutes.ts";
import { listedRaces, showsGroup, waysToFind, type FindWay, type JoinView, type YouthSeat } from "./youthJoinModel.ts";
import type { SeatAction } from "../../data/useYouthSeat.ts";

const PRIMARY = `${buttonClass({ variant: "primary", size: "sm" })} mt-4 max-sm:w-full`;
const SECONDARY = `${buttonClass({ variant: "secondary", size: "sm" })} mt-4 max-sm:w-full`;
const ROW = "flex items-baseline justify-between gap-3 py-2.5 text-[13px]";
const WAY_ICON: Record<FindWay["kind"], typeof AcademyIcon> = {
  junior: ExchangeIcon, u23: ExchangeIcon, senior: ExchangeIcon, academy: AcademyIcon, auctions: GavelIcon,
};

interface Props {
  seat: YouthSeat;
  view: JoinView;
  saving: boolean;
  failed: SeatAction | null;
  onAct: (action: SeatAction) => Promise<void>;
}

export default function YouthJoinTab({ seat, view, saving, failed, onAct }: Props) {
  const { t } = useTranslation("squad");
  const heading = useRef<HTMLHeadingElement>(null);
  const acted = useRef(false);
  const races = listedRaces(seat);
  const missesRiders = view.kind === "short" || seat.waitingFor === "riders";

  // Knappen skifter eller forsvinder efter et tryk: flyt fokus til det nye svar, så det også læses højt.
  useEffect(() => {
    if (acted.current) heading.current?.focus();
    acted.current = false;
  }, [view.kind]);

  const act = (action: SeatAction) => {
    acted.current = true;
    void onAct(action);
  };

  return (
    <div data-testid="youth-join" data-state={view.kind} className="grid items-start gap-[14px] lg:grid-cols-[1.55fr_1fr]">
      <Section>
        <h2 ref={heading} tabIndex={-1} className="text-[15px] font-semibold text-cz-1 outline-none">{t(view.title.key, view.title.params ?? {})}</h2>
        {view.text.map((sentences, i) => (
          <p key={sentences[0].key} className={`${i === 0 ? "mt-1" : "mt-2"} max-w-prose text-[13px] text-cz-2`}>
            {sentences.map((s) => t(s.key, s.params ?? {})).join(" ")}
          </p>
        ))}

        {view.action === "join" && (
          <button type="button" disabled={saving} onClick={() => act("join")} className={PRIMARY}>{t("join.action.join")}</button>
        )}
        {view.action === "withdraw" && (
          <button type="button" disabled={saving} onClick={() => act("withdraw")} className={SECONDARY}>{t("join.action.withdraw")}</button>
        )}
        {view.action === "pick" && <Link to={`/races/${races[0].id}?tab=team`} className={PRIMARY}>{t("join.action.pick")}</Link>}
        {failed && <p role="alert" className="mt-3 text-[13px] text-cz-danger">{t(`join.failed.${failed}`)}</p>}

        {races.length > 0 && (
          <SubList title={t(view.kind === "waiting" ? "join.races.after" : "join.races.next")}>
            {races.map((race) => <RaceRow key={race.id} race={race} />)}
          </SubList>
        )}
        {missesRiders && seat.unavailable.length > 0 && (
          <SubList title={t("join.unavailable.title")}>
            {seat.unavailable.map((rider) => (
              <li key={rider.id} className={ROW}>
                <RiderNameCell id={rider.id} name={rider.name} wrap className="text-cz-1 hover:underline" />
                <span className="text-right text-cz-2">
                  {rider.reason === "leaving" ? t("join.unavailable.leaving") : t(`join.unavailable.tooOld.${seat.squad}`)}
                </span>
              </li>
            ))}
          </SubList>
        )}
      </Section>

      {missesRiders && <FindRiders seat={seat} />}
      {seat.group && showsGroup(seat) && <Rivals squad={seat.squad} group={seat.group} />}
    </div>
  );
}

function SubList({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-5 border-t border-cz-border pt-4">
      <h3 className="text-[13px] font-semibold text-cz-1">{title}</h3>
      <ul className="divide-y divide-cz-border">{children}</ul>
    </div>
  );
}

function RaceRow({ race }: { race: YouthSeat["nextRaces"][number] }) {
  const { t, i18n } = useTranslation("squad");
  const when = `${shortRaceDay(race.startsAt, i18n.language)} ${formatClock24(race.startsAt)}`;
  return (
    <li className={ROW}>
      <Link to={`/races/${race.id}`} className="min-w-0 text-cz-1 hover:underline">{race.name}</Link>
      <span className="shrink-0 text-right font-data text-xs tabular-nums text-cz-2">
        {race.stages > 1 ? `${when} · ${t("join.races.stages", { count: race.stages })}` : when}
      </span>
    </li>
  );
}

function Rivals({ squad, group }: { squad: YouthSeat["squad"]; group: NonNullable<YouthSeat["group"]> }) {
  const { t } = useTranslation("squad");
  return (
    <Section>
      <SectionHeader
        title={t("join.rivals.title", { group: group.letter ?? group.name ?? "" })}
        action={<SectionAction as={Link} to={youthRacesHref(squad, group.id)}>{t("join.rivals.see")}</SectionAction>}
      />
      {group.rivals.length === 0
        ? <p className="text-[13px] text-cz-2">{t("join.rivals.none")}</p>
        : (
          <ol className="divide-y divide-cz-border">
            {group.rivals.map((team, i) => (
              <li key={team.id} className="flex items-baseline gap-3 py-2.5 text-[13px]">
                <span aria-hidden="true" className="w-5 text-right font-data tabular-nums text-cz-3">{i + 1}</span>
                <TeamLink id={team.id} className="min-w-0 text-cz-1 hover:underline">{team.name}</TeamLink>
              </li>
            ))}
          </ol>
        )}
    </Section>
  );
}

function FindRiders({ seat }: { seat: YouthSeat }) {
  const { t } = useTranslation("squad");
  const label = (way: FindWay) => {
    if (way.kind === "auctions") return { title: t(`join.find.auctions.${seat.squad}`), meta: t(`join.find.auctionsMeta.${seat.squad}`) };
    if (way.kind === "academy") return { title: t("join.find.academy"), meta: t("join.find.academyMeta", { count: way.count }) };
    return { title: t(`join.find.move.${way.kind}`), meta: t(`join.find.moveMeta.${seat.squad}`, { count: way.count }) };
  };
  return (
    <Section>
      <SectionHeader title={t("join.find.title")} />
      <ul className="divide-y divide-cz-border">
        {waysToFind(seat).map((way) => {
          const Icon = WAY_ICON[way.kind];
          const { title, meta } = label(way);
          return (
            <li key={way.kind}>
              <Link to={way.to} className="flex min-h-11 items-center gap-3 py-2.5 hover:underline">
                <Icon size={16} aria-hidden="true" className="shrink-0 text-cz-3" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-cz-1">{title}</span>
                  <span className="block text-xs text-cz-2">{meta}</span>
                </span>
                <ChevronRightIcon size={13} aria-hidden="true" className="shrink-0 text-cz-3" />
              </Link>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
