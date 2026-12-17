// #3858 (bølge 2 — Race Centre, mockup-kontrakt godkendt 17/8): ét etape-kort
// på sendefladen. Tre tilstande:
//   LIVE     — rødt mærke + seneste film-linje + afspilnings-meter +
//              "Watch live" (guld kun på det første egne løb)
//   UPCOMING — nedtælling + opstillings-status + ghost "Review tactics"
//   FINISHED — top-resultat m. egen rytter fremhævet + secondary "Watch the
//              race film" + ghost "Full result"
//
// Ren præsentation: AL afledning (tilstand, afspilnings-km, podie, egen bedste)
// sker i lib/raceCentre.js og gives ind som props — komponenten regner intet ud.
// Design: hairlines, 5px radius (Card), tabular figures, stroke-ikoner, ingen
// glow/gradient/emoji (docs/design/PAGE_TEMPLATES.md).
//
// #9447 (designgennemgang 17/12): kortet følger de godkendte regler for små
// labels (sætningsstil bag sentence_case_8725, som kittet), mærker (kittets ene
// Badge, #9065) og divisionens navn (divisionLabel, #6514: ingen lang tankestreg).
// Siden giver det første egne livekort guld; andre divisioner får en stille indgang (ejer-valg 1A). "Watch the race film" er secondary.
import { Link } from "react-router";
import {
  Card,
  ProgressMeter,
  PlayIcon,
  ClockIcon,
  FlagIcon,
} from "../ui";
import Badge from "../ui/Badge.tsx";
import { buttonClass } from "../ui/buttonStyles.js";
import { SENTENCE_CASE } from "../ui/sentenceCase.ts";
import { divisionLabel as formatDivisionLabel } from "../../lib/divisionLabel.ts";
import { formatNumber } from "../../lib/intl.js";
import { formatClock24 } from "../../lib/intlLocale.ts";
import { filmKmValue } from "../../lib/stageTimelineKmSpan.ts"; // #6350: "km A-B" for kørte etaper

// Tilstandens mærke: kittets ene Badge. Neutral er standarden (badgeStyles.js);
// kun "kører nu" bærer farve, den røde sendemarkør fra den godkendte kontrakt
// (#3858). Ordet bærer altid betydningen, aldrig farven alene.
const STATE_BADGE = {
  live: { tone: "danger", labelKey: "raceCentre.state.live" },
  upcoming: { tone: "neutral", labelKey: "raceCentre.state.upcoming" },
  finished: { tone: "neutral", labelKey: "raceCentre.state.finished" },
};

// Tidspunktet for etapens slot, altid renderet i København-tid (spillets faste
// slots) — ikke i browserens zone.
function slotTime(scheduledMs, timeZone) {
  if (!Number.isFinite(scheduledMs)) return "";
  return formatClock24(scheduledMs, timeZone);
}

function MetaLine({ children }) {
  return (
    <div className={`mt-1 font-data text-3xs uppercase tracking-widest text-cz-3 tabular-nums ${SENTENCE_CASE}`}>
      {children}
    </div>
  );
}

function PodiumRow({ row, t }) {
  return (
    <li
      className={`flex items-baseline gap-3 border-t border-cz-border py-1.5 first:border-t-0 ${
        row.isOwn ? "text-cz-1" : "text-cz-2"
      }`}
    >
      <span className="w-6 shrink-0 font-data text-2xs font-semibold tabular-nums text-cz-3">
        {row.rank}
      </span>
      <span className={`min-w-0 truncate text-[13.5px] ${row.isOwn ? "font-semibold" : "font-medium"}`}>
        {row.rider_name}
      </span>
      {row.isOwn && (
        <span className={`ms-auto shrink-0 font-data text-3xs font-semibold uppercase tracking-widest text-cz-accent-t ${SENTENCE_CASE}`}>
          {t("raceCentre.card.yourRider")}
        </span>
      )}
    </li>
  );
}

export default function RaceCentreCard({
  card,
  t,
  timeZone,
  filmLine = null,
  playbackPercent = 0,
  countdownLabel = null,
  selection = null,
  podium = [],
  ownBest = null,
  hasFilm = false,
  isPrimaryLive = false,
}) {
  const { raceId, raceName, state, scheduledMs, stageLabel, divisionLabel } = card;
  const stateBadge = STATE_BADGE[state] ?? STATE_BADGE.finished;
  const raceHref = `/races/${raceId}${card.stageNumber ? `?stage=${card.stageNumber}` : ""}`;

  return (
    <Card className="flex flex-col p-4 sm:p-5" borderClass={state === "live" ? "border-cz-danger/40" : "border-cz-border"}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link
            to={raceHref}
            className="block truncate font-display text-[22px] uppercase leading-tight text-cz-1 hover:text-cz-accent-t"
          >
            {raceName}
          </Link>
          <MetaLine>
            {[stageLabel, formatDivisionLabel(divisionLabel), slotTime(scheduledMs, timeZone)].filter(Boolean).join("  ·  ")}
          </MetaLine>
        </div>
        <Badge
          tone={stateBadge.tone}
          icon={state === "live" ? (
            <span aria-hidden="true" className="h-[7px] w-[7px] rounded-full bg-cz-danger ring-[3px] ring-cz-danger/20 motion-safe:animate-pulse" />
          ) : null}
        >
          {t(stateBadge.labelKey)}
        </Badge>
      </div>

      <div className="mt-4 min-h-[64px] flex-1">
        {state === "live" && (
          <>
            {filmLine ? (
              <p className="flex items-baseline gap-3 text-[13.5px] leading-snug text-cz-1">
                <span className="min-w-14 shrink-0 whitespace-nowrap font-data text-2xs tabular-nums text-cz-3">
                  {t("detail.film.km", { value: filmKmValue({ km: filmLine.km, km_span: filmLine.kmSpan }, formatNumber) })}
                </span>
                <span className="min-w-0">{t(`detail.film.event.${filmLine.key}`, filmLine.params)}</span>
              </p>
            ) : (
              <p className="text-[13.5px] leading-snug text-cz-2">{t("raceCentre.card.liveNoFilm")}</p>
            )}
            <ProgressMeter
              className="mt-4"
              value={playbackPercent}
              max={100}
              ariaLabel={t("raceCentre.card.playbackProgress")}
            />
          </>
        )}

        {state === "upcoming" && (
          <>
            <div className="flex items-baseline gap-2">
              <ClockIcon size={14} aria-hidden="true" className="translate-y-0.5 text-cz-3" />
              <span className="font-data text-[20px] font-[650] leading-none tabular-nums text-cz-1">
                {countdownLabel}
              </span>
            </div>
            {/* Opstillings-linjen findes KUN på egne løb: en manager har ingen
                trup i en anden divisions løb, så "status ukendt" ville være
                støj i presse-striben, ikke information. */}
            {card.isOwn && (
              <div className="mt-3 flex items-baseline gap-2 text-[13px] text-cz-2">
                <FlagIcon size={13} aria-hidden="true" className="translate-y-0.5 text-cz-3" />
                {/* #5636: afmeldt hold stiller ikke op (#4306) — vis "Withdrawn"
                    i stedet for "Line-up ready"/"incomplete". Kræver et svar fra
                    selection-endepunktet (samme guard som før), så gæster uden
                    svar stadig ser lineupUnknown. */}
                {selection
                  ? selection.didNotStart
                    ? t("racehub.status.didNotStart")
                    : selection.withdrawn
                    ? t("raceCentre.card.withdrawn")
                    : t(
                      selection.complete ? "raceCentre.card.lineupReady" : "raceCentre.card.lineupIncomplete",
                      { selected: selection.selected, max: selection.max },
                    )
                  : t("raceCentre.card.lineupUnknown")}
              </div>
            )}
          </>
        )}

        {state === "finished" && (
          <>
            {podium.length ? (
              <ul>
                {podium.map((row) => (
                  <PodiumRow key={`${row.rank}-${row.rider_id}`} row={row} t={t} />
                ))}
              </ul>
            ) : (
              <p className="text-[13.5px] leading-snug text-cz-2">{t("raceCentre.card.noResults")}</p>
            )}
            {ownBest && !podium.some((row) => row.isOwn) && (
              <p className={`mt-3 border-t border-cz-border pt-2 font-data text-2xs uppercase tracking-[.08em] tabular-nums text-cz-3 ${SENTENCE_CASE}`}>
                {t("raceCentre.card.yourBest", { rank: ownBest.rank, rider: ownBest.rider_name })}
              </p>
            )}
          </>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-cz-border pt-3">
        {state === "live" && (card.isOwn ? (
          <Link to={raceHref} className={buttonClass({ variant: isPrimaryLive ? "primary" : "secondary", size: "sm" })}>
            <PlayIcon size={14} aria-hidden="true" />
            {t("raceCentre.action.watchLive")}
          </Link>
        ) : (
          <Link to={raceHref} className={buttonClass({ variant: "ghost", size: "sm" })}>
            {t("raceCentre.action.viewRace")}
          </Link>
        ))}
        {state === "upcoming" && (
          <Link to={raceHref} className={buttonClass({ variant: "ghost", size: "sm" })}>
            {t(card.isOwn ? "raceCentre.action.reviewTactics" : "raceCentre.action.viewRace")}
          </Link>
        )}
        {state === "finished" && (
          <>
            <Link to={raceHref} className={buttonClass({ variant: "ghost", size: "sm" })}>
              {t("raceCentre.action.fullResult")}
            </Link>
            {hasFilm && card.isOwn && (
              <Link to={raceHref} className={buttonClass({ variant: "secondary", size: "sm" })}>
                <PlayIcon size={14} aria-hidden="true" />
                {t("raceCentre.action.watchFilm")}
              </Link>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
