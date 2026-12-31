// backend/lib/raceSelection.js
// #1307: manager-udtagelse — ren validering + DB-operationer (kaldes fra api.js).
// Fejl returneres som snake_case-koder (frontend oversætter; mønster fra training-ruterne).

import { selectionSizeForRace } from "./raceAutopick.js";
import { buildRouteMatch, ROUTE_MATCH_STAGE_COLUMNS } from "./routeMatch.js";
import { loadStageStartFatigues7715, raceTimeLimitFatigue7715Applies, timeLimitRiskByRider7715 } from "./timeLimitFatigue7715.js"; // #7715, #7890
import { ABILITY_KEYS } from "./raceSimulator.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { applyRosterVisibilityFilter, isRiderInjured, raceSelectionReferenceDateStr, raceSquadOf, isWithinRaceAgeLimit, loadRaceSeasonNumber, RIDER_OVER_RACE_AGE_ERROR } from "./riderEligibility.js";
import { assertLineupMutationAllowed } from "./raceActiveGuard.js";
import { isRaceLineupLockedNow } from "./raceStartLock.js";
import { loadRaceTrainNowLock, lockedRidersForSelection, trainNowSelectionViolations } from "./trainNowLock.js";
import { loadRaceSettledRiderIds } from "./raceSettledDate9231.js"; // #9231
import { startListDateErrorCode } from "./raceEntryAutoFillSource.js"; // #9231 fund 3
import { isTeamSquadTrainOnly, TRAIN_ONLY_SELECTION_ERROR } from "./youthRaceOptOut.ts";
import { loadRidersAlreadyRacedInSpan } from "./raceDayRiddenGuard.js";
import { isRiderDayInvariantViolation, teamInRacePool, teamInRaceSquadPool, findRiderBindingConflicts, windowsOverlap } from "./raceBinding.js";
import { isS5ProfilesV3OrLater, surfaceRulesRevision } from "./raceEngineRulesRevision.ts";
import { firstStageNumber, raceFatigueNowForSurface } from "./riderFatigueNow.js"; // #7801
import { isFatigueNow7801Enabled } from "./riderFatigueNowFlag.js"; // #7801
import { getPendingReleaseSelectionIssue, loadRidersLeavingBeforeRace } from "./riderReleaseDefer8153.js"; // #8153, #9499
import { startPageRead } from "./pageReads8389.js";

// ── #7801: trætheden lige nu på Udtagelsen og Holdfanen ─────────────────────────────
// Træningssiden, assistenten og motoren regner allerede på samme tal (riderFatigueNow.js).
// Med kontakten fatigue_now_7801 viser Udtagelsen og Holdfanen det også. Slukket: intet ud
// over kontakten læses, og fladerne viser rider_condition præcis som før.

/** Løbets næste ikke-kørte etape (den, rytteren skal stille op til). Null når løbet er kørt. */
export function nextStageForFatigue7801({ race, stages }) {
  const done = Number(race?.stages_completed) || 0;
  // Ikke startet: samme etape som assistentens udtagelse (raceRunner, fatigueByRiderForRaces).
  if (done === 0) return firstStageNumber(stages);
  const upcoming = (stages ?? []).map((s) => Number(s?.stage_number)).filter((n) => Number.isFinite(n) && n > done);
  if (upcoming.length) return Math.min(...upcoming);
  return done < (Number(race?.stages) || 0) ? done + 1 : null;
}

/**
 * Trætheden pr. rytter, som fladen skal vise den, eller null = vis rider_condition som før.
 * Tændt: samme kerne som Træningssiden og assistenten (fatigueByRiderNow). Ligger løbets
 * næste etape i dag, er tallet trætheden ved dens start (= tallet nu, for etaperne før den er
 * kørt), uafhængigt af hvornår siden åbnes. Ellers er det tallet nu, som Træningssidens
 * hovedtal: morgenens tal ville ignorere de etaper, rytteren allerede har kørt i dag.
 * Kan tallet ikke regnes, er svaret et tomt map, så fladen viser "—" frem for morgenens tal.
 * @returns {Promise<Map<string, number|null>|null>}
 */
export async function surfaceFatigueNow7801({ supabase, race, stages, conditions, teamId, abilityByRider = null, now = new Date() }) {
  if (!(conditions ?? []).length) return null;
  if (!await isFatigueNow7801Enabled(supabase)) return null;
  // #7801 rest-byg: kontakten er læst; resten læses samtidig (raceFatigueNowForSurface fanger selv fejl).
  const [live] = await raceFatigueNowForSurface({
    supabase, teamId, now, columns: [{ race, stageNumber: nextStageForFatigue7801({ race, stages }), conditions, abilityByRider }],
  });
  return live;
}

/** Kondition-rækkerne med trætheden lige nu; uden `live` uændret (samme Map). */
function conditionsWithLiveFatigue(conditionByRider, live) {
  if (!live) return conditionByRider;
  return new Map([...conditionByRider].map(([id, c]) => [id, { ...c, fatigue: live.get(id) ?? null }]));
}

/**
 * Udtagelsens rytterrækker med morgenens træthed (rider_condition), til kaldere der selv
 * lægger datoens etaper oveni, som lægens vurdering (doctorReport.ridersAtNextStageStart).
 * Slukket kontakt: præcis `ctx.riders`.
 */
export function ridersAtOpeningFatigue(ctx) {
  const opening = ctx?.openingFatigueByRider;
  if (!opening) return ctx?.riders;
  return ctx.riders.map((r) => (opening.has(r.id) ? { ...r, fatigue: opening.get(r.id) } : r));
}

// #5981: kender loebets regel-revision den delte kaptajn (s5_profiles_v3+)? Et loeb uden
// bundet revision faar den aktuelle (surfaceRulesRevision). Fail-closed: ukendt = nej.
export function raceAllowsCoCaptain(race) {
  return isS5ProfilesV3OrLater(surfaceRulesRevision({ race, storedRevision: race?.engine_rules_revision ?? null }));
}

// #7239: en klient der ikke sender `co_captain_id` (fx saesonmatrixen) maa ikke nulstille
// holdets delte kaptajn i stilhed. Uden feltet beholdes den gemte, saa laenge han stadig er
// udtaget, holdet har en kaptajn og han ikke har faaet en anden rolle; ellers null.
// Sender klienten feltet (ogsaa null), vinder klienten.
export function keptCoCaptainId({ body, current, riderIds = [], captainId = null, sprintCaptainId = null, hunterId = null, freeRoleIds = [], allowed = false }) {
  if (body && Object.prototype.hasOwnProperty.call(body, "co_captain_id")) return null;
  const kept = current?.co_captain_id ?? null;
  if (!kept || !allowed || !captainId || !riderIds.includes(kept)) return null;
  if ([captainId, sprintCaptainId, hunterId, ...(freeRoleIds || [])].includes(kept)) return null;
  return kept;
}

// #5982: samme regel for luksushjaelperen (`luxury_helper_id`): en klient der ikke sender
// feltet (Race Hub, saesonmatrixen) beholder den gemte, saa laenge han stadig er udtaget og
// ikke har faaet en anden rolle. Sender klienten feltet (ogsaa null), vinder klienten.
export function keptLuxuryHelperId({ body, current, riderIds = [], roleIds = [], allowed = false }) {
  if (body && Object.prototype.hasOwnProperty.call(body, "luxury_helper_id")) return body.luxury_helper_id ?? null;
  const kept = current?.luxury_helper_id ?? null;
  if (!kept || !allowed || !riderIds.includes(kept) || roleIds.includes(kept)) return null;
  return kept;
}

export function validateSelection({
  riderIds = [], captainId = null, sprintCaptainId = null, hunterId = null, freeRoleIds = [],
  teamRiderIds, injuredRiderIds, sizeRule,
  // #5981: delt kaptajn (hoejst én — ét id). Kun tilladt i loeb paa s5_profiles_v3+ (coCaptainAllowed).
  coCaptainId = null, coCaptainAllowed = false,
  // #6321: spurtkaptajnen som eneste leder. Samme revisions-gate som den delte kaptajn
  // (s5_profiles_v3+); aeldre loeb kraever stadig en kaptajn, saa intet aendres foer v3.
  sprintLeaderAllowed = false,
  // #5982: luksushjaelperen (hoejst én — ét id). Samme v3-gate som den delte kaptajn.
  luxuryHelperId = null, luxuryHelperAllowed = false,
}) {
  const errors = [];
  // Fejlrækkefølge (errors[0] vises til brugeren): duplikat → størrelse → fremmed → skadet → kaptajn → roller.
  // (Overlap-binding håndhæves separat i PUT /selection-handleren og returnerer sin egen 409, ikke en errors[]-kode.)
  const unique = new Set(riderIds);
  if (unique.size !== riderIds.length) errors.push("selection_duplicate_rider");

  // Delvis trup TILLADT (ejer 28/6, afløser #1906): manageren gemmer sine egne picks frit;
  // er truppen ikke fuld ved race-tid, top-fylder raceEntryGenerator gabet automatisk fra
  // holdets ledige ryttere. Derfor afvises KUN for-mange (over feltstørrelsen) ved gem.
  if (riderIds.length > sizeRule.max) errors.push("selection_wrong_size");

  for (const id of riderIds) {
    if (!teamRiderIds.has(id)) { errors.push("selection_rider_not_on_team"); break; }
  }
  for (const id of riderIds) {
    if (injuredRiderIds.has(id)) { errors.push("selection_rider_injured"); break; }
  }

  // Kaptajn kræves kun når der ER manuelt udtagne ryttere (en tom trup = ren auto-udtagelse).
  // En tom trup må dog ikke bære en forældet kaptajn-reference uden for trupperne (input-hul).
  // #6321 (ejer 25/10): lederen er kaptajn ELLER spurtkaptajn. Et sprinterhold maa stille op
  // med sprinteren som eneste leder (motoren beskytter ham allerede, teamPlay.protectedRoleOrder).
  if (riderIds.length === 0) {
    if (captainId) errors.push("selection_captain_not_selected");
  } else {
    if (!captainId && !(sprintCaptainId && sprintLeaderAllowed)) errors.push(sprintLeaderAllowed ? "selection_captain_or_sprinter_required" : "selection_captain_required");
    else if (captainId && !unique.has(captainId)) errors.push("selection_captain_not_selected");
  }

  for (const roleId of [sprintCaptainId, hunterId, coCaptainId]) {
    if (roleId && !unique.has(roleId)) errors.push("selection_role_not_selected");
  }
  // #5981: delt kaptajn kun i loeb der kender rollen, og kun paa et hold der ogsaa har en kaptajn.
  if (coCaptainId && !coCaptainAllowed) errors.push("selection_co_captain_not_available");
  else if (coCaptainId && !captainId) errors.push("selection_co_captain_requires_captain");
  // #5982: luksushjaelper kun i loeb der kender rollen, og kun en rytter i truppen.
  if (luxuryHelperId && !luxuryHelperAllowed) errors.push("selection_luxury_helper_not_available");
  else if (luxuryHelperId && !unique.has(luxuryHelperId)) errors.push("selection_role_not_selected");
  // free_role_ids (#2376): flere ryttere kan dele rollen (additiv udvidelse af den ellers
  // én-rytter-pr-rolle-kontrakt) — dedupliceres ved indgang så en dublet-id i inputtet aldrig
  // selv tæller som et overlap. Hver id skal være i den valgte trup, ligesom de øvrige roller.
  const freeRoleIdSet = new Set(freeRoleIds);
  for (const id of freeRoleIdSet) {
    if (!unique.has(id)) { errors.push("selection_role_not_selected"); break; }
  }
  const roleIds = [captainId, sprintCaptainId, hunterId, coCaptainId].filter(Boolean);
  if (new Set(roleIds).size !== roleIds.length) errors.push("selection_role_overlap");
  // free_role må ikke overlappe captain/sprint_captain/hunter — én rolle pr. rytter.
  for (const id of freeRoleIdSet) {
    if (roleIds.includes(id)) { errors.push("selection_role_overlap"); break; }
  }
  // #5982: luksushjaelper har ingen anden rolle (én rolle pr. rytter).
  if (luxuryHelperId && (roleIds.includes(luxuryHelperId) || freeRoleIdSet.has(luxuryHelperId)) && !errors.includes("selection_role_overlap")) errors.push("selection_role_overlap");

  return { ok: errors.length === 0, errors };
}

// #1146: eksporteret så bulk-endpointets rpcChanges-bygger (api.js) kan genbruge PRÆCIS
// samme rolle-mapping som saveSelection nedenfor — ingen anden kopi af denne switch.
export function roleFor(riderId, { captainId, sprintCaptainId, hunterId, freeRoleIdSet, coCaptainId = null, luxuryHelperId = null }) {
  if (riderId === captainId) return "captain";
  if (riderId === sprintCaptainId) return "sprint_captain";
  if (coCaptainId && riderId === coCaptainId) return "co_captain"; // #5981
  if (riderId === hunterId) return "hunter";
  if (freeRoleIdSet?.has(riderId)) return "free_role";
  if (luxuryHelperId && riderId === luxuryHelperId) return "luxury_helper"; // #5982
  return "helper";
}

// Gem udtagelsen atomisk: erstat holdets entries for løbet i ÉN transaktion via
// replace_race_selection-RPC'en (#2173). Enten gemmes hele truppen, eller intet
// ændres — ingen delete-uden-insert-degradering, ingen delvist gemt trup.
export async function saveSelection({ supabase, race, teamId, riderIds, captainId, sprintCaptainId = null, hunterId = null, freeRoleIds = [], coCaptainId = null, luxuryHelperId = null, managerSave = false, autoReleases = [], now = null, cleared = false }) {
  // Forward-guard (#2074): nægt delete-then-insert hvis løbets felt er LÅST
  // (stages_completed>0). Rute-laget gater allerede, men guarden gør invarianten lokal
  // til mutationen så en fremtidig kalder ikke kan nulstille et aktivt startfelt.
  // #4534: den tidligere #2637-undtagelse (removalOnly — ren fjernelse tilladt midt i
  // aktivt løb) er fjernet; et startet løbs lineup er låst i begge retninger.
  await assertLineupMutationAllowed({ supabase, raceId: race?.id, race, label: "saveSelection" });
  // #2173: atomisk erstat via RPC. Tidligere var det en delete-then-insert UDEN
  // transaktion ("accepteret degradering") — fejlede insert efter delete, stod
  // løbet med 0 entries (tavst tab). replace_race_selection kører delete+insert i
  // ÉN transaktion under advisory-lås på holdet, så et gem enten lykkes fuldt
  // eller ruller helt tilbage (og en samtidig PUT til samme hold serialiseres).
  // #2376: free_role_ids flyder igennem som almindelige race_role-værdier — RPC'en tager
  // parallelle rider_id/role-arrays uden at kende roller specifikt, så ingen RPC-ændring.
  const freeRoleIdSet = new Set(freeRoleIds);
  const rows = riderIds.map((rider_id) => ({
    race_id: race.id, rider_id, team_id: teamId,
    race_role: roleFor(rider_id, { captainId, sprintCaptainId, hunterId, freeRoleIdSet, coCaptainId, luxuryHelperId }),
    is_auto_filled: false,
  }));
  if (managerSave) {
    // #9504: `cleared` = spilleren har ryddet og gemt; RPC'en skriver mærket i samme transaktion.
    const change = { race_id: race.id, rider_ids: riderIds, roles: rows.map((r) => r.race_role), ...(cleared ? { cleared: true } : {}) };
    await saveSelectionBulk({ supabase, teamId, changes: [change], autoReleases, managerSave, now });
    return rows;
  }
  const { error: rpcErr } = await supabase.rpc("replace_race_selection", {
    p_team_id: teamId,
    p_race_id: race.id,
    p_rider_ids: riderIds,
    p_roles: rows.map((r) => r.race_role),
  });
  if (rpcErr) {
    // #2256: RPC'ens binding-guard (overlap-tjek UNDER advisory-låsen) afviser med
    // 'selection_rider_bound'. Markér fejlen med en kode så ruten kan svare 409 med
    // den eksisterende i18n-nøgle i stedet for en opak 500 (TOCTOU-taberen skal se
    // samme besked som pre-flight-tjekket giver).
    const err = new Error(`replace_race_selection: ${rpcErr.message}`);
    // #4283: RPC'ens egen guard matcher kun dette løbs FAKTISKE etape-dage — en konflikt
    // der alene rammer en hvile-/pausedag i #4217-spændet slipper forbi guarden og fanges
    // først af no_rider_double_booking_day-constrainten (rå 23505, ingen
    // 'selection_rider_bound' i beskeden). Klassificér den ens, så TOCTOU-taberen får den
    // navngivne 409 i stedet for en opak 500.
    // #9231 fund 3: startliste-triggeren afviste en afregnet dato eller fandt datoen under afregning.
    const dateCode = startListDateErrorCode(rpcErr);
    if (dateCode) {
      err.code = dateCode;
    } else if (String(rpcErr.message || "").includes("selection_rider_bound") || isRiderDayInvariantViolation(rpcErr)) {
      err.code = "selection_rider_bound";
    }
    throw err;
  }
  return rows;
}

// #1146: fælles pr.-løb-validering — udtrukket af PUT /:raceId/selection (api.js) så
// bulk-endpointet (PUT /races/selection/bulk) kan genbruge PRÆCIS samme regler i stedet
// for at kopiere/divergere dem. Rører IKKE binding-konflikt-tjekket (loadTeamBindingContext
// m.fl.) — det kræver kendskab til de ANDRE løb i et bulk-kald (peer-konflikter) og bliver
// derfor liggende i kalder-laget (api.js), for begge endpoints.
//
// Returnerer { ok:false, status, error, errors? } ved afvisning (samme fejlkoder/rækkefølge
// som den oprindelige inline-blok), ellers { ok:true, riderIds, captainId, sprintCaptainId,
// hunterId, freeRoleIds, ctx }.
//
// #5645 (Y4): `team` (valgfri) = holdets række med puljekolonnerne pr. trup. Et ungdomsløb
// (race.squad = u23/junior) matches mod holdets pulje for TRUPPEN (raceBinding.
// teamInRaceSquadPool). Uden `team` kendes kun seniorpuljen (teamDivisionId), og et
// ungdomsløb afvises derfor med selection_wrong_pool (fejl lukket). Seniorløb: uændret.
/** #9231: fejlkoden når en tilføjet rytters træningsdag på løbets dato allerede er gjort op. */
export const SELECTION_DATE_SETTLED_ERROR = "selection_rider_date_settled";

export async function prepareSelectionChange({ supabase, race, teamId, teamDivisionId, team = null, body, now, rejoining = false, loadSettledRiderIds = loadRaceSettledRiderIds }) {
  if (race.status !== "scheduled") return { ok: false, status: 409, error: "selection_race_not_open" };

  // Race-hub pulje-binding: et hold må kun udtage til løb i sin egen pulje (se #1146-
  // kommentaren i api.js for den fulde begrundelse — uændret her).
  const inPool = raceSquadOf(race) === "senior"
    ? teamInRacePool({ teamDivisionId, racePoolId: race.league_division_id })
    : teamInRaceSquadPool({ team: team ?? { league_division_id: teamDivisionId }, race });
  if (!inPool) {
    return { ok: false, status: 409, error: "selection_wrong_pool" };
  }

  const { rider_ids: riderIdsBody = [], captain_id: captainId = null, sprint_captain_id: sprintCaptainId = null, hunter_id: hunterId = null, free_role_ids: freeRoleIds = [], co_captain_id: coCaptainBody = null } = body || {};
  if (!Array.isArray(riderIdsBody) || !Array.isArray(freeRoleIds)) {
    return { ok: false, status: 400, error: "selection_invalid_body" };
  }
  const riderIds = riderIdsBody;

  // Frys (#1825) i BEGGE retninger (#4534): den tidligere #2637-undtagelse ("ren
  // fjernelse tilladt") lod en spiller trække ryttere ud af et IGANGVÆRENDE løb via
  // matrixen — rytteren forsvandt fra feltet, kunne ikke gen-tilføjes (add-blokeringen
  // ramte) og blev straks ledig til andre løb. Frivillig udtræden findes ikke som
  // mekanik endnu (ejer-beslutning, Discord 31/8), så et startet løbs lineup er låst
  // for både tilføjelse og fjernelse. Tjekket ligger FØR getSelectionContext — en
  // afvisning skal ikke koste roster-opslagene.
  if ((race.stages_completed ?? 0) > 0) {
    return { ok: false, status: 409, error: "selection_race_started" };
  }

  // #5405: loebets saeson SKAL vaere den aktive. Se seasonAllowsSelectionWrites for hvorfor
  // (en pre-oprettet 'upcoming'-saesons loeb har status 'scheduled' + 0 koerte etaper og
  // slipper derfor gennem alle gates ovenfor). Tjekket ligger her — EFTER alle de rene,
  // gratis afvisninger, men FOER getSelectionContext — saa det koster praecis EET opslag,
  // og kun for de kald der ellers ville have skrevet. Fail-closed: intet season_id, ingen
  // saeson-raekke eller en anden status end 'active' → afvisning, aldrig et gem.
  const seasonStatus = await loadRaceSeasonStatus({ supabase, seasonId: race.season_id });
  if (!seasonAllowsSelectionWrites(seasonStatus)) {
    return { ok: false, status: 409, error: "selection_season_not_active" };
  }

  // #6959: samme regel som taktikken (raceStartLock.js): truppen er også låst når etape
  // 1's planlagte start er passeret, ikke først når en etape er kørt. Så en motor-pause
  // lader ikke truppen stå åben mens taktikken er låst. Ét schedule-opslag, efter
  // sæson-tjekket så en kommende sæsons afvisning stadig er billigst.
  if (await isRaceLineupLockedNow({ supabase, race, now })) {
    return { ok: false, status: 409, error: "selection_race_started" };
  }

  // #5944: en ungdomstrup sat til "Train only" kan ikke tilmeldes. Tom trup (ryd) er tilladt.
  if (riderIds.length && await isTeamSquadTrainOnly(supabase, { teamId, squad: raceSquadOf(race) })) {
    return { ok: false, status: 409, error: TRAIN_ONLY_SELECTION_ERROR };
  }

  const ctx = await getSelectionContext({ supabase, race, teamId, fatigueNow: false });
  const leavingLockedIds = await unlockLeavingRiders({ supabase, race, ctx }); // #9499
  const coCaptainId = keptCoCaptainId({ body, current: ctx.selection, riderIds, captainId, sprintCaptainId, hunterId, freeRoleIds, allowed: raceAllowsCoCaptain(race) }) ?? coCaptainBody; // #7239
  // #5982: luksushjaelperen; uden feltet i kroppen beholdes den gemte (samme regel som delt kaptajn).
  const luxuryHelperId = keptLuxuryHelperId({ body, current: ctx.selection, riderIds, roleIds: [captainId, sprintCaptainId, hunterId, coCaptainId, ...freeRoleIds].filter(Boolean), allowed: raceAllowsCoCaptain(race) });

  // #4847 (I3) / #6139: efter et "Train now"-tryk er dagen afgjort for de ryttere der
  // traenede (laase-raekkerne). En laast rytter kan hverken tilfoejes eller fjernes fra
  // et loeb med en etape paa den dato; alle andre ryttere (nykoebt, flyttet) er frie.
  // #9499: en laast rytter paa vej vaek fra holdet maa gerne tages ud (unlockLeavingRiders).
  const lockedMoves = trainNowSelectionViolations({
    lockedRiderIds: ctx.trainNowLock.riderIds,
    currentRiderIds: rejoining ? [] : (ctx.selection?.rider_ids ?? []),
    nextRiderIds: riderIds,
  });
  if (lockedMoves.length) {
    return { ok: false, status: 409, error: "selection_train_now_locked", locked_rider_ids: lockedMoves };
  }
  // #9231 (dirigent 6/12): en rytter hvis træningsdag på en af løbets datoer allerede er gjort
  // op, kan ikke sættes ind. Kun nye ryttere: en der allerede står i truppen, tages ud ved start.
  // Kun færdige afregninger (finalOnly, som ved start): en dag, der venter på afstemning af en
  // løbsplads, tager stadig imod belastningen, og fejlteksten ("already trained") er kun sand her.
  const currentIds = new Set(rejoining ? [] : (ctx.selection?.rider_ids ?? []));
  const addedIds = riderIds.filter((id) => !currentIds.has(id));
  const settledAdds = addedIds.length ? await loadSettledRiderIds({ supabase, raceId: race.id, riderIds: addedIds, finalOnly: true }) : new Set();
  if (settledAdds.size) {
    return { ok: false, status: 409, error: SELECTION_DATE_SETTLED_ERROR, settled_rider_ids: addedIds.filter((id) => settledAdds.has(id)) };
  }
  // #9499 (ejer 22/12): en låst rytter på vej væk fra holdet må blive i det løb, han står i.
  // currentIds: kun hans egen plads; han kan aldrig sættes ind i et løb på denne måde.
  const staying = new Set([...leavingLockedIds].filter((id) => currentIds.has(id)));
  // #6964: alder afgør ungdomsløb — en for gammel rytter kan ikke udtages, uanset trup.
  const overAgeIds = new Set(ctx.riders.filter((r) => r.overAge).map((r) => r.id));
  const overAge = riderIds.filter((id) => overAgeIds.has(id));
  if (overAge.length) return { ok: false, status: 400, error: RIDER_OVER_RACE_AGE_ERROR, over_age_rider_ids: overAge };

  const result = validateSelection({
    riderIds, captainId, sprintCaptainId, hunterId, freeRoleIds,
    coCaptainId, coCaptainAllowed: raceAllowsCoCaptain(race),
    sprintLeaderAllowed: raceAllowsCoCaptain(race), // #6321: samme v3-gate
    luxuryHelperId, luxuryHelperAllowed: raceAllowsCoCaptain(race), // #5982: samme v3-gate
    // #4119: udgaaende ryttere er MED i ctx.riders (de skal vises), men maa ikke
    // udtages til nye loeb — #2579's gate flyttet hertil fra selve synligheden.
    teamRiderIds: new Set(ctx.riders.filter((r) => !r.outgoing || staying.has(r.id)).map((r) => r.id)),
    injuredRiderIds: new Set(ctx.riders.filter((r) => r.injured && (!r.outgoing || staying.has(r.id))).map((r) => r.id)),
    sizeRule: ctx.size,
    availableCount: ctx.availableCount,
  });
  if (!result.ok) return { ok: false, status: 400, error: result.errors[0], errors: result.errors };
  // #8153: en rytter med en ventende frigivelse kan ikke udtages til loeb efter det, han koerer faerdigt.
  const leavingIssue = await getPendingReleaseSelectionIssue(supabase, { race, riderIds: riderIds.filter((id) => !staying.has(id)) });
  if (leavingIssue) return leavingIssue;
  // #6009: en allerede KOERT loebsdag binder ogsaa (bindingen frigives ved completed). Fail-closed.
  const raced = await loadRidersAlreadyRacedInSpan({ supabase, race, riderIds });
  if (raced.error) return { ok: false, status: 503, error: "selection_lookup_failed" };
  if (raced.data.size) return { ok: false, status: 409, error: "selection_rider_bound", bound_rider_ids: [...raced.data] };

  return { ok: true, riderIds, captainId, sprintCaptainId, hunterId, freeRoleIds, coCaptainId, luxuryHelperId, ctx };
}

// #5405: maa der SKRIVES udtagelse i et loeb der hoerer til en saeson med DENNE status?
//
// HVORFOR. Kalender-LAESNINGEN er med vilje status-blind (seasonLookup.js slaar op paa
// `number` uden status-filter), saa en pre-oprettet saeson med status 'upcoming' kan vises
// i saeson-vaelgeren FOER den starter. Materializeren opretter samtidig den kommende
// saesons loeb med status 'scheduled' og stages_completed = 0 — praecis de to vaerdier
// prepareSelectionChange's oevrige gates accepterer. Uden denne gate kunne en manager
// altsaa gemme en trup i naeste saesons loeb i samme oejeblik de findes.
//
// Skaden er ikke kosmetisk: langt de fleste hold skifter pulje ved saesonskiftets
// komprimering, saa en udtagelse gemt foer skiftet peger typisk paa loeb holdet slet
// ikke skal koere — og skal ryddes op bagefter.
//
// HVORFOR IKKE teamDivisionKnownForSeason (plannerBoard.js). Den er planlaeggerens
// LAESE-diskriminator og er bevidst fail-OPEN: `status !== "upcoming"`, hvilket goer
// baade en ukendt/manglende status og en 'completed' saeson til "afgjort". En SKRIVE-gate
// skal vaere fail-CLOSED: kender vi ikke saesonen, skriver vi ikke. Derfor er dette
// praedikat en aegte delmaengde af den — strikt 'active', intet andet.
export function seasonAllowsSelectionWrites(seasonStatus) {
  return seasonStatus === "active";
}

// #5405: loebets saeson-status, eller null hvis loebet ingen season_id har / raekken ikke
// findes (begge dele fail-closed hos kalderen). Kaster paa en DB-fejl, samme kontrakt som
// getSelectionContext — en ulaeselig saeson maa aldrig degradere til "saa skriver vi bare".
export async function loadRaceSeasonStatus({ supabase, seasonId }) {
  if (!seasonId) return null;
  const { data, error } = await supabase
    .from("seasons").select("id, status").eq("id", seasonId).maybeSingle();
  if (error) throw new Error(`seasons (selection season gate): ${error.message}`);
  return data?.status ?? null;
}

// #1146/#4310-refutation: binding-konflikt-klassifikationen for EN HEL bulk-batch — ren
// funktion (ingen DB), udtrukket af PUT /races/selection/bulk (api.js) hvor den lå inline
// i route-handleren og derfor kun var dækket af kildetekst-regex (FUND 3: nul reel
// adfærdsdækning af selve "en swap er rækkefølge-uafhængig"-garantien). Dette er PRÆCIS
// den logik der gør en peer-swap (to celler i samme batch bytter en rytter) lovlig og
// en ægte peer-kollision (samme rytter ønsket i to overlappende løb i samme batch)
// ulovlig — se raceSelection.test.js for testene der beviser rækkefølge-uafhængigheden.
//
// `changes`: [{ raceId, riderIds, window }] — window er raceBindingWindow-resultatet for
// løbet (samme form som findRiderBindingConflicts/windowsOverlap forventer).
// `otherRacesByRace`: Map<raceId, DB-otherRaces MED batch-fæller udelukket> (fra
// loadTeamBindingContext i api.js, uændret af denne udtrækning).
//
// Returnerer ÉT resultat pr. race i `changes` (samme rækkefølge som input), af typen:
//   { race_id, kind: "peer_conflict", conflicts: [{rider_id, race_id, conflict_race_id}] }
//   { race_id, kind: "db_conflict", boundRiderIds: [uuid,...] }  — kalderen slår selv op
//     om disse er resolvable (#2637 auto-release) eller blocking via
//     resolveBindingConflictDetails (DB-kald, forbliver i api.js — ikke rent).
//   { race_id, kind: "clear" }
//
// Rækkefølge-uafhængighed: peerRaces bygges ÉN gang for HELE `changes`-arrayet før nogen
// klassificering sker, og hvert races eget peer-tjek udelukker kun SIG SELV (peerOthers) —
// aldrig baseret på hvor i arrayet det andet race optræder. Resultatet for et givet race
// afhænger dermed kun af MÆNGDEN af (raceId, window, riderIds)-tripler i `changes`, ikke
// af deres rækkefølge.
export function classifyBulkSelectionConflicts({ changes, otherRacesByRace }) {
  const peerRaces = changes.map((c) => ({ raceId: c.raceId, window: c.window, riderIds: c.riderIds }));

  return changes.map((change) => {
    const { raceId, riderIds, window: thisWindow } = change;

    // Peer (mod en ANDEN ændring i SAMME batch): altid blokerende — en ægte kollision
    // mellem to samtidige manuelle ønsker kan ikke auto-løses (ingen af de to har
    // forrang), i modsætning til en LOVLIG swap (den fjernede rytter optræder simpelthen
    // ikke i den anden celles NYE riderIds og udløser derfor ingen konflikt her).
    const peerOthers = peerRaces.filter((p) => p.raceId !== raceId);
    const peerBound = findRiderBindingConflicts({ riderIds, thisWindow, otherRaces: peerOthers });
    if (peerBound.length) {
      const conflicts = peerBound.map((riderId) => {
        const other = peerOthers.find(
          (p) => windowsOverlap(thisWindow, p.window) && (p.riderIds || []).includes(riderId)
        );
        return { rider_id: riderId, race_id: raceId, conflict_race_id: other?.raceId ?? null };
      });
      return { race_id: raceId, kind: "peer_conflict", conflicts };
    }

    // DB (mod et løb UDENFOR denne batch): klassificeres akkurat som single-endpointet
    // (#2637) — auto-udtaget+ikke-startet løb frigives automatisk, alt andet afvises
    // navngivet. Selve resolvable/blocking-opdelingen kræver et DB-opslag
    // (resolveBindingConflictDetails) og forbliver derfor i kalderen (api.js).
    const dbOthers = otherRacesByRace.get(raceId) || [];
    const dbBound = findRiderBindingConflicts({ riderIds, thisWindow, otherRaces: dbOthers });
    if (dbBound.length) {
      return { race_id: raceId, kind: "db_conflict", boundRiderIds: dbBound };
    }

    return { race_id: raceId, kind: "clear" };
  });
}

// #1146: atomisk bulk-gem via replace_race_selection_bulk-RPC'en (database/2026-08-27-
// 1146-selection-bulk-rpc.sql). ÉN transaktion, advisory-lås pr. hold, dobbeltbooking-
// checket UDSKUDT til batchens afslutning (samme mønster som apply_race_entry_unit_batch,
// #3934) — en lovlig swap mellem to `changes`-løb er rækkefølge-uafhængig, i modsætning til
// at kalde saveSelection (replace_race_selection) N gange i separate kald.
//
// `changes`: [{ race_id, rider_ids, roles, cleared? }] — pr.-løb-payloaden api.js allerede har bygget
// via prepareSelectionChange + roleFor. `autoReleases`: [{ race_id, rider_id }] — #2637-
// frigivelser i løb UDENFOR denne batch (klassificeret af api.js via
// resolveBindingConflictDetails), udført i SAMME transaktion som selve erstatningen.
export async function saveSelectionBulk({ supabase, teamId, changes, autoReleases = [], managerSave = false, now = null }) {
  if (managerSave && (!(now instanceof Date) || !Number.isFinite(now.getTime()))) throw new TypeError("manager save requires now");
  const { error: rpcErr } = await supabase.rpc(managerSave ? "replace_manager_race_selections" : "replace_race_selection_bulk", {
    p_team_id: teamId,
    p_changes: changes,
    p_auto_releases: autoReleases,
    ...(managerSave ? { p_now: now.toISOString() } : {}),
  });
  if (rpcErr) {
    // #2256/#4283-mønsteret: RPC'ens deferred binding-backstop tabte kapløbet for os (en
    // SAMTIDIG skriver fra en anden session) — samme klassifikation som saveSelection.
    const err = new Error(`replace_race_selection_bulk: ${rpcErr.message}`);
    const msg = String(rpcErr.message || "");
    const dateCode = startListDateErrorCode(rpcErr); // #9231 fund 3
    if (dateCode) {
      err.code = dateCode;
    } else if (msg.includes("selection_rider_bound") || isRiderDayInvariantViolation(rpcErr)) {
      err.code = "selection_rider_bound";
    } else if (msg.includes("selection_withdrawn_locked")) {
      err.code = "selection_withdrawn_locked";
    } else if (msg.includes("selection_withdrawn")) {
      err.code = "selection_withdrawn";
    } else if (msg.includes("selection_race_started")) {
      // #2074/#4310: RPC'ens egen SQL-niveau forward-guard (database/2026-08-27-1146-
      // selection-bulk-rpc.sql) tabte et TOCTOU-kapløb mod løbets stages_completed/status
      // — løbet blev frosset/afsluttet MELLEM app-lagets prepareSelectionChange-læsning og
      // denne transaktions commit. Samme fejlkode som prepareSelectionChange returnerer
      // for den almindelige (ikke-TOCTOU) sti, så klienten ser én kontrakt uanset hvilken
      // af de to steder der fangede det.
      err.code = "selection_race_started";
    } else if (msg.includes("selection_race_not_open")) {
      // Samme kontrakt-argument som grenen ovenfor, for RPC'ens ANDEN forward-guard-regel
      // (status <> 'scheduled', rpc.sql:186). Koden manglede her, saa et loeb der blev
      // FINALISERET i TOCTOU-vinduet gav err.code = undefined -> api.js's catch faldt
      // igennem til captureException + 500, i stedet for den 409 de tre oevrige call-sites
      // (api.js:5011, api.js:5329, raceSelection.js:132) allerede svarer for praecis den
      // tilstand. Spilleren fik en generisk serverfejl + en stoej-alarm i Sentry for noget
      // der er en normal, forklarlig afvisning.
      err.code = "selection_race_not_open";
    }
    throw err;
  }
}

// Ren mapping af evner+kondition+profiler → riderRows (testbar uden DB).
// suitability = løb-snit (0-100); stageSuitability = per-etape (0-100) til S4 rute-match.
// #6207: begge fra routeMatch.js (ét tal fra motoren, samme som sæsonmatrix og Taktik).
// Ingen evner → begge null (graceful degrade på klienten).
export function buildRiderRows({ riders, stages, abilityByRider, conditionByRider, todayStr, race = null }) {
  const routeMatch = buildRouteMatch({ race, stages });
  return riders.map((r) => {
    const cond = conditionByRider.get(r.id);
    const ab = abilityByRider.get(r.id);
    const hasFit = ab && stages.length;
    return {
      id: r.id,
      name: [r.firstname, r.lastname].filter(Boolean).join(" "),
      // #1747: ryttertype (top-2) til visning i udtagelses-panelet. null = endnu ikke beregnet.
      primaryType: r.primary_type ?? null,
      secondaryType: r.secondary_type ?? null,
      suitability: hasFit ? routeMatch.race(ab) : null,
      stageSuitability: hasFit ? routeMatch.stagesList(ab) : null,
      // S5: aggression (0-99) — driver udbruds-CHANCEN i motoren (raceSimulator.aggressionScore).
      // Surfaces så HunterExplainer kan rangere jæger-kandidater. null = endnu ikke beregnet.
      aggression: ab?.aggression ?? null,
      // #3115 Gap 1b (ejer-forslag 3/8): tactics (0-99) — vægtes i visse etapers
      // DEMAND_VECTORS (raceStageProfileGenerator.js: rolling/mountain/high_mountain/
      // classic/ttt) og er dermed en del af rute-match-scoren for de profiler. Surfaces
      // rå her (samme mønster som aggression ovenfor); frontend BÅNDER altid værdien
      // (selectionDrivers.js tacticsFitBand) før visning — fog-gate, aldrig rå tal i UI.
      tactics: ab?.tactics ?? null,
      form: cond?.form ?? null,
      fatigue: cond?.fatigue ?? null,
      // #3896: kanonisk skades-predikat (riderEligibility.isRiderInjured) — ensrettet
      // mod udtagelses-endpointet og race-motoren, så holdside/udtagelse/motor viser
      // og håndhæver PRÆCIS samme skadesstatus.
      injured: isRiderInjured(cond?.injured_until ?? null, todayStr),
      // #4119: rytteren er solgt, men holdskiftet er parkeret til det igangvaerende
      // loeb er koert (#1995). Han koerer stadig for dette hold — vises i truppen med
      // egen markering, men kan ikke udtages til et NYT loeb (#2579).
      outgoing: Boolean(r.pending_team_id),
      // #3809: alle 15 rå evne-værdier — driver holdudtagelsens "Evner"-visning
      // (toggle mellem nuværende kolonner og attributter, samme rå tal som
      // Mit Hold's evne-tilstand, #2906). Egne ryttere → ingen fog-of-war på
      // disse tal (fog gælder kun scouting af ANDRES ryttere/potentiale).
      // Nested objekt (ikke fladt spredt på rækken) så feltet er selvforklarende
      // og ikke kan forveksles med aggression/tactics-felterne ovenfor.
      abilities: ab ? Object.fromEntries(ABILITY_KEYS.map((k) => [k, ab[k] ?? null])) : null,
    };
  });
}

// Kontekst til GET-endpointet: holdets ryttere (raske/skadede markeret, suitability
// pr. løbets profiler), nuværende udtagelse, størrelses-regel.
// Holdet har maks ~30 ryttere, så plain .in() er tilstrækkeligt her
// (ingen chunking nødvendig — i modsætning til raceRunner's full-field-opslag).
// #7801: `fatigueNow: false` springer visningens træthed lige nu over (gem-stien viser intet).
// `now` er injicérbart (AGENTS.md regel 16): skadesdatoen og trætheden lige nu regnes mod det.
export async function getSelectionContext({ supabase, race, teamId, fatigueNow = true, now = new Date() }) {
  const parts = await loadSelectionParts({ supabase, race, teamId, now });
  // #7801: samme tal som Træningssiden og assistenten (null = slukket, rider_condition som før).
  // Maerket for tidsgraensen regner selv datoens etaper oveni og bruger derfor stadig aabningen.
  const liveFatigue = fatigueNow
    ? await surfaceFatigueNow7801({ supabase, race, stages: parts.stages, conditions: parts.conditions, teamId, abilityByRider: parts.fatigueAbilityByRider, now })
    : null;
  return finishSelectionContext(parts, liveFatigue);
}

/**
 * #7801 rest-byg: Race Hubs kolonner i én visning. Én kontekst pr. løb, i samme rækkefølge,
 * hver præcis som getSelectionContext for løbet. Brug kun parallel=true med en læseklient med loft.
 * Kontakten læses stadig pr. kolonne, og fejl afventes i kolonnernes rækkefølge. Tændt regnes
 * trætheden for alle kolonner bagefter i ét kald.
 */
export async function getSelectionContextsForRaces({ supabase, races = [], teamId, now = new Date(), parallel = false }) {
  const loadColumn = async (race) => {
    const parts = await loadSelectionParts({ supabase, race, teamId, now });
    // Samme betingelse og samme sted som surfaceFatigueNow7801 læser kontakten.
    const on = parts.conditions.length > 0 && await isFatigueNow7801Enabled(supabase);
    return { race, parts, on };
  };
  const reads = parallel ? (races ?? []).map((race) => startPageRead(() => loadColumn(race))) : null;
  const columns = [];
  for (const [i, race] of (races ?? []).entries()) {
    columns.push(await (reads ? reads[i] : loadColumn(race)));
  }
  const live = columns.filter((col) => col.on);
  const liveByRace = new Map();
  if (live.length) {
    const maps = await raceFatigueNowForSurface({
      supabase, teamId, now,
      columns: live.map(({ race, parts }) => ({
        race, stageNumber: nextStageForFatigue7801({ race, stages: parts.stages }), conditions: parts.conditions, abilityByRider: parts.fatigueAbilityByRider,
      })),
    });
    live.forEach((col, i) => liveByRace.set(col, maps[i]));
  }
  return columns.map((col) => finishSelectionContext(col.parts, col.on ? liveByRace.get(col) : null));
}

/**
 * #9499 (ejer 22/12): en låst rytter i løbet, som er på vej væk fra holdet (solgt eller med en
 * bestilt frigivelse), må både blive stående og tages ud. Låsen løftes for ham i `ctx`, og hans id
 * returneres. Kaldes af skærmene og af gemningen; der slås kun op, når løbet har en låst rytter.
 */
export async function unlockLeavingRiders({ supabase, race, ctx }) {
  const locked = new Set(ctx.trainNowLock.riderIds);
  const held = (ctx.selection?.rider_ids ?? []).filter((id) => locked.has(id));
  if (!held.length) return new Set();
  const sold = new Set(ctx.riders.filter((r) => r.outgoing).map((r) => r.id));
  const released = new Set(await loadRidersLeavingBeforeRace(supabase, { race, riderIds: held.filter((id) => !sold.has(id)) }));
  const leaving = new Set(held.filter((id) => sold.has(id) || released.has(id)));
  ctx.trainNowLock.riderIds = ctx.trainNowLock.riderIds.filter((id) => !leaving.has(id));
  for (const rider of ctx.riders) if (leaving.has(rider.id)) rider.trainNowLocked = false;
  return leaving;
}

/** Rytterne i udtagelsens pulje. Ét sted, så sidens opvarmning (#9392) stiller præcis samme spørgsmål. */
export function selectionRidersQuery(supabase, { race, teamId }) {
  return applyRosterVisibilityFilter(
    supabase.from("riders").select("id, firstname, lastname, primary_type, secondary_type, pending_team_id, birthdate").eq("team_id", teamId),
    { squad: raceSquadOf(race) }
  );
}

/** Rytternes form og træthed til udtagelsen (#9392: samme spørgsmål som sidens opvarmning). */
export const selectionConditionQuery = (supabase, riderIds) => supabase.from("rider_condition")
  .select("rider_id, form, fatigue, injured_until").in("rider_id", riderIds);

// Udtagelsens opslag (alt undtagen trætheden lige nu), delt af getSelectionContext og Race Hub.
async function loadSelectionParts({ supabase, race, teamId, now }) {
  // #5645 (Y4): truppen der må udtages til løbet. Senior = uændret select + filter.
  const raceSquad = raceSquadOf(race);
  const [ridersRes, profilesRes, entriesRes] = await Promise.all([
    // #1307/#1308: akademiryttere er ikke løbs-berettigede. Rod B: delt eligibility-filter.
    // #1747: ryttertype (primary/secondary) med så fronten kan vise typen ved udtagelsen.
    // #4119: SYNLIGHEDS-filteret, ikke eligibility-filteret. En rytter med parkeret
    // holdskifte (pending_team_id) koerer stadig for dette hold indtil loebet er koert,
    // og han skal derfor blive staaende i puljen — markeret `outgoing`. Gaten mod at
    // udtage ham til NYE loeb (#2579) ligger nu paa `outgoing`-flaget i
    // prepareSelectionChange, ikke paa at han er usynlig.
    selectionRidersQuery(supabase, { race, teamId }),
    supabase.from("race_stage_profiles").select(ROUTE_MATCH_STAGE_COLUMNS)
      .eq("race_id", race.id).order("stage_number", { ascending: true }),
    supabase.from("race_entries").select("rider_id, race_role, is_auto_filled")
      .eq("race_id", race.id).eq("team_id", teamId),
  ]);
  for (const [name, res] of [["riders", ridersRes], ["race_stage_profiles", profilesRes], ["race_entries", entriesRes]]) {
    if (res.error) throw new Error(`${name}: ${res.error.message}`);
  }
  // #5645: rytterne i løbets trup. #6964 (ejer 20/10): alder afgør ungdomsløb — se overAge nedenfor.
  const riders = ridersRes.data || [];
  const stages = profilesRes.data || [];
  const riderIds = riders.map((r) => r.id);

  const abilityCols = ["rider_id", ...ABILITY_KEYS].join(", ");
  const [abilitiesRes, conditionRes, trainNowLock, seasonNumber] = await Promise.all([
    supabase.from("rider_derived_abilities").select(abilityCols).in("rider_id", riderIds),
    selectionConditionQuery(supabase, riderIds),
    // #6139: hvilke af holdets ryttere er laast af et "Train now"-tryk paa en af loebets datoer.
    loadRaceTrainNowLock({ supabase, raceId: race.id, riderIds, teamId, withRejoin: true }),
    // #6964: ungdomsløbets sæson til aldersgaten (seniorløb: undefined, intet opslag).
    loadRaceSeasonNumber({ supabase, race }),
  ]);
  const abilityByRider = new Map((abilitiesRes.data || []).map((a) => [a.rider_id, a]));
  const conditionByRider = new Map((conditionRes.data || []).map((c) => [c.rider_id, c]));
  // #4701: skadesstatus i udtagelses-panelet vurderes mod LØBETS startdato, ikke "nu" —
  // se raceSelectionReferenceDateStr (riderEligibility.js). En rytter der er skadet i
  // dag, men rask inden løbet starter, skal hverken vises som skadet eller kunne
  // afvises af validateSelection's injuredRiderIds (begge udledes af riderRows.injured
  // nedenfor). Engine-laget (raceRunner/filterOutInjuredEntries) forbliver den
  // uafhængige, afgørende bagstopper på selve løbsdagen — se dets egen kommentar.
  const todayStr = raceSelectionReferenceDateStr(race, copenhagenDateString(now));

  // #7715: maerket i udtagelsen, samme regel som motoren. Slukket kontakt = intet felt.
  let timeLimitRisk = {};
  if (await raceTimeLimitFatigue7715Applies({ supabase, race })) {
    const riskRiders = riders.map((r) => ({ rider_id: r.id, abilities: abilityByRider.get(r.id), fatigue: conditionByRider.get(r.id)?.fatigue }));
    // #7890: traetheden ved hver etapes start (datoens tidligere etaper med), som motoren ser den.
    // Indsatsen saettes foerst paa Taktik, saa udtagelsen regner med normal (teamId = null).
    const fatigueAtStage = await loadStageStartFatigues7715({ supabase, race, riders: riskRiders, stages });
    timeLimitRisk = timeLimitRiskByRider7715({ riders: riskRiders, stages, race, fatigueAtStage });
  }
  const stageNumbers = stages.map((s) => s.stage_number).sort((a, b) => (a ?? 0) - (b ?? 0));
  return {
    race, raceSquad, riders, stages, entriesRes, abilityByRider, conditionByRider, trainNowLock, seasonNumber, todayStr, timeLimitRisk, stageNumbers,
    conditions: conditionRes.data || [],
    // #7801 rest-byg: kunne evnerne ikke læses, læser trætheden dem selv (som Hold-fanen),
    // frem for at regne med standard-restitution for alle.
    fatigueAbilityByRider: abilitiesRes.error ? null : abilityByRider,
  };
}

function finishSelectionContext(parts, liveFatigue) {
  const { race, raceSquad, riders, stages, entriesRes, abilityByRider, conditionByRider, trainNowLock, seasonNumber, todayStr, timeLimitRisk, stageNumbers } = parts;
  // #9499: en låst rytter, der stod i løbet ved trykket, men har mistet pladsen, kan vælges igen.
  const lockedIds = new Set(lockedRidersForSelection({ lock: trainNowLock, enteredRiderIds: (entriesRes.data || []).map((e) => e.rider_id) }));
  const riderRows = buildRiderRows({ riders, stages, abilityByRider, conditionByRider: conditionsWithLiveFatigue(conditionByRider, liveFatigue), todayStr, race })
    .map((row) => (timeLimitRisk[row.id] ? { ...row, stageTimeLimitRisk: stageNumbers.map((n) => timeLimitRisk[row.id][n] === true) } : row))
    // #6139: panelet graaner en laast rytter op-front (han kan hverken ind eller ud).
    .map((row) => ({ ...row, trainNowLocked: lockedIds.has(row.id) }))
    // #6964: for gammel til ungdomsløbet — vises, men kan ikke udtages.
    .map((row, i) => (seasonNumber === undefined ? row
      : { ...row, overAge: !isWithinRaceAgeLimit(riders[i], { squad: raceSquad, seasonNumber }) }));

  // Rod B (#1800/#1742): kryds committede entries mod den gyldige roster. En ghost
  // (rytter udtaget FØR han blev solgt/fyret/akademi/pensioneret) er ikke i `riders`
  // (eligibility-filtreret ovenfor) og må hverken vises eller tælle med — ellers
  // renderer den blank i kolonnen (intet ×), tæller i 6/6, og låser redigeringen.
  const eligibleIds = new Set(riderRows.filter((r) => !r.overAge).map((r) => r.id)); // #6964: motoren dropper dem
  const entries = (entriesRes.data || []).filter((e) => eligibleIds.has(e.rider_id));
  const selection = entries.length
    ? {
        rider_ids: entries.map((e) => e.rider_id),
        captain_id: entries.find((e) => e.race_role === "captain")?.rider_id ?? null,
        sprint_captain_id: entries.find((e) => e.race_role === "sprint_captain")?.rider_id ?? null,
        hunter_id: entries.find((e) => e.race_role === "hunter")?.rider_id ?? null,
        // #2376: free_role kan gælde FLERE ryttere → array (additiv, ikke ét *_id-felt).
        free_role_ids: entries.filter((e) => e.race_role === "free_role").map((e) => e.rider_id),
        // #5981: kun naar holdet har en delt kaptajn (ellers uaendret form).
        ...(entries.some((e) => e.race_role === "co_captain") ? { co_captain_id: entries.find((e) => e.race_role === "co_captain").rider_id } : {}),
        // #5982: kun naar holdet har en luksushjaelper (ellers uaendret form).
        ...(entries.some((e) => e.race_role === "luxury_helper") ? { luxury_helper_id: entries.find((e) => e.race_role === "luxury_helper").rider_id } : {}),
        is_auto_filled: entries.every((e) => e.is_auto_filled),
        // #3041: kun de MANUELT udtagne af rider_ids — bruges til at bygge binding-map'et,
        // så et auto-udtaget pick (der viger automatisk ved gem, #2637) heller ikke låser
        // rytteren i UI'et for et andet overlappende løb. rider_ids ovenfor forbliver ALT
        // (auto+manuelt) — den bruges til "allerede i denne kolonne"-tjek, som skal se begge.
        manual_rider_ids: entries.filter((e) => !e.is_auto_filled).map((e) => e.rider_id),
      }
    : null;

  const ctx = {
    size: selectionSizeForRace(race),
    riders: riderRows,
    selection,
    // #4119: en udgaaende rytter kan ikke udtages til nye loeb og taeller derfor
    // ikke som "ledig" — samme skel som cap-taellingen bruger (#1090/#250).
    availableCount: riderRows.filter((r) => !r.injured && !r.outgoing && !r.overAge).length,
    // #6139: laasen for UI'et (banner med tidspunkt + graa ryttere) og for prepareSelectionChange.
    trainNowLock: { riderIds: [...lockedIds].sort(), pressedAt: trainNowLock.pressedAt },
  };
  // #7801: aabningen til ridersAtOpeningFatigue. Ikke-enumerabel, saa svaret (res.json(...ctx))
  // er uaendret i formen; kun med kontakten taendt.
  if (liveFatigue) {
    Object.defineProperty(ctx, "openingFatigueByRider", {
      value: new Map([...conditionByRider].map(([id, c]) => [id, c?.fatigue ?? null])), enumerable: false,
    });
  }
  return ctx;
}
