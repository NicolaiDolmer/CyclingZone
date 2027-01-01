// Race Hub Fase 1 — orkestrator for trup-fordeling-board'et. Henter aggregat-
// endpointet GET /api/races/distribution, ejer URL-params (day/scope), og gemmer
// via det eksisterende PUT /selection pr. løb (guards bevares). Afmeld via
// withdrawal-endpoint; "auto-udfyld" (dual-mode) via regenerate-endpoint.
//
// #1823: alle mutationer tjekker res.ok, viser en mappet fejlbesked (toast), og
// re-henter board'et bagefter (server-sandhed = optimistisk rollback ved fejl).
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from "react";
import { useSearchParams, Link } from "react-router";
import { passNextMove } from "../../lib/leaveGuard.ts"; // #9504
import { useTranslation } from "react-i18next";
import { authHeaders } from "../../lib/supabase"; // #4348: kanonisk kopi
import { apiFetch } from "../../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import ContextBand from "./ContextBand.jsx";
import RaceColumn from "./RaceColumn.jsx";
import AvailableRidersPool from "./AvailableRidersPool.jsx";
import DivisionStartLists from "./DivisionStartLists.jsx";
import { draftBindingMap, mergeBindingMaps, findSelectionOverlaps, groupColumnsByGameDay, shouldShowClearAllDialog, raceDayOverlaps, raceDayClashes, toDisplayRaceDay, isTrainNowLockedInColumn, trainNowLockSummary, dayClearImpact } from "../../lib/raceHubLogic.js";
import TrainNowLockBanner from "./TrainNowLockBanner.tsx"; // #6383
import { decodeDrag, dropAction } from "../../lib/raceHubDnd.js";
import { resolveBoardRoles, withClearedMark } from "../../lib/raceSelectionLogic.js";
import ClearAllDialog from "./ClearAllDialog.jsx";
import WithdrawDialog from "../planning/WithdrawDialog.tsx";
import { reportLoadFailure } from "../../lib/actionTelemetry.js";
import { isJsonContentType, responseContentType } from "../../lib/raceHubResponseGuard.ts";
import { useReloadBlock, RELOAD_BLOCK_REASONS } from "../../lib/reloadGate.js";
import { Spinner, EmptyState, ErrorState, FlagIcon, Button } from "../ui";

const API = import.meta.env.VITE_API_URL;

// Er en kolonnes kladde forskellig fra server-sandheden? (ugemte ændringer). Pure → delt af
// dirty-tælleren (UI) og beforeunload-vagten, så de aldrig divergerer.
function selectionDirty(draft, serverSel) {
  if (!draft) return false;
  const s = serverSel || {};
  const a = [...(draft.rider_ids || [])].sort().join(",");
  const b = [...(s.rider_ids || [])].sort().join(",");
  // #2376: free_role_ids er et array (flere ryttere kan dele rollen) — sorteret join,
  // samme mønster som rider_ids ovenfor.
  const fa = [...(draft.free_role_ids || [])].sort().join(",");
  const fb = [...(s.free_role_ids || [])].sort().join(",");
  return a !== b
    || (draft.captain_id ?? null) !== (s.captain_id ?? null)
    || (draft.sprint_captain_id ?? null) !== (s.sprint_captain_id ?? null)
    || (draft.hunter_id ?? null) !== (s.hunter_id ?? null)
    || (draft.co_captain_id ?? null) !== (s.co_captain_id ?? null) // #7239
    || (draft.luxury_helper_id ?? null) !== (s.luxury_helper_id ?? null) // #5982
    || fa !== fb;
}

// #8811: `onDirtyChange` (valgfri) melder board'ets ugemte kladde til en indlejrende side (den nye
// planlaegningsside), saa dens eget skift af visning kan spoerge foerst. Uden prop er board'et uaendret.
// #9504: `rememberClears` (kun den nye side): en kolonne ryddet og gemt huskes som ryddet.
/** @param {{ onDirtyChange?: (dirty: boolean) => void, rememberClears?: boolean, countInjuredAsMissing?: boolean }} [props] */
export default function RaceHubBoard({ onDirtyChange, rememberClears = false, countInjuredAsMissing = false } = {}) {
  const { t } = useTranslation("races");
  const [params, setParams] = useSearchParams();
  const scope = params.get("scope") || "mine";
  const dayParam = Number.parseInt(params.get("day"), 10);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  // #9504: laasen saettes, foer login-opslaget venter, saa et dobbeltklik aldrig sender to gem.
  const busyRef = useRef(false);
  const claimBusy = () => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    return true;
  };
  const releaseBusy = () => {
    busyRef.current = false;
    setBusy(false);
  };
  const [error, setError] = useState(null); // { code, params } | null
  // Rod A (#1823): lokal redigerings-kladde pr. kolonne. add/remove/rolle muterer
  // kladden med det samme; den PUT'es kun når den er en GYLDIG udtagelse (auto-gem-
  // når-gyldig). En ugyldig mellemtilstand (5 eller 7 på en 6/6) lever lokalt uden at
  // gemmes, så manageren kan redigere/bytte frit uden den hårde 6-og-6-lås.
  const [withdrawAsk, setWithdrawAsk] = useState(null); // raceId, mens "Vil du afmelde holdet?" er aaben (#8419)
  const [drafts, setDrafts] = useState({}); // raceId → { rider_ids, captain_id, sprint_captain_id, hunter_id }
  // #2195: er engangs-genbrugs-noten allerede afvist? (localStorage, tåler private mode)
  const [reuseNoteDismissed, setReuseNoteDismissed] = useState(() => {
    try { return localStorage.getItem("cz_learn_reuse") === "1"; } catch { return false; }
  });
  // #3061: "Clear all"-konsekvens-dialogens data — { races, now } | null. races = de ægte
  // kommende løb GET /clear-preview fandt; `now` fryses ved åbning så nedtællingerne i
  // dialogen ikke tikker mens man læser (statisk, ærligt snapshot af øjeblikket man klikkede).
  const [clearAllPreview, setClearAllPreview] = useState(null);
  // #4165: hentningen af board'et havde INGEN fejl-state. Manglende token, et
  // ikke-2xx svar og en netværksfejl returnerede alle tavst, og render-grenen
  // `!data?.enabled → null` tegnede så en helt tom flade - uden spinner, uden
  // besked, uden retry. Samme fejlklasse som usePlanner havde før #2849 bølge 6.
  // { kind: "auth" | "http" | "parse" | "network", status? } | null
  const [loadError, setLoadError] = useState(null);
  // #4165: kontekstbåndets navigation (scope-pills + dag-tidslinje) må OVERLEVE
  // en fejlet hentning. Lå den kun i success-grenen, efterlod et fejlet dag-skift
  // manageren med én knap - "Prøv igen" - der gentager præcis det samme fejlende
  // kald for den samme dag. Skallen holdes derfor uden for `data` og ryddes aldrig
  // ved fejl. { currentDay, focusDay, timeline } | null
  const [navShell, setNavShell] = useState(null);
  // #4296: hoppe-maal for en overlap- eller clash-raekkes tap (kortets border flasher
  // 1200ms). Hook'et skal staa FOER komponentens tidlige returns (loading/fejl/flag-
  // off nedenfor). Rules of Hooks tillader ikke et betinget useState.
  const [flashRaceId, setFlashRaceId] = useState(null);

  const load = useCallback(async (day) => {
    const headers = await authHeaders();
    if (!headers) {
      setLoadError({ kind: "auth" });
      reportLoadFailure("racehub_board", { kind: "auth" });
      setLoading(false);
      return;
    }
    // #5291: en tom API-base betyder at fetch rammer et RELATIVT path — altså
    // frontend'ens egen vært, som svarer HTML 200 (SPA-fallback) i stedet for et
    // 404/netværksfejl. Den fejl var usynlig for manageren (parset som JSON,
    // kastede en rå SyntaxError) og for triagen (ingen tydelig årsag i Sentry).
    // Fejl derfor EKSPLICIT her, før noget kaldes.
    if (!API) {
      setLoadError({ kind: "config" });
      reportLoadFailure("racehub_board", { kind: "config" });
      setLoading(false);
      return;
    }
    // Path som egen literal (query konkateneres separat) — holder /api/races/distribution
    // matchbar for feature-liveness-auditens frontend-scan (ellers læses qs som path-segment).
    const url = `${API}/api/races/distribution`;
    try {
      const res = await fetch(Number.isFinite(day) ? `${url}?day=${day}` : url, { headers });
      if (!res.ok) {
        // Krop-koden (fx "No team found") kommer med i telemetrien, så en gentagelse
        // kan diagnosticeres uden at gætte - den vises IKKE til manageren.
        const body = await res.json().catch(() => ({}));
        setLoadError({ kind: "http", status: res.status });
        reportLoadFailure("racehub_board", { kind: "http", status: res.status, reason: body?.error });
        return;
      }
      // #5291: en 200 er ikke nødvendigvis JSON — en SPA-fallback (tom API-base,
      // forkert proxy-rute) svarer også 200. Tjek Content-Type FØR res.json(),
      // så den kendte fejlklasse rammer parse-grenen direkte i stedet for at
      // først skulle kaste en SyntaxError fra selve parsningen.
      const contentType = responseContentType(res);
      if (!isJsonContentType(res)) {
        setLoadError({ kind: "parse", status: res.status });
        reportLoadFailure("racehub_board", { kind: "parse", status: res.status, context: { contentType } });
        return;
      }
      // #4165: parsningen har sin EGEN gren. Lå den i den ydre try, blev en
      // malformet 200-krop tagget "network" i Sentry - altså en server- eller
      // proxy-fejl fejlmeldt som spillerens forbindelse, og dermed en løgn i
      // netop den triage instrumenteringen er bygget til.
      let json;
      try {
        json = await res.json();
      } catch (cause) {
        setLoadError({ kind: "parse", status: res.status });
        reportLoadFailure("racehub_board", { kind: "parse", status: res.status, cause, context: { contentType } });
        return;
      }
      setData(json);
      setNavShell({
        currentDay: json.currentDay ?? null,
        focusDay: json.focusDay ?? null,
        timeline: json.timeline ?? null,
      });
      setLoadError(null);
    } catch (cause) {
      setLoadError({ kind: "network" });
      reportLoadFailure("racehub_board", { kind: "network", cause });
    } finally {
      setLoading(false);
    }
  }, []);

  // Retry fra fejl-fladen: vis spinneren igen, så knappen har en synlig effekt.
  // (load() sætter bevidst ikke loading=true selv - et dag-skift skal ikke rive
  // board'et ned og erstatte det med en spinner.)
  const retryLoad = () => {
    setLoading(true);
    setLoadError(null);
    load(Number.isFinite(dayParam) ? dayParam : undefined);
  };

  // Mine-board hentes kun i "mine"-scope; browse-scopes (division/others, S6) bruger
  // DivisionStartLists med sit eget read-only endpoint.
  useEffect(() => { if (scope === "mine") load(Number.isFinite(dayParam) ? dayParam : undefined); }, [load, dayParam, scope]);
  // Ugemte ændringer på board'et (afledt; delt af forlad-vagt + dag/scope-guard + UI-bar).
  const boardDirty = (data?.columns || []).some((col) => selectionDirty(drafts[col.id], col.selection) || (rememberClears && drafts[col.id]?.cleared === true));
  // Skift af dag/scope viser andre kolonner → ryd kladder (de hører til de gamle løb).
  useEffect(() => { setDrafts({}); setWithdrawAsk(null); }, [dayParam, scope]);
  // #5159 (B1): PORTEN, ikke forlad-dialogen. Boardets drag/drop lever i
  // `drafts` indtil de er en gyldig udtagelse. Et release-drevet reload maatte
  // foer dette enten kassere kladden eller — endnu vaerre — udloese sidens EGEN
  // forlad-advarsel uden at spilleren havde bedt om at forlade noget. Nu ved
  // watcheren at boardet er dirty og roerer intet; banneret er den eneste vej
  // ud, og det er spillerens eget klik. Vagten nedenfor er uaendret og daekker
  // fortsat browserens egne luk/genindlaes.
  useReloadBlock(boardDirty || busy, RELOAD_BLOCK_REASONS.DIRTY);

  // Forlad-vagt (ejer 28/6): advar ved luk/genindlæsning hvis der er ugemte ændringer.
  // (BrowserRouter → ingen useBlocker; beforeunload dækker browser-niveau.)
  useEffect(() => {
    if (!boardDirty) return;
    const handler = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [boardDirty]);
  // Layout-effekt: siden kender kladden i samme opdatering, saa et hurtigt tilbage ogsaa spoerger (#9504).
  useLayoutEffect(() => { onDirtyChange?.(boardDirty); }, [boardDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // In-app dag/scope-skift rydder kladderne (effekten ovenfor) → bekræft FØRST hvis ugemt,
  // ellers ryger ændringerne tavst (CodeRabbit). Afbryder manageren, sker skiftet ikke.
  // #9504: et ja gaelder ogsaa den indlejrende sides vagt for netop dette skift (der spoerges kun én gang).
  const confirmLeaveIfDirty = () => {
    if (!boardDirty) return true;
    const ok = window.confirm(t("racehub.leaveUnsaved"));
    if (ok) passNextMove();
    return ok;
  };
  const setDay = (d) => { if (!confirmLeaveIfDirty()) return; params.set("day", String(d)); setParams(params, { replace: true }); };
  const setScope = (s) => { if (!confirmLeaveIfDirty()) return; params.set("scope", s); setParams(params, { replace: true }); };

  // Fase 5 (#1835 / S6): read-only "andre divisioner" — pulje-vælger + bruttotrupper.
  // Egen render-gren (eget endpoint + URL-state), så mine-board'et er uændret.
  if (scope !== "mine") return <DivisionStartLists scope={scope} onScopeChange={setScope} />;

  if (loading) return <div className="flex justify-center py-10"><Spinner size={20} /></div>;
  // #4165: "kaldet fejlede" og "flaget er slukket" er to forskellige tilstande og
  // må ikke dele render-gren. Fejl → kanonisk ErrorState + secondary retry (samme
  // mønster som SeasonPlannerPage). Rækkefølgen er bindende: fejl-grenen skal ligge
  // FØR flag-grenen, ellers bliver en fejl igen tegnet som en tom flade.
  if (loadError) {
    // #4165: kontekstbåndet bliver stående. Uden det var fejl-fladen en
    // navigations-blindgyde: "Prøv igen" gentager SAMME dag og SAMME scope, så
    // en dag hvis svar konsekvent fejler kunne ikke forlades herfra. Med båndet
    // kan manageren skifte dag eller gå til en anden scope og komme videre.
    // Har ingen hentning nogensinde lykkedes, er der ingen tidslinje at vise -
    // så falder dag-rækken væk af sig selv (ContextBand), og scope-pillsene står
    // tilbage. Bemærk: data-testid'en hører til det RIGTIGE board og må ikke
    // sidde her, ellers ville "boardet er ikke tegnet" ikke længere kunne testes.
    const navDay = Number.isFinite(dayParam) ? dayParam : (navShell?.focusDay ?? navShell?.currentDay ?? 1);
    return (
      <div>
        <ContextBand
          scope={scope}
          day={navDay}
          currentDay={navShell?.currentDay ?? null}
          timeline={navShell?.timeline ?? null}
          onScopeChange={setScope}
          onDayChange={setDay}
        />
        <div className="mx-auto max-w-xl py-6">
          <ErrorState
            title={t("racehub.error.title")}
            description={
              loadError.kind === "auth" ? t("racehub.error.session")
                : loadError.kind === "parse" ? t("racehub.error.parse")
                  : t("racehub.error.body")
            }
            action={<Button variant="secondary" size="sm" onClick={retryLoad}>{t("racehub.error.retry")}</Button>}
          />
        </div>
      </div>
    );
  }
  if (!data?.enabled) return null; // flag OFF → board skjult (kalender-faner viser stadig)

  const day = Number.isFinite(dayParam) ? dayParam : (data.focusDay ?? data.currentDay);
  const columns = data.columns || [];
  const roster = columns[0]?.riders || [];
  // #6383: Train now-låsen på tværs af dagens løb (tidligste tryk + antal låste ryttere).
  const trainNowSummary = trainNowLockSummary(columns.filter((c) => !c.withdrawn).map((c) => c.trainNowLock));

  const clearDayImpact = dayClearImpact(columns, drafts); // #3428/#9499

  // Fælles mutations-wrapper: tjek res.ok, surfacér fejlkode (+ evt. params til ICU-
  // beskeden, fx min/max ved selection_wrong_size), re-hent (rollback) bagefter.
  // Returnerer true når kaldet lykkedes. #4306: toggleWithdraw skal kun rydde
  // kolonnens kladde ved et FAKTISK gennemført afmeld, ikke ved en fejlet én.
  async function mutate(req, errParams = {}) {
    if (!claimBusy()) return false;
    const headers = await authHeaders();
    if (!headers) { releaseBusy(); return false; }
    setError(null);
    let ok = true;
    try {
      const res = await req(headers);
      if (res && !res.ok) {
        ok = false;
        // #5242: req() bruger apiFetch — kroppen er allerede parset (res.data),
        // også for limited/unauthorized (der fanges her som "generic").
        const body = res.data || {};
        setError({ code: body.error || "generic", params: errParams });
      }
    } catch {
      ok = false;
      setError({ code: "generic", params: errParams });
    } finally {
      await load(day);
      releaseBusy();
    }
    return ok;
  }

  // Kladden for en kolonne: lokal redigering hvis den findes, ellers server-sandheden.
  const draftOf = (col) => drafts[col.id] || {
    rider_ids: col.selection?.rider_ids || [],
    captain_id: col.selection?.captain_id ?? null,
    sprint_captain_id: col.selection?.sprint_captain_id ?? null,
    hunter_id: col.selection?.hunter_id ?? null,
    free_role_ids: col.selection?.free_role_ids || [],
    // #7239: den delte kaptajn foelger med kladden, saa et gem herfra aldrig nulstiller ham.
    co_captain_id: col.selection?.co_captain_id ?? null,
    // #5982: luksushjaelperen ligesaa.
    luxury_helper_id: col.selection?.luxury_helper_id ?? null,
  };
  // Ugemte ændringer (ejer 28/6: INGEN auto-gem — eksplicit Gem-knap).
  // #9504: en ryddet kolonne er ugemt, til gemmet er lykkedes. Tavlens svar kender ikke mærket, saa en tom
  // trup kan ligne serverens, efter et gem fejlede midtvejs; Gem skal blive staaende, saa det kan proeves igen.
  const columnDirty = (col) => selectionDirty(drafts[col.id], col.selection) || (rememberClears && drafts[col.id]?.cleared === true);
  const dirtyColumns = columns.filter(columnDirty);
  const isDirty = dirtyColumns.length > 0;

  // commitDraft muterer KUN den lokale kladde. Persistering sker udelukkende via "Gem ændringer".
  // Rediger frit i vilkårlig rækkefølge — fjern en rytter → han er straks fri i kladden til et andet løb.
  function commitDraft(col, sel) {
    setDrafts((d) => ({ ...d, [col.id]: sel }));
  }

  // Gem ALLE ændrede kolonner i to faser, så ryttere kan flyttes mellem OVERLAPPENDE løb —
  // inkl. 2-vejs-bytte, hvor en simpel sortering deadlocker (begge løb beholder deres tilføjede
  // rytter indtil det andets PUT kører). Fase 1 frigiver (gem beholdt sæt for løb der fjerner),
  // fase 2 binder (gem fuld endelig trup). Delvis trup er gyldig (backend, top-fyldes ved race-tid).
  // Fejl pr. kolonne stopper og bevarer de resterende kladder.
  async function saveAll() {
    if (!claimBusy()) return;
    const headers = await authHeaders();
    if (!headers) { releaseBusy(); return; }
    setError(null);
    const serverIdsOf = (col) => new Set(col.selection?.rider_ids || []);
    const draftIdsOf = (col) => draftOf(col).rider_ids;
    const addedCount = (col) => { const s = serverIdsOf(col); return draftIdsOf(col).filter((id) => !s.has(id)).length; };
    const removedCount = (col) => { const d = new Set(draftIdsOf(col)); return [...serverIdsOf(col)].filter((id) => !d.has(id)).length; };
    const putColumn = async (col, ids) => {
      const sel = draftOf(col);
      // Roller skal være distinkte (backend afviser captain==sprint/hunter med role_overlap).
      // Rollerne filtreres til IDS (fase 1 gemmer kun det beholdte sæt, ikke hele kladden).
      // #7239: en kaptajn tilføjes kun når holdet ellers ikke har en lovlig leder; i v3-løb
      // er spurtkaptajnen alene lovlig (sprint_leader_allowed), samme regel som panelet.
      // #2028: fallbacken vælger efter fortjeneste (stærkeste rytter), ikke positionel ids[0].
      const suitabilityOf = (id) => col.riders?.find((r) => r.id === id)?.suitability;
      const roles = resolveBoardRoles({
        riderIds: ids, captainId: sel.captain_id, sprintCaptainId: sel.sprint_captain_id, hunterId: sel.hunter_id,
        coCaptainId: sel.co_captain_id, freeRoleIds: sel.free_role_ids || [],
        sprintLeaderAllowed: col.sprint_leader_allowed === true, suitabilityOf,
        luxuryHelperId: sel.luxury_helper_id ?? null, // #5982
      });
      // #9504: kun et tryk paa "Ryd udtagelse" er en rydning; flyttes den sidste rytter, fylder assistenten som foer.
      const body = withClearedMark({ rider_ids: ids, ...roles }, rememberClears && sel.cleared === true);
      // #2173: putColumn returnerer et resultat-objekt i stedet for selv at kalde setError.
      // Én PUT der fejler må IKKE stoppe de andre kolonners gem (det var rod-årsagen: et
      // `break` efterlod resten ugemt, mens KUN én fejl blev vist → manageren troede alt
      // blev gemt, og næste dag/scope-skift ryddede de tabte kladder tavst). saveAll samler
      // alle fejl og viser hvilke løb der IKKE blev gemt.
      let res;
      try {
        res = await apiFetch(`${API}/api/races/${col.id}/selection`, { method: "PUT", headers, body: JSON.stringify(body) });
      } catch {
        return { ok: false, error: { code: "generic", params: { min: col.size?.min, max: col.size?.max } } };
      }
      if (res && !res.ok) {
        const b = res.data || {};
        // #1983/#1984/#2637: backend's overlap-afvisning er opak ("en rytter kører et
        // overlappende løb"). Den NAVNGIVES her — rytter + det konkrete overlappende løb.
        if (b.error === "selection_rider_bound") {
          // #2637: backend sender nu `conflicts` (rytter-navn + løb-navn, server-udledt —
          // pålidelig uanset om det konfliktende løb overhovedet er en synlig kolonne på
          // BOARDET lige nu). Foretræk den frem for den lokale kladde-heuristik nedenfor,
          // som kun kan navngive konflikten når begge løb er blandt de viste kolonner
          // (rod-årsag for "fejlen forsvinder aldrig, selvom jeg rydder" — spilleren kunne
          // ikke se konflikten fordi det andet løb slet ikke var på skærmen).
          const serverConf = Array.isArray(b.conflicts) ? b.conflicts[0] : null;
          if (serverConf) {
            return {
              ok: false,
              error: { code: "selection_rider_bound_named", params: { rider: serverConf.rider_name || "—", race: serverConf.race_name || "—" } },
            };
          }
          const draftCols = columns.map((c) => ({ ...c, selection: { rider_ids: draftOf(c).rider_ids } }));
          const overlaps = findSelectionOverlaps({ columns: draftCols });
          const boundIds = new Set(b.bound_rider_ids || []);
          // Vælg KONFLIKTEN der involverer netop dette løb (col) — ikke bare en hvilken som
          // helst overlap-par med en bundet rytter (CodeRabbit): en rytter kan optræde i flere
          // overlap-par, så filtrér på col.id først, ellers navngives det forkerte blokerende løb.
          const conf =
            overlaps.find((o) => o.raceIds.includes(col.id) && boundIds.has(o.riderId)) ||
            overlaps.find((o) => o.raceIds.includes(col.id));
          if (conf) {
            const riderName = roster.find((r) => r.id === conf.riderId)?.name || "—";
            const otherName = conf.raceIds[0] === col.id ? conf.raceNames[1] : conf.raceNames[0];
            return { ok: false, error: { code: "selection_rider_bound_named", params: { rider: riderName, race: otherName } } };
          }
        }
        return { ok: false, error: { code: b.error || "generic", params: { min: col.size?.min, max: col.size?.max } } };
      }
      return { ok: true };
    };
    const savedIds = [];
    const releasedFinal = new Set(); // rene fjernelser: endelige allerede efter fase 1
    const failedCols = []; // #2173: løb der IKKE blev gemt (navn + fejl), til den tydelige besked
    // Kolonner hvis fase-1-frigivelse fejlede: deres tilføjede ryttere er ikke frigivet
    // sikkert, så de springes også over i fase 2 (undgå at binde mod et ikke-frigivet sæt).
    const releaseFailed = new Set();
    let firstError = null;
    const recordFail = (col, error) => {
      failedCols.push(col);
      if (!firstError) firstError = error; // bevar den mest specifikke (fx navngiven binding)
    };
    try {
      // Fase 1 (frigiv): løb der fjerner ryttere → gem deres beholdte sæt (kladde ∩ server) først.
      // #2173: fortsæt gennem ALLE (ingen break) — én fejl stopper ikke resten.
      for (const col of dirtyColumns) {
        if (removedCount(col) === 0) continue;
        const retained = draftIdsOf(col).filter((id) => serverIdsOf(col).has(id));
        const r = await putColumn(col, retained);
        if (!r.ok) { recordFail(col, r.error); releaseFailed.add(col.id); continue; }
        if (addedCount(col) === 0) { releasedFinal.add(col.id); savedIds.push(col.id); }
      }
      // Fase 2 (bind): gem fuld endelig trup for resten — tilføjede ryttere er nu frie på serveren.
      for (const col of dirtyColumns) {
        if (releasedFinal.has(col.id) || releaseFailed.has(col.id)) continue;
        const r = await putColumn(col, draftIdsOf(col));
        if (!r.ok) { recordFail(col, r.error); continue; }
        savedIds.push(col.id);
      }
    } catch {
      setError({ code: "generic" });
    } finally {
      await load(day);
      setDrafts((d) => { const next = { ...d }; for (const id of savedIds) delete next[id]; return next; });
      releaseBusy();
    }
    // #2173: tydelig besked om at gemme delvist fejlede — navngiv de løb der IKKE blev gemt,
    // så en enkelt fejl aldrig kan skjule et tavst tab af en anden kolonnes udtagelse.
    if (failedCols.length === 1) {
      setError(firstError);
    } else if (failedCols.length > 1) {
      setError({ code: "saveAllPartial", params: { races: failedCols.map((c) => c.name).join(", ") } });
    }
  }

  const discardAll = () => { setDrafts({}); setError(null); };

  // #6383: en rytter der har trænet i dag (Train now) kan hverken tilføjes eller fjernes i det
  // løb — samme regel som udtagelsespanelet og backendens afvisning (#6139). Kladden rører
  // ham aldrig, så "Gem" aldrig sender en ændring serveren alligevel ville afvise.
  const addRider = (raceId, riderId) => {
    const col = columns.find((c) => c.id === raceId);
    if (!col || isTrainNowLockedInColumn(col, riderId)) return;
    const cur = draftOf(col);
    if (cur.rider_ids.includes(riderId)) return;
    commitDraft(col, { ...cur, rider_ids: [...cur.rider_ids, riderId], cleared: false });
  };
  const removeRider = (raceId, riderId) => {
    const col = columns.find((c) => c.id === raceId);
    if (!col || isTrainNowLockedInColumn(col, riderId)) return;
    const cur = draftOf(col);
    commitDraft(col, {
      rider_ids: cur.rider_ids.filter((id) => id !== riderId),
      captain_id: cur.captain_id === riderId ? null : cur.captain_id,
      sprint_captain_id: cur.sprint_captain_id === riderId ? null : cur.sprint_captain_id,
      hunter_id: cur.hunter_id === riderId ? null : cur.hunter_id,
      free_role_ids: (cur.free_role_ids || []).filter((id) => id !== riderId),
      co_captain_id: cur.co_captain_id === riderId ? null : (cur.co_captain_id ?? null), // #7239
      luxury_helper_id: cur.luxury_helper_id === riderId ? null : (cur.luxury_helper_id ?? null), // #5982
    });
  };
  // #3428: "Ryd udtagelse" pr. løb — samme kladde-mønster som removeRider,
  // bare hele trinen på én gang. Ingen bekræftelse (kladden er ikke gemt før
  // "Gem ændringer", og "Kassér" fortryder hele kladden i ét klik).
  const clearColumnSelection = (raceId) => {
    const col = columns.find((c) => c.id === raceId);
    if (!col) return;
    // #6383: de låste ryttere bliver (de kan ikke fjernes); resten ryddes.
    const kept = draftOf(col).rider_ids.filter((id) => isTrainNowLockedInColumn(col, id));
    const cur = draftOf(col);
    const keep = (id) => (id != null && kept.includes(id) ? id : null);
    commitDraft(col, {
      rider_ids: kept,
      captain_id: keep(cur.captain_id), sprint_captain_id: keep(cur.sprint_captain_id), hunter_id: keep(cur.hunter_id),
      free_role_ids: (cur.free_role_ids || []).filter((id) => kept.includes(id)),
      co_captain_id: keep(cur.co_captain_id), // #7239
      luxury_helper_id: keep(cur.luxury_helper_id), // #5982
      cleared: kept.length === 0, // #9504
    });
  };

  // Klik rytter → rolle: ryd rytteren fra alle roller, sæt den valgte. Kaptajn er
  // påkrævet, så hvis vi rydder kaptajnen uden at sætte en ny, falder vi tilbage til
  // første rytter der ikke har en anden rolle (matcher backend-validering).
  // #2376: free_role er additiv (flere ryttere kan have den samtidig) — "captain"/
  // "sprint_captain"/"hunter" forbliver ét-rytter-pr-rolle, men "free_role" TILFØJER
  // riderId til free_role_ids i stedet for at erstatte et enkelt felt.
  function setRole(raceId, riderId, role) {
    const col = columns.find((c) => c.id === raceId);
    if (!col) return;
    const sel = draftOf(col);
    const riderIds = sel.rider_ids || [];
    if (!riderIds.includes(riderId)) return;
    let captain = sel.captain_id, sprint = sel.sprint_captain_id, hunter = sel.hunter_id;
    let coCaptain = sel.co_captain_id ?? null;
    let freeRoleIds = (sel.free_role_ids || []).filter((id) => id !== riderId);
    if (captain === riderId) captain = null;
    if (sprint === riderId) sprint = null;
    if (hunter === riderId) hunter = null;
    if (coCaptain === riderId) coCaptain = null;
    // #5982: faar luksushjaelperen en anden rolle i boardet, er han ikke laengere luksushjaelper.
    const luxuryHelper = sel.luxury_helper_id === riderId ? null : (sel.luxury_helper_id ?? null);
    if (role === "captain") captain = riderId;
    else if (role === "sprint_captain") sprint = riderId;
    else if (role === "hunter") hunter = riderId;
    else if (role === "co_captain") coCaptain = riderId;
    else if (role === "free_role") freeRoleIds = [...freeRoleIds, riderId];
    // Rollerne skal være distinkte (ellers role_overlap). #7239: mangler kaptajnen, vælges
    // kun en ny når holdet ellers ikke har en lovlig leder; i v3-løb er spurtkaptajnen
    // alene lovlig (sprint_leader_allowed), samme regel som udtagelsespanelet.
    // #2028: fallbacken vælger efter fortjeneste (stærkeste rytter), ikke positionel ids[0].
    const suitabilityOf = (id) => col.riders?.find((r) => r.id === id)?.suitability;
    const roles = resolveBoardRoles({
      riderIds, captainId: captain, sprintCaptainId: sprint, hunterId: hunter, coCaptainId: coCaptain, freeRoleIds,
      sprintLeaderAllowed: col.sprint_leader_allowed === true, suitabilityOf, luxuryHelperId: luxuryHelper,
    });
    commitDraft(col, { rider_ids: riderIds, ...roles });
  }

  // #4306: en lykkedes afmelding rydder ALTID kolonnens lokale kladde bagefter, ellers
  // kunne "Gem" stadig sende den overlevende kladde ind i det løb man netop har afmeldt
  // sig fra (Race Hub-kladden overlevede tidligere et afmeld-klik uændret). Kun ved
  // withdraw=true (afmelding, ikke gen-deltag) og kun ved et FAKTISK gennemført kald:
  // en fejlet afmelding (fx løbet allerede startet) skal ikke koste manageren kladden.
  const toggleWithdraw = (raceId, withdraw) =>
    mutate((headers) => apiFetch(`${API}/api/races/${raceId}/withdrawal`, { method: withdraw ? "POST" : "DELETE", headers }))
      .then((ok) => {
        if (ok && withdraw) setDrafts((d) => { const next = { ...d }; delete next[raceId]; return next; });
      });

  // #8419 (ejer 1/1): Afmeld spoerger foerst, med samme vindue som under loebet. Gen-deltag goer det straks.
  // Forsvinder loebet, mens der spoerges (dagen skifter, det starter, er afmeldt andetsteds), lukker vinduet.
  const askWithdraw = (raceId, withdraw) => (withdraw ? setWithdrawAsk(raceId) : toggleWithdraw(raceId, false));
  const withdrawColumn = columns.find((c) => c.id === withdrawAsk && !c.withdrawn && !c.lineup_locked) ?? null;

  function regenerate(mode) {
    // "all" overskriver alle (også manuelle) → bekræft. "missing" bevarer manuelle.
    if (mode === "all") {
      const hasManual = columns.some((c) => c.selection && c.selection.is_auto_filled === false);
      if (hasManual && !window.confirm(t("racehub.regenerateWarn"))) return;
    }
    return mutate((headers) =>
      apiFetch(`${API}/api/races/distribution/regenerate?day=${day}&mode=${mode}`, { method: "POST", headers }));
  }

  // #2599: "Ryd dag" / "Ryd alt" — ALTID en bekræftelses-dialog (i modsætning til
  // "Auto-fill" ovenfor er dette destruktivt for ALLE entries i scopet, inkl. manuelt
  // udtagne). Backend skriver en race_entry_clears-markering pr. (race,team), så den
  // periodiske entry-generator-sweep ikke fylder ud igen — se raceEntryGenerator.js.
  // Lokale kladder ryddes bagefter (mirror discardAll): en gammel kladde for et nu-tomt
  // løb ville ellers vise "spøgelses-ryttere" indtil næste dag/scope-skift.
  //
  // #3061: "Ryd alt" (scope=all) fik en prod-hændelse — to rigtige D2-hold ryddede hele
  // resten af sæsonen via et tavst window.confirm og opdagede det først da løbet var kørt
  // uden dem. scope=all bruger nu en navngivet konsekvens-dialog (ClearAllDialog) i stedet:
  // hent PRÆCIST hvilke kommende løb der rammes (GET /clear-preview, samme frys-guard som
  // selve ryd-handlingen) og vis dem MED deres ægte starttidspunkt, før noget rydes.
  // "Ryd dag" (scope=day) er uændret — det er ikke kilden til den observerede hændelse.
  function clearSquad(scope) {
    if (scope !== "all") {
      if (!window.confirm(t("racehub.clearDayWarn", clearDayImpact))) return;
      mutate((headers) =>
        apiFetch(`${API}/api/races/distribution/clear?day=${day}&scope=day`, { method: "POST", headers }))
        .then(() => setDrafts({}));
      return;
    }
    (async () => {
      const headers = await authHeaders();
      if (!headers) return;
      try {
        const res = await apiFetch(`${API}/api/races/distribution/clear-preview?scope=all`, { headers });
        if (!res.ok) throw new Error("preview_failed"); // dækker også limited/unauthorized
        const { races } = res.data;
        if (shouldShowClearAllDialog(races)) { setClearAllPreview({ races, now: Date.now() }); return; }
        // Ingen ægte kommende løb rammes (alt allerede kørt, eller intet valgt) — intet at
        // advare om, dialogen ville kun være støj man klikker forbi (#3061-krav).
        doClearAll();
      } catch {
        // Forhåndsvisningen kunne ikke hentes (netværk/5xx) — fald tilbage til den simple
        // bekræftelse i stedet for enten at ryde tavst eller blokere handlingen helt.
        if (window.confirm(t("racehub.clearAllWarn"))) doClearAll();
      }
    })();
  }

  function doClearAll() {
    setClearAllPreview(null);
    mutate((headers) =>
      apiFetch(`${API}/api/races/distribution/clear?day=${day}&scope=all`, { method: "POST", headers }))
      .then(() => setDrafts({}));
  }

  // Effektive kolonner: kladde-selection overlejret server-data + counts afledt af
  // kladden, så transiente tilstande (5/6 mangler, 7/6 for mange) vises mens man
  // redigerer. RaceColumn + puljen renderer disse, så lås/status følger kladden.
  const effectiveColumns = columns.map((c) => {
    const sel = draftOf(c);
    return {
      ...c,
      selection: { ...sel, is_auto_filled: c.selection?.is_auto_filled ?? false },
      counts: { selected: sel.rider_ids.length, target: c.size?.max ?? sel.rider_ids.length },
    };
  });

  // #1925: kladde-bevidst binding til pulje/popover (afspejler dine live-redigeringer).
  // #2256: + serverens eksterne bindings (løb uden for brættet — anden dag/pulje), så en
  // rytter committet dér også greyes her.
  const liveBindingMap = mergeBindingMaps(draftBindingMap(effectiveColumns), data.externalBindings);

  // #2195: gruppér dagens løb efter in-game løbsdag. Er der >1 spil-dag på den samme rigtige
  // dato, rendes tydelige "Race day N"-sektioner + en forklarende note, så komprimeringen (og
  // dermed hvorfor en rytter må genbruges) er synlig i stedet for at ligne en glitch.
  const dayGroups = groupColumnsByGameDay(effectiveColumns);
  const multiDay = dayGroups.filter((g) => g.gameDay != null).length > 1;

  // #4296: hvilke ANDRE kolonner deler loebsdage med hver kolonne (neutral OVERLAP),
  // og hvor er der en AEGTE clash (samme rytter i begge loeb i kladden)? O(n^2) paa
  // hoejst en haandfuld kolonner, udledt i samme render som dayGroups saa
  // kladde-aendringer slaar igennem oejeblikkeligt. Almindelig const, ikke useMemo:
  // komponenten har tidlige returns ovenfor, saa et hook her ville vaere betinget.
  const overlapsByColumn = new Map();
  for (const c of effectiveColumns) {
    overlapsByColumn.set(c.id, {
      overlaps: raceDayOverlaps({ columns: effectiveColumns, columnId: c.id }),
      clashes: raceDayClashes({ columns: effectiveColumns, columnId: c.id }),
    });
  }

  // #4296: tap paa en overlap- eller clash-raekke hopper til modpartens kort.
  const focusRace = (id) => {
    const el = document.getElementById(`race-col-${id}`);
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    el?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
    el?.focus({ preventScroll: true });
    setFlashRaceId(id);
    setTimeout(() => setFlashRaceId((v) => (v === id ? null : v)), 1200);
  };

  // #2195: engangs-læringsnote. Trigges første gang kladden har SAMME rytter i to løb på
  // forskellige (ikke-overlappende) spil-dage — netop det øjeblik hvor tvivlen "er det en bug?"
  // opstår. Dismissal huskes i localStorage, så den kun vises én gang pr. bruger.
  const reuseAcrossDays = (() => {
    const seen = new Map();
    for (const c of effectiveColumns) {
      if (c.withdrawn || !Number.isFinite(c.game_day)) continue;
      for (const id of c.selection?.rider_ids || []) {
        if (seen.has(id) && seen.get(id) !== c.game_day) return true;
        if (!seen.has(id)) seen.set(id, c.game_day);
      }
    }
    return false;
  })();
  const dismissReuseNote = () => {
    try { localStorage.setItem("cz_learn_reuse", "1"); } catch { /* private mode */ }
    setReuseNoteDismissed(true);
  };

  // #1925: oversæt et drag-and-drop til board-handling (add / move / remove).
  function handleDrop(toKind, toRaceId, raw) {
    const payload = decodeDrag(raw);
    if (!payload) return;
    // #6383: en rytter der har trænet i dag flyttes aldrig ud af sit løb (ingen halv flytning).
    const source = payload.fromRaceId ? effectiveColumns.find((c) => c.id === payload.fromRaceId) : null;
    if (source && isTrainNowLockedInColumn(source, payload.riderId)) return;
    const target = effectiveColumns.find((c) => c.id === toRaceId);
    // ...og aldrig ind i et løb hvor han er låst: afvis FØR kilden røres, ellers mister kladden ham.
    if (target && isTrainNowLockedInColumn(target, payload.riderId)) return;
    const targetFull = target ? target.counts.selected >= (target.size?.max ?? Infinity) : false;
    const targetLocked = target ? (!!target.lineup_locked || (target.stages_completed ?? 0) > 0 || !!target.withdrawn) : false;
    const action = dropAction({ fromRaceId: payload.fromRaceId, toRaceId, toKind, targetFull, targetLocked });
    // Flyt = ren kladde-operation (ejer 28/6): fjern fra kilde + tilføj til mål. Ingen server-
    // move undervejs; binding håndhæves ved Gem. Kilde-løbet må gerne ende underbemandet.
    if (action === "add") addRider(toRaceId, payload.riderId);
    else if (action === "move") { removeRider(payload.fromRaceId, payload.riderId); addRider(toRaceId, payload.riderId); }
    else if (action === "remove") removeRider(payload.fromRaceId, payload.riderId);
  }

  return (
    <div data-testid="race-hub-board">
      {/* #3061: "Clear all"-konsekvens-dialog — kun mounted/synlig når clearSquad("all") fandt
          mindst ét ægte kommende løb (shouldShowClearAllDialog). */}
      <ClearAllDialog
        open={!!clearAllPreview}
        races={clearAllPreview?.races || []}
        now={clearAllPreview?.now ?? 0} // saettes altid sammen med races, naar dialogen aabnes
        busy={busy}
        onKeep={() => setClearAllPreview(null)}
        onClearAnyway={doClearAll}
      />
      <WithdrawDialog
        open={!!withdrawColumn}
        raceName={withdrawColumn?.name ?? ""}
        unsaved={!!withdrawColumn && columnDirty(withdrawColumn)}
        busy={busy}
        onCancel={() => setWithdrawAsk(null)}
        onConfirm={() => { setWithdrawAsk(null); toggleWithdraw(withdrawColumn.id, true); }}
      />
      <ContextBand scope={scope} day={day} currentDay={data.currentDay} timeline={data.timeline} onScopeChange={setScope} onDayChange={setDay} />
      {error && (
        <div role="alert" className="mb-3 flex items-start justify-between gap-3 rounded-cz border border-cz-danger/30 bg-cz-danger/10 px-3 py-2">
          <span className="text-xs text-cz-danger">{t([`selection.errors.${error.code}`, "selection.errors.generic"], error.params)}</span>
          <button type="button" onClick={() => setError(null)} aria-label={t("racehub.dismiss")} className="text-cz-danger/70 hover:text-cz-danger text-sm leading-none">×</button>
        </div>
      )}
      <div className="flex items-baseline justify-between mb-2">
        <h2 className="text-base font-bold text-cz-1">{t("racehub.heading")}</h2>
        <span className="flex items-baseline gap-3">
          {/* #2819: tour-anker — sidste trin i holdudtagelses-rundvisningen peger på
              taktik-linket. #3102 etape 3: strategien er en fane i samme hub nu. */}
          <Link to="/planning?tab=strategy" data-tour="races-strategy" className="text-xs text-cz-accent-t hover:underline">{t("strategy.open")}</Link>
          <span className="text-xs text-cz-3">{t("racehub.overlap", { count: columns.length })}</span>
        </span>
      </div>
      {/* Ejer 28/6: eksplicit Gem (ingen auto-save). Sticky dirty-bar med Gem/Kassér + forlad-vagt. */}
      {isDirty && (
        <div className="sticky top-[calc(0.5rem+env(safe-area-inset-top))] z-sticky mb-3 flex items-center justify-between gap-3 rounded-cz border border-cz-accent/40 bg-cz-accent/10 px-3 py-2">
          <span className="text-xs text-cz-1">{t("racehub.unsaved", { count: dirtyColumns.length })}</span>
          <span className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={discardAll} disabled={busy}>{t("racehub.discard")}</Button>
            <Button variant="primary" size="sm" onClick={saveAll} loading={busy}>{t("racehub.save")}</Button>
          </span>
        </div>
      )}
      {columns.length === 0 ? (
        <EmptyState icon={<FlagIcon size={24} />} title={t("racehub.empty")} />
      ) : (
        <>
          {/* #6383: låsen står FØR man prøver at gemme (samme banner som udtagelsespanelet). */}
          {trainNowSummary.count > 0 && <TrainNowLockBanner pressedAt={trainNowSummary.pressedAt} testId="race-hub-train-now-lock" />}
          {/* #2195: forklar komprimeringen når dagen rummer flere spil-dage. */}
          {multiDay && (
            <p className="mb-3 text-2xs text-cz-3 flex items-center gap-1.5">
              <FlagIcon size={12} aria-hidden="true" /> {t("racehub.sameDayNote")}
            </p>
          )}
          {/* #2195: engangs-læringsnote i genbrugs-øjeblikket. */}
          {reuseAcrossDays && !reuseNoteDismissed && (
            <div className="mb-3 flex items-start justify-between gap-3 rounded-cz border border-cz-accent/30 bg-cz-accent/10 px-3 py-2">
              <span className="text-xs text-cz-1">
                <span className="font-semibold">{t("racehub.learnReuse.title")}</span>
                <span className="block text-cz-2 mt-0.5">{t("racehub.learnReuse.body")}</span>
              </span>
              <button type="button" onClick={dismissReuseNote} className="text-xs text-cz-accent-t hover:underline shrink-0 whitespace-nowrap">
                {t("racehub.learnReuse.dismiss")}
              </button>
            </div>
          )}
          {/* #4296: dayGroups mappes nu ALTID (ikke kun ved multiDay). Med een gruppe
              rendrer det identisk til foer. Overskriften viser gruppens EGEN startdag,
              1-baseret som kortene. Den maa IKKE vise g.gameDayEnd: grupperingen sker
              paa STARTdagen og gameDayEnd er max over gruppen, saa et spaend her ville
              love dage der tilhoerer andre grupper (#4317, fund 3). */}
          {dayGroups.map((g, gi) => (
            <div key={g.gameDay ?? "no-day"} className="mb-4">
              {g.gameDay != null && (
                <p className="mb-2 text-xs font-semibold text-cz-accent-t tabular-nums">
                  {t("racehub.raceDay", { day: toDisplayRaceDay(g.gameDay) })}
                </p>
              )}
              <div className="grid sm:grid-cols-2 gap-3">
                {g.columns.map((c, ci) => (
                  <RaceColumn key={c.id} column={c} busy={busy} onRemoveRider={removeRider} onClearSelection={clearColumnSelection} onSetRole={setRole}
                    onToggleWithdraw={askWithdraw} onDropRider={(raw) => handleDrop("column", c.id, raw)}
                    clearedDraft={rememberClears && drafts[c.id]?.cleared === true && dirtyColumns.some((d) => d.id === c.id)}
                    countInjuredAsMissing={countInjuredAsMissing}
                    raceV3Enabled={!!data.race_v3_enabled} paybackFormPoints={data.paybackFormPoints ?? null}
                    roster={roster} bindingMap={liveBindingMap}
                    overlaps={overlapsByColumn.get(c.id)?.overlaps ?? []} clashes={overlapsByColumn.get(c.id)?.clashes ?? []}
                    onFocusRace={focusRace} flash={flashRaceId === c.id}
                    dataTour={gi === 0 && ci === 0 ? "races-column" : undefined} boardState={{ day, scope }} />
                ))}
              </div>
            </div>
          ))}
          <AvailableRidersPool roster={roster} columns={effectiveColumns} bindingMap={liveBindingMap}
            seasonLoadByRider={data.seasonLoadByRider || {}} dayClearImpact={clearDayImpact}
            onAddRiderToRace={addRider} onRegenerate={regenerate} onClearSquad={clearSquad} busy={busy}
            onDropRider={(raw) => handleDrop("pool", null, raw)} />
        </>
      )}
    </div>
  );
}
