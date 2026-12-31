// RaceSelectionPanel — managerens holdudtagelse til et kommende løb (#1307).
//
// Henter GET /api/races/:raceId/selection (ryttere + evt. eksisterende
// udtagelse) og gemmer via PUT. Renderer intet når race-engine-flaget er OFF
// eller løbet ikke længere er "scheduled" (backend sender enabled=false /
// race.status). Klient-validering spejler backendens snake_case-koder
// (raceSelectionLogic.js) så fejl vises FØR kaldet — samme fetch-mønster
// som useTraining (Bearer-token fra Supabase-session).

import { forgetSquadCtaHint } from "../../lib/dashboardReserveHints.ts";
import { useState, useEffect, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import DoctorNote from "./DoctorNote";
import { authHeaders } from "../../lib/supabase"; // #4348: kanonisk kopi
import { apiFetch } from "../../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import { readSelection, rememberSelection, rememberedSelection, selectionLogin } from "../../data/selectionData.ts"; // #9392
import { toggleRider, validateSelectionClient, partialSquadOutlook, MIN_RACE_ENTRIES } from "../../lib/raceSelectionLogic.js";
// #5098: det ugemte udkast lever uden for komponenten, så en afmontering (et
// fane-skift på løbssiden) ikke tager managerens arbejde med sig.
import {
  rememberSelectionDraft,
  readSelectionDraft,
  forgetSelectionDraft,
  reconcileSelectionDraft,
} from "../../lib/raceSelectionDraft.js";
import { useReloadBlock, RELOAD_BLOCK_REASONS } from "../../lib/reloadGate.js";
import RiderTypeBadge from "../rider/RiderTypeBadge.jsx";
import TimeLimitRiskMark from "./TimeLimitRiskMark.tsx"; // #7715
import { selectionTimeLimitRisk } from "../../lib/timeLimitRisk7715.ts"; // #7715
import FitBar from "../racehub/FitBar.jsx";
import HunterExplainer from "./HunterExplainer.jsx";
import RiderFitInsight from "./RiderFitInsight.jsx";
import { hunterBreakawayStrength } from "../../lib/roleHint.js";
// #3809: toggle mellem den nuværende kolonne-visning og rytternes evner —
// samme evne-config + farve-gradient som Mit Hold's "Evner"-tilstand (#2906),
// genbrugt her i stedet for en ny visning opfundet fra bunden.
import { ABILITY_STATS as STATS } from "../../lib/abilities.js";
import { statStyle } from "../../lib/statColor.js";
import {
  effectiveStageFit,
  bestFitRiderId,
  selectionComparator,
  selectionDefaultSortDir,
  SELECTION_SORT_KEYS,
  SELECTION_ABILITY_SORT_KEYS,
} from "../../lib/lineupInsight.js";
import SortTh from "../rider/RiderSortTh.jsx";
import { ArrowUpIcon, ArrowDownIcon, BlockedNote, Button, ErrorState, LockIcon } from "../ui/index.js";
import RefreshStatus from "../ui/RefreshStatus.tsx"; // #9392
import { trainNowLockCopy } from "../training/trainNowClock.ts"; // #6139
import RiderMiniProfileModal from "../rider/RiderMiniProfileModal.jsx";
import { useBlockedAction } from "../../lib/useBlockedAction.js";
import { saveSelectionWithReadback } from "../../lib/planningWorkbench.ts";

const API = import.meta.env.VITE_API_URL;

// #2376: freeRoleIds er en additiv rolle (flere ryttere kan dele den) — round-trip er
// OBLIGATORISK (GET → state → PUT uændret, filtreret til ryttere stadig i truppen) så et
// gem fra dette panel ikke wiper free_role'r sat af boardet. Panelet har intet fuldt
// redigerings-UI for rollen (rollens editor er boardets rollekort); den vises kun som badge.
const EMPTY_SELECTION = { riderIds: [], captainId: null, sprintCaptainId: null, hunterId: null, freeRoleIds: [], coCaptainId: null, luxuryHelperId: null };

export default function RaceSelectionPanel({
  raceId,
  selectedStageIndex = null,
  selectedStageBucket = null,
  selectedStageProfileType = null,
  selectedStageFinaleType = null,
  // #9951: udtagelsen er gemt (manuelt eller af assistenten).
  onSaved = /** @type {Function | undefined} */ (undefined),
}) {
  const { t, i18n } = useTranslation("races");
  // #3809: fulde evne-navne til kolonne-tooltips (samme mønster som TeamPage's
  // SquadTab tRider-brug til de forkortede kolonne-headers).
  const { t: tRider } = useTranslation("rider");
  const [data, setData] = useState(/** @type {any} */ (null)); // selection-svaret; any saa data?.size-snaevringen ikke goer typen til never
  const [sel, setSel] = useState(EMPTY_SELECTION);
  const [status, setStatus] = useState("idle"); // idle | saving | saved | error
  const [errorKey, setErrorKey] = useState(null);
  // #2637: rytter/løb-navne til den navngivne selection_rider_bound-besked (bug 3 —
  // fejlen skal sige HVEM/HVOR, ikke bare en opak kode). Sat af save() fra body.conflicts.
  const [errorDetail, setErrorDetail] = useState(null);
  const [touched, setTouched] = useState(false);
  // #5098: sandt når panelet åbnede på et ugemt udkast i stedet for serverens
  // udtagelse — så siger fladen det, i stedet for at lade manageren tro at det
  // han ser er gemt.
  const [restoredDraft, setRestoredDraft] = useState(false);
  // #1747: skjul-skadede-toggle. Default false (skadede vises dæmpet + deaktiveret)
  // så manageren stadig kan se hvem der er ude — toggler skjuler dem helt.
  const [hideInjured, setHideInjured] = useState(false);
  // #3809 (spillerforslag @zootne): knap der skifter mellem den nuværende
  // kolonne-visning ("current" — type/rutematch/form/træthed) og rytternes 15
  // evner ("abilities") — så manageren kan vurdere hvem der passer til etapen
  // uden at forlade siden. Samme to-tilstands-mønster som TeamPage's SquadTab
  // tableMode (#2906).
  const [viewMode, setViewMode] = useState("current");
  // #1951: klient-sortering af rytterlisten. Sortering er REN opt-in: default er
  // ingen aktiv nøgle, så listen står i backendens oprindelige rækkefølge indtil
  // manageren selv vælger en sortering (en auto-sort ved load ændrede den
  // dokumenterede default-rækkefølge ud over #1951's scope og brød
  // gem-udtagelses-smoke-testen). `sort: null` = uændret rækkefølge.
  const [sort, setSort] = useState({ sort: null, dir: "desc" });
  // #2180/#3310: status for Auto-select-assistenten (separat fra save()'s status,
  // så et fejlet assistent-kald ikke fejlagtigt viser den manuelle gem-fejlbesked).
  const [autoStatus, setAutoStatus] = useState("idle"); // idle | loading | error | reloadFailed
  // #3520: rytteren hvis profil-popup er åben (klik på navn) — ren visning, rører
  // ALDRIG sel/udtagelsen. null = lukket. Checkboxen forbliver den ENESTE vælger.
  const [profileRider, setProfileRider] = useState(null);

  // #3012: useBlockedAction er et hook og SKAL kaldes ubetinget FØR panelets
  // tidlige returns (linje ~155/161 nedenfor) — ellers rules-of-hooks brydes på
  // renders hvor `data` endnu er null. Reason-beregningen guardes derfor selv
  // (data kan være null her), og den "rigtige" clientErrors genberegnes efter
  // returnsene nedenfor til selve visningen (touched-listen).
  const earlySaving = status === "saving";
  // #5222: reloadFailed laaser kontrollerne ligesom loading - panelet maa ikke
  // aabne op med en GAMMEL trup fordi genindlaesningen efter et lykkedes
  // auto-udtag fejlede (se autoSelect() og loadSelection() nedenfor).
  const earlyBusy = earlySaving || autoStatus === "loading" || autoStatus === "reloadFailed";
  // #5159 (B1): de valgte ryttere og roller lever KUN lokalt indtil Gem. Et
  // release-drevet reload her ville hente serverens forrige udtagelse og kassere
  // managerens arbejde uden en lyd. Porten holder det tilbage indtil Gem eller
  // et skift væk fra panelet; spilleren kan stadig opdatere selv via banneret.
  useReloadBlock(touched || earlyBusy, RELOAD_BLOCK_REASONS.DIRTY);
  // `data?.size` og ikke bare `data`: flag-OFF-svaret (api.js: `{ enabled: false, race,
  // race_v3_enabled }`) har ingen `size`, og denne linje kører FOER den tidlige
  // return nedenfor. validateSelectionClient laeser `size.max` uden guard, saa et
  // bart `data` ville kaste TypeError og hvidskaerme siden i det oejeblik flaget slukkes.
  // Latent ogsaa foer #4295; lukket her fordi den er gratis at lukke.
  const earlyClientErrors = data?.size
    ? validateSelectionClient({ ...sel, size: data.size, sprintLeaderAllowed: data.sprint_leader_allowed === true })
    : [];
  const earlySaveBlockReason = earlyClientErrors.length > 0
    ? t(`selection.errors.${earlyClientErrors[0]}`, { min: data?.size?.min, max: data?.size?.max })
    : null;
  const saveBlock = useBlockedAction(earlyBusy ? null : earlySaveBlockReason);

  // #3310: udtrukket til en genbrugelig loader — kaldes fra effekten ved raceId-skift
  // OG fra autoSelect() efter et vellykket assistent-kald, så panelet reflekterer den
  // nye trup uden en fuld sideindlæsning. En delt boolean-ref er IKKE nok her: hver
  // effect-kørsel ville nulstille den samme ref til false, så et forældet A-svar (race
  // A -> race B uden remount, samme route) kunne slippe forbi tjekket efter B's effect
  // allerede havde "un-cancelled" den. En monotont stigende generation løser det —
  // hvert kald indfanger sit eget generationsnummer FØR fetch'et, og sammenligner
  // EFTER: kun svaret for den seneste generation (effect-start ELLER unmount/skift)
  // får lov at skrive state. Dækker både effektens eget load og autoSelect()'s reload.
  const generationRef = useRef(0);
  // #5222 (CodeRabbit-opfoelger fra #5206): returnerer nu true/false i stedet for
  // altid undefined, saa en kalder der genindlaeser EFTER en mutation (autoSelect())
  // kan se om genindlaesningen reelt lykkedes, i stedet for at antage det. Det
  // oprindelige mount-kald (effekten nedenfor) ignorerer stadig returvaerdien
  // bevidst: fejler den FOERSTE indlaesning, forbliver panelet skjult (uaendret
  // adfaerd, se `!data?.enabled` early-return), der er intet at laase op.
  // #9392: svaret bor i datalaget. Det sidst sete vises straks; `fresh` bliver sand, når besøgets eget
  // svar er her. Indtil da kan intet trykkes (inert), så en ændring aldrig bygger på en gammel trup.
  const [fresh, setFresh] = useState(false);
  // Det sidst sete blev vist, men det friske kunne ikke hentes: så siger panelet det og kan prøve igen.
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [retrying, setRetrying] = useState(false); // et nyt forsøg er i gang
  const loginRef = useRef(0); // login'et bag det friske svar
  const showSelection = useCallback((body) => {
    setData(body);
    // #5098: et ugemt udkast vinder over serverens gemte udtagelse — det er
    // det nyeste manageren har lavet, og svaret her er netop den tilstand han
    // var i gang med at ændre. Skåret til den rytterliste serveren svarer med
    // NU, så en rytter der er faldet ud i mellemtiden ikke lever videre.
    const draft = readSelectionDraft(raceId);
    if (draft) {
      setSel(reconcileSelectionDraft(draft, body.riders));
    } else if (body.withdrawn && !body.did_not_start && !body.lineup_locked) {
      setSel(EMPTY_SELECTION);
    } else if (body.selection) {
      setSel({
        riderIds: body.selection.rider_ids ?? [],
        captainId: body.selection.captain_id ?? null,
        sprintCaptainId: body.selection.sprint_captain_id ?? null,
        hunterId: body.selection.hunter_id ?? null,
        freeRoleIds: body.selection.free_role_ids ?? [],
        coCaptainId: body.selection.co_captain_id ?? null, // #7239
        luxuryHelperId: body.selection.luxury_helper_id ?? null, // #5982
      });
    } else {
      // Den huskede trup kan være ryddet i mellemtiden: et tomt svar skal også ses.
      setSel(EMPTY_SELECTION);
    }
  }, [raceId]);
  const loadSelection = useCallback(async ({ visit = false } = {}) => {
    // #3310 quality-fix: snapshottet SKAL tages FØR det første await (authHeaders()
    // kan reelt gå på netværk ved Supabase-token-refresh). Ellers kan et forældet
    // kald (race A) vågne EFTER raceId er skiftet til B og generationRef er steget,
    // læse det NYE tal som sit eget requestGeneration, og guarden matcher stadig —
    // race A's data overskriver race B's state. Se kommentaren ovenfor funktionen.
    const requestGeneration = generationRef.current;
    try {
      const body = /** @type {any} */ (await readSelection(raceId, { visit }));
      if (requestGeneration !== generationRef.current) return false;
      loginRef.current = selectionLogin();
      showSelection(body);
      setFresh(true);
      setRefreshFailed(false);
      return true;
    } catch {
      /* netværk — panelet forbliver skjult ved det foerste kald; en kalder der
         genindlaeser efter en mutation (autoSelect()) haandterer selv false */
      return false;
    }
  }, [raceId, showSelection]);

  useEffect(() => {
    generationRef.current += 1;
    const generation = generationRef.current;
    setFresh(false);
    setRefreshFailed(false);
    setRetrying(false);
    setStatus("idle");
    // #5098 (CodeRabbit): autoStatus manglede her. Et forældet auto-udtag der
    // returnerede på stale-guarden efterlod "loading" stående, og `busy` låste
    // så det NYE løbs panel for altid. Effekten rydder begge statusser nu.
    setAutoStatus("idle");
    setErrorKey(null);
    setErrorDetail(null);
    // #5098: udkastet sættes SYNKRONT her, ikke først når fetch'et lander —
    // ellers ville panelet blinke tomt på vej tilbage fra en anden fane. Og
    // `sel` nulstilles nu eksplicit: uden det bar panelet det forrige løbs trup
    // med over ved et raceId-skift uden remount (samme route, andet løb), hvis
    // det nye løb ingen gemt udtagelse havde.
    const draft = readSelectionDraft(raceId);
    setSel(draft ?? EMPTY_SELECTION);
    setTouched(Boolean(draft));
    setRestoredDraft(Boolean(draft));
    const remembered = rememberedSelection(raceId);
    if (remembered) showSelection(remembered); else setData(null);
    loadSelection({ visit: true }).then((ok) => {
      // Var der intet at vise, er panelet skjult som ved enhver fejlet første indlæsning.
      if (!ok && remembered && generation === generationRef.current) setRefreshFailed(true);
    });
    return () => { generationRef.current += 1; };
  }, [raceId, loadSelection, showSelection]);
  async function retryRefresh() {
    const generation = generationRef.current;
    setRetrying(true);
    await loadSelection();
    if (generation === generationRef.current) setRetrying(false);
  }
  // Et gem eller en genindlæsning er nu det sidst sete, så næste besøg åbner på den.
  useEffect(() => {
    if (fresh && data && data.race?.id === raceId) rememberSelection(raceId, data, loginRef.current);
  }, [fresh, data, raceId]);

  // Flag OFF eller løbet ikke længere åbent → intet panel.
  if (!data?.enabled || data.race?.status !== "scheduled") return null;

  // #9392: det friske svar udeblev. Står før alle visninger nedenfor, så ingen af dem (forkert pulje,
  // stillede ikke op, afmeldt) viser den gamle besked uden at sige, at den er gammel.
  if (refreshFailed && !fresh) {
    return (
      <ErrorState
        title={t("racePage.team.loadError")}
        action={<Button variant="secondary" size="sm" loading={retrying} onClick={retryRefresh}>{t("selection.retry")}</Button>}
      />
    );
  }

  // #1954: løbet hører til en anden pulje/division end spillerens egen. Backend
  // afviser alligevel et gem (409 selection_wrong_pool), så vis en tydelig read-only
  // forklaring i stedet for et fuldt udtageligt panel der først fejler ved gem.
  if (data.eligible === false) {
    return (
      <section data-testid="race-selection-wrong-pool" className="bg-cz-card border border-cz-border rounded-cz px-4 py-3">
        <p className="text-sm font-semibold text-cz-1">{t("selection.wrongPool.title")}</p>
        <p className="text-xs text-cz-3 mt-0.5">{t("selection.wrongPool.note")}</p>
      </section>
    );
  }

  // #5301: holdet har trukket sig. Samme read-only-mønster som wrongPool ovenfor og af
  // præcis samme grund (#1954): backend afviser alligevel et gem (409 selection_withdrawn,
  // #4306-gaten), så et fuldt udtageligt panel er en blindgyde. Før dette viste panelet
  // den BEVAREDE opstilling med kaptajn og sprint-kaptajn afkrydset, som om holdet stillede
  // op — spilleren måtte spørge på Discord om rytterne ville køre alligevel (16/9,
  // egomadsen). Opstillingen VISES stadig, men som det den er: gemt, ikke startende.
  // #6740: holdet blev fjernet ved start (under 6 raske ryttere). Ikke et frivilligt
  // fravalg, og "deltag igen" findes ikke: sig hvad der skete, intet andet.
  if (data.did_not_start) {
    return (
      <section data-testid="race-selection-did-not-start" className="bg-cz-card border border-cz-border rounded-cz px-4 py-3">
        <p className="text-sm font-semibold text-cz-1">{t("racehub.status.didNotStart")}</p>
        <p className="text-xs text-cz-warning mt-0.5">{t("racehub.column.didNotStartNote", { min: MIN_RACE_ENTRIES })}</p>
      </section>
    );
  }
  if (data.withdrawn && data.lineup_locked) {
    const keptIds = data.selection?.rider_ids ?? [];
    const keptRiders = (data.riders || []).filter((r) => keptIds.includes(r.id));
    return (
      <section data-testid="race-selection-withdrawn" className="bg-cz-card border border-cz-border rounded-cz px-4 py-3">
        <p className="text-sm font-semibold text-cz-1">{t("selection.withdrawnPanel.title")}</p>
        <p className="text-xs text-cz-3 mt-0.5">{t("selection.errors.selection_withdrawn_locked")}</p>
        {keptRiders.length > 0 && (
          <>
            <p className="mt-3 text-2xs uppercase tracking-wide text-cz-3">
              {t("selection.withdrawnPanel.keptHeading", { count: keptRiders.length })}
            </p>
            <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
              {keptRiders.map((r) => (
                <li key={r.id} className="text-xs text-cz-2">{r.name}</li>
              ))}
            </ul>
          </>
        )}
      </section>
    );
  }

  const { size, riders } = data;
  // #6139: ryttere der traenede i dag via "Train now" (server-beregnet, pr. rytter). De kan
  // hverken saettes ind eller tages ud af loebet; holdets oevrige ryttere er frie.
  const trainNowLocked = new Set(data.trainNowLock?.riderIds ?? []);
  // #7558: teksten følger dagen trykket skete (en flerdagsrace viser gårsdagens lås som "i dag").
  const trainNowCopy = trainNowLockCopy(t, data.trainNowLock?.pressedAt, i18n.language);
  const fullyTrainNowLocked = trainNowLocked.size > 0 && riders.every((r) => trainNowLocked.has(r.id));
  // #2265: ryttere bundet i et ANDET løb med overlappende in-game-dag-vindue (server-
  // beregnet). Bundne ryttere greyes + kan ikke tilføjes; er en bunden rytter allerede
  // valgt (fx efter en reschedule) vises en konflikt-markering, men han kan fjernes.
  const boundByRider = new Map((data.bound_riders || []).map((b) => [b.rider_id, b]));
  // #2376: free_role vises som badge (rollens editor er boardets rollekort, ikke dette
  // panel) — round-trip'et i save() sikrer at badge'n matcher hvad der reelt gemmes.
  const freeRoleSet = new Set(sel.freeRoleIds || []);
  // #4295: antal blokerer aldrig nedad. Klienten spejler nu backenden præcist (kun over
  // feltstørrelsen + kaptajn + rolle-overlap), så en delvis trup altid kan gemmes, også
  // ved en førstegangs-udtagelse, som var netop den tilstand "Ryd alt" efterlader.
  const clientErrors = validateSelectionClient({ ...sel, size, sprintLeaderAllowed: data?.sprint_leader_allowed === true }); // #6321
  const selectedRiders = riders.filter((r) => sel.riderIds.includes(r.id));
  // S4: best-fit-nudge — den valgte rytter med højest rute-match til den valgte etape.
  const bestId = bestFitRiderId(riders, sel.riderIds, selectedStageIndex);
  // #3115 Gap 1b: udbruds-styrken for DENNE etape (spejler HunterExplainer) — beregnet
  // én gang her og sendt ned i RiderFitInsight pr. rytter, så den ikke genberegnes 30x.
  const breakawayStrength = hunterBreakawayStrength(selectedStageProfileType, selectedStageFinaleType);
  const atMax = sel.riderIds.length >= size.max;
  const errParams = { min: size.min, max: size.max };
  // #4295: den IKKE-blokerende afløser for #1906's hårde krav om en fuld trup. Nudgen
  // skal bygge på ryttere der er frie til NETOP dette løb, ikke på `availableCount`,
  // som er hele den raske trup og aldrig trækker bundne ryttere fra. Det var præcis den
  // utætte antagelse #4175's escape-ventil hvilede på, så ventilen udløste aldrig for et
  // hold med ryttere nok på papiret men ingen ledige til dagens løb. Hinten er ren
  // visning: den går ALDRIG i clientErrors, så Gem-knappen forbliver aktiv.
  const selectedIdSet = new Set(sel.riderIds);
  // #6139: en rytter der traenede i dag (Train now) er heller ikke fri til dette loeb.
  // #6964: en for gammel rytter (ungdomsløb) er heller ikke fri.
  const freeLeft = riders.filter((r) => !r.injured && !r.overAge && !boundByRider.has(r.id) && !selectedIdSet.has(r.id)
    && !trainNowLocked.has(r.id)).length;
  // Vises først når manageren har udtaget mindst én rytter: på et urørt panel er
  // "7 pladser står åbne" bare en gentagelse af undertekstens "udtag op til {max}".
  //
  // #4295: gulvet (6) gør at der nu er TO ting at sige om en delvis trup, og hvilken der
  // er sand afhænger af holdets frie ryttere. Reglen ligger ét sted (partialSquadOutlook),
  // så panelet og dagsboardets kolonne aldrig kan sige to forskellige ting om samme løb.
  // Linjen er ren visning: den går ALDRIG i clientErrors, så Gem-knappen forbliver aktiv.
  //
  // #4917: `raceLive` (stages_completed > 0) er FJERNET herfra — panelet mountes af
  // RaceTeamTab KUN når løbssidens fase er "before" (racePageTabs.racePhase), og den
  // fase kræver strengt stages_completed === 0. `raceLive` var derfor altid false her
  // (uopnåelig dødgren, fund i #4917's verifikation) — raceLiveNote-linjen, det ekstra
  // disabled-kriterie på checkboxene og raceLive-argumentet til partialSquadOutlook
  // (default false) er alle fjernet. partialSquadOutlook beholder parameteren — RaceColumn
  // (dagsboardet) kalder den STADIG med et ægte raceLive (`locked`), det er kun panelets
  // egen, altid-falske kopi der er væk. Serverens spejl-guard (#1825/selection_race_started
  // i raceSelection.js) håndhæver frysningen uændret — den er backend, ikke denne fil.
  // #6740: en skadet udtaget rytter tæller ikke med i gulvet: motoren fjerner ham ved start.
  const fitSelected = selectedRiders.filter((r) => !r.injured).length;
  const outlook = partialSquadOutlook({
    selected: fitSelected, injured: selectedRiders.length - fitSelected, free: freeLeft, fieldMax: size.max,
  });
  // #4295 opfølgning: en 0-valgt trup er IKKE det samme udsagn som en delvis trup — se
  // partialSquadOutlook. `emptySelection` vælger de to dedikerede sætninger i stedet for
  // "N pladser åbne", som ville være tomt/misvisende når intet er valgt endnu.
  // #9504: et løb, spilleren selv har ryddet, fylder assistenten ikke. `cleared` er serverens svar
  // og gælder kun, mens truppen er tom; et gem med ryttere fjerner det (se setData efter gem).
  const isCleared = data.cleared === true && sel.riderIds.length === 0;
  // null = serveren kunne ikke læse det: panelet siger det, i stedet for at love noget om assistenten.
  const clearedUnknown = data.cleared === null && sel.riderIds.length === 0;
  const partialHint = isCleared
    ? t("selection.clearedOutcome", { count: 1 })
    : clearedUnknown
    ? t("selection.clearedUnknown")
    : outlook
    ? t(`selection.${outlook.kind === "startsShort" ? "startsShort" : outlook.kind === "willNotStart"
      ? (outlook.emptySelection ? "willNotStartEmpty" : "willNotStart")
      : outlook.kind === "assistantFills"
        ? (outlook.emptySelection ? "assistantFillsEmpty" : "partialHint")
        : outlook.kind === "assistantFillsToMin" ? "partialHintToMin" : "partialHintStarts"}`, outlook)
    : null;
  const saving = status === "saving";
  // #3310 quality-fix: Auto-select kører en server-mutation (delete+insert) på samme
  // race_entries-rækker som et manuelt Gem. Uden dette gør en manuel toggle/klik MENS
  // auto-select's POST+reload stadig kører til et race mod loadSelection()'s
  // efterfølgende setSel() (sidste skriv vinder, ikke-deterministisk). Alle kontroller
  // der kan ændre/gemme udtagelsen låses derfor også under auto-select-loading, ikke
  // kun under saving.
  // #5222: se earlyBusy ovenfor for hvorfor reloadFailed laaser ligesom loading.
  const busy = saving || autoStatus === "loading" || autoStatus === "reloadFailed";
  // #1747: skjul skadede ryttere. En allerede-udtaget (skadet) rytter forbliver
  // synlig så manageren ikke mister overblikket over en ugyldig udtagelse.
  const injuredCount = riders.filter((r) => r.injured).length;
  const filteredRiders = hideInjured
    ? riders.filter((r) => !r.injured || sel.riderIds.includes(r.id))
    : riders;
  // #1951: sortering er opt-in. Ingen aktiv nøgle (sort.sort == null) → behold
  // backendens oprindelige rækkefølge. Først når manageren vælger en kolonne/
  // dropdown-nøgle sorteres en kopi (muter aldrig prop'en) via den delte comparator.
  const visibleRiders = sort.sort
    ? [...filteredRiders].sort(selectionComparator(sort.sort, sort.dir, selectedStageIndex))
    : filteredRiders;

  // #1951: header-klik (desktop) + dropdown (mobil) deler samme cyklus-konvention
  // som resten af rytter-tabellerne (klik aktiv nøgle = vend retning; klik ny
  // nøgle = nøglens default-retning). routeMatch-kolonnen viser "Suitability"
  // når ingen etape er valgt — sort-nøglen er den samme (effektivt fit falder
  // tilbage til løb-snittet).
  function handleSort(key) {
    setSort((s) => (s.sort === key
      ? { sort: key, dir: s.dir === "desc" ? "asc" : "desc" }
      : { sort: key, dir: selectionDefaultSortDir(key) }));
  }
  // Label for fit-kolonnen/sort-nøglen: rute-match når en etape er valgt, ellers
  // generel egnethed.
  const fitSortLabel = selectedStageIndex != null ? t("selection.routeMatch") : t("selection.suitability");

  // #5098 (CodeRabbit 14/9): save() og autoSelect() skrev deres resultat uden at
  // spørge om de stadig hører til DET løb panelet viser. Skifter raceId mens et
  // PUT/POST er undervejs (samme route, andet løb — panelet remountes ikke),
  // kunne et gammelt svar markere det NYE løb som gemt, rydde dets `touched` og
  // åbne reload-porten midt i en urørt udtagelse. Samme generations-guard som
  // loadSelection allerede bruger (#3310), nu også på skrive-vejene.
  //
  // Kaldes på HVERT punkt hvor handleren vågner igen efter et await: efter
  // authHeaders(), efter fetch'et, efter loadSelection() og i catch-grenen. Begge
  // handlere sætter til gengæld deres låse-status ("saving"/"loading") SYNKRONT
  // før det første await — ellers står fladen åben for redigering i det vindue,
  // og den ændring ville dropDraft() bagefter slette som "gemt".
  function isStale(generation) {
    return generation !== generationRef.current;
  }

  // #5098: serveren har overtaget sandheden (et lykkedes Gem eller assistentens
  // udtagelse) — udkastet må ikke kunne dukke op igen bagefter og gen-vise en
  // tilstand manageren allerede er færdig med.
  function dropDraft() {
    forgetSelectionDraft(raceId);
    setRestoredDraft(false);
    setTouched(false);
  }

  function update(next) {
    setSel(next);
    // #5098: hvert eneste klik lægger sig i udkastet, så det er der uanset
    // hvornår manageren forlader panelet.
    rememberSelectionDraft(raceId, next);
    if (!touched) setTouched(true);
    if (status !== "idle") setStatus("idle");
    if (errorKey) setErrorKey(null);
  }

  // <select> stringificerer values — slå tilbage til rytterens originale id-type.
  function riderIdFromValue(value) {
    const rider = riders.find((r) => String(r.id) === value);
    return rider ? rider.id : null;
  }

  function setRole(key, value) {
    const riderId = riderIdFromValue(value);
    const next = { ...sel, [key]: riderId };
    // #7239: én rolle pr. rytter. Får en rytter en ny rolle, slippes hans gamle, så
    // panelet aldrig selv laver et rolle-overlap (fx kaptajnen valgt som delt kaptajn).
    if (riderId != null) {
      for (const other of ["captainId", "sprintCaptainId", "hunterId", "coCaptainId", "luxuryHelperId"]) { // #5982
        if (other !== key && next[other] === riderId) next[other] = null;
      }
      next.freeRoleIds = (next.freeRoleIds || []).filter((id) => id !== riderId);
    }
    update(next);
  }

  async function save() {
    // #5098 (CodeRabbit): fladen låses FØR det første await. authHeaders() kan gå
    // på netværk, og en ændring i det vindue ville dropDraft() bagefter slette som
    // "gemt" — uden at den nogensinde nåede med i kaldet.
    const gen = generationRef.current;
    setStatus("saving");
    setErrorKey(null);
    setErrorDetail(null);
    // #3310 quality-fix: save() og autoSelect() deler statusvisningen nedenunder,
    // så et forældet resultat fra DEN ANDEN handler skal ryddes ved start af hver —
    // ellers kan et gammelt "Could not auto-select" stå tilbage ved siden af et
    // netop lykkedes manuelt Gem (og omvendt).
    if (autoStatus !== "idle") setAutoStatus("idle");
    const headers = await authHeaders();
    // Et forældet kald må hverken låse eller låse op det løb panelet nu viser.
    if (isStale(gen)) return;
    if (!headers) { setStatus("idle"); return; }
    // #2376: round-trip er OBLIGATORISK — panelet har intet UI til at ÆNDRE free_role,
    // men et gem herfra må ikke wipe free_role'r sat af boardet. Filtreret til ryttere
    // der stadig er i den (evt. lige nu redigerede) trup, så en fjernet rytter ikke
    // efterlader et forældet id i arrayet.
    const freeRoleIds = (sel.freeRoleIds || []).filter((id) => sel.riderIds.includes(id));
    // #7239: den delte kaptajn sendes altid med, så et gem herfra aldrig nulstiller ham.
    const coCaptainId = sel.coCaptainId != null && sel.riderIds.includes(sel.coCaptainId) ? sel.coCaptainId : null;
    // #5982: luksushjaelperen sendes ogsaa altid med (kun i loeb der kender rollen).
    const luxuryHelperId = data?.sprint_leader_allowed === true && sel.luxuryHelperId != null && sel.riderIds.includes(sel.luxuryHelperId) ? sel.luxuryHelperId : null;
    try {
      const url = `${API}/api/races/${raceId}/selection`;
      const submitted = {
        rider_ids: sel.riderIds,
        captain_id: sel.captainId,
        sprint_captain_id: sel.sprintCaptainId,
        hunter_id: sel.hunterId,
        free_role_ids: freeRoleIds,
        co_captain_id: coCaptainId,
        ...(data?.sprint_leader_allowed === true ? { luxury_helper_id: luxuryHelperId } : {}),
      };
      const res = await saveSelectionWithReadback(
        submitted,
        () => apiFetch(url, { method: "PUT", headers, body: JSON.stringify(submitted) }),
        async (signal) => {
          if (isStale(gen)) return { ok: false };
          const response = await apiFetch(url, { headers, cache: "no-store", signal });
          return /** @type {import("../../lib/planningWorkbenchData.ts").ApiResult} */ (response);
        },
      );
      const body = res.data || {};
      if (isStale(gen)) return;
      if (!res.ok) {
        setStatus("error");
        setErrorKey(body.error || "generic");
        // #2637 (bug 3): backend navngiver nu konflikten (rytter + løb) i stedet for en
        // opak kode — brug den førte konflikt til en klar, konkret besked.
        const conflict = Array.isArray(body.conflicts) ? body.conflicts[0] : null;
        setErrorDetail(conflict ? { rider: conflict.rider_name ?? "—", race: conflict.race_name ?? conflict.bound_race_name ?? "—" } : null);
        return;
      }
      setStatus("saved");
      onSaved?.();
      // #9181: dashboardets huskede "udtagelse mangler" er forældet efter et gem.
      forgetSquadCtaHint();
      // #5159 (CodeRabbit 11/9): kladden ER nu serverens, saa reload-porten skal
      // aabne igen. Uden det blev `touched` staaende resten af panelets levetid,
      // og en spiller der havde gemt for laenge siden ville aldrig faa
      // opdateringen automatisk — kun via banneret. `touched` styrer ogsaa
      // visningen af klient-valideringen, som er tom lige efter et lykkedes gem.
      // #5098: dropDraft() gør begge dele — glemmer udkastet OG åbner porten.
      dropDraft();
      // Efter manuel gem er udtagelsen ikke længere assistentens.
      setData((d) => (d
        ? {
            ...d,
            withdrawn: false,
            cleared: sel.riderIds.length === 0 ? d.cleared : false,
            selection: {
              rider_ids: sel.riderIds,
              captain_id: sel.captainId,
              sprint_captain_id: sel.sprintCaptainId,
              hunter_id: sel.hunterId,
              free_role_ids: freeRoleIds,
              ...(coCaptainId != null ? { co_captain_id: coCaptainId } : {}),
              ...(luxuryHelperId != null ? { luxury_helper_id: luxuryHelperId } : {}),
              is_auto_filled: false,
            },
          }
        : d));
    } catch {
      if (isStale(gen)) return;
      setStatus("error");
      setErrorKey("generic");
    }
  }

  // #2180/#3310: et-kliks assistent-udtagelse — samme motor som Race Hub's
  // dag-scopede "Auto-udfyld", skaleret til dette ene løb. Blokeres serverside (409)
  // hvis holdet allerede har en manuel entry; et rent auto-udfyldt felt overskrives.
  // Efter succes genindlæses panelet via loadSelection() så trup + roller + is_auto_filled
  // afspejler det assistenten netop gemte, uden en fuld sidegenindlæsning.
  async function autoSelect() {
    const gen = generationRef.current;
    setAutoStatus("loading");
    // #3310 quality-fix: ryd et evt. forældet manuelt gem-resultat (status/errorKey/
    // errorDetail) ved start af auto-select, af samme grund som ovenfor i save().
    if (status !== "idle") setStatus("idle");
    if (errorKey) setErrorKey(null);
    if (errorDetail) setErrorDetail(null);
    const headers = await authHeaders();
    if (isStale(gen)) return;
    if (!headers) { setAutoStatus("idle"); return; }
    try {
      const res = await apiFetch(`${API}/api/races/${raceId}/selection/auto`, { method: "POST", headers });
      if (isStale(gen)) return;
      if (!res.ok) { setAutoStatus("error"); return; } // dækker også limited/unauthorized
      dropDraft();
      onSaved?.();
      // #5222 (CodeRabbit-opfoelger fra #5206): loadSelection() kan fejle (auth,
      // HTTP, parse, netvaerk) EFTER en lykkedes server-mutation. dropDraft()
      // ovenfor har allerede glemt udkastet og aabnet reload-porten, saa uden
      // dette tjek ville panelet laase op med den GAMLE `sel` (aldrig opdateret
      // til det assistenten netop gemte) og fremstaa som idle/gemt — manageren
      // kunne saa redigere/gemme en foraeldet trup oven i udtagelsen serveren
      // allerede har. Kun "idle" ved en LYKKEDES genindlaesning; ellers forbliver
      // kontrollerne laaste (se busy/earlyBusy) og en "Proev igen"-knap tilbyder
      // et nyt loadSelection()-forsoeg (retryReload nedenfor).
      const reloaded = await loadSelection();
      if (isStale(gen)) return;
      setAutoStatus(reloaded ? "idle" : "reloadFailed");
    } catch {
      if (isStale(gen)) return;
      setAutoStatus("error");
    }
  }

  // #5222: "Prøv igen" efter en fejlet genindlæsning post-auto-udtag. Genbruger
  // "loading" som mellemtilstand (samme laasning som resten af assistent-flowet)
  // og lander enten på idle (lykkedes) eller reloadFailed igen (stadig galt).
  async function retryReload() {
    const gen = generationRef.current;
    setAutoStatus("loading");
    const reloaded = await loadSelection();
    if (isStale(gen)) return;
    setAutoStatus(reloaded ? "idle" : "reloadFailed");
  }

  return (
    <>
    <RefreshStatus waiting={!fresh} label={t("common.loading")} />
    <section data-testid="race-selection-panel" inert={!fresh} aria-busy={!fresh} className="bg-cz-card border border-cz-border rounded-cz overflow-hidden">
      {data.withdrawn && <p className="px-4 pt-3 text-xs text-cz-warning">{t("selection.rejoinNote")}</p>}
      {/* Header: titel + tæller */}
      <div className="px-4 py-3 border-b border-cz-border flex flex-col sm:flex-row sm:items-center justify-between gap-1">
        <div>
          <h2 className="font-semibold text-cz-1 text-sm">{t("selection.title")}</h2>
          <p className="text-cz-3 text-xs">{t("selection.subtitle", { max: size.max, min: MIN_RACE_ENTRIES })}</p>
          <p data-testid="selection-min-hint" className="text-cz-3 text-xs">{t("selection.minHint", { min: MIN_RACE_ENTRIES })}</p>
        </div>
        <span className="text-xs font-mono text-cz-2 whitespace-nowrap">
          {t("selection.count", { count: sel.riderIds.length, max: size.max })}
        </span>
      </div>

      {/* #6139: laasen staar FOER man proever at gemme (mockup pin 1): tidspunkt + hvem. */}
      {trainNowLocked.size > 0 && (
        <div
          role="status"
          data-testid="race-selection-train-now-lock"
          className="px-4 py-2 flex items-start gap-2 text-xs text-cz-1 bg-cz-warning-bg border-b border-cz-warning/30"
        >
          <LockIcon size={14} aria-hidden="true" className="mt-px shrink-0 text-cz-warning" />
          <span>
            <span className="font-semibold">{trainNowCopy.title}</span>{" "}
            {trainNowCopy.body}
          </span>
        </div>
      )}

      {/* #3809: kolonne-tilstand — "Current" viser rutematch/form/træthed (dagens
          visning), "Abilities" viser de 15 evner (samme rå tal som Mit Hold's
          evne-tilstand). Segmenteret knap-bånd, samme mønster/styling som
          TeamPage's SquadTab tableMode-toggle (#2906). */}
      <div className="px-4 py-2 border-b border-cz-border flex justify-end">
        <div className="flex rounded-cz border border-cz-border overflow-hidden">
          {[
            { key: "current", label: t("selection.mode.current") },
            { key: "abilities", label: t("selection.mode.abilities") },
          ].map((m) => (
            <button key={m.key} type="button" onClick={() => setViewMode(m.key)} aria-pressed={viewMode === m.key}
              className={`px-3 py-1.5 text-xs font-medium transition-all
                ${viewMode === m.key
                  ? "bg-cz-accent/10 text-cz-accent-t"
                  : "bg-cz-card text-cz-2 hover:text-cz-1"}`}>
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* #1747: forklaring af egnethedstallet (det "uklare element") + skjul-skadede-toggle. */}
      <div className="px-4 py-2 border-b border-cz-border flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-cz-subtle">
        <p className="text-cz-3 text-2xs leading-snug">{t("selection.suitabilityHelp")}</p>
        {injuredCount > 0 && (
          <label className="flex items-center gap-1.5 text-xs text-cz-2 whitespace-nowrap cursor-pointer self-start sm:self-auto">
            <input
              type="checkbox"
              checked={hideInjured}
              onChange={() => setHideInjured((v) => !v)}
              className="accent-cz-accent"
            />
            {t("selection.hideInjured")}
          </label>
        )}
      </div>

      {/* S4: delt "why this rider"-hint — kobler etapens terræn til dit stærkeste fit. */}
      {selectedStageBucket && bestId && (
        <p className="px-4 py-2 text-2xs leading-snug text-cz-2 bg-cz-subtle border-b border-cz-border">
          {t("selection.whyBest", {
            bucket: t(`strategy.buckets.${selectedStageBucket}`),
            name: riders.find((r) => r.id === bestId)?.name ?? "",
          })}
        </p>
      )}

      {/* #5098: panelet åbnede på managerens ugemte udkast (han var forbi en
          anden fane og kom tilbage). Én kort linje, så han ikke tror det står
          gemt — den forsvinder i samme sekund han gemmer. */}
      {restoredDraft && touched && (
        <p data-testid="selection-draft-restored" className="px-4 py-2 text-xs text-cz-2 bg-cz-subtle border-b border-cz-border">
          {t("selection.draftRestored")}
        </p>
      )}

      {data.selection?.is_auto_filled && (
        <p className="px-4 py-2 text-xs text-cz-2 bg-cz-subtle border-b border-cz-border">
          {t("selection.autoPicked")}
        </p>
      )}

      {/* Rytterliste — responsivt. På mobil (<sm) en stablet liste: en 5-kolonne
          tabel kræver ~488px og tvinger en vandret scroll-container på 393px-
          viewporten. Under Playwrights Pixel 5 (isMobile) emulering skævvrider
          den overflow-container hit-testet på "Gem udtagelse"-knappen nedenunder,
          så klikket rammer en tabel-celle i stedet (#1834, frontend-smoke rød på
          CI). Stablede kort fjerner overflow'en helt + er bedre mobil-UX.
          Fra sm og op vises den klassiske tabel. */}
      {/* #1951: mobil-sortering — desktop sorterer via kolonne-headers, men på
          mobil er der ingen header-række. Denne kontrol eksponerer samme sort-
          nøgler og deler handleSort med tabellen (ingen ny sort-logik). */}
      <SelectionSortControl sort={sort} onSort={handleSort} fitLabel={fitSortLabel} t={t} viewMode={viewMode} tRider={tRider} />
      <ul className="sm:hidden divide-y divide-cz-border">
        {visibleRiders.map((rider) => {
          const checked = sel.riderIds.includes(rider.id);
          const bound = boundByRider.get(rider.id) ?? null;
          // #2265: en bunden, IKKE-valgt rytter kan ikke tilføjes; en bunden, VALGT rytter
          // beholder aktiv checkbox så konflikten kan løses ved at fjerne ham.
          // #2637: en skadet rytter må ALDRIG TILFØJES, men skal altid kunne FJERNES —
          // fjernelse er altid tilladt, kun tilføjelse valideres. Tidligere gjorde
          // `rider.injured` alene checkboxen disabled UANSET checked-state, så en
          // allerede-udtaget skadet rytter sad permanent fast i truppen (Discord-bug).
          const lockedByTrainNow = trainNowLocked.has(rider.id); // #6139
          const disabled = ((rider.injured || rider.overAge) && !checked) || (bound && !checked) || (!checked && atMax) || busy || lockedByTrainNow;
          const fitLabel = selectedStageIndex != null ? t("selection.routeMatch") : t("selection.suitability");
          return (
            <li key={rider.id} className={rider.injured || rider.overAge || (bound && !checked) || lockedByTrainNow ? "opacity-60" : ""}>
              {/* #3520: checkboxen er den ENESTE vælger — labelen wrapper kun den, ikke
                  længere navnet (spillerforslag: navneklik skal åbne profil, ikke toggle). */}
              <div className="flex items-start gap-3 px-4 py-3">
                <label className={`flex items-center pt-0.5 shrink-0 ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    aria-label={rider.name}
                    onChange={() => update(toggleRider(sel, rider.id, size.max))}
                    className="accent-cz-accent disabled:cursor-not-allowed"
                  />
                </label>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* #3520: navnet åbner rytterens profil-popup — påvirker IKKE sel. */}
                    <button
                      type="button"
                      onClick={() => setProfileRider(rider)}
                      aria-label={t("selection.riderProfile.viewProfile", { name: rider.name })}
                      className="text-cz-1 font-medium text-left hover:text-cz-accent-t hover:underline transition-colors"
                    >
                      {rider.name}
                    </button>
                    {rider.injured && (
                      <span className="text-3xs px-2 py-0.5 rounded-full bg-cz-danger/10 text-cz-danger border border-cz-danger/20">
                        {t("selection.injured")}
                      </span>
                    )}
                    {rider.overAge && <OverAgeBadge label={t("selection.overAge")} />}
                    {lockedByTrainNow && <TrainNowRiderBadge label={trainNowCopy.rider} />}
                    {bound && (
                      <span className={`text-3xs px-2 py-0.5 rounded-full border ${checked
                        ? "bg-cz-danger/10 text-cz-danger border-cz-danger/20"
                        : "bg-cz-subtle text-cz-3 border-cz-border"}`}>
                        {t(checked ? "selection.boundConflict" : "selection.boundIn", { race: bound.bound_race_name ?? "" })}
                      </span>
                    )}
                    {checked && freeRoleSet.has(rider.id) && (
                      <span className="text-3xs px-2 py-0.5 rounded-full bg-cz-subtle text-cz-accent-t border border-cz-accent/30">
                        {t("selection.freeRole")}
                      </span>
                    )}
                    <RiderTypeBadge primaryType={rider.primaryType} secondaryType={rider.secondaryType} />
                  </div>
                  {/* #7715: i begge visninger, ligesom ved navnet på desktop. */}
                  {selectionTimeLimitRisk(rider, selectedStageIndex) && <div className="mt-1.5"><TimeLimitRiskMark /></div>}
                  {/* #3809: mobil-listen viser enten dagens fit/form/træthed-linje,
                      eller (viewMode="abilities") et kompakt gitter med alle 15 evner. */}
                  {viewMode === "abilities" ? (
                    <div className="mt-1.5 grid grid-cols-3 gap-x-3 gap-y-1">
                      {STATS.map(({ key, label }) => (
                        <div key={key} className="flex items-center justify-between gap-1">
                          <span className="text-cz-3 uppercase text-3xs tracking-wide" title={tRider(`racePreview.derived.${key}`)}>{label}</span>
                          <span className="inline-block min-w-[22px] text-center text-2xs font-mono px-1 py-0.5 rounded"
                            style={statStyle(rider.abilities?.[key] || 0)}>
                            {rider.abilities?.[key] ?? "-"}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="mt-1.5 flex items-center gap-x-4 gap-y-1 flex-wrap text-xs text-cz-2">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="text-cz-3 uppercase text-3xs tracking-wide">{fitLabel}</span>
                        {rider.id === bestId && (
                          <span className="text-3xs uppercase tracking-wide text-cz-accent-t" title={t("selection.bestForStage")}>{t("selection.best")}</span>
                        )}
                        <FitBar score={effectiveStageFit(rider, selectedStageIndex)} />
                        <RiderFitInsight rider={rider} profileType={selectedStageProfileType} breakawayStrength={breakawayStrength} />
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="text-cz-3 uppercase text-3xs tracking-wide">{t("selection.form")}</span>
                        <span className="font-mono tabular-nums text-cz-2">{rider.form ?? "—"}</span>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="text-cz-3 uppercase text-3xs tracking-wide">{t("selection.fatigue")}</span>
                        <span className="font-mono tabular-nums text-cz-2">{rider.fatigue ?? "—"}</span>
                      </span>
                      {/* #6984 M4/M8: holdlægens ord (kun når backend sender dem). */}
                      {data?.doctor?.riders?.[rider.id] && (
                        <span className="inline-flex items-center gap-1">
                          <span className="text-cz-3 uppercase text-3xs tracking-wide">{t("selection.doctor.label")}</span>
                          <DoctorNote entry={data.doctor.riders[rider.id]} />
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="hidden sm:block overflow-x-auto">
        <table data-sortable className="w-full text-sm">
          <thead>
            {/* #1951: klikbare, sorterbare headers (delt SortTh + retnings-ikon). */}
            <tr className="border-b border-cz-border">
              <SortTh sortKey="name" sort={sort.sort} sortDir={sort.dir} onSort={handleSort}
                className="px-4 py-3 text-left font-medium text-xs uppercase">{t("selection.thRider")}</SortTh>
              <SortTh sortKey="primaryType" sort={sort.sort} sortDir={sort.dir} onSort={handleSort}
                className="px-4 py-3 text-left font-medium text-xs uppercase">{t("selection.type")}</SortTh>
              {/* #3809: "Abilities"-tilstanden erstatter rutematch/form/træthed med de
                  15 evne-kolonner (samme korte labels + tooltip-mønster som TeamPage's
                  SquadTab abilityColumns). #3898: kolonnerne er nu sorterbare — samme
                  SortTh + delte comparator som resten af panelet, evne-sort-værdien
                  hentes via selectionSortValue (lineupInsight.js), ikke en ny
                  sorterings-mekanisme. */}
              {viewMode === "abilities" ? (
                STATS.map(({ key, label }) => (
                  <SortTh key={key} sortKey={key} sort={sort.sort} sortDir={sort.dir} onSort={handleSort}
                    title={tRider(`racePreview.derived.${key}`)}
                    className="px-1.5 py-3 text-center font-medium text-3xs uppercase">
                    {label}
                  </SortTh>
                ))
              ) : (
                <>
                  <SortTh sortKey="routeMatch" sort={sort.sort} sortDir={sort.dir} onSort={handleSort}
                    className="px-4 py-3 text-right font-medium text-xs uppercase">{fitSortLabel}</SortTh>
                  <SortTh sortKey="form" sort={sort.sort} sortDir={sort.dir} onSort={handleSort}
                    className="px-4 py-3 text-right font-medium text-xs uppercase">{t("selection.form")}</SortTh>
                  <SortTh sortKey="fatigue" sort={sort.sort} sortDir={sort.dir} onSort={handleSort}
                    className="px-4 py-3 text-right font-medium text-xs uppercase">{t("selection.fatigue")}</SortTh>
                  {data?.doctor && (
                    <th className="px-4 py-3 text-right font-medium text-xs uppercase" title={t("selection.doctor.hint")}>{t("selection.doctor.label")}</th>
                  )}
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {visibleRiders.map((rider) => {
              const checked = sel.riderIds.includes(rider.id);
              const bound = boundByRider.get(rider.id) ?? null;
              // #2637: se mobil-listen ovenfor — fjernelse af en allerede-udtaget skadet
              // rytter skal altid være muligt, kun tilføjelse af en NY skadet rytter blokeres.
              const lockedByTrainNow = trainNowLocked.has(rider.id); // #6139
              const disabled = ((rider.injured || rider.overAge) && !checked) || (bound && !checked) || (!checked && atMax) || busy || lockedByTrainNow;
              return (
                <tr key={rider.id} className={`border-b border-cz-border last:border-0 hover:bg-cz-subtle ${rider.injured || rider.overAge || (bound && !checked) || lockedByTrainNow ? "opacity-60" : ""}`}>
                  <td className="px-4 py-2.5">
                    {/* #3520: checkboxen er den ENESTE vælger — labelen wrapper kun den. */}
                    <div className="flex items-center gap-2">
                      <label className={`flex items-center ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          aria-label={rider.name}
                          onChange={() => update(toggleRider(sel, rider.id, size.max))}
                          className="accent-cz-accent disabled:cursor-not-allowed"
                        />
                      </label>
                      {/* #3520: navnet åbner rytterens profil-popup — påvirker IKKE sel. */}
                      <button
                        type="button"
                        onClick={() => setProfileRider(rider)}
                        aria-label={t("selection.riderProfile.viewProfile", { name: rider.name })}
                        className="text-cz-1 font-medium text-left hover:text-cz-accent-t hover:underline transition-colors"
                      >
                        {rider.name}
                      </button>
                      {rider.injured && (
                        <span className="text-3xs px-2 py-0.5 rounded-full bg-cz-danger/10 text-cz-danger border border-cz-danger/20">
                          {t("selection.injured")}
                        </span>
                      )}
                      {rider.overAge && <OverAgeBadge label={t("selection.overAge")} />}
                      {lockedByTrainNow && <TrainNowRiderBadge label={trainNowCopy.rider} />}
                      {selectionTimeLimitRisk(rider, selectedStageIndex) && <TimeLimitRiskMark />}
                      {bound && (
                        <span className={`text-3xs px-2 py-0.5 rounded-full border whitespace-nowrap ${checked
                          ? "bg-cz-danger/10 text-cz-danger border-cz-danger/20"
                          : "bg-cz-subtle text-cz-3 border-cz-border"}`}>
                          {t(checked ? "selection.boundConflict" : "selection.boundIn", { race: bound.bound_race_name ?? "" })}
                        </span>
                      )}
                      {checked && freeRoleSet.has(rider.id) && (
                        <span className="text-3xs px-2 py-0.5 rounded-full bg-cz-subtle text-cz-accent-t border border-cz-accent/30 whitespace-nowrap">
                          {t("selection.freeRole")}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <RiderTypeBadge primaryType={rider.primaryType} secondaryType={rider.secondaryType} appearance="line" />
                  </td>
                  {viewMode === "abilities" ? (
                    STATS.map(({ key }) => (
                      <td key={key} className="px-1.5 py-2.5 text-center">
                        <span className="inline-block min-w-[24px] text-center text-xs font-mono px-1 py-0.5 rounded"
                          style={statStyle(rider.abilities?.[key] || 0)}>
                          {rider.abilities?.[key] ?? "-"}
                        </span>
                      </td>
                    ))
                  ) : (
                    <>
                      <td className="px-4 py-2.5 text-right">
                        <span className="inline-flex items-center gap-2 justify-end">
                          {rider.id === bestId && (
                            <span className="text-3xs uppercase tracking-wide text-cz-accent-t" title={t("selection.bestForStage")}>{t("selection.best")}</span>
                          )}
                          <FitBar score={effectiveStageFit(rider, selectedStageIndex)} />
                          <RiderFitInsight rider={rider} profileType={selectedStageProfileType} breakawayStrength={breakawayStrength} />
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs text-cz-2">{rider.form ?? "—"}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs text-cz-2">{rider.fatigue ?? "—"}</td>
                      {data?.doctor && (
                        <td className="px-4 py-2.5 text-right"><DoctorNote entry={data.doctor.riders?.[rider.id]} /></td>
                      )}
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Roller + gem */}
      <div className="px-4 py-3 border-t border-cz-border space-y-3">
        {/* Ejer 25/12 (Refs #8355): reglen står over felterne, men kun i løb, hvor en sprinter er nok. */}
        {data.sprint_leader_allowed === true && !fullyTrainNowLocked && <p data-testid="captain-or-sprinter" className="mb-2 text-xs text-cz-2">{t("selection.captainOrSprinter")}</p>}
        <div className="flex flex-wrap gap-3">
          <RoleSelect
            label={t("selection.captain")}
            value={sel.captainId}
            riders={selectedRiders}
            emptyLabel="—"
            disabled={busy || fullyTrainNowLocked}
            onChange={(v) => setRole("captainId", v)}
          />
          <RoleSelect
            label={t(data.sprint_leader_allowed === true ? "selection.sprinterEnough" : "selection.sprintCaptain")}
            value={sel.sprintCaptainId}
            riders={selectedRiders}
            emptyLabel={t("selection.noRole")}
            disabled={busy || fullyTrainNowLocked}
            onChange={(v) => setRole("sprintCaptainId", v)}
          />
          {/* #7239 (#5981): delt kaptajn, kun i løb der kender rollen (samme v3-gate som
              spurtkaptajn alene). Kræver en kaptajn; uden kaptajn er vælgeren låst og
              linjen siger hvorfor. Kaptajnen kan ikke vælges her (én rolle pr. rytter). */}
          {data.sprint_leader_allowed === true && (
            <RoleSelect
              label={t("selection.coCaptain")}
              value={sel.coCaptainId}
              riders={selectedRiders.filter((r) => r.id !== sel.captainId)}
              emptyLabel={t("selection.noRole")}
              disabled={busy || fullyTrainNowLocked || (!sel.captainId && !sel.coCaptainId)}
              onChange={(v) => setRole("coCaptainId", v)}
              hint={sel.captainId ? t("selection.coCaptainHint") : t("selection.errors.selection_co_captain_requires_captain")}
            />
          )}
          {/* #5982: luksushjaelperen, samme v3-gate. En hjaelper med en faerdig etapeplan; lederne
              kan ikke vaelges her (én rolle pr. rytter). */}
          {data.sprint_leader_allowed === true && (
            <RoleSelect
              label={t("selection.luxuryHelper")}
              value={sel.luxuryHelperId}
              riders={selectedRiders.filter((r) => r.id !== sel.captainId && r.id !== sel.coCaptainId && r.id !== sel.sprintCaptainId)}
              emptyLabel={t("selection.noRole")}
              aria-busy={saving}
              disabled={busy || fullyTrainNowLocked}
              onChange={(v) => setRole("luxuryHelperId", v)}
              hint={t("selection.luxuryHelperHint")}
            />
          )}
          {/* #1884: jaeger-dropdownen er VAEK herfra — valget bor i
              HunterExplainer nedenfor, hvor forklaringen af rollen og
              aggressions-rangeringen allerede stod. Een kilde til valget. */}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="space-y-0.5">
            {touched && clientErrors.map((code) => (
              <p key={code} className="text-xs text-cz-warning">
                {t(`selection.errors.${code}`, errParams)}
              </p>
            ))}
            {/* #4295: to grader af samme linje. Fylder assistenten pladserne, er det en
                neutral oplysning (text-cz-3). Stiller holdet slet ikke op, er det en
                konsekvens manageren skal se FØR han klikker Gem — text-cz-warning, samme
                sprog som "mangler ryttere"-chippen på brættet, ikke text-cz-danger: en
                delvis trup er stadig lovlig at gemme, det er ikke en fejl. */}
            {partialHint && (
              <p
                data-testid="selection-partial-hint"
                data-outlook={isCleared ? "cleared" : clearedUnknown ? "unknown" : outlook.kind}
                className={`text-xs ${(isCleared || clearedUnknown || outlook.kind === "willNotStart" || outlook.kind === "startsShort") ? "text-cz-warning" : "text-cz-3"}`}
              >
                {partialHint}
              </p>
            )}
            {status === "error" && errorKey && (
              <p className="text-xs text-cz-danger">
                {/* #2637: en navngivet selection_rider_bound-fejl (rytter + løb) er langt
                    mere handlingsbar end den opake generiske besked. */}
                {errorKey === "selection_rider_bound" && errorDetail
                  ? t("selection.errors.selection_rider_bound_named", errorDetail)
                  : t([`selection.errors.${errorKey}`, "selection.errors.generic"], errParams)}
              </p>
            )}
            {status === "saved" && (
              <p className="text-xs text-cz-success">{t("selection.saved")}</p>
            )}
          </div>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            {autoStatus === "error" && (
              <span className="text-xs text-cz-danger">{t("selection.autoFillError")}</span>
            )}
            {autoStatus === "reloadFailed" && (
              <span className="text-xs text-cz-danger flex items-center gap-2">
                {t("selection.autoFillReloadFailed")}
                <button
                  type="button"
                  onClick={retryReload}
                  className="underline hover:no-underline font-medium"
                >
                  {t("selection.retry")}
                </button>
              </span>
            )}
            {/* #2180/#3310: sekundær stil — guld nr. 2 er ikke tilladt, Gem forbliver
                den primære handling. */}
            <button
              type="button"
              onClick={autoSelect}
              disabled={busy || fullyTrainNowLocked || data.withdrawn}
              className="px-4 py-2 rounded-cz border border-cz-border bg-transparent text-cz-1 text-sm font-medium hover:border-cz-3 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {t("selection.autoFill")}
            </button>
            <button
              type="button"
              /* #5098: guarden bygges ved KLIKKET, ikke under render. save()
                 spørger nu generationsref'en om svaret stadig hører til dette
                 løb, og react-hooks/refs afviser (med rette) at sende en
                 ref-læsende funktion videre midt i en render. */
              onClick={(event) => saveBlock.guard(save)(event)}
              aria-busy={saving}
              disabled={busy || fullyTrainNowLocked}
              {...saveBlock.blockedProps}
              className="px-4 py-2 rounded-cz bg-cz-accent text-cz-on-accent text-sm font-semibold hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
            >
              {saving ? t("selection.saving") : t(fullyTrainNowLocked ? "selection.saveLocked" : "selection.save")}
            </button>
          </div>
        </div>
        {/* #3012: den samme note vises altid (ikke kun efter `touched`) og bærer
            reasonId, så aria-describedby på Gem-knappen peger på et rigtigt
            element uanset om formen er rørt endnu. */}
        {saveBlock.blocked && (
          <BlockedNote id={saveBlock.reasonId} pulseKey={saveBlock.pulseKey} className="text-xs justify-end">
            {saveBlock.reason}
          </BlockedNote>
        )}
      </div>

      {/* S5 (Lag 3) + #1884: VÆLG jægeren her — terræn-bevidst udbruds-styrke +
          truppen rangeret efter aggression, og rækken er selve kontrollen. */}
      <HunterExplainer
        riders={selectedRiders}
        profileType={selectedStageProfileType}
        finaleType={selectedStageFinaleType}
        hunterId={sel.hunterId}
        disabled={busy || fullyTrainNowLocked}
        onSelect={(v) => setRole("hunterId", v)}
      />

      {/* #3520: rytterens profil-popup — åbnes af navneklikket ovenfor, ændrer ALDRIG
          sel/udtagelsen. Lukkes med Escape/klik-udenfor (useModalA11y i modalen selv). */}
      <RiderMiniProfileModal
        rider={profileRider}
        selectedStageIndex={selectedStageIndex}
        bound={profileRider ? (boundByRider.get(profileRider.id) ?? null) : null}
        fitLabel={fitSortLabel}
        onClose={() => setProfileRider(null)}
      />
    </section>
    </>
  );
}

// #1951: mobil-sort-kontrol. Eksponerer de samme nøgler som desktop-headerne
// (SELECTION_SORT_KEYS) + en retnings-toggle, og deler onSort med tabellen.
// #3898: i evne-visningen ("abilities") skifter nøgle-sættet til
// SELECTION_ABILITY_SORT_KEYS (navn/type + de 15 evner, samme korte labels
// som kolonne-headerne) — routeMatch/form/fatigue findes ikke som kort dér.
//
// Bevidst et segmenteret knap-bånd, IKKE et <select>: et native <select> har
// rolle "combobox", og holdudtagelses-smoke-testen finder kaptajn-vælgeren via
// `getByRole("combobox").first()`. En sort-dropdown her ville lægge sig FØR
// kaptajn-comboboxen og kapre `.first()`, så kaptajnen aldrig blev sat og
// gem-knappen forblev disabled. Knap-båndet sorterer lige så godt på mobil,
// matcher rytter-tabellernes retnings-toggle-styling og rører ikke combobox-
// rækkefølgen. Aktiv nøgle highlightes; retnings-toggle er kun aktiv når en
// nøgle er valgt (sortering er opt-in, default = oprindelig rækkefølge).
function SelectionSortControl({ sort, onSort, fitLabel, t, viewMode, tRider }) {
  const abilities = viewMode === "abilities";
  const sortKeys = abilities ? SELECTION_ABILITY_SORT_KEYS : SELECTION_SORT_KEYS;
  const abilityLabels = Object.fromEntries(STATS.map(({ key, label }) => [key, label]));
  const labels = abilities
    ? { name: t("selection.thRider"), primaryType: t("selection.type"), ...abilityLabels }
    : {
        name: t("selection.thRider"),
        primaryType: t("selection.type"),
        routeMatch: fitLabel,
        form: t("selection.form"),
        fatigue: t("selection.fatigue"),
      };
  const active = sort.sort != null;
  const dirAria = sort.dir === "desc" ? t("selection.sort.descAria") : t("selection.sort.ascAria");
  return (
    <div className="sm:hidden flex flex-col gap-2 px-4 py-3 border-b border-cz-border">
      <span className="block text-cz-3 text-3xs uppercase tracking-wider">{t("selection.sort.label")}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {sortKeys.map((key) => {
          const on = sort.sort === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => onSort(key)}
              aria-pressed={on}
              // #3898: evne-piller genbruger den fulde evne-navn-tooltip fra
              // kolonne-headerne (samme tRider-nøgle) — korte labels alene er
              // ikke selvforklarende ("Acc", "Pos") på en lille touch-pille.
              // name/primaryType har ingen racePreview.derived-nøgle, så de
              // undtages eksplicit i stedet for at slå en tom tooltip op.
              title={abilities && key !== "name" && key !== "primaryType" ? tRider(`racePreview.derived.${key}`) : undefined}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-cz border text-xs transition-colors ${
                on
                  ? "border-cz-accent bg-cz-accent/10 text-cz-1"
                  : "border-cz-border bg-cz-subtle text-cz-2 hover:text-cz-1"
              }`}
            >
              {labels[key]}
              {on && (sort.dir === "desc"
                ? <ArrowDownIcon size={12} aria-hidden="true" />
                : <ArrowUpIcon size={12} aria-hidden="true" />)}
            </button>
          );
        })}
        {active && (
          <button
            type="button"
            onClick={() => onSort(sort.sort)}
            aria-label={dirAria}
            title={dirAria}
            className="shrink-0 flex items-center justify-center px-2.5 py-1 rounded-cz border border-cz-border bg-cz-subtle text-cz-2 hover:text-cz-1 transition-colors"
          >
            {sort.dir === "desc"
              ? <ArrowDownIcon size={14} aria-hidden="true" />
              : <ArrowUpIcon size={14} aria-hidden="true" />}
          </button>
        )}
      </div>
    </div>
  );
}

/** @param {{ label: any, value: any, riders: any[], emptyLabel: any, disabled?: boolean, onChange: (v: any) => void, hint?: any }} props */
function RoleSelect({ label, value, riders, emptyLabel, disabled, onChange, hint = null }) {
  return (
    <label className="flex min-w-0 max-w-full flex-col gap-1 text-xs text-cz-3">
      {label}
      <select
        value={value != null ? String(value) : ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className="bg-cz-subtle border border-cz-border rounded px-2 py-1 text-xs text-cz-1 disabled:opacity-50 min-w-[160px] max-w-full"
      >
        <option value="">{emptyLabel}</option>
        {riders.map((r) => (
          <option key={r.id} value={String(r.id)}>{r.name}</option>
        ))}
      </select>
      {hint && <span className="text-2xs text-cz-3 leading-snug max-w-[220px]">{hint}</span>}
    </label>
  );
}

// #6139: rytteren traenede i dag ("Train now") og er derfor afgjort for dagens loeb.
function TrainNowRiderBadge({ label }) {
  return (
    <span className="inline-flex items-center gap-1 text-3xs px-2 py-0.5 rounded-full bg-cz-subtle text-cz-3 border border-cz-border whitespace-nowrap">
      <LockIcon size={10} aria-hidden="true" />
      {label}
    </span>
  );
}

// #6964 (ejer 20/10): alder afgør ungdomsløb — rytteren er over løbets aldersgrænse.
function OverAgeBadge({ label }) {
  return (
    <span className="text-3xs px-2 py-0.5 rounded-full bg-cz-subtle text-cz-3 border border-cz-border whitespace-nowrap">
      {label}
    </span>
  );
}
