// RiderHistoryTab — Historik-fanen (#2000): kompakt tabel over rytterens
// offentlige handelshistorik: Dato | Type-chip | Begivenhed | Beløb.
//
// Datalag: buildRiderHistory-events (auction/transfer/swap + #9117 karriere-
// rækker: akademi, oprykning, frigivelse, sanktion, stop, fri-agent — allerede
// hentet af siden via loadHistory) + auktionsbud fra bid-timelinen (seneste
// auktion). Række-normalisering + sortering i lib/riderHistoryTable.js.
// Afviste/pending forhandlinger er private og findes bevidst ikke i laget.
//
// Token-only. Grid-kolonner spejler handoff-prototypen (84/88/1fr/116 desktop,
// smallere på mobil); type-chippens farve følger prototypens histType-map
// (auktion/transfer = accent, bud/bytte = info).

import { useTranslation } from "react-i18next";
import { buildHistoryRows, historyRowAmount, buildCareerPath } from "../../../lib/riderHistoryTable.js";
import { formatDate, formatNumber } from "../../../lib/intl.js";
import TeamLink from "../../TeamLink";
import { SkeletonLines } from "../../ui/Skeleton.jsx";
import { ExchangeIcon, ChevronRightIcon } from "../../ui/icons/index.jsx";
import { SENTENCE_CASE } from "../../ui/sentenceCase.ts"; // #8816

// #6728: på mobil to linjer pr. række: dato, type og beløb øverst, hele
// hændelsen under i fuld bredde. Før klippede den smalle hændelseskolonne
// teksten ("Regression …"), og "GUARANTEED SALE" var bredere end sin 64/88 px
// kolonne og lå oven i hændelsen. Typekolonnen på desktop er bred nok til det
// længste mærke.
const GRID = "grid grid-cols-[58px_minmax(0,1fr)_78px] sm:grid-cols-[84px_132px_minmax(0,1fr)_116px] gap-x-2.5 gap-y-1 px-4 items-center";
const EVENT_CELL = "col-span-full row-start-2 sm:col-span-1 sm:row-start-auto";
const AMOUNT_CELL = "col-start-3 row-start-1 sm:col-start-auto sm:row-start-auto";

const CHIP_TONE = {
  auction: "text-cz-accent-t",
  bid: "text-cz-info",
  transfer: "text-cz-accent-t",
  swap: "text-cz-info",
  academy: "text-cz-accent-t",
  promotion: "text-cz-success",
  release: "text-cz-2",
  sanction: "text-cz-2",
  retirement: "text-cz-2",
  signing: "text-cz-accent-t",
};

const DATE_OPTS = { day: "2-digit", month: "2-digit", year: "2-digit" };

function chipLabel(kind, row, t) {
  switch (kind) {
    case "auction":
      return row.is_ai_sale ? t("history.auction.labelAi")
        : row.is_guaranteed_sale ? t("history.auction.labelGuaranteed")
        : t("history.auction.labelDefault");
    case "bid": return t("profile.history.chipBid");
    case "transfer": return t("history.transfer.label");
    case "swap": return t("history.swap.label");
    case "academy":
    case "promotion":
    case "release":
    case "sanction":
    case "retirement":
    case "signing":
      return t(`profile.history.chip.${kind}`);
    default: return kind;
  }
}

const AMOUNT_TONE = {
  auction: "text-cz-accent-t",
  bid: "text-cz-2",
  transfer: "text-cz-1",
  swap: "text-cz-2",
  academy: "text-cz-1",
};

// Begivenheds-cellen — genbruger de eksisterende history.*-sætningsfragmenter
// så EN/DA-copy er identisk med den gamle liste (ingen ny tone at reviewe).
function EventCell({ row, t }) {
  const link = (team, fallback) => (
    <TeamLink id={team?.id} tab={undefined} className="font-medium text-cz-1 hover:text-cz-accent-t transition-colors">
      {team?.name || fallback}
    </TeamLink>
  );
  switch (row.kind) {
    case "auction":
      return (
        <>
          {/* #3708: garanteret AI-salg sætter ikke current_bidder_id (winner er
              tom), men er stadig et reelt salg — "AI team" i stedet for det
              generiske "Unknown", som gav indtryk af en datafejl. */}
          {link(row.buyer, row.is_guaranteed_sale ? t("history.auction.buyerFallbackAi") : t("history.auction.buyerFallback"))}
          {/* #6304: køber = sælger (hold byder på egen AI/free-agent-auktion) →
              ingen "won from X"-halvdel, ellers står holdet som vinder over sig selv. */}
          {!(row.seller_is_buyer || (row.seller?.id && row.seller.id === row.buyer?.id)) && (
            <>
              <span className="text-cz-3"> {t("history.auction.wonBy")} </span>
              {/* #9117: ingen sælger-hold = auktion over en fri agent, ikke "Unknown". */}
              {link(row.seller, row.is_ai_sale ? t("history.auction.sellerFallbackAi")
                : row.seller_is_free_agent ? t("profile.history.freeAgentsSeller")
                : t("history.auction.sellerFallback"))}
            </>
          )}
        </>
      );
    case "bid":
      return (
        <>
          {link({ id: row.team_id, name: row.team_name }, t("bids.row.teamFallback"))}
          <span className="text-cz-3"> {t("profile.history.bidBy")}</span>
          {row.is_proxy && <span className="text-cz-3 text-3xs"> · {t("bids.row.autoBidTag")}</span>}
        </>
      );
    case "transfer":
      return (
        <>
          {link(row.buyer, t("history.transfer.buyerFallback"))}
          <span className="text-cz-3"> {t("history.transfer.buys")} </span>
          {link(row.seller, t("history.transfer.sellerFallback"))}
        </>
      );
    case "swap":
      return (
        <>
          {link(row.proposing_team, t("history.swap.teamFallback"))}
          <ExchangeIcon size={12} aria-hidden="true" className="inline-block mx-1 text-cz-3 align-[-1px]" />
          {link(row.receiving_team, t("history.swap.teamFallback"))}
        </>
      );
    case "academy":
      return (
        <>
          {link(row.team, t("history.transfer.buyerFallback"))}
          <span className="text-cz-3"> {t(`profile.history.event.academy.${["intake", "pull", "board_gift"].includes(row.source) ? row.source : "intake"}`)}</span>
        </>
      );
    case "promotion": {
      const known = (sq) => ["junior", "u23", "senior"].includes(sq);
      return (
        <>
          {link(row.team, t("history.transfer.buyerFallback"))}
          <span className="text-cz-3"> {known(row.from_squad) && known(row.to_squad)
            ? t("profile.history.event.promotion", {
                from: t(`profile.history.event.squad.${row.from_squad}`),
                to: t(`profile.history.event.squad.${row.to_squad}`),
              })
            : t("profile.history.event.promotionGeneric")}</span>
        </>
      );
    }
    case "release":
      return (
        <>
          <span className="text-cz-3">{t("profile.history.event.releaseBefore")} </span>
          {link(row.team, t("history.transfer.sellerFallback"))}
          <span className="text-cz-3"> {t("profile.history.event.releaseAfter")}</span>
        </>
      );
    case "sanction":
      // Ejer 4/12: systemfrigivelse efter brud på Financial Fair Play. Rækken må
      // aldrig sige, at holdet selv frigav rytteren.
      return (
        <>
          <span className="text-cz-3">{t("profile.history.event.sanctionBefore")} </span>
          {link(row.team, t("history.transfer.sellerFallback"))}
          <span className="text-cz-3"> {t("profile.history.event.sanctionAfter")}</span>
        </>
      );
    case "retirement":
      return (
        <>
          <span className="text-cz-3">{t("profile.history.event.retirementBefore")} </span>
          {link(row.team, t("history.transfer.sellerFallback"))}
        </>
      );
    case "signing":
      return (
        <>
          {link(row.team, t("history.transfer.buyerFallback"))}
          <span className="text-cz-3"> {t("profile.history.event.signing")}</span>
        </>
      );
    default:
      return null;
  }
}

// #9117: karrierevejen — hold i rækkefølge med datoer og hvordan han kom
// dertil. Mobil: lodret tidslinje; desktop: vandret række der ombrydes.
function CareerPath({ stints, t }) {
  if (!stints.length) return null;
  const date = (d) => (d ? formatDate(d, undefined, DATE_OPTS) : null);
  return (
    <section data-testid="rider-career-path" aria-label={t("profile.history.career.title")}
      className="bg-cz-card border border-cz-border rounded-cz px-4 py-3.5 mb-3">
      <h3 className={`font-mono text-3xs font-bold uppercase tracking-[0.1em] text-cz-3 mb-2.5 ${SENTENCE_CASE}`}>
        {t("profile.history.career.title")}
      </h3>
      <ol className="flex flex-col sm:flex-row sm:flex-wrap gap-y-3">
        {stints.map((s, i) => {
          const isLast = i === stints.length - 1;
          const name = s.state === "free" ? t("profile.history.career.freeAgent")
            : s.state === "retired" ? t("profile.history.career.retired")
            : null;
          const from = date(s.start);
          const to = s.state === "retired" ? null : (s.end ? date(s.end) : t("profile.history.career.now"));
          return (
            <li key={`${s.via}-${s.start ?? "origin"}-${i}`}
              className={`sm:flex-1 sm:min-w-[150px] border-l-2 pl-2.5 pr-2 ${isLast && s.state === "team" ? "border-l-cz-accent" : "border-l-cz-border"}`}>
              <div className={`text-[12.5px] font-semibold leading-snug ${name ? "text-cz-3" : ""}`}>
                {name ?? (
                  <TeamLink id={s.team?.id} tab={undefined} className="text-cz-1 hover:text-cz-accent-t transition-colors">
                    {s.team?.name || (s.ai ? t("history.auction.buyerFallbackAi") : t("history.transfer.buyerFallback"))}
                  </TeamLink>
                )}
              </div>
              {(from || to) && (
                <div className="font-mono tabular-nums text-3xs text-cz-3 mt-0.5 whitespace-nowrap inline-flex items-center gap-1">
                  {from && <span>{from}</span>}
                  {from && to && <ChevronRightIcon size={10} aria-hidden="true" />}
                  {to && <span>{to}</span>}
                </div>
              )}
              <div className="text-2xs text-cz-2 mt-0.5">{t(`profile.history.career.via.${s.via}`)}</div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export default function RiderHistoryTab({ events, bidTimeline }) {
  const { t } = useTranslation("rider");

  // null = fetch undervejs (samme loading-gate som Udvikling-fanen).
  // role="status" gør aria-label gyldig (div uden role er generic, hvor
  // aria-label er prohibited) og annoncerer load-tilstanden for skærmlæsere.
  if (events == null) {
    return (
      <div className="bg-cz-card border border-cz-border rounded-cz p-5" role="status" aria-label={t("profile.history.loading")}>
        <SkeletonLines lines={4} />
      </div>
    );
  }

  // Fetch-fejl må ikke ligne "ingen handelshistorik" (#1338-princippet).
  if (events?.error) {
    return (
      <div className="bg-cz-card border border-cz-border rounded-cz p-5">
        <p className="text-cz-3 text-center py-8">{t("profile.history.loadError")}</p>
      </div>
    );
  }

  const rows = buildHistoryRows({ events, bidTimeline });
  const career = buildCareerPath(rows);
  if (rows.length === 0) {
    return (
      <div className="bg-cz-card border border-cz-border rounded-cz p-5">
        <p className="text-cz-3 text-center py-8">{t("history.empty")}</p>
      </div>
    );
  }

  const th = `font-mono text-3xs font-semibold uppercase tracking-wider text-cz-3 ${SENTENCE_CASE}`;
  return (
    <>
    <CareerPath stints={career} t={t} />
    <div data-testid="rider-transfer-history" className="bg-cz-card border border-cz-border rounded-cz overflow-hidden">
      <div className={`${GRID} py-2 border-b border-cz-border`}>
        <span className={th}>{t("profile.history.table.date")}</span>
        <span className={th}>{t("profile.history.table.type")}</span>
        <span className={`${th} hidden sm:block`}>{t("profile.history.table.event")}</span>
        <span className={`${th} text-right`}>{t("profile.history.table.amount")}</span>
      </div>
      {rows.map((row, i) => {
        const amount = historyRowAmount(row);
        return (
          <div key={`${row.kind}-${row.date}-${i}`} className={`${GRID} py-2.5 ${i > 0 ? "border-t border-cz-border" : ""}`}>
            <span className="font-mono tabular-nums text-2xs text-cz-3 whitespace-nowrap">
              {row.date ? formatDate(row.date, undefined, DATE_OPTS) : t("history.fallbackDash")}
            </span>
            <span className={`inline-flex justify-self-start font-mono text-3xs font-bold uppercase tracking-[0.04em] px-1.5 py-[2px] rounded bg-cz-subtle border border-cz-border whitespace-nowrap ${CHIP_TONE[row.kind] ?? "text-cz-2"} ${SENTENCE_CASE}`}>
              {chipLabel(row.kind, row, t)}
            </span>
            <span className={`text-[12.5px] leading-snug min-w-0 break-words ${EVENT_CELL}`}>
              <EventCell row={row} t={t} />
            </span>
            <span className={`font-mono tabular-nums text-xs font-semibold text-right whitespace-nowrap ${AMOUNT_CELL} ${amount == null ? "text-cz-3" : AMOUNT_TONE[row.kind] ?? "text-cz-2"}`}>
              {amount == null
                ? t("history.fallbackDash")
                : `${row.kind === "swap" && amount > 0 ? "+" : ""}${formatNumber(amount)} CZ$`}
            </span>
          </div>
        );
      })}
    </div>
    </>
  );
}
