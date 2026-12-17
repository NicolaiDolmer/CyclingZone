import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { fetchActiveOpsNotices, pickNoticeCopy, pickSeasonChangeNotice } from "../lib/opsNotices.js";
import { formatDate } from "../lib/intl.js";
import { Card, ExchangeIcon, TagIcon, CheckIcon, FlagIcon, BikeIcon, BriefcaseIcon, ChevronRightIcon, AlertTriangleIcon, CalendarIcon } from "./ui";
import { minutesToLock } from "../lib/lockWarning7866.ts"; // #7866
import Skeleton from "./ui/Skeleton.jsx";
import Badge from "./ui/Badge.tsx"; // #9447: tælleren er kittets neutrale mærke (ejer 17/12, 2A)
import { buttonClass } from "./ui/buttonStyles.js";

/**
 * "Næste træk" — prioriteret liste over hvad der venter på manageren, samlet
 * øverst på Dashboard (#271 Slice B). Besvarer "hvor skal jeg handle nu?" ét sted.
 *
 * Pending beslutninger kommer fra den kanoniske `useActionSummary`-hook (samme
 * tal som Indbakke "Skal handles"). Tids-pres-auktioner (<1t, hvor jeg deltager)
 * udledes af kalderen og sendes ind, da auktioner bevidst ikke er en del af
 * action-summary'en (se inboxPending.js / useActionSummary.js).
 *
 * Økonomisk risiko og Deadline Day har egne dedikerede bannere på Dashboard og
 * gentages bevidst ikke her.
 *
 * Props:
 * - pending: ventende bud og byttetilbud.
 * - squadSelectionMissingRace: #2288 D1, næste udtagelige løb uden en manuel holdudtagelse endnu, eller null.
 * - notTrainedToday: #2288 D2, dagens trænings-tick er ikke kørt endnu.
 * - boardPlanMissing: #2288 D3, ingen forhandlet bestyrelsesplan endnu.
 * - lockWarnings: #7866, dagens etaper, der låser inden for 30 min og står "Ikke gemt" (useLockWarnings7866).
 * - nowMs: #7866, til minutterne til låsning (gives altid sammen med lockWarnings).
 * - blockingRows: #9447 (ejer 17/12), trup- og seniorstart-advarslerne. Røde og øverst,
 *   fordi de koster en start; kalderen bygger teksten (samme tekster som de gamle bokse).
 * - actionShownAbove: #9447, en rød advarsel står som boks over kortene, eller
 *   tilmeldingskortet viser sin røde fejl; så vises "Intet kræver din handling lige nu" ikke.
 * - contractRow: #9447 (ejer 17/12), kontrakter der udløber ved sæsonskiftet. Neutral og
 *   nederst, fordi fristen er længere væk. Ejer 17/12 aften: under første linje står
 *   forklaringen (hint), og under rækken knappen "Forstået, lad dem udløbe" (onLetExpire),
 *   der lukker rækken for sæsonen som på main (#4387). Række og knap er to trykflader.
 *
 * @param {{
 *   pending: { counts: { transfer_offers: number, swap_offers: number, total: number } },
 *   urgentAuctionCount?: number,
 *   loading?: boolean,
 *   squadSelectionMissingRace?: { id?: string, name?: string } | null,
 *   notTrainedToday?: boolean,
 *   boardPlanMissing?: boolean,
 *   lockWarnings?: Array<{ raceId: string, raceName: string, stageNumber: number | null, isStageRace: boolean, locksAtMs: number }>,
 *   nowMs?: number,
 *   blockingRows?: Array<{ key: string, card: string, label: string, to: string }>,
 *   actionShownAbove?: boolean,
 *   contractRow?: { label: string, to: string, hint?: string, letExpireLabel?: string, onLetExpire?: () => void } | null,
 * }} props
 */
export default function NextActionsCard({
  pending, urgentAuctionCount = 0, loading = false,
  squadSelectionMissingRace = null, notTrainedToday = false, boardPlanMissing = false,
  lockWarnings = [], nowMs = 0, blockingRows = [], contractRow = null, actionShownAbove = false,
}) {
  const { t, i18n } = useTranslation("dashboard");
  const [hasLoaded, setHasLoaded] = useState(!loading);
  useEffect(() => { if (!loading) setHasLoaded(true); }, [loading]);
  const counts = pending?.counts || { transfer_offers: 0, swap_offers: 0, total: 0 };

  // #7153 (ejer 25/10): et aktivt sæsonskifte-banner (ops_notices) står også her,
  // under de ugentlige tider. Samme hentning som RaceControlBanner; fejl = ingen linje.
  const [seasonNotice, setSeasonNotice] = useState(null);
  useEffect(() => {
    let active = true;
    fetchActiveOpsNotices()
      .then((data) => { if (active) setSeasonNotice(pickSeasonChangeNotice(data)); })
      .catch(() => { /* ikke-kritisk: kortet viser blot ikke linjen */ });
    return () => { active = false; };
  }, []);
  const seasonCopy = seasonNotice ? pickNoticeCopy(seasonNotice, i18n.language) : null;

  // #2288 D — mest presserende øverst: holdudtagelse (deadline-følsomt) → ikke
  // trænet i dag (dagligt vindue) → bestyrelsesplan (langsigtet, ingen deadline).
  // #9447 (ejer 17/12): trup- og seniorstart-advarslerne står røde allerøverst, og
  // kontraktfristen neutral nederst. Begge kendes, så snart truppen er hentet, og står
  // derfor uden for pladsholderen: et hængende kald (bestyrelse, indbakke, auktioner)
  // må aldrig skjule en advarsel, der koster en start.
  const blockingItems = blockingRows.map((row) => ({ key: row.key, card: row.card, Icon: AlertTriangleIcon, tone: "danger", label: row.label, to: row.to }));
  const contractItem = contractRow
    ? { key: "contracts", card: "contractWarning", Icon: CalendarIcon, label: contractRow.label, hint: contractRow.hint, to: contractRow.to }
    : null;
  const items = [];
  // #7866 (ejer 5/12): en etape, der låser om højst 30 min uden gemt plan og uden kaptajn, står øverst.
  for (const w of lockWarnings)
    items.push({
      key: `lock-${w.raceId}-${w.stageNumber ?? 1}`, Icon: AlertTriangleIcon, warn: true,
      label: t(w.isStageRace ? "nextActions.lockWarningStage" : "nextActions.lockWarningOneDay", {
        race: w.raceName, stage: w.stageNumber, minutes: minutesToLock(w.locksAtMs, nowMs),
      }),
      to: `/races/${w.raceId}?${w.isStageRace && w.stageNumber ? `stage=${w.stageNumber}&` : ""}tab=tactics`,
    });
  if (squadSelectionMissingRace)
    items.push({
      key: "squadSelection", Icon: FlagIcon,
      label: t("nextActions.squadSelectionMissing", { race: squadSelectionMissingRace.name }),
      to: `/races/${squadSelectionMissingRace.id}#selection`,
    });
  if (notTrainedToday)
    items.push({ key: "training", Icon: BikeIcon, label: t("nextActions.notTrainedToday"), to: "/training" });
  if (boardPlanMissing)
    items.push({ key: "boardPlan", Icon: BriefcaseIcon, label: t("nextActions.boardPlanMissing"), to: "/board" });
  if (counts.transfer_offers > 0)
    items.push({ key: "transfers", Icon: ExchangeIcon, label: t("nextActions.transferOffers", { count: counts.transfer_offers }), to: "/transfers" });
  if (counts.swap_offers > 0)
    items.push({ key: "swaps", Icon: ExchangeIcon, label: t("nextActions.swapOffers", { count: counts.swap_offers }), to: "/transfers" });
  if (urgentAuctionCount > 0)
    items.push({ key: "auctions", Icon: TagIcon, label: t("nextActions.urgentAuctions", { count: urgentAuctionCount }), to: "/auctions" });

  // #6962: næste ugentlige opdateringer (serverens tider, vist i dansk tid).
  const fmtWhen = (iso) => formatDate(iso, /** @type {any} */ (null), {
    timeZone: "Europe/Copenhagen", weekday: "long", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const valueWhen = fmtWhen(pending?.next_updates?.value_update_at);
  const intakeWhen = fmtWhen(pending?.next_updates?.academy_intake_at);

  const busy = loading && !hasLoaded;
  // Pladsen holdes som før (6 rækker á 52 px), også efter indlæsningen, så intet
  // under kortet hopper. Den ledige plads ligger UNDER rækkerne (kontrol 17/12): kommer
  // der færre rækker end pladsholderen viste, rykker kontraktrækken op til dem i stedet
  // for at stå med et hul over sig; kortets højde er den samme.
  const [reserved, setReserved] = useState(busy);
  useEffect(() => { if (busy) setReserved(true); }, [busy]);
  const RESERVE_ROWS = 6;
  const ROW_HEIGHT = 52;
  // Kontraktrækken tæller som én række her, også med forklaring og knap (ejer 17/12 aften):
  // færre pladsholder-rækker ville lade rækkerne skubbe kontraktrækken ned, når de kommer.
  const middleRows = Math.max(1, RESERVE_ROWS - blockingItems.length - (contractItem ? 1 : 0) - 2);
  const count = blockingItems.length + items.length + (contractItem ? 1 : 0);
  // Kontrol af 901a33c2 og b976a32a: står en rød advarsel som boks over kortene (kom den
  // sent på telefon), eller viser tilmeldingskortet sin røde fejl, må kortet ikke samtidig
  // sige, at intet kræver handling.
  const allClear = !busy && count === 0 && !actionShownAbove;

  /** @param {any} item @param {import("react").ReactNode} [extra] */
  const renderRow = (item, extra = null) => (
    <li key={item.key} data-dashboard-card={item.card}>
      <Link
        to={item.to}
        className={`flex min-h-11 items-center gap-3 px-3 py-2 rounded-cz border transition-colors group sm:min-h-0 ${item.tone === "danger"
          ? "bg-cz-danger-bg border-cz-danger/30 hover:border-cz-danger/60"
          : "bg-cz-subtle border-cz-border hover:bg-cz-accent/10 hover:border-cz-accent/30"}`}>
        <item.Icon size={16} aria-hidden="true" className={`shrink-0 ${item.tone === "danger" ? "text-cz-danger" : item.warn ? "text-cz-warning-t" : "text-cz-2"}`} />
        <span className={`text-cz-1 text-sm flex-1 ${item.tone === "danger" ? "font-medium" : ""}`}>
          {/* #9447: den røde farve bærer betydning; skærmlæseren får den som tekst. */}
          {item.tone === "danger" && <span className="sr-only">{t("cards.transfers.needsAction")}: </span>}
          {item.label}
          {item.hint && <span className="block text-[13px] text-cz-2">{item.hint}</span>}
        </span>
        <ChevronRightIcon size={13} className="text-cz-3 group-hover:text-cz-accent-t transition-colors shrink-0" aria-hidden="true" />
      </Link>
      {extra}
    </li>
  );

  return (
    <Card className="p-4">
      {/* #2849 — titlen følger SectionHeader-opskriften (15px/600), ikke den
          14px h2 (`text-sm`) kortet arvede fra før kontrakten (docs/design/
          PAGE_TEMPLATES.md § card meta-label/header). Selve <SectionHeader>
          bruges ikke direkte: højre-slotten her er et antalsbadge, ikke en
          quiet action/uppercase meta-label (SectionHeader's action/meta er
          gensidigt udelukkende og passer ikke badge-formen 1:1). */}
      {/* #9447: min-h-6 holder titlens højde, så den ikke rykker, når tælleren kommer.
          Tælleren er neutral og kantet (ejer 17/12, 2A); guld er forbeholdt de fire steder i TASTE P3. */}
      <div className="mb-4 flex min-h-6 items-center justify-between">
        <h2 className="text-[15px] font-semibold text-cz-1">{t("nextActions.title")}</h2>
        {!busy && count > 0 && (
          <Badge data-testid="next-actions-count">{count}</Badge>
        )}
      </div>

      {blockingItems.length > 0 && (
        <ul data-testid="next-actions-blocking" className="space-y-1.5 mb-1.5">{blockingItems.map((item) => renderRow(item))}</ul>
      )}

      <div data-loading-region="nextActions" aria-busy={busy}
        style={{ minHeight: busy || reserved ? (RESERVE_ROWS - blockingItems.length) * ROW_HEIGHT : undefined }}>
      {busy ? (
        <div aria-hidden="true">
          {Array.from({ length: middleRows }, (_, i) => (
            <div key={i} className="flex flex-col justify-center gap-2" style={{ height: ROW_HEIGHT }}>
              <Skeleton className="h-3 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          ))}
        </div>
      ) : allClear ? (
        <p className="text-cz-3 text-sm flex items-center gap-2">
          <CheckIcon size={14} className="text-cz-success" />
          {t("nextActions.allClear")}
        </p>
      ) : items.length > 0 ? (
        <ul className="space-y-1.5">{items.map((item) => renderRow(item))}</ul>
      ) : null}

      {contractItem && (
        <ul className={busy || items.length > 0 ? "mt-1.5" : undefined}>
          {/* #9447 (ejer 17/12 aften): knappen står under rækken, ikke inde i linket, så
              række og knap er to adskilte trykflader. Samme virkning som main (#4387). */}
          {renderRow(contractItem, contractRow?.onLetExpire && contractRow.letExpireLabel ? (
            <div className="mt-1.5 flex justify-end">
              <button type="button" data-testid="contract-let-expire" onClick={contractRow.onLetExpire}
                className={buttonClass({ variant: "secondary", size: "sm" })}>
                {contractRow.letExpireLabel}
              </button>
            </div>
          ) : null)}
        </ul>
      )}

      {!busy && (seasonCopy || valueWhen || intakeWhen) && (
        <div className="mt-3 space-y-0.5 border-t border-cz-border pt-3 text-xs text-cz-3">
          {seasonCopy && (
            <p data-testid="next-actions-season-change">
              <span className="font-medium text-cz-1">{seasonCopy.title}</span>
              {seasonCopy.body && <span className="block">{seasonCopy.body}</span>}
            </p>
          )}
          {valueWhen && <p>{t("nextActions.nextValueUpdate", { when: valueWhen })}</p>}
          {intakeWhen && <p>{t("nextActions.nextAcademyIntake", { when: intakeWhen })}</p>}
        </div>
      )}
      </div>
    </Card>
  );
}
