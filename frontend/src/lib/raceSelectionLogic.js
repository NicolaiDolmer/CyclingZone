// #1307: ren udtagelses-state-logik (testbar uden React). Spejler backendens
// valideringskoder så fejl kan vises FØR kaldet.

export function toggleRider(state, riderId, max) {
  const has = state.riderIds.includes(riderId);
  if (!has && state.riderIds.length >= max) return state;
  const riderIds = has ? state.riderIds.filter((id) => id !== riderId) : [...state.riderIds, riderId];
  // #7239: resten af udtagelsen (free_role, delt kaptajn) foelger med, saa et klik paa en
  // rytter aldrig nulstiller en rolle han ikke roerte.
  return {
    ...state,
    riderIds,
    captainId: has && state.captainId === riderId ? null : state.captainId,
    sprintCaptainId: has && state.sprintCaptainId === riderId ? null : state.sprintCaptainId,
    hunterId: has && state.hunterId === riderId ? null : state.hunterId,
    ...(state.coCaptainId !== undefined ? { coCaptainId: has && state.coCaptainId === riderId ? null : state.coCaptainId } : {}),
    ...(state.luxuryHelperId !== undefined ? { luxuryHelperId: has && state.luxuryHelperId === riderId ? null : state.luxuryHelperId } : {}), // #5982
    ...(Array.isArray(state.freeRoleIds) ? { freeRoleIds: has ? state.freeRoleIds.filter((id) => id !== riderId) : state.freeRoleIds } : {}),
  };
}

// #7239: rollerne et Race Hub-gem sender. Samme regel som udtagelsespanelet
// (validateSelectionClient): i loeb hvor spurtkaptajnen maa vaere eneste leder
// (`sprintLeaderAllowed`, serverens `sprint_leader_allowed`), tilfoejes der IKKE en
// kaptajn i stilhed. Mangler kaptajnen, og holdet har en delt kaptajn, rykker han op
// som kaptajn (en delt kaptajn kraever en kaptajn). Ellers vaelges en kaptajn efter
// fortjeneste (#2028), og rollerne holdes distinkte (backend afviser overlap).
/**
 * @param {{ riderIds?: any[], captainId?: any, sprintCaptainId?: any, hunterId?: any, coCaptainId?: any,
 *   freeRoleIds?: any[], sprintLeaderAllowed?: boolean, suitabilityOf?: (id: any) => any, luxuryHelperId?: any }} args
 */
export function resolveBoardRoles({
  riderIds = [], captainId = null, sprintCaptainId = null, hunterId = null, coCaptainId = null, freeRoleIds = [],
  sprintLeaderAllowed = false, suitabilityOf, luxuryHelperId = undefined,
}) {
  const inSquad = (id) => (id != null && riderIds.includes(id) ? id : null);
  let captain = inSquad(captainId);
  let sprint = inSquad(sprintCaptainId);
  let hunter = inSquad(hunterId);
  // Delt kaptajn findes kun i loeb der kender rollen (samme v3-gate som spurtkaptajn alene).
  let coCaptain = sprintLeaderAllowed ? inSquad(coCaptainId) : null;
  let freeRoles = (freeRoleIds || []).filter((id) => riderIds.includes(id));
  if (!captain && coCaptain) {
    captain = coCaptain;
    coCaptain = null;
  }
  if (!captain && riderIds.length && !(sprint && sprintLeaderAllowed)) {
    captain = pickFallbackCaptain({ riderIds, sprintId: sprint, hunterId: hunter, suitabilityOf });
  }
  if (captain != null) {
    if (captain === sprint) sprint = null;
    if (captain === hunter) hunter = null;
    freeRoles = freeRoles.filter((id) => id !== captain);
  }
  if (coCaptain != null && (coCaptain === captain || coCaptain === sprint || coCaptain === hunter)) coCaptain = null;
  if (coCaptain != null) freeRoles = freeRoles.filter((id) => id !== coCaptain);
  // #5982: luksushjaelperen foelger med (samme v3-gate), medmindre han nu har en anden rolle.
  // Uden feltet i input er svaret uaendret (serveren beholder da den gemte).
  const taken = [captain, sprint, hunter, coCaptain, ...freeRoles];
  const luxury = sprintLeaderAllowed && inSquad(luxuryHelperId) != null && !taken.includes(luxuryHelperId) ? luxuryHelperId : null;
  return {
    captain_id: captain ?? null, sprint_captain_id: sprint, hunter_id: hunter, co_captain_id: coCaptain, free_role_ids: freeRoles,
    ...(luxuryHelperId !== undefined ? { luxury_helper_id: luxury } : {}),
  };
}

// #9504: har spilleren trykket Ryd på den nye planlægningsside (`cleared`), siger gemmet det
// eksplicit, så serveren husker løbet som ryddet, og assistenten ikke fylder det igen. En trup, der
// blot ender tom (den sidste rytter er flyttet eller taget ud), er IKKE ryddet: den fylder assistenten
// som før. Den gamle side sender aldrig flaget. `body` er kroppen til PUT /selection(/bulk).
/**
 * @template {{ rider_ids?: any[] }} T
 * @param {T} body
 * @param {boolean} cleared
 * @returns {T & { cleared?: true }}
 */
export function withClearedMark(body, cleared) {
  return cleared && body.rider_ids?.length === 0 ? { ...body, cleared: true } : body;
}

// #2028: vælg en fallback-kaptajn EFTER FORTJENESTE når manageren ikke selv har sat en.
// Tidligere valgte board'et `ids[0]` (første rytter i arrayet) → en vilkårlig, ofte
// svagere rytter blev gemt som kaptajn uden intention (fx GC-lederen blev forbigået).
// Nu: højest løb-suitability blandt de udtagne, ekskl. sprint/jæger så roller forbliver
// distinkte; kun hvis ALLE kandidater allerede har en anden rolle falder vi tilbage til
// hele feltet. Tiebreak: rider_id asc (deterministisk). Tom trup → null.
// `suitabilityOf(id)` → 0-100 (eller null/undefined når ukendt → behandles som lavest).
// Spejler race-enginens egen GC-fallback (raceAutopick.resolveCaptain: stærkeste rytter).
/** @param {{ riderIds?: any[], sprintId?: any, hunterId?: any, suitabilityOf?: (id: any) => any }} args */
export function pickFallbackCaptain({ riderIds = [], sprintId = null, hunterId = null, suitabilityOf }) {
  if (!riderIds.length) return null;
  const eligible = riderIds.filter((id) => id !== sprintId && id !== hunterId);
  const pool = eligible.length ? eligible : riderIds;
  let best = null;
  let bestScore = -Infinity;
  for (const id of pool) {
    const raw = suitabilityOf ? Number(suitabilityOf(id)) : NaN;
    const score = Number.isFinite(raw) ? raw : -1;
    if (score > bestScore || (score === bestScore && best != null && String(id) < String(best))) {
      best = id;
      bestScore = score;
    }
  }
  return best;
}

// Spejler backend raceSelection.validateSelection (backend/lib/raceSelection.js:25).
//
// KONTRAKTEN (#4295): klienten må ALDRIG afvise et gem serveren ville acceptere.
// Præcis tre ting blokerer:
//   selection_wrong_size       → flere ryttere end feltstørrelsen (size.max)
//   selection_captain_required → ingen kaptajn blandt de udtagne (i v3-loeb maa
//                                spurtkaptajnen vaere eneste leder, #6321, og
//                                koden er selection_captain_or_sprinter_required)
//   selection_role_overlap     → samme rytter i to roller
// ANTAL blokerer aldrig nedad. En DELVIS TRUP ER ALTID LOVLIG (ejer 28/6): er truppen
// ikke fuld ved race-tid, top-fylder raceEntryGenerator gabet fra holdets ledige ryttere.
//
// #1906's "hårde fulde opstilling" er hermed helt afløst. Historikken, så den ikke
// genopfindes:
//   #1906  gjorde en fuld trup til et krav i panelet (nudge mod komplet trup).
//   #2637  lempede kravet til kun at gælde en FØRSTEGANGS-udtagelse, via kalderens
//          `requireFull: !data.selection`, så en skadet rytter kunne fjernes fra en
//          allerede gemt trup.
//   #4175  tilføjede en escape-ventil: kravet gjaldt kun når `availableCount >= size.max`,
//          altså når holdet FAKTISK kunne fylde feltet.
//   #4295  viste at ventilen var utæt. `availableCount` er "hele den raske trup"
//          (backend/lib/raceSelection.js:223) og trækker ALDRIG ryttere fra der er bundet
//          i et overlappende løb. bound_riders beregnes separat i ruten. Et hold med 29
//          ryttere har derfor altid `availableCount >= size.max`, så ventilen udløste
//          aldrig i praksis, og en førstegangs-udtagelse (efter "Ryd alt" eller en
//          kalender-rebuild) var stadig blokeret. Oveni løj fejlteksten: brugeren fik
//          "Du kan højst udtage {max} ryttere" fordi han havde valgt for FÅ.
//
// Nudgen mod en fuld trup lever videre, men som en IKKE-BLOKERENDE hint-linje i
// RaceSelectionPanel (`selection.partialHint`), bygget på ryttere der faktisk er frie til
// DETTE løb (ikke bundet, ikke skadet). Den hører ikke hjemme her: denne funktion afgør
// om der MÅ gemmes, ikke hvad der er klogt at gemme.
export function validateSelectionClient({ riderIds, captainId, sprintCaptainId, hunterId, size, sprintLeaderAllowed = false, coCaptainId = null, luxuryHelperId = null }) {
  const errors = [];
  if (riderIds.length > size.max) errors.push("selection_wrong_size");
  // BEVIDST divergens der står tilbage efter #4295: backenden kræver kun kaptajn når
  // riderIds.length > 0 (raceSelection.js:36-41), klienten kræver den altid. En helt tom
  // trup (ren auto-udtagelse) kan derfor ikke gemmes fra løbssiden. Uden for #4295's
  // scope: det er en ejer-beslutning, ikke en overset fejl.
  // #6321: i loeb paa s5_profiles_v3+ maa spurtkaptajnen vaere eneste leder; serveren
  // sender `sprint_leader_allowed` (samme gate som raceSelection.validateSelection).
  if (!captainId && !(sprintCaptainId && sprintLeaderAllowed)) errors.push(sprintLeaderAllowed ? "selection_captain_or_sprinter_required" : "selection_captain_required");
  // #7239: delt kaptajn (#5981), samme regler og samme v3-gate som serveren.
  if (coCaptainId && !sprintLeaderAllowed) errors.push("selection_co_captain_not_available");
  else if (coCaptainId && !captainId) errors.push("selection_co_captain_requires_captain");
  // #5982: luksushjaelperen, samme v3-gate og én rolle pr. rytter.
  if (luxuryHelperId && !sprintLeaderAllowed) errors.push("selection_luxury_helper_not_available");
  const roles = [captainId, sprintCaptainId, hunterId, coCaptainId, luxuryHelperId].filter(Boolean);
  if (new Set(roles).size !== roles.length) errors.push("selection_role_overlap");
  return errors;
}

// #4295 (ejer-beslutning 27/8): et hold skal have MINDST 6 udtagne ryttere for at stille
// op i et løb. Fladt gulv, uafhængigt af feltstørrelsen (6/7/8 pr. klasse). Backendens
// SSOT er raceAutopick.MIN_RACE_ENTRIES; frontend og backend er separate npm-pakker og
// kan ikke dele et build-time-import (samme mønster som rulesNumbers.js), så tallet er
// duplikeret her og PINNET af drift-guarden i raceSelectionLogic.test.js. Ændrer
// backenden gulvet, fejler den test indtil dette tal følger med.
export const MIN_RACE_ENTRIES = 6;

// Hvad sker der med de tomme pladser? ÉN kilde til den sætning, så panelet og dagsboardets
// kolonne aldrig kan sige to forskellige ting om det samme løb.
//
//   "willNotStart"             — under gulvet, og assistenten kan ikke nå det med de frie
//                                ryttere holdet har tilbage. Holdet stiller ikke op.
//   "assistantFills"           — under gulvet, og feltet er seks: assistenten fylder alle pladser.
//   "assistantFillsToMin"      — under gulvet i et felt på syv eller otte: assistenten fylder
//                                op til seks, resten af pladserne forbliver tomme (#9791).
//   "startsAsPicked"           — seks eller flere valgt, pladser åbne: assistenten gør intet,
//                                holdet starter med { starters } ryttere (#9791).
//   null                       — intet at sige (fuld trup, urørt panel, eller et løb der
//                                allerede er i gang).
//
// `raceLive` (stages_completed > 0): assistenten top-fylder ALDRIG et igangværende løb
// (#1825), så hverken løftet om et auto-fyld eller gulvet gælder dér — gulvet afgør hvem
// der STILLER OP, og det er afgjort da løbet startede.
//
// selected === 0 — RETTET (#4295 opfølgning, blokerende fund på #4301, målt 27/8):
// funktionen returnerede tidligere bevidst null her, på ANTAGELSEN om at assistenten
// altid fylder en hel trup når manageren intet har valgt. Det holder ikke under gulvet:
// fillMissingTeamEntries (raceRunner.js) skriver INTET hvis den ikke kan nå 6, så et
// urørt løb med for få frie ryttere endte uden ét ord på nogen flade. Målt: 195 af 226
// menneskehold har nul udtagelser, og 128 af 130 tabte starter rammer hold i præcis den
// tilstand. To udfald, samme som ved en delvis udtagelse:
//   assistantFills (emptySelection: true) — nok frie ryttere til at NÅ EN HEL TRUP
//                                            (uændret adfærd, #1307/#4174).
//   willNotStart   (emptySelection: true) — færre frie ryttere end gulvet; redningen
//                                            kan ikke nå 6, og holdet stiller ikke op.
// `emptySelection` lader panelet/kolonnen vælge den rigtige sætning uden at duplikere
// gulv-logikken — selve reglen (er der ryttere nok) er identisk med den delvise gren.
//
// #6740 (regel B, ejer 16/10): `selected` er RASKE udtagne, `injured` de skadede udtagne.
// Havde holdet gulvet og er kun under det pga. skade, fylder assistenten op med de frie
// det har, og holdet starter med dem der er (mindst 1):
//   "startsShort" — { starters } ryttere stiller op, færre end gulvet.
// Spejler backendens raceStartOutlook.teamWillStart / raceFieldIntegrity.injuryShortTeamIds.
export function partialSquadOutlook({ selected, injured = 0, free = 0, fieldMax, raceLive = false }) {
  if (raceLive) return null;
  const picked = Number(selected) || 0;
  const freeLeft = Math.max(0, Number(free) || 0);
  const injuredPicked = Math.max(0, Number(injured) || 0);
  const fitLeft = Math.max(0, picked);
  if (injuredPicked > 0 && fitLeft < MIN_RACE_ENTRIES && fitLeft + injuredPicked >= MIN_RACE_ENTRIES
    && fitLeft + freeLeft < MIN_RACE_ENTRIES && fitLeft + freeLeft >= 1) {
    return {
      kind: "startsShort", open: Math.max(0, MIN_RACE_ENTRIES - fitLeft), free: freeLeft,
      injured: injuredPicked, starters: fitLeft + freeLeft, min: MIN_RACE_ENTRIES,
    };
  }
  if (picked <= 0) {
    const open = Math.max(0, Number(fieldMax) || 0);
    if (freeLeft < MIN_RACE_ENTRIES) {
      return { kind: "willNotStart", open, free: freeLeft, min: MIN_RACE_ENTRIES, emptySelection: true };
    }
    return { kind: "assistantFills", open, free: freeLeft, min: MIN_RACE_ENTRIES, emptySelection: true };
  }
  const open = Math.max(0, (Number(fieldMax) || picked) - picked);
  if (picked < MIN_RACE_ENTRIES && picked + freeLeft < MIN_RACE_ENTRIES) {
    return { kind: "willNotStart", open, free: freeLeft, min: MIN_RACE_ENTRIES };
  }
  if (open === 0) return null;
  // #9791: motoren fylder kun op til gulvet (raceRunner.fillMissingTeamEntries), aldrig til feltets
  // loft. Med seks eller flere sker der intet, og holdet starter med dem, der er valgt.
  if (picked >= MIN_RACE_ENTRIES) {
    return { kind: "startsAsPicked", open, free: freeLeft, starters: picked, min: MIN_RACE_ENTRIES };
  }
  return {
    kind: picked + open > MIN_RACE_ENTRIES ? "assistantFillsToMin" : "assistantFills",
    open, free: freeLeft, min: MIN_RACE_ENTRIES,
  };
}
