// RaceTeamTab — løbssidens Hold-fane (#4613, variant A godkendt 6/9).
//
// Fanen svarer på ét spørgsmål gennem hele løbets liv: HVEM kører, og hvad var
// hans rolle? Kun formen skifter:
//
//   FØR    holdudtagelsen selv (RaceSelectionPanel) — hvem der kører og hvilken
//          rolle han har, med fanens ENE guld-knap ("Gem udtagelse").
//   UNDER  read-only. Truppen er frosset når flaget er faldet; kolonnerne
//          (fit / form / træthed) står tilbage som det manageren planlægger
//          resten af løbet efter.
//   EFTER  read-only læring: rollen, hvor han endte i klassementet, og DEN
//          intention du satte pr. etape — guld hvor du valgte, gråt hvor du lod
//          rollens standard stå. Det er det eneste sted en manager kan se om
//          valget var noget værd.
//
// Data under/efter: GET /api/races/:raceId/stage-roles (ryttere + roller +
// overrides + fit/form/træthed, tilføjet i #4613). /selection kan ikke bruges —
// den gater selv på race.status === 'scheduled'.
//
// FOG OF WAR: ingen procenter, ingen loft-signaler. Fit/form/træthed er de
// SAMME tal holdudtagelsen allerede viser for spillerens EGNE ryttere.
//
// #4979: etapeprofilen for den aktuelle/næste etape ligger i en tynd række
// øverst i fanen (samme række som Taktik-fanen har, RaceStageProfileRow) —
// spillerønske thelamba/egomadsen 7/9. Den følger hero'ens "Stage N locks",
// dvs. den etape man udtager til eller kører nu; siden vælger etapen og
// sender profilen med, fanen opfinder ingen egen etape-forståelse.
//
// #4917/#2034: førertrøje-genvejen er tilbage her (den boede i den nedlagte
// etape-taktik-matrix) — en KORT linje, ingen ny sektion, kun i UNDER-fasen
// (kaptajnen gælder hele løbet nu, ejer 6/9; FØR findes ingen fører endnu, og
// EFTER er der ingen etaper tilbage at give kaptajnbåndet på). Genbruger
// stage-roles' PUT (samme endpoint som Taktik-fanens Gem) via den fulde
// draft-matrix, så et klik ikke nulstiller andre ryttere/etapers allerede-satte
// taktik — se kommentaren over applyJerseyCaptainShortcut.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import RaceSelectionPanel from "./RaceSelectionPanel.jsx";
import RaceStageProfileRow from "./RaceStageProfileRow.jsx";
import StageStripe from "./StageStripe.jsx";
import FitBar from "../racehub/FitBar.jsx";
import TimeLimitRiskMark from "./TimeLimitRiskMark.tsx"; // #7715
import { Section, SectionHeader, Button, SkeletonLines, LockIcon } from "../ui/index.js";
import { WRAP, SCROLLER } from "../ui/dataTableStyles.js";
import { authHeaders } from "../../lib/supabase"; // #4348: kanonisk kopi
import { apiFetch } from "../../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import {
  overridesIndex,
  resolveCell,
  baseRoleForRider,
  buildDraftMatrix,
  diffToOverrides,
  jerseyLeaderId,
  applyJerseyCaptainShortcut,
  isJerseyLeaderCaptainOnAllRemainingStages,
} from "../../lib/stageRoleMatrixLogic.js";
import { DEFAULT_EFFORT } from "../../lib/raceIntention.js";
import { stageRouteMatch } from "../../lib/lineupInsight.js"; // #7862: rute-match pr. valgt etape
import { roleLabelKey } from "../../lib/stageRoleVocabulary.ts";
import { useSpoilerStory } from "../spoiler/spoilerStoryContext.ts";
import { showsTimeLimitRisk } from "../../lib/timeLimitRisk7715.ts"; // #7715

const API = import.meta.env.VITE_API_URL;

// #7326: rollens navn fra det fælles vokabular. En ukendt værdi vises som en
// tankestreg, aldrig som en anden gyldig rolle.
const roleLabel = (t, role) => {
  const key = roleLabelKey(role);
  return key ? t(key) : "—";
};

function ReadOnlyRoster({ t, riders, stageNumbers, overridesMap, gcRankByRider, hideGc, hideDeparture, isStageHidden, showStages, isOneDay, nextStage, roleStage = /** @type {number | null} */ (null) }) {
  return (
    <div className={WRAP}>
      <div className={SCROLLER}>
        <table data-sort-exempt="Holdlisten foelger udtagelsens raekkefoelge, ikke en sorterbar kolonne" className="w-full text-sm">
          <thead>
            <tr className="border-b border-cz-border text-3xs uppercase tracking-wide text-cz-3">
              <th className="px-4 py-2 text-left font-medium" scope="col">{t("intention.colRider")}</th>
              <th className="px-4 py-2 text-left font-medium" scope="col">{t("intention.colRole")}</th>
              {showStages ? (
                <>
                  {!hideGc && <th className="px-3 py-2 text-right font-medium" scope="col">{t("racePage.team.gc")}</th>}
                  {stageNumbers.map((sn) => (
                    <th key={sn} className="px-3 py-2 text-left font-medium whitespace-nowrap" scope="col">
                      {isOneDay ? t("intention.raceDay") : t("racePage.team.stageShort", { number: sn })}
                    </th>
                  ))}
                </>
              ) : (
                <>
                  <th className="px-4 py-2 text-right font-medium" scope="col">{t("selection.routeMatch")}</th>
                  <th className="px-4 py-2 text-right font-medium" scope="col">{t("selection.form")}</th>
                  <th className="px-4 py-2 text-right font-medium" scope="col">{t("selection.fatigue")}</th>
                </>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-cz-border">
            {riders.map((rider) => (
              <tr key={rider.rider_id} className="hover:bg-cz-subtle transition-colors">
                <td className="px-4 py-2.5 text-cz-1 font-medium">
                  {rider.name || "—"}
                  {/* #7715: varslet til naeste etape, og forklaringen hvis han er ude. */}
                  {rider.time_limit_out_stage != null
                    ? !isStageHidden(rider.time_limit_out_stage) && <div className="mt-1"><TimeLimitRiskMark variant="out" /></div>
                    : !showStages && showsTimeLimitRisk(rider, nextStage, resolveCell({ rider, stageNumber: nextStage, overridesMap }).effort) && <div className="mt-1"><TimeLimitRiskMark /></div>}
                </td>
                <td className="px-4 py-2.5">
                  {/* #7862 (valg 13): med en valgt etape (v6) er rollen etapens, ellers grundrollen. */}
                  <div className="text-cz-1 text-xs">{roleStage != null ? roleLabel(t, resolveCell({ rider, stageNumber: roleStage, overridesMap }).race_role) : roleLabel(t, baseRoleForRider(rider))}</div>
                  <div className="text-3xs uppercase tracking-wider text-cz-3 mt-0.5">
                    {isOneDay ? t("intention.thisRace") : roleStage != null ? t("racePage.team.stageShort", { number: roleStage }) : t("intention.allRace")}
                  </div>
                </td>
                {showStages ? (
                  <>
                    {!hideGc && (
                      <td className="px-3 py-2.5 text-right font-data text-xs tabular-nums text-cz-1">
                        {rider.abandoned
                          ? (hideDeparture ? "—" : <span className="text-cz-3">{t("racePage.team.dnf")}</span>)
                          : (gcRankByRider?.get(rider.rider_id) ?? "—")}
                      </td>
                    )}
                    {stageNumbers.map((sn) => {
                      const { effort } = resolveCell({ rider, stageNumber: sn, overridesMap });
                      const chosen = effort !== DEFAULT_EFFORT;
                      return (
                        <td key={sn} className={`px-3 py-2.5 text-xs whitespace-nowrap ${chosen ? "text-cz-accent-t font-medium" : "text-cz-3"}`}>
                          {t(`intention.step.${effort}`)}
                        </td>
                      );
                    })}
                  </>
                ) : (
                  <>
                    {/* #7862: med en valgt etape (v6) er rute-matchet etapens (som Taktik), ellers løbets snit. */}
                    <td className="px-4 py-2.5 text-right">{roleStage == null ? <FitBar score={rider.fit} /> : stageRouteMatch(rider, roleStage) != null ? <FitBar score={stageRouteMatch(rider, roleStage)} /> : <span className="font-data text-xs text-cz-3">—</span>}</td>
                    <td className="px-4 py-2.5 text-right font-data text-xs tabular-nums text-cz-2">{rider.form ?? "—"}</td>
                    <td className="px-4 py-2.5 text-right font-data text-xs tabular-nums text-cz-2">{rider.fatigue ?? "—"}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function RaceTeamTab({
  raceId,
  phase,
  // Svaret fra sidens useStageRoles: null (henter) | false (fejlede) | objekt.
  // Hentes ÉT sted (RaceDetailPage) fordi hero'en og Overblik-fanen læser det
  // samme svar — ikke ét kald pr. fane-skift.
  stageRoles = null,
  onReload,
  // #9951: udtagelsen er gemt; sidens taktikknap skal hente rytterne igen.
  onSelectionSaved = /** @type {Function | undefined} */ (undefined),
  gcRankByRider = null,
  // #4979: den aktuelle/næste etapes profil-række (race_stage_profiles) +
  // dens etiket. null → rækken renderer intet (løb uden rutedata).
  stageProfile = null,
  stageProfileLabel = null,
  hasClassifications = true,
  // Kun brugt i FØR-tilstanden (holdudtagelsen), videresendt uændret.
  selectedStageIndex = 0,
  selectedStageBucket = null,
  selectedStageProfileType = null,
  selectedStageFinaleType = null,
  // #5419: FØR-tilstandens egen etape-stribe (genbrug af Etaper-fanens
  // StageStripe) — stages/onSelect/times videresendes uændret fra siden,
  // så et klik her deler ?stage= med Etaper-fanen i stedet for at holde sin
  // egen etape-forståelse.
  stageStripeStages = [],
  stageStripeActiveStage = null,
  onSelectStage = null,
  stageStripeTimes = null,
  // #7862 (valg 13): under v6 den valgte etape i hovedets stribe; rollerne følger den. null = grundrollen.
  roleStage = /** @type {number | null} */ (null),
  // #7862: under v6 er hovedkortets etapestribe den ene vælger, så fanens egen stribe udgår.
  hideStageStripe = /** @type {boolean} */ (false),
}) {
  const { t } = useTranslation("races");
  const { isStageHidden, latestResultsHidden: hideGc, anyResultsHidden: hideDeparture } = useSpoilerStory();
  // FØR løbet bruges svaret ikke: fanen ER holdudtagelsen, og RaceSelectionPanel
  // henter sin egen kontekst fra /selection.
  const data = stageRoles;
  // #4917: førertrøje-genvejens gem-status. Hook'et SKAL kaldes ubetinget FØR
  // phase==="before"/data===null-returnsene nedenfor (rules of hooks) — samme
  // mønster som RaceSelectionPanel's earlySaving.
  const [jerseyStatus, setJerseyStatus] = useState("idle"); // idle | saving | error

  const riders = useMemo(() => data?.riders ?? [], [data?.riders]);
  const overridesMap = useMemo(() => overridesIndex(data?.overrides), [data?.overrides]);
  const stageNumbers = useMemo(
    () => Array.from({ length: data?.stage_count ?? 0 }, (_, i) => i + 1),
    [data?.stage_count],
  );

  // FØR løbet: fanen ER holdudtagelsen. Panelet bærer selv sin guld-knap,
  // sine fejl-/tom-tilstande og sin egen gating på race-engine-flaget.
  if (phase === "before") {
    return (
      <div id="race-selection-anchor" className="flex flex-col gap-[14px]">
        <RaceStageProfileRow profile={stageProfile} stageLabel={stageProfileLabel} hasClassifications={hasClassifications} />
        {/* #5419: samme StageStripe som Etaper-fanen, EN linje over udtagelsen —
            lader manageren bladre etaper her og se rute-match/FitBar pr. etape
            uden at hoppe via Etaper-fanen. Ren navigation (delt ?stage=); ændrer
            intet af hvad udtagelsen gemmer. StageStripe no-op'er selv på
            endagsløb (stages.length < 2). */}
        {onSelectStage && !hideStageStripe && (
          <StageStripe
            stages={stageStripeStages}
            activeStage={stageStripeActiveStage}
            onSelect={onSelectStage}
            times={stageStripeTimes}
          />
        )}
        <RaceSelectionPanel
          raceId={raceId}
          selectedStageIndex={selectedStageIndex}
          selectedStageBucket={selectedStageBucket}
          selectedStageProfileType={selectedStageProfileType}
          selectedStageFinaleType={selectedStageFinaleType}
          onSaved={onSelectionSaved}
        />
      </div>
    );
  }

  const profileRow = (
    <RaceStageProfileRow profile={stageProfile} stageLabel={stageProfileLabel} hasClassifications={hasClassifications} />
  );

  if (data === null) {
    return (
      <>
        {profileRow}
        <Section>
          <SectionHeader title={t("racePage.team.title")} />
          <SkeletonLines lines={5} />
        </Section>
      </>
    );
  }
  if (data === false) {
    return (
      <>
        {profileRow}
        <Section>
          <SectionHeader title={t("racePage.team.title")} />
          <p className="text-xs text-cz-3">{t("racePage.team.loadError")}</p>
          <div className="mt-3">
            <Button variant="secondary" size="sm" onClick={onReload}>{t("tacticsOrders.retry")}</Button>
          </div>
        </Section>
      </>
    );
  }
  if (!riders.length) {
    return (
      <>
        {profileRow}
        <Section>
          <SectionHeader title={t("racePage.team.title")} />
          <p className="text-xs text-cz-3">{t("racePage.team.noRiders")}</p>
        </Section>
      </>
    );
  }

  const isOneDay = stageNumbers.length <= 1;
  const afterRace = phase === "after";
  const stagesCompleted = data.stages_completed ?? 0;
  const nextEditableStage = stagesCompleted + 1;

  // #4917/#2034: førertrøje-genvej — kun mens løbet kører (kaptajnen gælder
  // hele løbet nu, ejer 6/9: FØR findes ingen fører endnu, EFTER er der ingen
  // etaper tilbage at give kaptajnbåndet på). `data.enabled` spejler Taktik-
  // fanens egen gate (samme skrive-endpoint) — genvejen skriver aldrig når den
  // officielle redigeringsflade selv er skjult.
  const jerseyLeaderRiderId = phase === "during" && data.enabled && !hideGc
    ? jerseyLeaderId({ riders, gcRankByRider })
    : null;
  const jerseyLeaderRider = jerseyLeaderRiderId
    ? riders.find((r) => r.rider_id === jerseyLeaderRiderId) ?? null
    : null;
  // #4917: skal tjekke ALLE resterende etaper, ikke kun den næste — ellers
  // skjules genvejen selvom en senere etape stadig har en anden kaptajn, og
  // genvejen kan netop rette op på "alle resterende etaper" (CodeRabbit 7/9).
  const jerseyLeaderIsCaptain = jerseyLeaderRider
    ? isJerseyLeaderCaptainOnAllRemainingStages({ rider: jerseyLeaderRider, stageNumbers, stagesCompleted, overridesMap })
    : true;
  const showJerseyShortcut = Boolean(jerseyLeaderRider) && !jerseyLeaderIsCaptain && nextEditableStage <= stageNumbers.length;

  async function applyJerseyShortcut() {
    if (!jerseyLeaderRiderId) return;
    setJerseyStatus("saving");
    const headers = await authHeaders();
    if (!headers) { setJerseyStatus("error"); return; }
    try {
      // Altid den FULDE draft-matrix, aldrig kun førerens celle — se kommentaren
      // over applyJerseyCaptainShortcut for hvorfor (PUT'ens REPLACE-semantik).
      const draft = buildDraftMatrix({ riders, overrides: data.overrides, stageNumbers, stagesCompleted });
      const next = applyJerseyCaptainShortcut({
        matrix: draft, leaderId: jerseyLeaderRiderId, stageNumbers, stagesCompleted,
      });
      const res = await apiFetch(`${API}/api/races/${raceId}/stage-roles`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ overrides: diffToOverrides({ matrix: next, riders }) }),
      });
      if (!res.ok) { setJerseyStatus("error"); return; } // dækker også limited/unauthorized
      setJerseyStatus("idle");
      onReload?.();
    } catch {
      setJerseyStatus("error");
    }
  }

  return (
    <>
    {profileRow}
    <Section data-testid="race-team-tab">
      <SectionHeader
        // #7862 (wireframe v6c): under v6 navngiver overskriften etapen, rollerne følger.
        title={!isOneDay && roleStage != null ? `${t("racePage.team.title")} · ${t("detail.tabStage", { number: roleStage })}` : t("racePage.team.title")}
        meta={t("racePage.team.riderCount", { count: riders.length })}
      />
      <p className="text-cz-3 text-xs mb-3 flex items-center gap-1.5">
        <LockIcon size={12} aria-hidden="true" />
        {t(afterRace ? "racePage.team.afterNote" : "racePage.team.duringNote")}
      </p>
      {showJerseyShortcut && (
        <div data-testid="jersey-captain-shortcut" className="mb-3 pb-3 border-b border-cz-border flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-cz-2">
            {t("racePage.team.jerseyShortcutNote", { name: jerseyLeaderRider.name || "—" })}
          </p>
          <Button variant="secondary" size="sm" disabled={jerseyStatus === "saving"} onClick={applyJerseyShortcut}>
            {jerseyStatus === "saving" ? t("racePage.team.jerseyShortcutSaving") : t("racePage.team.jerseyShortcutAction")}
          </Button>
        </div>
      )}
      {jerseyStatus === "error" && (
        <p className="text-xs text-cz-danger mb-3">{t("racePage.team.jerseyShortcutError")}</p>
      )}
      <ReadOnlyRoster
        t={t}
        riders={riders}
        stageNumbers={stageNumbers}
        overridesMap={overridesMap}
        gcRankByRider={gcRankByRider}
        hideGc={hideGc}
        hideDeparture={hideDeparture}
        isStageHidden={isStageHidden}
        showStages={afterRace}
        isOneDay={isOneDay}
        nextStage={nextEditableStage}
        roleStage={isOneDay ? null : roleStage}
      />
      {afterRace && (
        <p className="mt-3 pt-3 border-t border-cz-border text-3xs text-cz-3">
          {t("racePage.team.legend")}
        </p>
      )}
    </Section>
    </>
  );
}
