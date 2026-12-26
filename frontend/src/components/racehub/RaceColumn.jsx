// Race Hub Fase 1 — ét overlap-løb som kolonne: header + status-chip + udtagne ryttere.
// Ordre-kolonnen åbner den eksisterende rolle-menu; navnet bevarer sin genvej.
// Krydset fjerner. Rute-match + aktuel form pr. rytter. Frosset løb (lineup_locked, #1825)
// vises read-only. Afmeld/deltag i footeren.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { computeColumnStatus, raceDateRangeLabel, raceGameDayLabel, freeRiderCountForColumn } from "../../lib/raceHubLogic.js";
import { partialSquadOutlook, MIN_RACE_ENTRIES } from "../../lib/raceSelectionLogic.js";
import RaceDayOverlapRow from "./RaceDayOverlapRow.jsx";
import { terrainBucket } from "../../lib/stageTerrain.js";
import { ROLE_KEYS, ROLE_KEYS_V3 } from "../../lib/roleHint.js";
import FitBar from "./FitBar.jsx";
import RoleCard from "./RoleCard.jsx";
import TrainNowRiderBadge from "./TrainNowRiderBadge.tsx"; // #6383
import { trainNowLockCopy } from "../training/trainNowClock.ts"; // #7558
import RaceLink from "../RaceLink.jsx";
import { LockIcon, StarIcon, AlertTriangleIcon, InfoIcon, XIcon } from "../ui";
import { SENTENCE_CASE } from "../ui/sentenceCase.ts"; // #9447
import { encodeDrag } from "../../lib/raceHubDnd.js";
import AnchoredPanel from "../ui/AnchoredPanel.tsx";

const STATUS_CLASS = {
  full: "bg-cz-success-bg text-cz-success border-cz-success/30",
  understaffed: "bg-cz-warning-bg text-cz-warning border-cz-warning/40",
  overfull: "bg-cz-danger/10 text-cz-danger border-cz-danger/40",
  withdrawn: "bg-cz-subtle text-cz-3 border-cz-border",
  locked: "bg-cz-subtle text-cz-2 border-cz-border",
  // #6740: samme advarsels-tone som "mangler ryttere": en konsekvens, ikke en fejl.
  didNotStart: "bg-cz-warning-bg text-cz-warning border-cz-warning/40",
};
// #2376: freeRole tilføjet — badge-label slår op i "selection.freeRole" (samme
// opslagssti som de øvrige roller i udtagelses-panelet).
const ROLE_KEY = { captain: "captain", sprint_captain: "sprintCaptain", hunter: "hunter", free_role: "freeRole" };

const RIDER_GRID = "grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,.75fr)_minmax(0,.55fr)_1.5rem] items-center gap-1 px-3";
// #9483: Bevar navnebredden og krydsets placering. På telefon er trykfladen 44 px:
// 8 px går til venstre ind i mellemrummet, og 12 px går til højre ind i kortets indryk.
// Den når aldrig ud over kortet, så WebKit ikke måler et overløb. Knappens højde udvider rækken.
const REMOVE_BUTTON = "inline-flex w-6 justify-self-start items-center justify-center text-cz-3 hover:text-cz-danger disabled:opacity-50 [@media(max-width:640px),(pointer:coarse)]:min-h-11 [@media(max-width:640px),(pointer:coarse)]:w-11 [@media(max-width:640px),(pointer:coarse)]:-ms-2 [@media(max-width:640px),(pointer:coarse)]:ps-2 [@media(max-width:640px),(pointer:coarse)]:pe-3";

// #6740: en udtaget rytter der er skadet starter ikke (raceRunner fjerner ham ved start).
// Mærket står ved navnet i både den låste og den redigerbare række, så manageren ser det
// før start — Friis 16/10 så kun en rask rytter med fatigue 1.
function InjuredBadge({ label }) {
  return (
    <span data-testid="race-rider-injured"
      className={`mt-0.5 inline-block text-3xs uppercase tracking-wide px-1.5 py-px rounded-full border border-cz-danger/40 text-cz-danger ${SENTENCE_CASE}`}>
      {label}
    </span>
  );
}

// #5930: both row states use the same existing payload values. Reserving the
  // grid cells also keep unavailable values under the correct heading.
function RiderNumbers({ rider }) {
  return (
    <>
      <span data-testid="race-rider-match" className="inline-flex min-w-0 justify-end">
        <FitBar score={rider.suitability} showBar={false} />
      </span>
      <span data-testid="race-rider-form" className="min-w-0 text-right text-2xs font-data tabular-nums text-cz-2">
        {rider.form ?? "—"}
      </span>
    </>
  );
}

// #2819: dataTour sættes kun på brættets FØRSTE kolonne, så onboarding-touren
// på /races har et stabilt anker at pege på (samme "kun første række"-mønster som
// AuctionsPage's data-tour="auctions-bid-input").
export default function RaceColumn({ column, onRemoveRider, onClearSelection, onToggleWithdraw, onSetRole, busy, onDropRider, raceV3Enabled = false, paybackFormPoints = null, dataTour, boardState = null, roster = [], bindingMap = null, overlaps = [], clashes = [], onFocusRace, flash = false, clearedDraft = false, countInjuredAsMissing = false }) {
  const { t, i18n } = useTranslation("races");
  const [roleMenuFor, setRoleMenuFor] = useState(null);
  const [dragOver, setDragOver] = useState(false); // #1925: kolonne-drop-zone
  const selectedIds = column.selection?.rider_ids || [];
  const ridersById = new Map(column.riders.map((r) => [r.id, r]));
  // #3102 PR 2: formplanens konsekvenser vist DÉR hvor udtagelsen sker — hvem
  // topper netop her, og hvem betaler payback her. Navne slås op i rosteret;
  // en plan for en rytter der ikke længere er i truppen vises ikke.
  const nameOf = (id) => ridersById.get(id)?.name ?? null;
  const peakNames = (column.peakRiderIds || []).map(nameOf).filter(Boolean);
  const paybackNames = (column.paybackRiders || []).map((p) => nameOf(p.riderId)).filter(Boolean);
  const locked = !!column.lineup_locked;
  // #6740: startet, men holdet kom ikke med i feltet (fjernet ved start, under gulvet).
  // Afmeldt har forrang (#4306); begge viser en note i stedet for en "låst" trup.
  // did_not_start VINDER over withdrawn: serveren sætter begge for et hold der blev
  // fjernet ved start og frigivet med en did_not_start-afmelding (#6740).
  const didNotStart = locked && !!column.did_not_start;
  const inactive = !!column.withdrawn || didNotStart;
  // #6383: ryttere der har trænet i dag (Train now) er afgjort for dette løb: grånet,
  // kan hverken fjernes eller trækkes — samme regel som udtagelsespanelet (#6139).
  const trainNowIds = new Set(column.trainNowLock?.riderIds ?? []);
  // #7558: badge-teksten følger dagen trykket skete (flerdagsrace viser gårsdagens lås).
  const trainNowRiderLabel = trainNowLockCopy(t, column.trainNowLock?.pressedAt, i18n.language).rider;
  // S5: profil-bevidste rolle-hints. primaryProfileType = løbets dominerende terræn
  // (backend); mangler det (gamle løb) → terrainBucket defaulter til "flat".
  const bucket = terrainBucket(column.primaryProfileType);
  // #2376: rolle-kort-udvalget er v3-gated — free_role dukker kun op når
  // race_engine_v3_scoring er ON (prop fra board'et, læst af distribution-svaret).
  const roleKeys = raceV3Enabled ? ROLE_KEYS_V3 : ROLE_KEYS;
  const orderLabel = (role) => role === "sprint_captain"
    ? t("racehub.role.sprintCaptain")
    : role === "co_captain" ? t("racehub.role.coCaptain") // #7239
    : role === "luxury_helper" ? t("racehub.role.luxuryHelper") // #5982
    : role ? t(`selection.${ROLE_KEY[role]}`) : t("racehub.column.helperOrder");
  const roleOf = (id) => {
    const s = column.selection;
    if (!s) return null;
    if (id === s.captain_id) return "captain";
    if (id === s.sprint_captain_id) return "sprint_captain";
    if (s.co_captain_id != null && id === s.co_captain_id) return "co_captain"; // #7239
    if (s.luxury_helper_id != null && id === s.luxury_helper_id) return "luxury_helper"; // #5982
    if (id === s.hunter_id) return "hunter";
    if (s.free_role_ids?.includes(id)) return "free_role";
    return null;
  };
  // #2195 -> #4193 -> #4296. HISTORIK, laes den foer du roerer maerkatet igen.
  // #4193 (24/8) FJERNEDE loebsdags-spaendet fra kortet fordi det loej: spaendet var
  // stoerre end de dage loebet faktisk bandt (La Corsa dei Due Mari stod som "Loebsdag
  // 10-28" men bandt 7 af de 19), og spillerne planlagde efter det.
  // #4217 (25/8, ejer-direktiv) gjorde bindingWindow.days til et sammenhaengende
  // start..end. Dermed DOEDE praemissen for #4193: spaendet ER nu de bundne dage.
  // #4296 bringer derfor tallet tilbage ved siden af datoerne. Begge akser vises,
  // som PLANNING_CENTER_RULES kap. 3 kraever ("en flade der kun viser den ene lyver
  // om den anden"). Ryger spaend-bindingen nogensinde tilbage til en dag-MAENGDE,
  // skal dette maerkat fjernes igen.
  const raceDayLabel = raceDateRangeLabel({
    startMs: column.window?.start,
    endMs: column.window?.end,
    locale: i18n.language,
  });
  // #4296 (Refs #4193): løbsdags-spændet er sandt igen siden #4217 gjorde
  // bindingWindow.days til et sammenhængende start..end. DISPLAY-tallet kommer
  // her UDELUKKENDE fra game_day/game_day_end (aldrig bindingWindow) - se hård
  // invariant i raceHubLogic.js.
  const gameDayLabel = raceGameDayLabel({
    start: column.game_day, end: column.game_day_end, t,
  });
  // #4306 fix (Refs #4306): withdrawn skal have FORRANG over locked. Et hold der
  // afmeldte sig FØR et etapeløb startede skal blive ved med at vise "afmeldt"
  // efter etape 1 er kørt - lineup_locked er sand for HELE løbet uafhængigt af
  // holdets egen withdrawn-status, så den gamle rækkefølge lod "locked" overtrumfe
  // "withdrawn" fra og med etape 1.
  // #6740: en skadet udtaget rytter tæller ikke med: motoren fjerner ham ved start.
  const fitSelected = selectedIds.filter((id) => !ridersById.get(id)?.injured).length;
  // Den nye planlægningsside tæller skadede fra overalt (#8419), så tavlen må ikke sige 6/6, hvor listen
  // siger 5/6. For mange ryttere er stadig for mange, også når en af dem er skadet.
  const counted = countInjuredAsMissing && column.counts.selected <= (column.size?.max ?? Infinity) ? fitSelected : column.counts.selected;
  const status = didNotStart
    ? { kind: "didNotStart" }
    : column.withdrawn
    ? { kind: "withdrawn", selected: column.counts.selected, target: column.counts.target }
    : locked
    ? { kind: "locked" }
    : computeColumnStatus({ selected: counted, target: column.counts.target, max: column.size?.max, withdrawn: column.withdrawn });
  const statusLabel = status.kind === "locked" || status.kind === "didNotStart"
    ? t(`racehub.status.${status.kind}`)
    : t(`racehub.status.${status.kind}`, { selected: status.selected, target: status.target });
  // #4295: gulvet (6 udtagne for at stille op) skal stå HER og ikke kun i løbssidens panel
  // — brættet er hvor dagens udtagelse faktisk foregår. Samme rene regel som panelet
  // (partialSquadOutlook), så de to flader ikke kan sige hver sit om samme løb. Kun
  // konsekvensen vises her; "assistenten fylder pladserne" er allerede dækket af
  // status-chippens tal, og kolonnen er for smal til begge.
  const outlook = column.withdrawn ? null : partialSquadOutlook({
    selected: fitSelected,
    injured: selectedIds.length - fitSelected,
    free: freeRiderCountForColumn({ column, roster, bindingMap }),
    fieldMax: column.size?.max,
    raceLive: locked,
  });
  const willNotStart = !clearedDraft && outlook?.kind === "willNotStart" ? outlook : null;
  // #6740 regel B: skade efter udtagelsen, holdet starter med færre end gulvet.
  const startsShort = outlook?.kind === "startsShort" ? outlook : null;

  // #1925: kolonnen er en drop-zone — slip en rytter her for at tilføje/flytte ham hertil.
  // Frosne/afmeldte løb tager ikke imod drops (forælderen validerer også via dropAction).
  const acceptsDrop = !locked && !column.withdrawn;
  return (
    <div
      id={`race-col-${column.id}`}
      tabIndex={-1}
      data-tour={dataTour}
      className={`border rounded-cz bg-cz-card flex flex-col transition-colors ${
        dragOver && acceptsDrop ? "border-cz-accent" : flash ? "border-cz-2" : "border-cz-border"
      }`}
      onDragOver={acceptsDrop ? (e) => { e.preventDefault(); setDragOver(true); } : undefined}
      onDragLeave={() => setDragOver(false)}
      onDrop={acceptsDrop ? (e) => { e.preventDefault(); setDragOver(false); onDropRider?.(e.dataTransfer.getData("text/plain")); } : undefined}
    >
      {/* #3187: hele headeren var kun DELVIST klikbar — kun titel-teksten var et
          <Link>, mens "Løbsdag N", etape/klasse-linjen og status-chippen var almindelig
          tekst i en ikke-interaktiv <div> (Clarity: 129 dødeklik på 6 min, størst
          koncentration i appen). Headeren er nu ÉT hit-target (ægte <a> via RaceLink,
          ikke onClick på en div), så tastatur-fokus + Enter virker som på ethvert
          andet link. Kroppen nedenfor (rytterrækker, roller, fjern, afmeld) forbliver sin
          egen interaktive flade — den var aldrig død, så den er urørt. */}
      <RaceLink
        id={column.id}
        state={{ from: "board", ...boardState }}
        data-testid="race-column-open"
        aria-label={t("racehub.column.openRace", { name: column.name })}
        className="group block p-3 border-b border-cz-border cursor-pointer transition-colors hover:bg-cz-subtle/60"
      >
        <div className="flex items-start justify-between gap-2">
          <span className="text-sm font-semibold text-cz-1 transition-colors group-hover:text-cz-accent-t">{column.name}</span>
          {locked && <LockIcon size={13} className="text-cz-3 mt-0.5 shrink-0" aria-hidden="true" />}
        </div>
        <p className="text-2xs text-cz-3 mt-0.5">
          {gameDayLabel && (
            <span className="text-cz-2 font-medium tabular-nums">{gameDayLabel}</span>
          )}
          {gameDayLabel && raceDayLabel && " · "}
          {raceDayLabel}
          {" · "}
          {column.race_type === "stage_race" ? t("raceType.stages", { count: column.stages }) : t("raceType.oneDay")}
          <span className="hidden sm:inline"> · {t(`classOption.${column.race_class}`)}</span>
        </p>
        <span className={`inline-block mt-2 text-3xs uppercase tracking-wide px-2 py-0.5 rounded-full border ${STATUS_CLASS[status.kind]} ${SENTENCE_CASE}`}>
          {statusLabel}
        </span>
        {/* Konsekvens, ikke fejl: text-cz-warning som "mangler ryttere"-chippen, aldrig
            text-cz-danger — en delvis trup er stadig lovlig at gemme. */}
        {/* #9504: kun den nye side. Kolonnen er ryddet i kladden, og et Gem husker det. */}
        {clearedDraft && !inactive && (
          <p data-testid="column-cleared" className="mt-1.5 text-3xs text-cz-warning">
            {t("selection.clearedOutcome", { count: 1 })}
          </p>
        )}
        {willNotStart && (
          <p data-testid="column-will-not-start" className="mt-1.5 text-3xs text-cz-warning">
            {t("selection.willNotStartShort", willNotStart)}
          </p>
        )}
        {startsShort && (
          <p data-testid="column-starts-short" className="mt-1.5 text-3xs text-cz-warning">
            {t("selection.startsShortShort", startsShort)}
          </p>
        )}
        {/* #3102 PR 2: peaks/payback fra formplanen, synligt hvor udtagelsen sker. */}
        {/* #6740: et løb holdet ikke kører, har ingen form-top eller payback at vise. */}
        {!inactive && peakNames.length > 0 && (
          <p className="mt-1.5 flex items-start gap-1 text-3xs text-cz-accent-t">
            <StarIcon size={12} aria-hidden="true" className="mt-px shrink-0" />
            <span>{t("racehub.column.peaksHere", { names: peakNames.join(", ") })}</span>
          </p>
        )}
        {!inactive && paybackNames.length > 0 && (
          <p className="mt-1 flex items-start gap-1 text-3xs text-cz-warning">
            <AlertTriangleIcon size={12} aria-hidden="true" className="mt-px shrink-0" />
            <span>
              {paybackFormPoints != null
                ? t("racehub.column.paybackHere", { names: paybackNames.join(", "), points: paybackFormPoints })
                : t("racehub.column.paybackHereNoPoints", { names: paybackNames.join(", ") })}
            </span>
          </p>
        )}
      </RaceLink>

      {/* #4296: et afmeldt løb binder ingenting (Rod A, #1823) - overlap-raekken
          rendres derfor aldrig for withdrawn kolonner, selvom spændet stadig står
          i meta-linjen ovenfor (det er en kendsgerning om løbet). */}
      {!inactive && (
        <RaceDayOverlapRow
          overlaps={overlaps}
          clashes={clashes}
          ridersById={ridersById}
          onFocusRace={onFocusRace}
        />
      )}

      {!inactive && (
        <>
          <p data-testid="race-number-explanation" className="px-3 py-2 text-2xs text-cz-3 border-b border-cz-border">
            {t("racehub.column.numbersExplanation")}
          </p>
          <div data-testid="race-number-headings" className={`${RIDER_GRID} py-2 text-2xs font-medium text-cz-3 border-b border-cz-border`}>
            <span className="min-w-0">{t("racehub.column.riderHeading")}</span>
            <span className="min-w-0">{t("racehub.column.orderHeading")}</span>
            <span className="min-w-0 text-right">{t("racehub.column.routeMatchHeading")}</span>
            <span className="min-w-0 text-right">{t("racehub.column.currentFormHeading")}</span>
            <span aria-hidden="true" />
          </div>
        </>
      )}

      {didNotStart ? (
        // #6740: holdet kørte ikke. Ingen trup at vise som "låst", ingen tal der lyver.
        <div data-testid="column-did-not-start" className="flex-1 flex items-start gap-2 px-3 py-4 text-xs text-cz-warning">
          <AlertTriangleIcon size={14} className="shrink-0 mt-px" aria-hidden="true" />
          <span>{t("racehub.column.didNotStartNote", { min: MIN_RACE_ENTRIES })}</span>
        </div>
      ) : column.withdrawn ? (
        // #4306 (ejer-direktiv 27/8, Refs #4306): withdrawn har FORRANG over locked -
        // et hold der afmeldte sig FØR løbsstart skal blive ved med at vise denne note
        // gennem hele afviklingen, ikke kun frem til etape 1. lineup_locked er sand for
        // HELE løbet uafhængigt af holdets egen withdrawn-status (se status-precedence
        // ovenfor), så denne gren skal ligge FØR "locked"-grenen, ikke efter.
        <div className="flex-1 flex items-start gap-2 px-3 py-4 text-xs text-cz-3">
          <InfoIcon size={14} className="shrink-0 mt-px" aria-hidden="true" />
          <span>{t("racehub.column.withdrawnNote")}</span>
        </div>
      ) : locked ? (
        <div className="py-1 flex-1">
          {selectedIds.map((id) => {
            const r = ridersById.get(id);
            if (!r) return null;
            const role = roleOf(id);
            const trainedToday = trainNowIds.has(id);
            return (
              <div key={id} className={`${RIDER_GRID} py-1.5 ${trainedToday ? "opacity-60" : ""}`}>
                <span className="min-w-0">
                  <span data-testid="race-rider-name" className="block truncate text-xs text-cz-1">{r.name}</span>
                  {r.injured && <InjuredBadge label={t("selection.injured")} />}
                  {trainedToday && <TrainNowRiderBadge label={trainNowRiderLabel} />}
                </span>
                <span data-testid="race-rider-order" className={`min-w-0 wrap-break-word text-2xs ${role ? "text-cz-accent-t" : "text-cz-2"}`}>{orderLabel(role)}</span>
                <RiderNumbers rider={r} />
                  {/* #2637: en igangværende trup er ellers helt read-only, men fjernelse
                      skal ALTID være muligt (fx en rytter der bliver skadet midt i et
                      etapeløb) - kun tilføjelse er frosset. Backend accepterer en ren
                      fjernelse (ingen nye ryttere) selv når stages_completed>0. */}
                  <button type="button" onClick={() => onRemoveRider(column.id, id)} disabled={busy || trainedToday}
                    aria-label={t("racehub.column.remove")}
                    className={REMOVE_BUTTON}>
                    <XIcon size={14} aria-hidden="true" />
                  </button>
              </div>
            );
          })}
          <p className="px-3 py-2 text-3xs text-cz-3">{t("racehub.lineupLocked.note")}</p>
        </div>
      ) : (
        <div className="py-1 flex-1">
          {selectedIds.length > 0 && <p className="px-3 pt-1 pb-0.5 text-3xs text-cz-3">{t("racehub.role.hint")}</p>}
          {selectedIds.map((id) => {
            const r = ridersById.get(id);
            if (!r) return null;
            const role = roleOf(id);
            const trainedToday = trainNowIds.has(id);
            return (
              <div key={id} className="relative">
                {/* #1925: rækken kan trækkes til et andet løb (flyt) eller til puljen (fjern).
                    #6383: ikke en rytter der har trænet i dag (Train now) — han er afgjort. */}
                <div className={`${RIDER_GRID} py-1.5 hover:bg-cz-subtle ${trainedToday ? "opacity-60" : ""}`}
                  draggable={!busy && !trainedToday}
                  onDragStart={(e) => e.dataTransfer.setData("text/plain", encodeDrag({ riderId: id, fromRaceId: column.id }))}>
                  {/* #1919: rolle-tildeling lå skjult bag rytter-navnet uden nogen affordance
                      (Clarity: dead-clicks fordi navnet ikke så interaktivt ud). Chevron +
                      aria-haspopup + hover-farve gør nu tydeligt at navnet åbner rolle-menuen. */}
                  <button type="button" onClick={() => setRoleMenuFor(roleMenuFor === id ? null : id)} disabled={busy}
                    aria-haspopup="menu" aria-expanded={roleMenuFor === id}
                    className="group/role text-left min-w-0 disabled:opacity-50">
                    <span data-testid="race-rider-name" className="block truncate text-xs text-cz-1 transition-colors group-hover/role:text-cz-accent-t">{r.name}</span>
                    {r.injured && <InjuredBadge label={t("selection.injured")} />}
                    {trainedToday && <TrainNowRiderBadge label={trainNowRiderLabel} />}
                  </button>
                  <button type="button" data-testid="race-rider-order"
                    aria-label={t("racehub.column.editOrder", { name: r.name, order: orderLabel(role) })}
                    aria-haspopup="menu" aria-expanded={roleMenuFor === id}
                    onClick={() => setRoleMenuFor(roleMenuFor === id ? null : id)} disabled={busy}
                    className={`min-w-0 min-h-11 wrap-break-word text-left text-2xs hover:text-cz-accent-t disabled:opacity-50 ${role ? "text-cz-accent-t" : "text-cz-2"}`}>
                    {orderLabel(role)}
                  </button>
                  <RiderNumbers rider={r} />
                    <button type="button" onClick={() => onRemoveRider(column.id, id)} disabled={busy || trainedToday}
                      aria-label={t("racehub.column.remove")}
                      className={REMOVE_BUTTON}>
                      <XIcon size={14} aria-hidden="true" />
                    </button>
                </div>
                {roleMenuFor === id && (
                  <AnchoredPanel className="absolute z-dropdown right-3 mt-0.5 bg-cz-elevated border border-cz-border rounded-cz shadow-overlay p-2 w-76 max-w-[calc(100vw-2rem)]">
                    <div className="grid grid-cols-2 gap-1.5">
                      {roleKeys.map((opt) => (
                        <RoleCard key={opt} role={opt}
                          active={role === opt || (opt === "rider" && !role)}
                          terrainBucket={bucket}
                          profileType={column.primaryProfileType}
                          finaleType={column.primaryFinaleType}
                          disabled={busy}
                          onClick={() => { onSetRole(column.id, id, opt); setRoleMenuFor(null); }} />
                      ))}
                    </div>
                  </AnchoredPanel>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="p-2 border-t border-cz-border flex items-center justify-between gap-2">
        {/* #3428: "Ryd udtagelse" manglede pr. løb — kun fjern pr. rytter fandtes. Kun kladde-
            operation (samme mønster som fjern og "Ryd dag"): rammer ikke serveren før Gem. */}
        {!locked && !column.withdrawn && selectedIds.length > 0 ? (
          <button type="button" onClick={() => onClearSelection?.(column.id)} disabled={busy}
            className="text-xs text-cz-3 hover:text-cz-danger disabled:opacity-40 disabled:cursor-not-allowed">
            {t("racehub.column.clearSelection")}
          </button>
        ) : <span />}
        {/* #6740: holdet blev fjernet ved start; der er intet at afmelde eller gen-deltage i. */}
        {didNotStart ? <span /> : (
          <button type="button" onClick={() => onToggleWithdraw(column.id, !column.withdrawn)} disabled={busy || locked}
            className="text-xs text-cz-3 hover:text-cz-1 disabled:opacity-40 disabled:cursor-not-allowed">
            {column.withdrawn ? t("racehub.column.reenter") : t("racehub.column.withdraw")}
          </button>
        )}
      </div>
    </div>
  );
}
