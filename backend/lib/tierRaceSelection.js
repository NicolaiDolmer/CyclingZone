// backend/lib/tierRaceSelection.js
// Kalender-rebuild (2026-06-27, prestige/spredning-spec): vælg ÉT løb-sæt PR. DIVISION (tier) fra
// race_pool-kataloget — DE STØRSTE løb den kan få op til en PRÆCIS game-day-kvote (Div 1=140,
// Div 2=112, Div 3=84, Div 4=56). Output (stageRaces + oneDayRaces) fodres til packLaneCalendar,
// der komprimerer + spreder + fylder til præcis density. REN + deterministisk (ingen DB/Date/random).
//
// Cross-tier dedup håndteres af tierCalendarMaterializer (øverste tier vælger først; lavere fra resten).
//
// #3327/#3328 (2026-08-04): to opt-in udvidelser, begge BAGUDKOMPATIBLE (default = uændret
// adfærd for kald der ikke sender de nye parametre — kun tierCalendarMaterializer sender dem):
//   classStageLengthBand — ekskludér etapeløb uden for deres klasses etapeantal-bånd (#3328).
//   oneDayShareTarget    — split kvoten i to budgetter (endagsløb/etapeløb) FØR det grådige
//                          walk, i stedet for ét sammenlagt walk hvor størrelse (ikke type)
//                          afgør rækkefølgen — det var rod-årsagen til D2's 33/67-skævvridning
//                          (#3327): store etapeløb vinder ALTID over 1-etapes løb ved samme
//                          prestige i et sammenlagt størrelses-sorteret walk.

// Prestige-rang (ejer-låst 2026-06-27): "de største løb" = højeste prestige først, IKKE flest
// etaper. Derfor havner monumenterne (1 etape) i Division 1.
export const PRESTIGE_RANK = Object.freeze({
  TourFrance: 0, GiroVuelta: 0, Monuments: 1,
  OtherWorldTourA: 2, OtherWorldTourB: 3, OtherWorldTourC: 4,
  ProSeries: 5, Class1: 6, Class2: 7,
});

// Et "Grand Tour" = ~3-ugers etapeløb (≥15 etaper) — pakkerens rygrad (spredt, komprimeret).
export const GRAND_TOUR_MIN_STAGES = 15;

// Game-day-kvote pr. tier (ejer-låst). Pr. pulje; alle puljer i en tier kører samme sæt.
export const TIER_GAME_DAY_QUOTA = Object.freeze({ 1: 140, 2: 112, 3: 84, 4: 56 });

// #2276 prestige-kaskade (ejer-låst 10/7): klasse-whitelist pr. tier, data-drevet ét sted.
// Kun tier 1 kører Monuments/GrandTour(TourFrance/GiroVuelta)/OtherWorldTourA — kaskaden
// fylder tier 2/3/4 nedad med de NÆSTE klasser, aldrig de øverste. `null` = alle klasser
// tilladt (kun tier 1). Rod-årsag for #2276: der fandtes KUN en etape-baseret GT-gate
// (selectTierRaceSet allowGrandTours), ingen klasse-gate — så Monuments (1 etape) og
// OtherWorldTourA kunne kaskadere frit ned i tier 4 når puljen materialiserede i et
// separat kald uden tier 1-3's valg i hukommelsen (reconcilePoolCalendarOnActivation).
export const TIER_CLASS_WHITELIST = Object.freeze({
  1: null,
  2: Object.freeze(["OtherWorldTourB", "ProSeries", "OtherWorldTourC"]),
  3: Object.freeze(["ProSeries", "Class1"]),
  4: Object.freeze(["Class1", "Class2"]),
});

// Deterministisk seed-varieret nøgle — varierer KUN rækkefølgen inden for samme prestige+størrelse.
function seededKey(id, seed) {
  let h = 2166136261 >>> 0;
  const s = `${(Number(seed) || 0) >>> 0}:${id}`;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
const prestigeOf = (rc) => PRESTIGE_RANK[rc] ?? 99;
const stagesOf = (r) => Math.max(1, Number(r.stages) || 1);

// Rang: prestige asc → størrelse desc (de største af samme prestige først) → knap-arketype
// (#3327, kun hvis priorityArchetypes angivet) → seed → id.
function compareCandidates(seed, priorityArchetypeSet) {
  return (a, b) => {
    const ra = prestigeOf(a.race_class), rb = prestigeOf(b.race_class);
    if (ra !== rb) return ra - rb;
    const sa = stagesOf(a), sb = stagesOf(b);
    if (sa !== sb) return sb - sa;
    if (priorityArchetypeSet) {
      const pa = priorityArchetypeSet.has(a.terrain_archetype) ? 0 : 1;
      const pb = priorityArchetypeSet.has(b.terrain_archetype) ? 0 : 1;
      if (pa !== pb) return pa - pb;
    }
    const ka = seededKey(a.id, seed), kb = seededKey(b.id, seed);
    if (ka !== kb) return ka - kb;
    return String(a.id).localeCompare(String(b.id));
  };
}

/**
 * #3295: RESERVATIONS-FASE — tag de arketyper tieren SKAL have, FØR prestige-walket.
 *
 * ROD-ÅRSAGEN den løser: rangeringen er prestige → STØRRELSE → knap-arketype. Arketypen er
 * altså først TREDJE nøgle og slår kun til når to løb har både samme prestige OG samme
 * etapeantal — hvilket næsten aldrig sker. `priorityArchetypes` (#3327) kunne derfor ikke
 * levere det den lovede: målt på S3 fik Division 3 nul brosten-etapeløb og kun to
 * summit_tour, uanset hvor mange af dem kataloget indeholdt. Dækningsgarantierne i
 * tierCalendarGuarantees.js var samtidig kun en EFTERkontrol — de kunne konstatere at
 * dækningen manglede, men ikke fremskaffe den.
 *
 * Det er præcis samme fejlklasse som #3327 selv fandt for endagsløb/etapeløb-mixet: "store
 * etapeløb vinder ALTID over 1-etapes løb ved samme prestige i et sammenlagt størrelse-
 * sorteret walk", og løsningen dér var at BUDGETTERE FØR walket i stedet for at håbe på
 * sorteringen. Denne funktion gør det samme for terræn.
 *
 * Reservationen tager det HØJEST RANGEREDE løb af hver ønsket arketype (samme compare som
 * resten, så valget er deterministisk og stadig prestige-drevet inden for arketypen). Findes
 * arketypen ikke i kataloget, reserveres der ingenting — reservationer kan ikke fremtrylle
 * løb, og resultatet er så et ærligt dæknings-brud i stedet for et tavst et.
 *
 * @param {{ranked:Array, reservations:object, budget:number}} args
 * @returns {{taken:Array, takenIds:Set, gameDays:number, unmet:object}}
 */
export function reserveArchetypes({ ranked = [], reservations = null, budget = Infinity, seenNames = null } = {}) {
  const taken = [];
  const takenIds = new Set();
  const unmet = {};
  let gameDays = 0;
  if (!reservations) return { taken, takenIds, gameDays, unmet };

  for (const [archetype, wantRaw] of Object.entries(reservations)) {
    const want = Math.max(0, Number(wantRaw) || 0);
    let got = 0;
    for (const r of ranked) {
      if (got >= want) break;
      if (takenIds.has(r.id) || r.terrain_archetype !== archetype) continue;
      // #4075: within-tier navne-dedup — samme løbsnavn må aldrig vælges to gange i én tier.
      if (seenNames && r.name != null && seenNames.has(r.name)) continue;
      const st = stagesOf(r);
      // En reservation må ALDRIG sprænge kvoten — så ville kalenderen få flere løbsdage
      // end divisionen har plads til, og pakkeren ville skulle smide noget væk vilkårligt.
      if (gameDays + st > budget) continue;
      taken.push(r);
      takenIds.add(r.id);
      if (seenNames && r.name != null) seenNames.add(r.name);
      gameDays += st;
      got++;
    }
    if (got < want) unmet[archetype] = want - got;
  }
  return { taken, takenIds, gameDays, unmet };
}

// Grådigt prestige-walk over en FÆRDIG-rangeret liste op til et game-day-budget: tag hvert
// løb der PASSER; et løb der ville skyde over springes (et senere, mindre løb lukker resten
// præcist). Delt af enkelt-walk og de to-fase-budgetterede walks nedenfor.
function greedyFill(ranked, budget, seenNames = null) {
  const stageRaces = [];
  const oneDayRaces = [];
  let total = 0;
  for (const r of ranked) {
    if (total >= budget) break;
    const st = stagesOf(r);
    if (total + st > budget) continue;
    // #4075: within-tier navne-dedup — kataloget kan (fejlagtigt eller midlertidigt)
    // indeholde to rækker med samme navn (fx gammel + ny version efter et seed uden
    // --prune); samme navn må aldrig vælges to gange i én tier.
    if (seenNames && r.name != null && seenNames.has(r.name)) continue;
    const row = { id: r.id, name: r.name ?? null, race_class: r.race_class, stages: st };
    if (st >= 2) stageRaces.push(row); else oneDayRaces.push(row);
    if (seenNames && r.name != null) seenNames.add(r.name);
    total += st;
  }
  return { stageRaces, oneDayRaces, total };
}

/**
 * Løbene en division overhovedet må køre: GT-gaten, klasse-whitelisten og klasse↔længde-båndet.
 * Delt af udvalget og terræntrinnet (#9431), så et bytte aldrig kan hente et løb udvalget ikke måtte tage.
 * @param {{ catalog: any[], allowGrandTours?: boolean, allowedClasses?: readonly string[]|null, classStageLengthBand?: any }} args
 */
function eligibleTierRaces({ catalog, allowGrandTours = true, allowedClasses = null, classStageLengthBand = null }) {
  // #2251: Grand Tours (≥15 etaper) hører KUN til Division 1 (spec'ens GT-rygrad).
  // Uden denne gate lod prestige-først-walket leftover-GT'er kaskadere ned i lavere
  // tiers (to samtidige 21-etapers GT'er i tier 4 → binding-kollaps, tomme startfelter).
  let eligible = allowGrandTours
    ? catalog
    : catalog.filter((r) => stagesOf(r) < GRAND_TOUR_MIN_STAGES);
  // #2276: klasse-whitelist-gate (Monuments/OtherWorldTourA kaskaderede ned i tier 4 —
  // etape-baseret GT-gaten alene fangede dem ikke, da Monuments = 1 etape).
  if (Array.isArray(allowedClasses)) {
    const allowed = new Set(allowedClasses);
    eligible = eligible.filter((r) => allowed.has(r.race_class));
  }
  // #3328: klasse↔etapeantal-bånd — ekskludér etapeløb uden for deres klasses bånd. Singler
  // (1 etape) er ikke etapeløb og upåvirkede; klasser uden et defineret bånd er upåvirkede.
  if (classStageLengthBand) {
    eligible = eligible.filter((r) => {
      const st = stagesOf(r);
      if (st < 2) return true;
      const band = classStageLengthBand[r.race_class];
      if (!band) return true;
      const [lo, hi] = band;
      return st >= lo && st <= hi;
    });
  }
  return eligible;
}

/**
 * #3469 (ejer-fund 8/8, klasse-bevidst): er løbet forbeholdt en SENERE division? En beskyttet
 * arketype gælder KUN i de beskyttede klasser; `null` betyder "beskyt alle klasser". Se
 * selectTierRaceSet's downstreamProtectedArchetypes-docstring.
 * @param {Record<string, string[]|null>|null} downstreamProtectedArchetypes
 */
function downstreamProtection(downstreamProtectedArchetypes) {
  const classesByArchetype = new Map(Object.entries(downstreamProtectedArchetypes ?? {})
    .map(([arch, classes]) => [arch, Array.isArray(classes) ? new Set(classes) : null]));
  return (/** @type {any} */ r) => {
    if (!classesByArchetype.has(r.terrain_archetype)) return false;
    const classes = classesByArchetype.get(r.terrain_archetype);
    return classes == null || classes.has(r.race_class);
  };
}

/**
 * Vælg en divisions løb op til en præcis game-day-kvote, prestige-først.
 *
 * @param {{ catalog?: Array<{id,name,race_class,race_type,stages,terrain_archetype}>, quota?: number,
 *   seed?: number, allowGrandTours?: boolean, allowedClasses?: string[]|null,
 *   classStageLengthBand?: object|null, oneDayShareTarget?: number|null,
 *   priorityArchetypes?: string[]|null, archetypeReservations?: object|null }} args
 * @returns {{ stageRaces, oneDayRaces, stageGameDays, totalGameDays, quotaHit, shortfall,
 *   reservedArchetypes?:number, unmetReservations?:object }}
 */
export function selectTierRaceSet({
  catalog = [], quota = 0, seed = 1, allowGrandTours = true, allowedClasses = null,
  classStageLengthBand = null, oneDayShareTarget = null, priorityArchetypes = null,
  // #3295: {terrain_archetype: antal} der SKAL med, valgt før prestige-walket. null =
  // uændret historisk adfærd. Se reserveArchetypes for hvorfor priorityArchetypes ikke rakte.
  archetypeReservations = null,
  // #3469 (ejer-fund 8/8, KLASSE-BEVIDST udgave — anden runde): arketyper som DENNE tiers
  // almindelige walk IKKE må tage ud over sin egen reservation, fordi en SENERE tier
  // (højere tier-nummer, processeres efter denne) også har en reservation for samme
  // arketype og ellers kan blive sultet (rod-årsag D4's cobbled_tour: D2 tog 2 — 1 via
  // reservation, 1 via almindelig walk — og D4 fik 0, fordi kataloget kun rummer 4 i alt).
  //
  // Formen er { [arketype]: string[]|null } — IKKE en flad arketype-liste (v1's fejl):
  // beskyttelsen skal kun ramme løb i KLASSER en senere reserverende tier reelt kan vælge
  // (skæringen arketype × nedstrøms-whitelist-klasser). Uden klasse-skelnen ville D1/D2's
  // brostens-komposition (K-B ~6 %, egne OWTB/OWTC/Monuments-brosten) blive beskåret for
  // at beskytte D3's ProSeries/Class1-forsyning, som D1/D2 aldrig havde brug for i første
  // omgang — en ren arketype-blokering rammer klasser der er urelaterede for downstream.
  //   værdi null      → beskyt ALLE klasser for arketypen (en senere klasse-ubegrænset
  //                      tier — kun tier 1 er klasse-ubegrænset, og tier 1 er altid
  //                      FØRST, så dette er reelt uopnåeligt i dag, men understøttes for
  //                      robusthed hvis en fremtidig tier-rækkefølge ændrer sig).
  //   værdi string[]  → beskyt KUN løb hvis race_class er i listen (unionen af de
  //                      senere reserverende tiers' whitelists).
  // Beregnes af KALDEREN (kender hele tier-rækkefølgen + klasse-whitelists; denne funktion
  // kender kun sin egen tier). En arketype DENNE tier er den SIDSTE til at reservere for
  // er slet ikke en nøgle her — intet nedstrøms at beskytte (v1's blanket-fejl sultede
  // D4's egen kvote-udfyldning af summit_tour/hilly_tour, rettet i første #3469-runde).
  downstreamProtectedArchetypes = null,
} = {}) {
  const eligible = eligibleTierRaces({ catalog, allowGrandTours, allowedClasses, classStageLengthBand });

  const priorityArchetypeSet = Array.isArray(priorityArchetypes) && priorityArchetypes.length
    ? new Set(priorityArchetypes) : null;
  const compare = compareCandidates(seed, priorityArchetypeSet);

  // #3295: reservations-fasen kører FØR alt andet, så de påkrævede arketyper er sikret
  // uanset hvad prestige/størrelse-rangeringen ellers ville have valgt. Reservationerne
  // tælles med i totalen og trækkes fra budgetterne nedenfor, så kvoten holder præcist.
  const rankedAll = [...eligible].sort(compare);
  // #4075: within-tier navne-dedup — delt navnesæt gennem reservation + alle fill-walks,
  // så samme løbsnavn aldrig vælges to gange i én tier (rod-årsag: gammel + ny version af
  // samme løb i kataloget efter seed uden --prune → alle 3 GT'er dobbelt i D1/S3).
  const seenNames = new Set();
  const reserved = reserveArchetypes({ ranked: rankedAll, reservations: archetypeReservations, budget: quota, seenNames });
  const reservedRows = reserved.taken.map((r) => ({ id: r.id, name: r.name ?? null, race_class: r.race_class, stages: stagesOf(r) }));
  const reservedSingles = reservedRows.filter((r) => r.stages === 1);
  const reservedStages = reservedRows.filter((r) => r.stages >= 2);
  // #3469: resterende kandidater der er forbeholdt en senere division, springes over.
  const isProtected = downstreamProtection(downstreamProtectedArchetypes);
  const rest = rankedAll.filter((r) => !reserved.takenIds.has(r.id) && !isProtected(r));

  // Uden mix-target: ÉT sammenlagt grådigt walk (uændret historisk adfærd — størrelse
  // afgør rækkefølgen inden for samme prestige, uanset endagsløb/etapeløb).
  if (oneDayShareTarget == null) {
    const { stageRaces, oneDayRaces, total } = greedyFill(rest, quota - reserved.gameDays, seenNames);
    const allStage = [...reservedStages, ...stageRaces];
    const allOneDay = [...reservedSingles, ...oneDayRaces];
    const grand = total + reserved.gameDays;
    return {
      stageRaces: allStage, oneDayRaces: allOneDay,
      stageGameDays: allStage.reduce((s, r) => s + r.stages, 0),
      totalGameDays: grand, quotaHit: grand === quota, shortfall: Math.max(0, quota - grand),
      reservedArchetypes: reservedRows.length, unmetReservations: reserved.unmet,
    };
  }

  // #3327: to-fase budgetteret walk. Split kvoten i et endagsløb-budget og et etapeløb-
  // budget, og fyld hver type-bunke prestige-først FOR SIG — det er hvad der faktisk styrer
  // mixet (data: TIER_ONE_DAY_SHARE_TARGET), i stedet for at lade størrelse-sorteringen
  // afgøre det som et biprodukt.
  const singlesRanked = rest.filter((r) => stagesOf(r) === 1);
  const stagesRanked = rest.filter((r) => stagesOf(r) >= 2);

  // Estimér gennemsnitlig etapeløbs-længde ved en probe (fuld kvote, kun etapeløb) — bruges
  // til at oversætte et RACE-COUNT-mål (oneDayShareTarget måler antal løb, ikke game-days;
  // ejeren taler i antal løb, jf. #3327) til et game-day-budget for endagsløb.
  //   oneDayCount ≈ X, stageCount ≈ (Q-X)/L  ⇒  X = target·Q / (L·(1-target) + target)
  // Proben er kun et længde-estimat — den bruger en KOPI af navnesættet, så den hverken
  // forurener det rigtige valg eller selv vælger dubletter ind i estimatet.
  const probe = greedyFill(stagesRanked, quota, new Set(seenNames));
  const avgStageLen = probe.stageRaces.length ? probe.total / probe.stageRaces.length : 1;
  const denom = avgStageLen * (1 - oneDayShareTarget) + oneDayShareTarget;
  const rawOneDayBudget = denom > 0 ? (oneDayShareTarget * quota) / denom : 0;
  // Reserverede løb tælles med i deres EGET budget, så #3327's endagsløb/etapeløb-mix ikke
  // skævvrides af reservationerne: en reserveret itt_classic er et endagsløb og skal derfor
  // tære på endagsløb-budgettet, ikke på etapeløbenes.
  const reservedOneDayDays = reservedSingles.reduce((s, r) => s + r.stages, 0);
  // Loftet er den RESTERENDE kvote, ikke hele kvoten: reservationerne har allerede brugt
  // reserved.gameDays. Uden det kunne en lille kvote med mange reservationer skyde over
  // (målt: kvote 4 → 5 game-days), og pakkeren ville skulle smide et løb væk vilkårligt.
  const remainingQuota = Math.max(0, quota - reserved.gameDays);
  const oneDayBudget = Math.max(0, Math.min(remainingQuota, Math.round(rawOneDayBudget) - reservedOneDayDays));

  const oneDaySel = greedyFill(singlesRanked, oneDayBudget, seenNames);
  const stageBudget = remainingQuota - oneDaySel.total;
  const stageSel = greedyFill(stagesRanked, Math.max(0, stageBudget), seenNames);

  // #4075 top-up: kvoten er HÅRD, mix-målet er kun et TARGET. Det budgetterede to-fase-
  // walk kan efterlade en rest (målt 21/8: D2 109/112, D3 82/84, D4 54/56 mod det rensede
  // katalog) fordi budgetterne rundes/eksakt-fittes hver for sig. Fyld resten op med et
  // sidste prestige-walk over ALLE resterende kandidater (samme navne-dedup), så en tier
  // aldrig efterlades under kvote når kataloget reelt har forsyning.
  const chosenIds = new Set([
    ...oneDaySel.oneDayRaces.map((r) => r.id), ...oneDaySel.stageRaces.map((r) => r.id),
    ...stageSel.stageRaces.map((r) => r.id), ...stageSel.oneDayRaces.map((r) => r.id),
  ]);
  const topUpBudget = remainingQuota - oneDaySel.total - stageSel.total;
  const topUp = topUpBudget > 0
    ? greedyFill(rest.filter((r) => !chosenIds.has(r.id)), topUpBudget, seenNames)
    : { stageRaces: [], oneDayRaces: [], total: 0 };

  const stageRaces = [...reservedStages, ...stageSel.stageRaces, ...topUp.stageRaces];
  const oneDayRaces = [...reservedSingles, ...oneDaySel.oneDayRaces, ...topUp.oneDayRaces];
  const total = reserved.gameDays + oneDaySel.total + stageSel.total + topUp.total;
  return {
    stageRaces, oneDayRaces,
    stageGameDays: stageRaces.reduce((s, r) => s + r.stages, 0),
    totalGameDays: total, quotaHit: total === quota, shortfall: Math.max(0, quota - total),
    reservedArchetypes: reservedRows.length, unmetReservations: reserved.unmet,
  };
}

// ── #9431: TERRÆNTRINNET (Division 2-4, fra sæson 7) ─────────────────────────────────────
//
// RODÅRSAGEN. Udvalget ovenfor ser kun `terrain_archetype`. Siden løbsidentiteten (#6857) og de
// faste ruter (#8259) er det løbets TYPE og RUTE der afgør hvad der køres: et "bjergløb" kan være
// et grusløb, og en "spurtklassiker" kan være brosten. En division kunne derfor få et udvalg hvor
// §6b's terrænmål var umulige at nå, uanset hvordan etaperne blev trukket bagefter.
//
// Trinnet tæller det FAKTISKE terræn (kalderens `evaluate`, tierTerrainPlan.js) og bytter løb:
//   1. For meget brosten + grus: først løb af en type divisionen har for mange af (ejerens tabel A),
//      derefter det lavest rangerede endagsløb. Erstatningen har samme antal etaper.
//   2. Højbjerg kan ikke nås: de lavest rangerede flade endagsløb byttes til ét kort bjergløb.
//   3. SØGNING: holder et mål stadig ikke, prøves alle lovlige bytter, og det bedste tages, indtil
//      målene holder eller intet bytte hjælper. Holder målene så stadig ikke, begynder søgningen
//      forfra uden trin 2 og til sidst uden trin 1-2, og det bedste af de tre udvalg vinder.
// Aldrig rørt: kvoten, klasserne, tabel A's loft, mindst ét løb pr. type, løb med fast rute og løb
// der er forbeholdt en senere division. Holder målene ikke til sidst, returneres de som
// `violations`, og kalderen gør dem til et hårdt brud. Trinnet skjuler intet.

/** Højst så mange bytter i søgningen pr. division; et udvalg der kræver flere, er en katalogfejl. */
export const TERRAIN_SEARCH_MAX_SWAPS = 8;

/**
 * @typedef {{ violations: string[], loss: number, dirtOver: number, highMountainShort: number }} TerrainState
 * @typedef {{ race: any, result: TerrainState }} TerrainPick
 * @typedef {{ out: string[], in: string[], rule: string }} TerrainSwap
 */

/**
 * @param {{
 *   selection: { stageRaces: any[], oneDayRaces: any[] }, catalog: any[], seed?: number,
 *   allowedClasses?: readonly string[]|null, classStageLengthBand?: any, priorityArchetypes?: readonly string[]|null,
 *   downstreamProtectedArchetypes?: Record<string, string[]|null>|null,
 *   typeLimits?: Record<string, number>|null, maxSwaps?: number,
 *   describe: (race: any) => { dirt: number, highMountain: number, flat: boolean, fixedRoute: boolean, type: string|null, key: string },
 *   evaluate: (races: any[]) => TerrainState,
 * }} args
 *   catalog     de løb divisionen kan vælge imellem (cross-tier-dedup er allerede trukket fra)
 *   typeLimits  ejerens tabel A for divisionen (TIER_IDENTITY_DISTRIBUTION[tier])
 *   describe    ét løbs faktiske terræn; `key` er ens for løb der er ens for målene
 *   evaluate    hele udvalgets mål; `loss` er afstanden til målene (lavere er bedre)
 * @returns {{ stageRaces: any[], oneDayRaces: any[], swaps: TerrainSwap[], violations: string[] }}
 */
export function rebalanceTierTerrain({
  selection, catalog, seed = 1, allowedClasses = null, classStageLengthBand = null, priorityArchetypes = null,
  downstreamProtectedArchetypes = null, typeLimits = null, maxSwaps = TERRAIN_SEARCH_MAX_SWAPS, describe, evaluate,
}) {
  const compare = compareCandidates(seed, priorityArchetypes?.length ? new Set(priorityArchetypes) : null);
  const isProtected = downstreamProtection(downstreamProtectedArchetypes);
  const ranked = eligibleTierRaces({ catalog, allowGrandTours: false, allowedClasses, classStageLengthBand }).sort(compare);
  const byId = new Map(catalog.map((r) => [r.id, r]));
  const start = [...selection.stageRaces, ...selection.oneDayRaces].map((r) => byId.get(r.id)).sort(compare);
  let chosen = start;
  /** @type {TerrainSwap[]} */
  let swaps = [];
  let state = evaluate(start);

  const typeCount = (/** @type {any[]} */ races, /** @type {string|null} */ type) => races.filter((r) => describe(r).type === type).length;
  const overLimit = (/** @type {any} */ r) => {
    const type = describe(r).type;
    return type != null && typeLimits != null && typeCount(chosen, type) > (typeLimits[type] ?? 0);
  };
  const removable = (/** @type {any} */ r) => {
    const d = describe(r);
    return !d.fixedRoute && (d.type == null || typeCount(chosen, d.type) > 1);
  };
  // Kandidaterne i rangorden, ét pr. terræn-nøgle: to løb med samme nøgle er ens for målene,
  // og da er det højest rangerede det rigtige.
  const candidates = (/** @type {any[]} */ out, /** @type {number} */ stages) => {
    const kept = chosen.filter((r) => !out.includes(r));
    const ids = new Set(chosen.map((r) => r.id));
    const names = new Set(chosen.map((r) => r.name).filter((n) => n != null));
    const seen = new Set();
    return ranked.filter((r) => {
      if (stagesOf(r) !== stages || ids.has(r.id) || names.has(r.name) || isProtected(r)) return false;
      const d = describe(r);
      if (d.type != null && typeLimits != null && typeCount(kept, d.type) >= (typeLimits[d.type] ?? 0)) return false;
      if (seen.has(d.key)) return false;
      seen.add(d.key);
      return true;
    });
  };
  const after = (/** @type {any[]} */ out, /** @type {any[]} */ incoming) => [...chosen.filter((r) => !out.includes(r)), ...incoming].sort(compare);
  const better = (/** @type {TerrainState} */ a, /** @type {TerrainState} */ b) => a.violations.length - b.violations.length || a.loss - b.loss;
  const best = (/** @type {any[]} */ out, /** @type {any[]} */ options) => {
    let pick = /** @type {TerrainPick | null} */ (null);
    for (const r of options) {
      const result = evaluate(after(out, [r]));
      if (!pick || better(result, pick.result) < -1e-9) pick = { race: r, result };
    }
    return pick;
  };
  const apply = (/** @type {any[]} */ out, /** @type {any[]} */ incoming, /** @type {string} */ rule) => {
    chosen = after(out, incoming);
    swaps.push({ out: out.map((r) => r.name ?? r.id), in: incoming.map((r) => r.name ?? r.id), rule });
  };

  // Trin 1: for meget brosten + grus.
  const reduceDirt = () => {
    while (state.dirtOver > 0) {
      const lowestFirst = [...chosen].reverse().filter((r) => describe(r).dirt > 0 && removable(r));
      const out = lowestFirst.find(overLimit) ?? lowestFirst.find((r) => stagesOf(r) === 1);
      if (!out) break;
      const clean = candidates([out], stagesOf(out)).filter((r) => describe(r).dirt === 0);
      // Et brostensendagsløb køres på fladt terræn af de samme ryttere, så en flad klassiker ligger nærmest.
      const flat = stagesOf(out) === 1 ? clean.filter((r) => describe(r).flat) : [];
      const options = flat.length ? flat : clean;
      // Mangler divisionen også højbjerg, løser et bjergløb begge dele med ét bytte.
      const mountain = state.highMountainShort > 0 ? Math.max(0, ...options.map((r) => describe(r).highMountain)) : 0;
      const pick = best([out], mountain > 0 ? options.filter((r) => describe(r).highMountain === mountain) : options);
      if (!pick) break;
      apply([out], [pick.race], "brosten og grus over målet");
      state = pick.result;
    }
  };

  // Trin 2: højbjerg kan ikke nås. Flade endagsløb → ét kort bjergløb.
  const addHighMountain = () => {
    while (state.highMountainShort > 0) {
      // Flere løb går ud på én gang, så der tælles ned undervejs: mindst ét løb af hver type bliver.
      const left = new Map();
      const flats = [...chosen].reverse().filter((r) => {
        if (stagesOf(r) !== 1 || !describe(r).flat || !removable(r)) return false;
        const type = describe(r).type;
        if (type == null) return true;
        const count = left.get(type) ?? typeCount(chosen, type);
        if (count <= 1) return false;
        left.set(type, count - 1);
        return true;
      });
      let pick = /** @type {TerrainPick | null} */ (null);
      let out = /** @type {any[]} */ ([]);
      for (let stages = 2; stages <= flats.length && !pick; stages++) {
        out = flats.slice(0, stages);
        pick = best(out, candidates(out, stages).filter((r) => describe(r).highMountain > 0 && describe(r).dirt === 0));
        if (pick && pick.result.highMountainShort >= state.highMountainShort) pick = null;
      }
      if (!pick) break;
      apply(out, [pick.race], "højbjerg under målet");
      state = pick.result;
    }
  };

  // Trin 3: ét løb ud, ét løb ind med samme antal etaper. Ved lighed går det lavest rangerede løb ud.
  const search = () => {
    for (let n = 0; state.violations.length && n < maxSwaps; n++) {
      let move = /** @type {{ out: any, pick: TerrainPick } | null} */ (null);
      const tried = new Set();
      for (const out of [...chosen].reverse()) {
        const key = `${stagesOf(out)}:${describe(out).key}`;
        if (!removable(out) || tried.has(key)) continue;
        tried.add(key);
        const pick = best([out], candidates([out], stagesOf(out)));
        if (pick && better(pick.result, move?.pick.result ?? state) < -1e-9) move = { out, pick };
      }
      if (!move) break;
      apply([move.out], [move.pick.race], "søgning");
      state = move.pick.result;
    }
  };

  let winner = /** @type {{ chosen: any[], swaps: TerrainSwap[], state: TerrainState } | null} */ (null);
  for (const steps of [[reduceDirt, addHighMountain, search], [reduceDirt, search], [search]]) {
    chosen = start;
    swaps = [];
    state = evaluate(start);
    for (const step of steps) step();
    if (!winner || better(state, winner.state) < -1e-9) winner = { chosen, swaps, state };
    if (!winner.state.violations.length) break;
  }
  ({ chosen, swaps, state } = /** @type {NonNullable<typeof winner>} */ (winner));

  const rows = chosen.map((r) => ({ id: r.id, name: r.name ?? null, race_class: r.race_class, stages: stagesOf(r) }));
  return {
    stageRaces: swaps.length ? rows.filter((r) => r.stages >= 2) : selection.stageRaces,
    oneDayRaces: swaps.length ? rows.filter((r) => r.stages === 1) : selection.oneDayRaces,
    swaps, violations: state.violations,
  };
}
