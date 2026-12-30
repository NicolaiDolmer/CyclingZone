// #2007 (EPIC #2000, Slice 3): egen-rytter-handlinger på selve rytter-profilen.
//
// Samler de handlinger der hidtil KUN levede i holdsidens RiderActionModal:
//   • forlæng kontrakt (#1720; #2179 også for ungdomsryttere)
//   • flyt trup (#5748 "Move squad": senior / U23 / junior i én dialog)
//   • fyr/release (#1719 senior, #4009 ungdom; destruktiv, sidst).
//
// Auktion + transferliste + bud på andres ryttere bor allerede inline på
// RiderStatsPage og dubleres IKKE her. Komponenten mountes kun for egne,
// ikke-pending, ikke-pensionerede ryttere (forælderen gater).
//
// Trup-delen ligger i en egen sub-komponent (RiderMoveSquadAction) der KUN
// mountes når en flytning faktisk er mulig (ungdomsrytter eller senior i
// ungdomsalder), så useAcademy (/api/academy/me) ikke hentes på enhver
// senior-profil.
//
// Æstetik (design-SSOT docs/design/rider-page): editorial cz-tokens, ingen slop
// (ingen glow/gradient/emoji), forlæng/fyr som inline udvidelses-paneler (samme
// mønster som TransferListButton), trup-skift via den konsekvens-bevidste
// MoveSquadDialog. Player-facing copy: EN først, DA under.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatNumber } from "../../lib/intl.js";
import { resolveApiError } from "../../lib/apiError.js";
import { getRiderAge } from "../../lib/riderAge.js";
import { currentSquadOf, hasMoveTarget } from "../../lib/squadTarget.ts"; // #5748
import { fetchRiderQuote, postRiderContractAction } from "../../lib/riderContractActions.js";
import { useTabSeen } from "../../lib/whenTabVisible.ts"; // #9369
import { extendCapGate } from "../../lib/extendCapGate.js";
import { useAcademy } from "../../lib/useAcademy.js";
import { reportActionFailure } from "../../lib/actionTelemetry.js";
// #5089: backend lukker rytterens aabne transfer-listing som zombie-guard ved
// release (api.js:1834), saa den delte GET /api/transfers-kopi bliver stale.
import { invalidateTransferListings2176 } from "../../lib/sharedRequestCache.js";
import MoveSquadDialog from "../MoveSquadDialog.tsx";
import { ReleasePendingLine } from "./LeavingAfterRaceBadge.tsx"; // #8153
import { pendingRaceFromQuote, isPendingReleaseResult, pendingRaceLabel } from "../../lib/pendingReleaseModel8153.ts"; // #8153
import { buttonClass } from "../ui/buttonStyles.js";
import { useExclusivePanel, useAnyPanelOpen } from "./panelSlot.ts"; // #8069 T02

// Trigger-knapper (ejer-feedback 3/7): appens delte buttonStyles, kompakt
// auto-bredde — komponenten renderes med display:contents så knapperne indgår
// direkte i hero'ens horisontale handlingsrække. Udvidede paneler/feedback
// lægger sig i fuld bredde UNDER hele rækken (order-2, spejler RiderStatsPage's
// ACTION_PANEL) — den tintede/ring-markerede trigger viser tilhørsforholdet.
const ACTION_PANEL = "order-2 w-full";
// Bekræft-knap inde i udfoldede paneler (fuld bredde i panelet).
const BTN_PRIMARY = buttonClass({ variant: "primary", fullWidth: true });

// #2718: en knap der arbejder skal SE ud som om den arbejder. Den bare "..." vi
// viste før er ikke et arbejds-signal — spilleren tror knappen er død og trykker
// igen (målt: 15 gange i træk). Samme spinner-markup som ui/Button.jsx.
function BusyDot() {
  return (
    <span
      aria-hidden="true"
      className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"
    />
  );
}

// #5748 (ejer-go A 25/9): "Move squad", ÉN knap for alle trup-skift. Før stod
// der to knapper med målet låst i navnet ("Move to Junior" for en senior i
// junior-alder, "Promote to senior squad" for en ungdomsrytter), og en
// juniorrytter kunne slet ikke komme på U23-holdet. Nu vælges målet inde i
// dialogen (MoveSquadDialog, samme komponent som My Team åbner), med alle tre
// trupper, pladser og grunden når en række er spærret.
//
// Egen sub-komponent så useAcademy (/api/academy/me) kun hentes når en flytning
// overhovedet er mulig (ungdomsrytter, eller senior i ungdomsalder). Knappen er
// secondary: rytterprofilens eneste guld-primær er Forlæng (én gold pr. view).
// Kalder onResult(ok, msg) for den delte feedback-boks i forælderen.
function RiderMoveSquadAction({ rider, seasonYear, onResult, onChanged }) {
  const { t } = useTranslation("rider");
  const academy = useAcademy();
  const [open, setOpen] = useState(false);

  // Akademiet slået fra (flag) → ingen trup-handling at vise.
  if (!academy.enabled) return null;

  function handleMoved(squad) {
    setOpen(false);
    onResult(true, t(`manage.move.success.${squad}`));
    onChanged?.();
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-testid="move-squad-button"
        className={buttonClass({ variant: "secondary" })}>
        {t("manage.move.button")}
      </button>
      {open && (
        <MoveSquadDialog rider={rider} seasonYear={seasonYear}
          onClose={() => setOpen(false)} onMoved={handleMoved} />
      )}
    </>
  );
}

export default function RiderManageActions({ rider, onChanged, marketActions = null, seasonYear = null }) {
  const { t } = useTranslation("rider");

  const isAcademyRider = Boolean(rider.is_academy);
  // #5748: "Move squad" vises når rytteren har mindst ét lovligt mål
  // (squadTarget.hasMoveTarget): enhver ungdomsrytter (opad er altid tilladt) og
  // en senior i ungdomsalder. #3071: sæson-alder (fra useActiveSeasonYear via
  // kaldersiden RiderStatsPage), ikke wall-clock.
  const seasonAge = getRiderAge(rider.birthdate, seasonYear);
  const canMoveSquad = hasMoveTarget(currentSquadOf(rider, seasonAge), seasonAge);

  // Inline udvidelses-paneler (forlæng/fyr).
  const [extendOpen, setExtendOpen] = useExclusivePanel("extend");
  const anyPanelOpen = useAnyPanelOpen();
  const [extendQuote, setExtendQuote] = useState(null);
  const [extendErr, setExtendErr] = useState(null);
  const [extendBusy, setExtendBusy] = useState(false);
  // #2718: tilbuddet hentes når panelet åbnes. Uden en eksplicit loading-state
  // så spilleren en helt normal "Bekræft forlængelse"-knap der bare var disabled
  // (opacity-50) og tav — han trykkede 15 gange. Nu er ventetiden synlig.
  const [extendLoading, setExtendLoading] = useState(false);

  // #3164: rytteren kan stå på kontrakt-loftet (#3143, current season + 3) FØR
  // spilleren overhovedet klikker — backend afviser korrekt, men kun EFTER
  // klik, hvilket 178 ryttere på 14 hold ramte samme dag loftet gik live.
  // Loft-reglen lever kun backend-side (maxAllowedContractEndSeason,
  // backend/lib/contractSeed.js) — frontend gentager IKKE "current+3"-
  // regnestykket. I stedet genbruges den EKSISTERENDE extend-quote-route,
  // men hentet stille ved mount i stedet for ved klik, så knappen kan vises
  // deaktiveret allerede før spilleren rører den. Samme kald som openExtend()
  // ville lave alligevel — quoten caches til panelet, loft-fejlen caches til
  // knappens disabled-state.
  const [extendCapped, setExtendCapped] = useState(false);
  const [extendCapSeason, setExtendCapSeason] = useState(null);
  // #8875: kontrakten udløb, mens han lå på auktion hen over sæsonskiftet. Så er der ingen knap.
  const [extendImpossible, setExtendImpossible] = useState(false);
  // #3186: Sentry CYCLINGZONE-45 blev ved med at logge afviste rider_extend_quote-
  // kald EFTER #3164 gik live (5 af 10 hændelser lå EFTER PR #3169, spredt over
  // 3 dage, alle mobil Safari). Root cause: knappen startede ENABLED mens det
  // stille tjek ovenfor stadig var i flight — en spiller der nåede at trykke i
  // det vindue (langsomt mobilnet, eller hurtigt tryk) udløste et ægte GET mod
  // extend-quote der ramte loftet, selvom UI'et "vidste" det et øjeblik senere.
  // Fix: knappen er nu disabled mens tjekket kører (samme extendLoading-flag som
  // panelets egen hentning bruger), ikke kun når loftet er bekræftet nået — så
  // der aldrig er et vindue hvor et klik kan nå frem til en dømt-til-afvisning
  // request. extendCapInfo er tælleren ("Extensions used: X/3") — vises uanset
  // om rytteren står på loftet eller ej, så mekanikken er synlig FØR spilleren
  // overhovedet nærmer sig grænsen (ikke kun som forklaring EFTER afvisning).
  const [extendCapInfo, setExtendCapInfo] = useState(null);
  // #3597 (runde 3 af CYCLINGZONE-45): knappens spærre-tilstand må IKKE alene
  // afhænge af extendCapped — det flag er afledt af "er vi blevet AFVIST?", og
  // en helt almindelig succesfuld forlængelse efterlader det false selvom
  // kapaciteten netop blev brugt op (se extendCapGate.js for hele kæden).
  // Gaten læser i stedet extensionCap.remainingExtensions — det POSITIVE
  // kapacitets-tal backend allerede sender i hver gren — med extendCapped som
  // fallback for svar uden extensionCap.
  const extendCap = extendCapGate({
    capped: extendCapped,
    capInfo: extendCapInfo,
    capSeason: extendCapSeason,
  });

  // #2849 KS2 / #5748: Forlæng er rækkens eneste gold-primær. "Move squad" er
  // secondary for både senior- og ungdomsryttere, så der aldrig står to
  // gold-primærer side om side (én gold pr. view).
  // #8069 T02 (ejer 16/11): er en formular aaben (forlæng, sælg, auktion …), er
  // dens afsendeknap den ene guld-knap, og Forlæng bliver sekundær.
  const extendVariant = anyPanelOpen ? "secondary" : "primary";

  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseQuote, setReleaseQuote] = useState(null);
  const [releaseErr, setReleaseErr] = useState(null);
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [releaseLoading, setReleaseLoading] = useState(false);

  // Dobbelt-submit-værn. `extendBusy` er state og opdateres først ved næste
  // render, så to hurtige tryk i samme frame kunne begge nå at POST'e.
  const inFlight = useRef(false);

  const [result, setResult] = useState(null);
  function flashResult(ok, msg) {
    setResult({ ok, msg });
    setTimeout(() => setResult(null), 6000);
  }

  // #3164/#3186: stille loft-tjek ved mount (se begrundelse ved extendCapInfo
  // ovenfor). extendLoading sættes for HELE tjekket, så triggerknappen
  // (disabled={extendCap.atCap || extendLoading}) ikke kan klikkes i det vindue
  // hvor vi endnu ikke ved om rytteren står på loftet — det vindue var netop
  // det #3186 fandt stadig blev udnyttet (mobilnet, hurtige tryk). Rammer
  // IKKE-kappede ryttere cacher vi tilbuddet med det samme, så openExtend()
  // ikke behøver hente det igen når panelet åbnes.
  // #9369: en fane, der åbnes i baggrunden, henter først prisen, når den vises.
  const tabSeen = useTabSeen();
  useEffect(() => {
    let cancelled = false;
    // #3597: nulstil FØR tjekket. Komponenten remountes ikke når man navigerer
    // fra /riders/A til /riders/B (samme route-element), så uden dette bar
    // rytter B videre på A's state: A's quote ville blive vist som B's vilkår i
    // panelet (openExtend henter ikke igen når extendQuote !== null), og A's
    // extendCapped ville spærre B's knap for evigt. Samme klasse af fejl som
    // selve #3597 — state der overlever den tilstand den beskrev.
    setExtendOpen(false);
    setExtendQuote(null);
    setExtendErr(null);
    setExtendCapped(false);
    setExtendCapSeason(null);
    setExtendCapInfo(null);
    setExtendImpossible(false);
    if (!tabSeen) { setExtendLoading(true); return undefined; }
    (async () => {
      setExtendLoading(true);
      try {
        const { ok, data } = await fetchRiderQuote(rider.id, "extend-quote");
        if (cancelled) return;
        if (data?.extensionCap) setExtendCapInfo(data.extensionCap);
        if (ok) {
          setExtendQuote(data);
        } else if (data?.errorCode === "contract_extension_cap_reached") {
          setExtendCapped(true);
          setExtendCapSeason(data?.errorParams?.maxSeason ?? null);
        } else if (/** @type {any} */ (data)?.errorCode === "rider_on_auction_contract_expired") {
          setExtendImpossible(true);
        }
        // Andre fejl (fx netværk) ignoreres stille her — openExtend() forsøger
        // igen og viser den rigtige fejlbesked hvis spilleren rent faktisk klikker.
      } catch { /* stille, se ovenfor */ }
      finally { if (!cancelled) setExtendLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [rider.id, setExtendOpen, tabSeen]);

  // ── Forlæng kontrakt (#1720) ────────────────────────────────────────────────
  async function openExtend() {
    const next = !extendOpen;
    setExtendOpen(next);
    if (next) setReleaseOpen(false);
    // extendLoading i guarden: åbn/luk/åbn under en igangværende hentning må
    // ikke starte en parallel request.
    if (next && extendQuote === null && extendErr === null && !extendLoading) {
      setExtendLoading(true);
      try {
        const { ok, data } = await fetchRiderQuote(rider.id, "extend-quote");
        if (data?.extensionCap) setExtendCapInfo(data.extensionCap);
        if (ok) setExtendQuote(data);
        else {
          // #3597: samme defensive lås som confirmExtend's fejl-gren — nåede et
          // klik alligevel frem til en 409, må knappen ikke stå klikbar bagefter.
          if (data?.errorCode === "contract_extension_cap_reached") {
            setExtendCapped(true);
            setExtendCapSeason(data?.errorParams?.maxSeason ?? null);
          }
          setExtendErr(resolveApiError(data, t, t("auth:error.connectionFailed")));
          reportActionFailure("rider_extend_quote", {
            reason: data?.errorCode || data?.error,
            context: { riderId: rider.id },
          });
        }
      } catch (cause) {
        setExtendErr(t("auth:error.connectionFailed"));
        reportActionFailure("rider_extend_quote", { cause, context: { riderId: rider.id } });
      } finally { setExtendLoading(false); }
    }
  }

  async function confirmExtend() {
    if (inFlight.current) return;
    inFlight.current = true;
    setExtendBusy(true);
    try {
      const { ok, data } = await postRiderContractAction(rider.id, "extend-contract");
      if (ok) {
        setExtendOpen(false);
        // Tilbuddet er brugt op — smid det væk, så en ny åbning henter de
        // FRISKE vilkår i stedet for at vise den løn der lige er forhandlet væk.
        setExtendQuote(null);
        // #3186: opdatér tælleren STRAKS fra POST-svaret — rider.id ændrer sig
        // ikke ved onChanged()'s refetch, så mount-effektens [rider.id]-afhængighed
        // ville ellers ikke selv genhente den friske "X/3".
        if (data?.extensionCap) setExtendCapInfo(data.extensionCap);
        flashResult(true, t("manage.extend.success"));
        onChanged?.();
      } else {
        // #3186: sjældent race — en tidligere hentet quote sagde "tilladt", men
        // en anden forlængelse (fx en anden fane) nåede loftet imellemtiden.
        // Opdatér tælleren + lås knappen, så et andet klik ikke gentager fejlen.
        if (data?.extensionCap) setExtendCapInfo(data.extensionCap);
        if (data?.errorCode === "contract_extension_cap_reached") {
          setExtendCapped(true);
          setExtendCapSeason(data?.errorParams?.maxSeason ?? null);
        }
        flashResult(false, `${t("manage.extend.errorPrefix")} ${resolveApiError(data, t)}`);
        reportActionFailure("rider_contract_extend", {
          reason: data?.errorCode || data?.error,
          context: { riderId: rider.id },
        });
      }
    } catch (cause) {
      flashResult(false, t("auth:error.connectionFailed"));
      reportActionFailure("rider_contract_extend", { cause, context: { riderId: rider.id } });
    }
    finally { setExtendBusy(false); inFlight.current = false; }
  }

  // ── Fyr/release (#1719 senior + #4009 akademi) ──────────────────────────────
  // Samme panel/state for begge — kun ruten (release vs. academy-release)
  // varierer, valgt ud fra isAcademyRider. #4009: akademi-ryttere kunne
  // hidtil KUN forlade akademiet via graduerings-vinduet; workaround var
  // promote-til-senior → fyr. Samme gebyr-formel begge veje (backend, #4009).
  const releasePath = isAcademyRider ? "academy-release-quote" : "release-quote";
  const releaseActionPath = isAcademyRider ? "academy-release" : "release";

  async function openRelease() {
    const next = !releaseOpen;
    setReleaseOpen(next);
    if (next) setExtendOpen(false);
    if (next && releaseQuote === null && releaseErr === null && !releaseLoading) {
      setReleaseLoading(true);
      try {
        const { ok, data } = await fetchRiderQuote(rider.id, releasePath);
        if (ok) setReleaseQuote(data);
        else {
          setReleaseErr(resolveApiError(data, t, t("auth:error.connectionFailed")));
          reportActionFailure("rider_release_quote", {
            reason: data?.errorCode || data?.error,
            context: { riderId: rider.id, academy: isAcademyRider },
          });
        }
      } catch (cause) {
        setReleaseErr(t("auth:error.connectionFailed"));
        reportActionFailure("rider_release_quote", { cause, context: { riderId: rider.id, academy: isAcademyRider } });
      } finally { setReleaseLoading(false); }
    }
  }

  async function confirmReleaseAction() {
    if (inFlight.current) return;
    inFlight.current = true;
    setReleaseBusy(true);
    try {
      const { ok, data } = await postRiderContractAction(rider.id, releaseActionPath);
      if (ok) {
        invalidateTransferListings2176(); // #5089
        setReleaseOpen(false);
        setReleaseQuote(null);
        // #8153: rytteren koerer et etapeloeb -> frigivelsen er bestilt, han bliver til efter sidste etape.
        flashResult(true, isPendingReleaseResult(data)
          ? t("manage.release.pendingSuccess", {
            rider: `${rider.firstname ?? ""} ${rider.lastname ?? ""}`.trim(),
            race: pendingRaceLabel(/** @type {any} */ (data).race, t("manage.release.pendingRaceFallback")),
            fee: formatNumber(/** @type {any} */ (data).fee ?? 0),
          })
          : t("manage.release.success"));
        onChanged?.();
      } else {
        flashResult(false, `${t("manage.release.errorPrefix")} ${resolveApiError(data, t)}`);
        reportActionFailure("rider_release", {
          reason: data?.errorCode || data?.error,
          context: { riderId: rider.id },
        });
      }
    } catch (cause) {
      flashResult(false, t("auth:error.connectionFailed"));
      reportActionFailure("rider_release", { cause, context: { riderId: rider.id } });
    }
    finally { setReleaseBusy(false); inFlight.current = false; }
  }

  // Forlæng kontrakt (#1720) — delt panel for BÅDE senior- og akademi-ryttere
  // (#2179: akademi-ryttere kan forlænge direkte, ingen op-/nedrykning krævet).
  // Samme knap/panel-markup begge steder, kun placeringen i rækken varierer.
  const extendPanel = extendImpossible ? null : (
    <div className="contents">
      {/* #2718: triggeren viser selv at den henter vilkårene — ellers ser det
          ud som om klikket ikke gjorde noget mens requesten er undervejs.
          #3164/#3186: deaktiveret BÅDE når loftet er bekræftet nået OG mens
          det stille tjek stadig kører (extendLoading) — spilleren skal ALDRIG
          kunne klikke sig ind i et vindue hvor UI'et endnu ikke ved om
          handlingen er dømt til at fejle.
          #3597: spærringen kommer nu fra extendCap.atCap (kapacitets-tallet),
          ikke fra det afvisnings-afledte extendCapped alene — ellers stod
          knappen klikbar igen efter den forlængelse der brugte sidste sæson. */}
      <button type="button" onClick={openExtend} disabled={extendCap.atCap || extendLoading}
        aria-busy={extendLoading || undefined}
        className={`${buttonClass({ variant: extendVariant })} ${extendOpen ? "border-cz-accent/40! text-cz-accent-t! bg-cz-accent/5!" : ""}`}>
        {extendLoading && <BusyDot />}
        {t("manage.extend.button")}
      </button>
      {/* #6934: tælleren (X/3) er fjernet fra kortet; loftet håndhæves stadig (extendCap.atCap). */}
      {/* #3597: forklaringen følger samme gate som knappen — ellers ville en
          spærret knap stå uden begrundelse i netop det tilfælde (kapacitet brugt
          op af en succesfuld forlængelse) hvor spilleren mest har brug for den. */}
      {extendCap.atCap && (
        <p className={`${ACTION_PANEL} text-cz-3 text-xs`}>
          {t("manage.extend.capped", { season: extendCap.season })}
        </p>
      )}
      {extendOpen && (
        <div className={`${ACTION_PANEL} flex flex-col gap-2`}>
          <p className="text-cz-3 text-xs">{t("manage.extend.description")}</p>
          {extendErr ? (
            <div className="rounded-cz border border-cz-danger/30 bg-cz-danger-bg px-3 py-2.5 text-cz-danger text-xs">{extendErr}</div>
          ) : (
            <>
              <div className="space-y-1.5 text-sm rounded-cz border border-cz-border bg-cz-subtle p-3">
                <div className="flex items-center justify-between">
                  <span className="text-cz-3 text-xs">{t("manage.extend.currentSalary")}</span>
                  <span className="text-cz-2 font-mono">{formatNumber(rider.salary || 0)} CZ$</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-cz-3 text-xs">{t("manage.extend.newSalary")}</span>
                  <span className="text-cz-1 font-mono font-bold">
                    {extendQuote ? `${formatNumber(extendQuote.newSalary)} CZ$` : "..."}
                  </span>
                </div>
                {/* #3442: en høj forlængelseskrav ift. nuværende løn er ikke en
                    fejl — nuværende løn er frosset siden signering (§2 i
                    ECONOMY_RULES.md), mens det nye krav følger rytterens
                    friske sæson-produktion. Kort linje her, fuld forklaring i
                    Hjælp (riderSalaryView). Ingen formel/tal nævnt. */}
                <p className="text-cz-3 text-3xs">{t("manage.extend.newSalaryHint")}</p>
                {extendQuote && (
                  <div className="flex items-center justify-between">
                    <span className="text-cz-3 text-xs">{t("manage.extend.newContract")}</span>
                    <span className="text-cz-2 font-mono">
                      {t("manage.extend.newContractValue", { season: extendQuote.contract_end_season })}
                    </span>
                  </div>
                )}
              </div>
              {/* #2718: knappen er kun disabled mens noget FAKTISK kører, og den
                  siger hvad. Tidligere var den disabled + tavs mens tilbuddet
                  blev hentet — spilleren så en knap, trykkede, og fik intet. */}
              <button type="button" onClick={confirmExtend}
                disabled={extendBusy || !extendQuote}
                aria-busy={extendBusy || extendLoading || undefined}
                className={BTN_PRIMARY}>
                {(extendBusy || !extendQuote) && <BusyDot />}
                {extendBusy
                  ? t("manage.extend.working")
                  : !extendQuote
                    ? t("manage.extend.loadingTerms")
                    : t("manage.extend.confirm")}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );

  // Fyr rytter (destruktiv, #1719 senior + #4009 akademi) — udvid (viser gebyr
  // som speed-bump) → bekræft/annullér. Delt panel for BÅDE senior- og
  // akademi-ryttere: openRelease/confirmReleaseAction vælger selv ruten
  // (release vs. academy-release) ud fra isAcademyRider, samme copy begge veje
  // ("Release rider" dækker lige godt en akademi- som en senior-fyring).
  const releasePanel = (
    <div className="contents">
      <button type="button" onClick={openRelease} aria-busy={releaseLoading || undefined}
        className={`${buttonClass({ variant: "danger" })} ${releaseOpen ? "ring-1 ring-cz-danger/40" : ""}`}>
        {releaseLoading && <BusyDot />}
        {t("manage.release.button")}
      </button>
      {releaseOpen && (
        <div className={`${ACTION_PANEL} flex flex-col gap-2`}>
          {releaseErr ? (
            <div className="rounded-cz border border-cz-danger/30 bg-cz-danger-bg px-3 py-2.5 text-cz-danger text-xs">{releaseErr}</div>
          ) : (
            <>
              <p className="text-cz-3 text-xs">{t("manage.release.description")}</p>
              {/* #8153: rytteren koerer et etapeloeb -> frigivelsen venter til sidste etape. */}
              <ReleasePendingLine race={pendingRaceFromQuote(releaseQuote)} />
              <div className="space-y-1.5 text-sm rounded-cz border border-cz-border bg-cz-subtle p-3">
                <div className="flex items-center justify-between">
                  <span className="text-cz-3 text-xs">{t("manage.release.fee")}</span>
                  <span className="text-cz-danger font-mono font-bold">
                    {releaseQuote ? `${formatNumber(releaseQuote.fee)} CZ$` : "..."}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-cz-3 text-xs">{t("manage.release.balance")}</span>
                  <span className="text-cz-2 font-mono">
                    {releaseQuote ? `${formatNumber(releaseQuote.balance)} CZ$` : "..."}
                  </span>
                </div>
              </div>
              <p className="text-cz-3 text-xs">
                {releaseQuote && releaseQuote.fee === 0 ? t("manage.release.freeHint") : t("manage.release.feeHint")}
              </p>
              {releaseQuote && releaseQuote.affordable === false && (
                <p className="text-cz-danger text-xs">{t("manage.release.cannotAfford")}</p>
              )}
              <div className="flex gap-2">
                <button type="button" onClick={confirmReleaseAction}
                  disabled={releaseBusy || !releaseQuote || releaseQuote.affordable === false}
                  aria-busy={releaseBusy || releaseLoading || undefined}
                  className="flex-1 min-h-[44px] py-2 bg-cz-danger text-white font-bold rounded-cz text-sm hover:brightness-110 disabled:opacity-50 transition-all inline-flex items-center justify-center gap-2">
                  {(releaseBusy || !releaseQuote) && <BusyDot />}
                  {releaseBusy
                    ? t("manage.release.working")
                    : !releaseQuote
                      ? t("manage.release.loadingTerms")
                      : t("manage.release.confirm")}
                </button>
                <button type="button" onClick={() => setReleaseOpen(false)} disabled={releaseBusy}
                  className="flex-1 min-h-[44px] py-2 bg-cz-card text-cz-2 border border-cz-border rounded-cz text-sm hover:text-cz-1 disabled:opacity-50 transition-all">
                  {t("manage.release.cancel")}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );

  return (
    /* display:contents — knapperne bliver direkte flex-items i hero'ens
       handlingsrække; paneler/feedback tager selv fuld bredde. */
    <div className="contents">
      {/* role="status" → skærmlæsere annoncerer kvitteringen; aria-live gør at
          den også fanges når den skifter uden remount (#2718). */}
      {result && (
        <div role="status" aria-live="polite"
          className={`${ACTION_PANEL} px-3 py-2 rounded-cz text-sm border
          ${result.ok ? "bg-cz-success-bg text-cz-success border-cz-success/30" : "bg-cz-danger-bg text-cz-danger border-cz-danger/30"}`}>
          {result.msg}
        </div>
      )}

      {/* Samme rækkefølge for senior- og ungdomsryttere: forlæng (guld) · flyt
          trup (#5748, kun med et lovligt mål + akademi aktivt) · markeds-
          handlinger (salg/auktion, injiceret af parent) · fyr (destruktiv
          sidst; ruten vælges af isAcademyRider, #4009). */}
      {extendPanel}
      {canMoveSquad && tabSeen && (
        <RiderMoveSquadAction rider={rider} seasonYear={seasonYear}
          onResult={flashResult} onChanged={onChanged} />
      )}
      {marketActions}
      {releasePanel}
    </div>
  );
}
