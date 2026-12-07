// AcademyPage — Akademi (#1308, UX-rework #2796, udgave A #8081).
//
// Siden er udgave A (AcademyV2: overblik + faner Ugens optag, Dine talenter,
// Akademi-regnskab, Profil og alder). Kontakten academy_page_v2_8081 er fjernet
// (#9235, ejer 7/12); den gamle side (sektioner + det gamle regnskabskort) er slettet.
// Denne fil ejer data (useAcademy), handlingerne (signér/afvis/hent) og
// intake-kortet, som AcademyV2 tegner via renderIntakeCard.
//
// #6155 (ejer 4/10 + 9/11, #7932): der findes intet akademihold. En rytter hører
// kun til senior, U23 eller junior, og de to ungdomstrupper har deres egne sider
// (youth_squad_pages). Flyt og fyring sker på rytterprofilen (RiderManageActions).
//
// #2796 (Discord 22/7): intake- og gradueringskortene bruger de samme
// primitiver som resten af appen (NationCell, RiderTypeBadge, Card, Button,
// EmptyState, PageLoader).
//
// Flag-gated: siden er kun tilgængelig via nav når enabled=true (se Layout.jsx).
// Hvis nogen alligevel navigerer hertil med flag slukket, vises en graceful
// "coming soon"-state — men KUN når flaget faktisk er slukket, ikke ved en
// backend-fejl (#2796: en 500'er viste før "Akademiet kommer snart").

import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { useAcademy } from "../lib/useAcademy.js";
import NationCell from "../components/rider/NationCell.jsx";
import RiderTypeBadge from "../components/rider/RiderTypeBadge.jsx";
import PotentialEstimate, { PotentialLabel } from "../components/rider/PotentialEstimate.tsx"; // #8543
import { potentialViewOf } from "../lib/potentialEstimateDisplay.ts"; // #8543
import {
  Card, Button, EmptyState, PageLoader, ErrorState, PageHeader,
} from "../components/ui";
import { getRiderMarketValue } from "../lib/marketValues.js";
import { formatNumber } from "../lib/intl.js";
import { ageForSeason, getRiderAge } from "../lib/riderAge.js";
import { useActiveSeasonYear } from "../hooks/useActiveSeasonYear.js";
import { buttonClass } from "../components/ui/buttonStyles.js";
import { academyLandingSquad, academyTargetSquad, SQUAD_CAPS } from "../lib/squadCaps.ts"; // #5568, #6155
import { ABILITY_KEYS, ABILITY_SHORT, flattenAbilities } from "../lib/abilities.js"; // #6666
import { riderOverallRating } from "../lib/riderRating.js";
import { statPlateStyle } from "../lib/statColor.js";
// #8081: udgave A (overblik + faner); permanent siden #9235.
import AcademyV2 from "../components/academy-v2/AcademyV2.tsx";
import I18nReadyGate from "../components/I18nReadyGate.jsx";

// #5844: academy_intake.source for bestyrelsens gave-kuld (backend academyIntakeSource.js).
const BOARD_GIFT_SOURCE = "board_gift";
// #6155: kun kandidater hentet med knappen har en symbolsk startværdi.
const PULL_SOURCE = "pull";

// #2796: var hardkodet Intl.NumberFormat("en-US") midt på en side der ellers
// bruger den locale-bevidste formatNumber — en dansk bruger så "45,000 CZ$" i
// løn-kolonnen og "45.000 CZ$" i headeren på samme skærm.
function formatMoney(n) {
  if (n == null) return "–";
  return formatNumber(Math.round(Number(n)), { maximumFractionDigits: 0 });
}

// #6666 punkt 1: en hentet kandidat viser sine NUVÆRENDE evner (backend sender
// kun registrets evne-felter, aldrig potentiale). Kortet viser rating-pladen i
// hans egen rolle + hans tre stærkeste evner; hele profilen ses efter underskrift.
function pullCandidateAbilities(item) {
  if (!item?.rider_derived_abilities) return null;
  const flat = flattenAbilities({ ...item.rider, rider_derived_abilities: item.rider_derived_abilities });
  const top = ABILITY_KEYS
    .map((key) => ({ key, value: flat[key] }))
    .filter((a) => Number.isFinite(a.value))
    .sort((a, b) => b.value - a.value)
    .slice(0, 3);
  const rating = riderOverallRating(flat);
  if (top.length === 0 && !Number.isFinite(rating)) return null;
  return { rating: Number.isFinite(rating) ? rating : null, top };
}

function daysUntil(deadline) {
  if (!deadline) return null;
  const ms = new Date(deadline).getTime() - Date.now();
  return Math.ceil(ms / 86_400_000);
}

export default function AcademyPage() {
  const { t } = useTranslation(["academy", "academyV2"]);
  // #3071: sæson-referenceår til alders-visning (intake) — se riderAge.js.
  const seasonYear = useActiveSeasonYear();
  const {
    enabled, squads, intake, balance, clubCapacity, seniorCount, seniorMax, seniorLanding,
    intakePull, loading, error, signCandidate, rejectCandidate,
    pullIntake, academyProfile, saveProfile, roster, refresh,
  } = useAcademy();
  // #5844: bestyrelsens gave-kuld ("A thank-you from the board") vises i sin
  // egen sektion og tæller IKKE med i ugens optag: pull-knappen afgøres kun af
  // de normale tilbud, så gaven aldrig skjuler ugens hentning.
  const giftIntake = useMemo(() => (intake ?? []).filter((i) => i.source === BOARD_GIFT_SOURCE), [intake]);
  const regularIntake = useMemo(() => (intake ?? []).filter((i) => i.source !== BOARD_GIFT_SOURCE), [intake]);

  // Per-kandidat in-flight state + fejlbeskeder.
  const [actionState, setActionState] = useState({}); // { [riderId]: "signing"|"rejecting"|null }
  const [actionErrors, setActionErrors] = useState({}); // { [riderId]: string | null }

  // #3550: pull-knappens egen in-flight/fejl-state (ikke per-kandidat).
  const [pullBusy, setPullBusy] = useState(false);
  const [pullError, setPullError] = useState(null);

  // #5568: pladserne tælles PR. UNGDOMSTRUP (U23 / junior) mod squadCaps.ts.
  // #6155: en kandidat spærres kun, når ALLE de trupper han kan lande i er fulde
  // (academyLandingSquad: fuld juniortrup → U23, når han er ung nok og der er plads).
  const squadCounts = { u23: squads?.u23?.used ?? null, junior: squads?.junior?.used ?? null };

  // #6155: kun signeringens fejl er tilbage; flyt/fyr sker på rytterprofilen.
  function mapActionError(err) {
    if (err === "club_roster_full") return t("clubFull");
    if (err === "academy_full") return t("error.academyFull");
    if (err === "not_offered") return t("error.notOffered");
    // #2796: begge faldt før igennem til den generiske besked (+ Sentry-500).
    if (err === "insufficient_balance") return t("error.insufficientBalance");
    // #6264: signing-fee ville bruge penge låst i auktionsbud.
    if (err === "insufficient_available_balance") return t("error.insufficientAvailableBalance");
    if (err === "already_assigned") return t("error.alreadyAssigned");
    // #4213: stale tilbud — rytteren er i mellemtiden ejet af et andet hold.
    if (err === "rider_owned") return t("error.riderOwned");
    return t("error.generic");
  }

  async function handleSign(riderId) {
    setActionState(prev => ({ ...prev, [riderId]: "signing" }));
    setActionErrors(prev => ({ ...prev, [riderId]: null }));
    const result = await signCandidate(riderId);
    if (!result.ok) {
      setActionErrors(prev => ({ ...prev, [riderId]: mapActionError(result.error) }));
    }
    setActionState(prev => ({ ...prev, [riderId]: null }));
  }

  async function handleReject(riderId) {
    setActionState(prev => ({ ...prev, [riderId]: "rejecting" }));
    setActionErrors(prev => ({ ...prev, [riderId]: null }));
    const result = await rejectCandidate(riderId);
    if (!result.ok) {
      setActionErrors(prev => ({ ...prev, [riderId]: mapActionError(result.error) }));
    }
    setActionState(prev => ({ ...prev, [riderId]: null }));
  }

  // #3550: hent ugens akademi-kuld (pull-intake).
  async function handlePullIntake() {
    setPullBusy(true);
    setPullError(null);
    const result = await pullIntake();
    if (!result.ok) {
      setPullError(t("intakePull.errorFailed"));
    }
    setPullBusy(false);
  }

  // Loading — PageLoader reserverer højde (#1794 CLS).
  if (loading) return <PageLoader label={t("title")} />;

  // #2796: en backend-fejl efterlod `enabled` false og ramte derfor "kommer
  // snart"-grenen nedenfor — spilleren fik at vide at featuren ikke fandtes.
  // Fejl vises nu som fejl; "kommer snart" er forbeholdt et slukket flag.
  // #2849 bølge 6: Academy stod på den editoriale 38px-header uden at være på
  // ejer-godkendelseslisten for editorial-headers (kun Klub/ScoutingCentral/
  // SeasonPlanner) — bragt til T1's kanoniske PageHeader (docs/design/PAGE_TEMPLATES.md).
  // #3454: fejl-/disabled-staterne er selv læse-tunge (en enkelt besked), men
  // deler containerbredde med sidens hovedindhold nedenfor, så bredden ikke
  // hopper når en fejl løses ved retry — samme mønster som RidersPage's
  // fejl-gren.
  if (error) {
    return (
      <div className="max-w-[1600px] mx-auto">
        <PageHeader title={t("title")} />
        <ErrorState title={t("error.loadTitle")} description={t("error.loadBody")} />
      </div>
    );
  }

  // Flag slukket
  if (!enabled) {
    return (
      <div className="max-w-[1600px] mx-auto">
        <PageHeader title={t("title")} />
        {/* #4628 (TASTE fork 4): en tom tilstand uden vej videre er et fund —
            EmptyState kraever nu `action` (#4625). */}
        <EmptyState
          title={t("disabledTitle")}
          description={t("disabledNote")}
          action={
            <Link to="/roadmap" className={buttonClass({ variant: "secondary", size: "sm" })}>
              {t("disabledAction")}
            </Link>
          }
        />
      </div>
    );
  }

  // #5844: ét intake-kort. Delt af det normale optag og bestyrelsens gave-kuld,
  // så de to aldrig driver fra hinanden (samme sign/afvis, samme trup-spærring).
  /** @param {any} item */
  const renderIntakeCard = (item) => {
    const rider = item.rider;
    const isBoardGift = item.source === BOARD_GIFT_SOURCE;
    const isPull = item.source === PULL_SOURCE;
    const age = getRiderAge(rider.birthdate, seasonYear);
    const busy = actionState[rider.id] != null;
    const err = actionErrors[rider.id];
    const potential = item.potentialEstimate;
    // #8543: med tændt potential_estimate_display sender serveren potentialView (tal + ord),
    // aldrig intervallet. null = kontakten er slukket, og kortet er som før.
    const potentialView = potentialViewOf(item);
    const abilitiesNow = isPull ? pullCandidateAbilities(item) : null;
    // #2796: tilbuddet udløber efter 7 dage (academyIntakeExpirySweep) —
    // hjælpeteksten har lovet det siden #2627, men kortet viste det aldrig.
    const expiryDays = daysUntil(item.expiresAt);
    const expirySoon = expiryDays != null && expiryDays <= 2;
    // Signeringsprisen er backend-beregnet (samme udtryk som debiteringen),
    // så kortet ikke spejler en økonomi-regel der kan drive fra hinanden.
    const fee = item.signingFee;
    const tooExpensive = fee != null && balance != null && fee > balance;
    // #5568: targetSquad (aldersplaceringen) kommer fra backend, samme valg
    // som signeringen; mangler det, afgør sæsonalderen det med samme regel.
    // #6155: er hans trup fuld, lander han på U23, når han er ung nok og der
    // er plads (academyLandingSquad, spejl af signeringens prøve-rækkefølge).
    const targetSquad = item.targetSquad ?? academyTargetSquad(rider.birthdate, seasonYear);
    // #8605: seniorLanding counts like the signing (reserved auction places included).
    const landing = academyLandingSquad(targetSquad, ageForSeason(rider.birthdate, seasonYear), squadCounts,
      seniorLanding ?? { used: seniorCount, max: seniorMax });
    const clubFull = clubCapacity != null && clubCapacity.used >= clubCapacity.max;
    const isFull = landing.full || clubFull;
    const blockedBoth = isFull && landing.options.includes("junior") && landing.options.includes("u23");
    const fullTooltip = clubFull
      ? t("clubFull")
      : blockedBoth
      ? t("fullTooltipBoth")
      : targetSquad === "junior"
        ? t("fullTooltipJunior", { max: SQUAD_CAPS.junior })
        : t("fullTooltipU23", { max: SQUAD_CAPS.u23 });
    const fullNote = blockedBoth ? t("fullNoteBoth") : targetSquad === "junior" ? t("fullNoteJunior") : t("fullNoteU23");

    return (
      <Card key={item.intakeId} className="p-4 flex flex-col gap-3">
        {/* Navn + nationalitet. #3142: INGEN RiderLink her — en 'offered'
            intake-kandidat er bevidst skjult for den almindelige rytter-DB
            via RLS (database/2026-06-22-hide-intake-riders-from-db.sql,
            #1743), så /riders/:id ville altid give "rider not found" for
            netop denne rytter, uanset hvilket hold der klikker. Navnet er
            derfor almindelig tekst indtil kandidaten er signeret/afvist; på
            U23-/Juniorsiden linker han som alle andre. */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold text-sm leading-snug truncate text-cz-1">
              {rider.firstname} {rider.lastname}
            </p>
            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
              {rider.nationality_code && <NationCell code={rider.nationality_code} />}
              {age != null && (
                <span className="text-xs text-cz-3">{t("ageLabel", { age })}</span>
              )}
            </div>
          </div>
          <div className="flex flex-col items-end gap-1 shrink-0">
            {item.is_serious && (
              <span className="text-3xs font-semibold uppercase tracking-wide leading-none px-1.5 py-0.5 rounded-cz-pill bg-cz-accent/15 text-cz-accent-t">
                {t("seriousBadge")}
              </span>
            )}
            {expiryDays != null && (
              <span
                title={t("expiryTooltip")}
                className={`text-3xs font-semibold uppercase tracking-wide leading-none px-1.5 py-0.5 rounded-cz-pill ${expirySoon ? "bg-cz-danger-bg text-cz-danger" : "bg-cz-subtle text-cz-2 border border-cz-border"}`}
              >
                {expiryDays <= 0 ? t("expiryToday") : t("expiryDays", { days: expiryDays })}
              </span>
            )}
          </div>
        </div>

        <RiderTypeBadge primaryType={rider.primary_type} secondaryType={rider.secondary_type} className="self-start" />

        {abilitiesNow && (
          <div className="flex items-center gap-2 flex-wrap" data-testid="intake-abilities-now">
            <span className="text-xs text-cz-3">{t("intakePull.abilitiesNow")}</span>
            {abilitiesNow.rating != null && (
              <span
                className="inline-flex h-[22px] min-w-[30px] items-center justify-center rounded-cz px-1.5 font-data text-xs tabular-nums"
                style={statPlateStyle(abilitiesNow.rating)}
              >
                {abilitiesNow.rating}
              </span>
            )}
            {abilitiesNow.top.map(({ key, value }) => (
              <span key={key} className="font-data text-3xs tabular-nums text-cz-1">
                <span className="text-cz-3">{ABILITY_SHORT[key]}</span> {value}
              </span>
            ))}
          </div>
        )}

        {/* #2454/#3746: potentiale i RATING-point, samme enhed som resten
            af spillet. `prog` er prognose-båndets navn; `ceil` er en
            alias (samme tal) for ældre klient-cache.
            #5844 (ejer 28/9): ALDRIG stjerner i akademiet. Mangler båndet
            (kandidatens afledte evner er ikke klar, jf. #5818), står der en
            ærlig tekst i stedet for et stjerne-fallback. */}
        {/* #6666 punkt 1: en hentet kandidat viser basis; potentialet læres
            gennem træning efter underskrift (backend sender intet bånd). */}
        {item.potentialLearned && (
          <div className="flex items-center gap-2" data-testid="intake-potential-learned">
            <span className="text-xs text-cz-3">{t("potential")}</span>
            <span className="text-xs text-cz-2">{t("potentialLearned")}</span>
          </div>
        )}
        {!item.potentialLearned && potentialView && (
          <div className="flex items-baseline gap-2 flex-wrap" data-testid="intake-potential-estimate">
            <span className="text-xs text-cz-3"><PotentialLabel /></span>
            {potentialView.hidden ? (
              <span className="text-xs text-cz-3" data-testid="intake-potential-pending">{t("potentialPending")}</span>
            ) : (
              <PotentialEstimate view={potentialView} />
            )}
          </div>
        )}
        {!item.potentialLearned && !potentialView && (item.potentialBand || potential) && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-cz-3">{t("potential")}</span>
            {item.potentialBand ? (
              <span className="font-mono tabular-nums text-[13px] text-cz-1">
                {(item.potentialBand.prog ?? item.potentialBand.ceil).lo}
                –{(item.potentialBand.prog ?? item.potentialBand.ceil).hi}
              </span>
            ) : (
              <span className="text-xs text-cz-3" data-testid="intake-potential-pending">{t("potentialPending")}</span>
            )}
          </div>
        )}

        {/* #2796: Signér var et irreversibelt køb uden synlig pris.
            #3550: pull-mode viser markedsværdien som PROVISORISK (symbolsk
            startværdi, ejer-beslutning 19/8 punkt 2) + en lønforhåndsvisning
            (1 sæsons intro-kontrakt), og forklarer at den rigtige værdi
            sættes ved førstkommende søndags-opdatering (punkt 5). */}
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs border-t border-cz-border pt-2">
          <dt className="text-cz-3">{isPull ? t("intakePull.provisionalValue") : t("colValue")}</dt>
          <dd className="text-right font-data tabular-nums text-cz-1">{formatMoney(getRiderMarketValue(rider))} CZ$</dd>
          <dt className="text-cz-3">{t("signingFee")}</dt>
          {/* #5844: bestyrelsens gave signes gratis (backend sender signingFee 0). */}
          <dd className={`text-right font-data tabular-nums font-semibold ${tooExpensive ? "text-cz-danger" : "text-cz-1"}`}>
            {isBoardGift && fee === 0 ? t("boardGift.free") : `${formatMoney(fee)} CZ$`}
          </dd>
          {intakePull.enabled && (
            <>
              <dt className="text-cz-3">{t("intakePull.wageOneSeason")}</dt>
              <dd className="text-right font-data tabular-nums text-cz-1">{formatMoney(item.wagePreview)} CZ$</dd>
            </>
          )}
        </dl>
        {isPull && (
          <p className="text-3xs text-cz-3">{t("intakePull.valuationNote")}</p>
        )}

        {/* #6155/#8081/#7932: sig hvor han lander FØR det irreversible klik. Trupgrænserne er
            de gældende lofter (squadCaps.ts = backend SQUAD_CAPS). */}
        {!clubFull && landing.squad && (
          <p className="text-xs text-cz-2" data-testid="intake-lands-on">
            {t("academyV2:v2.landsOn", {
              squad: landing.squad === "senior" ? t("moveSquad.shortName.senior") : t(`academyV2:v2.squad.${landing.squad}`),
            })}
          </p>
        )}

        {/* Fejlbesked */}
        {err && <p className="text-xs text-cz-danger">{err}</p>}

        {/* Handlingsknapper */}
        {/* #4628: samme guld-rationering som gradueringskortene —
            tre "Signer"-kort gav tre guld-knapper (audit 2026-09). */}
        <div className="flex gap-2 mt-auto pt-1">
          <Button size="sm" variant="secondary" className="flex-1"
            onClick={() => handleSign(rider.id)}
            disabled={busy || isFull || tooExpensive}
            loading={actionState[rider.id] === "signing"}
            title={isFull ? fullTooltip : tooExpensive ? t("error.insufficientBalance") : undefined}>
            {t("signBtn")}
          </Button>
          <Button size="sm" variant="ghost" className="flex-1"
            onClick={() => handleReject(rider.id)}
            disabled={busy} loading={actionState[rider.id] === "rejecting"}>
            {t("rejectBtn")}
          </Button>
        </div>

        {/* Blokerings-forklaring under knapperne */}
        {isFull && !err && (
          <p className="text-3xs text-cz-3 text-center">{fullNote}</p>
        )}
        {!isFull && tooExpensive && !err && (
          <p className="text-3xs text-cz-danger text-center">{t("error.insufficientBalance")}</p>
        )}
      </Card>
    );
  };

  // #8081: udgave A (permanent siden #9235). Siden ejer data og kortet; AcademyV2 ejer opbygningen.
  return (
    // #8081: udgave A's tekster ligger i det route-gatede navnerum academyV2 (ikke i
    // academy, som hentes ved første indlæsning), så siden venter på det.
    <I18nReadyGate ns="academyV2">
      <AcademyV2
        giftIntake={giftIntake}
        regularIntake={regularIntake}
        renderIntakeCard={renderIntakeCard}
        intakePull={intakePull}
        pullBusy={pullBusy}
        pullError={pullError}
        onPull={handlePullIntake}
        roster={roster ?? []}
        seasonYear={seasonYear}
        squadCounts={squadCounts}
        clubCapacity={clubCapacity}
        academyProfile={academyProfile}
        saveProfile={saveProfile}
        refreshAcademy={refresh}
      />
    </I18nReadyGate>
  );
}
