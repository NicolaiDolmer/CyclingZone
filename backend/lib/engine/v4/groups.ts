// backend/lib/engine/v4/groups.ts
// Race Engine v4 F2 (#4030): M1 - gruppe-state, split/merge, gap-bogfoering,
// tid-tildeling. SSOT: designdoc SS3-4, mor-spec SS3.2 (rent gruppe-princip,
// ejer-valg 20/8: "samme gruppe = samme tid").
//
// REN — ingen import fra oevrigt backend. Alle funktioner er RENE (input
// muteres aldrig, nyt array/objekt returneres) saa determinisme-testene kan
// sammenligne deep-equal uden at bekymre sig om aliasing.

import type {
  Entrant,
  EngineTuning,
  GroupKind,
  GroupOrigin,
  RaceGroup,
  RiderState,
  SegmentGroupSnapshot,
  StageResult,
  TimelineEvent,
} from "./types.ts";
import { FORM_CP_TUNING, deriveWprimeMax, dayformComponent, formCpModifier, formPeakCpModifier, jourSansComponent } from "./physiology.ts";
import { compareIds } from "../../compareIds.ts";

export const INITIAL_GROUP_ID = "peloton-0";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Startgruppe: alle ryttere i én peloton, ingen gap. */
export function initGroups(entrants: Entrant[]): RaceGroup[] {
  return [
    {
      id: INITIAL_GROUP_ID,
      kind: "peloton",
      rider_ids: entrants.map((e) => e.rider_id),
      gap_seconds: 0,
      cohesion: 1,
    },
  ];
}

/**
 * Start-rytterstate: wprimeMax afledt af abilities, dagsform+jour-sans slaaet
 * sammen til ét signeret modifikator-felt (F2-forenkling af raceDayForm.js's
 * to separate komponenter — begge anvendes paa cp via physiology.applyDayformToCp).
 * `cp` saettes til 0 her — genberegnes segment for segment (segmentKind-afhaengig).
 *
 * #6156: Entrant.form (rytterens form, 0-100, valgfri; kun under official_times_v3)
 * virker to steder:
 *   1. jour sans' sandsynlighed (physiology.jourSansProbability) faar den rigtige
 *      form i stedet for null (neutral base-rate).
 *   2. et lille, begraenset led paa baereevnen (physiology.formCpModifier),
 *      lagt i samme felt som dagsformen, saa det virker hele etapen og i alle
 *      etapeformer (vejetape, enkeltstart, holdtidskoersel, finalens score).
 * Uden feltet (null/udeladt) er begge byte-identiske med foer #6156: jour sans
 * kaldes med form=null, og leddet laegges slet ikke til (heller ikke som 0).
 *
 * #6156 (ejer 21/10, KUN s5_profiles_v2 + race_form_peaks): Entrant.form_peak_points
 * (formtoppens tillaeg / dykket) er et EGET led oven i formen (formPeakCpModifier):
 * det klemmes ikke af formskalaen, saa en rytter paa form 100 ogsaa faar sin top.
 * Risikoen for en daarlig dag ser den samlede form (form + top, klampet 0-100),
 * praecis som foer rettelsen. Uden feltet er alt byte-identisk med foer.
 */
export function initRiderStates(
  entrants: Entrant[],
  tuning: EngineTuning,
  seed: string,
): Record<string, RiderState> {
  const riders: Record<string, RiderState> = {};
  for (const entrant of entrants) {
    const wprimeMax = deriveWprimeMax(entrant.abilities, tuning.physiology.wprimeWeights);
    const dayform = dayformComponent({ seed, riderId: entrant.rider_id, tuning: tuning.dayform });
    const form = Number.isFinite(entrant.form) ? (entrant.form as number) : null;
    const peak = Number.isFinite(entrant.form_peak_points) && entrant.form_peak_points !== 0 ? (entrant.form_peak_points as number) : null;
    // Risikoen ser den samlede form (som foer #6156-rettelsen); uden top er det formen selv.
    const riskForm = peak === null ? form : Math.min(Math.max((form ?? FORM_CP_TUNING.neutralForm) + peak, 0), 100);
    const jourSans = jourSansComponent({ seed, riderId: entrant.rider_id, form: riskForm, tuning: tuning.dayform });
    const dayModifier = dayform + jourSans;
    const formTerm = form === null ? null : formCpModifier(form);
    const peakTerm = peak === null ? null : formPeakCpModifier(peak);
    riders[entrant.rider_id] = {
      rider_id: entrant.rider_id,
      group_id: INITIAL_GROUP_ID,
      cp: 0,
      wprimeMax,
      wprime: wprimeMax,
      dayform: formTerm === null && peakTerm === null ? dayModifier : dayModifier + (formTerm ?? 0) + (peakTerm ?? 0),
      seconds_over_cp: 0,
      work_norm: 0,
      incidents: 0,
      status: "racing",
      time_seconds: 0,
    };
  }
  return riders;
}

/** Deterministisk gruppe-id — mekanik-hooks kalder med en loebende taeller pr. segment. */
export function makeGroupId(kind: GroupKind, seq: number): string {
  return `${kind}-${seq}`;
}

/**
 * Split en delmaengde ryttere ud af `sourceGroupId` og ind i en ny gruppe.
 * Den nye gruppes gap_seconds = kilde-gruppens gap + `gapSecondsDelta` (altid
 * bagud — splittede ryttere taber ALDRIG tid til den gruppe de forlod, jf.
 * monotoni-invarianten). Kilde-gruppen fjernes hvis den toemmes helt.
 */
export function splitGroup(
  groups: RaceGroup[],
  sourceGroupId: string,
  splitRiderIds: string[],
  newGroup: { id: string; kind: GroupKind; gapSecondsDelta: number; cohesion?: number; origin?: GroupOrigin },
): RaceGroup[] {
  if (splitRiderIds.length === 0) return groups;
  const splitSet = new Set(splitRiderIds);
  const next: RaceGroup[] = [];
  let sourceGapSeconds = 0;
  let sourceOrigin: GroupOrigin | undefined;
  let foundSource = false;
  for (const group of groups) {
    if (group.id !== sourceGroupId) {
      next.push(group);
      continue;
    }
    foundSource = true;
    sourceGapSeconds = group.gap_seconds;
    sourceOrigin = group.origin;
    const remaining = group.rider_ids.filter((id) => !splitSet.has(id));
    if (remaining.length > 0) next.push({ ...group, rider_ids: remaining });
  }
  if (!foundSource) return groups;
  // #5578: en gruppe der splittes ud ARVER kildens oprindelse, medmindre
  // mekanikken selv siger noget andet (M5-formationen, nedkoerselsangrebet).
  // En rytter der rykker fra resten af udbruddet koerer stadig i dagens udbrud.
  const origin = newGroup.origin ?? sourceOrigin;
  next.push({
    id: newGroup.id,
    kind: newGroup.kind,
    rider_ids: [...splitRiderIds],
    gap_seconds: sourceGapSeconds + newGroup.gapSecondsDelta,
    cohesion: newGroup.cohesion ?? 1,
    ...(origin ? { origin } : {}),
  });
  return next;
}

function mergedKind(a: RaceGroup, b: RaceGroup): GroupKind {
  if (a.kind === "peloton" || b.kind === "peloton") return "peloton";
  return a.rider_ids.length >= b.rider_ids.length ? a.kind : b.kind;
}

/**
 * #5578: oprindelsen efter et merge. Samme oprindelse bevares. Er kun den ene
 * part dagens udbrud, er udbruddet INDHENTET, og den sammenlagte gruppe har
 * den anden parts oprindelse (den der hentede det). To forskellige
 * ikke-udbruds-oprindelser (felt + nedkoerselsangreb) giver feltet.
 */
export function mergedOrigin(a: RaceGroup, b: RaceGroup): GroupOrigin | undefined {
  if (a.origin === b.origin) return a.origin;
  if (a.origin === "breakaway") return b.origin;
  if (b.origin === "breakaway") return a.origin;
  return undefined;
}

/**
 * #6199 (official_times_v1): den kanoniske fysiske samling af to grupper ved
 * kontakt. Samme kind-/origin-regel som den generiske merge (peloton dominerer,
 * ellers stoerste gruppes kind), saa en kontakt aldrig omdoeber et indhentet
 * peloton. En samlet linje med flere ryttere er aldrig "solo".
 */
export function mergedPhysicalGroup(into: RaceGroup, absorbed: RaceGroup, gapSeconds: number): RaceGroup {
  const riderIds = [...new Set([...into.rider_ids, ...absorbed.rider_ids])];
  const kind = mergedKind(into, absorbed);
  const origin = mergedOrigin(into, absorbed);
  const { origin: _dropped, ...base } = into;
  return {...base, kind: kind === "solo" && riderIds.length > 1 ? "chase" : kind,
    gap_seconds: gapSeconds, rider_ids: riderIds, cohesion: Math.min(into.cohesion, absorbed.cohesion),
    ...(origin ? { origin } : {})};
}

const isSharedCohort = (map: Readonly<Record<string, true>> | undefined, group: RaceGroup | undefined): boolean =>
  group !== undefined && (group.kind === "gruppetto" || map?.[group.id] === true);

/**
 * #6199: kohortearv gennem kontakt/merge. Overlever en samlet linje under et
 * andet id end kohortens, foelger maerket med til det id gruppen FAKTISK
 * baerer; det opslugte id fjernes. Peloton-undtagelsen bor i climbSelection
 * (kun gruppetto/maerket chase er kohortebeskyttet), ikke her.
 */
export function mergedSharedCohorts(
  map: Readonly<Record<string, true>> | undefined,
  groupsBefore: readonly RaceGroup[],
  merges: readonly GroupMerge[],
): Readonly<Record<string, true>> | undefined {
  if (merges.length === 0) return map;
  const byId = new Map(groupsBefore.map(group => [group.id, group]));
  const marked = new Set(Object.keys(map ?? {}));
  let changed = false;
  for (const merge of merges) {
    const cohort = isSharedCohort(map, byId.get(merge.absorbed_group_id)) || marked.has(merge.absorbed_group_id);
    if (marked.delete(merge.absorbed_group_id)) changed = true;
    if (cohort && !marked.has(merge.into_group_id)) { marked.add(merge.into_group_id); changed = true; }
  }
  if (!changed) return map;
  return Object.fromEntries([...marked].sort().map(id => [id, true as const]));
}

/**
 * Sammensmelt grupper hvis gap-afstanden mellem naboer (sorteret paa
 * gap_seconds) er under `mergeThresholdSeconds` ("breakaway_caught"-moenstret,
 * generaliseret til alle gruppe-par). Sorteringen (gap_seconds, id) goer
 * sammenlaegningen uafhaengig af input-arrayets raekkefolge — determinisme-krav.
 * Den sammenlagte gruppe arver front-naboens id/gap_seconds (rent princip:
 * samme gruppe = samme tid).
 */
export function mergeGroups(groups: RaceGroup[], mergeThresholdSeconds: number): RaceGroup[] {
  return mergeGroupsDetailed(groups, mergeThresholdSeconds).groups;
}

/**
 * En enkelt sammensmeltning: gruppen `absorbed_group_id` findes ikke laengere
 * efter merget — dens ryttere ligger nu i `into_group_id`. #4971: segmentLoop
 * bruger denne log til at emittere `group_merged`, saa tidslinjen ALDRIG
 * efterlader en rytter i et gruppe-id der ikke findes i naeste snapshot
 * (gruppe-skift uden event var selve fejlen: et `peloton_splits` til
 * `chase-1000` som merget saa foldede tilbage i `peloton-0` i samme segment).
 */
export type GroupMerge = {
  absorbed_group_id: string;
  into_group_id: string;
  rider_ids: string[];
};

/**
 * Samme rene merge som mergeGroups, men returnerer OGSAA hvilke grupper der
 * blev opslugt af hvem. Kaskader foldes: smelter C ind i B og B ind i A i
 * samme kald, rapporteres begge med `into_group_id` = A (det id gruppen
 * FAKTISK baerer i det snapshot segmentLoop bygger bagefter).
 */
export function mergeGroupsDetailed(
  groups: RaceGroup[],
  mergeThresholdSeconds: number,
): { groups: RaceGroup[]; merges: GroupMerge[] } {
  if (groups.length <= 1) {
    return { groups: groups.map((g) => ({ ...g, rider_ids: [...g.rider_ids] })), merges: [] };
  }
  const sorted = [...groups].sort((a, b) => a.gap_seconds - b.gap_seconds || compareIds(a.id, b.id));
  const merged: RaceGroup[] = [];
  const merges: GroupMerge[] = [];
  for (const group of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && group.gap_seconds - prev.gap_seconds < mergeThresholdSeconds) {
      merges.push({
        absorbed_group_id: group.id,
        into_group_id: prev.id,
        rider_ids: [...group.rider_ids],
      });
      const origin = mergedOrigin(prev, group);
      merged[merged.length - 1] = {
        id: prev.id,
        kind: mergedKind(prev, group),
        rider_ids: [...prev.rider_ids, ...group.rider_ids],
        gap_seconds: prev.gap_seconds,
        cohesion: Math.min(prev.cohesion, group.cohesion),
        ...(origin ? { origin } : {}),
      };
      continue;
    }
    merged.push({ ...group, rider_ids: [...group.rider_ids] });
  }
  return { groups: merged, merges };
}

/**
 * #5813: afhaengte halegrupper samles i én grupetto.
 *
 * Paa en dag uden bjerge blev feltets hale til en raekke smaa grupper, der
 * hver koerte i deres eget (svage) tempo og drev laengere og laengere fra
 * hinanden. I virkeligheden finder de sammen: en grupetto dannes paa
 * nedkoerslen og i dalen, og den koerer samlet mod maal.
 *
 * Reglen er en bredere udgave af den almindelige merge (`mergeGroupsDetailed`),
 * men KUN for halen:
 *   - En gruppe er "afhaengt", naar mindst `minRidersAhead` ryttere ligger foran
 *     den. Loebet om sejren og de forreste placeringer roeres derfor aldrig:
 *     en gruppe med faerre ryttere foran sig smelter kun sammen efter den
 *     almindelige merge-taerskel.
 *   - To afhaengte grupper inden for `windowSeconds` af hinanden smelter
 *     sammen (samme konvention som den almindelige merge: den forreste gruppe
 *     beholder id og gap, "samme gruppe = samme tid"). En afhaengt gruppe
 *     traekkes ALDRIG op i en gruppe der ikke selv er afhaengt: en klump der
 *     er sat af, kommer ikke gratis tilbage i feltet (maalt: det aendrede
 *     udbrudsdynamikken, fordi feltet saa blev M5's jagtgruppe).
 *   - Kaeder foldes som i `mergeGroupsDetailed`: vinduet maales fra den
 *     sammenlagte gruppes gap.
 * Ingen rng; sorteringen (gap_seconds, id) goer resultatet uafhaengigt af
 * input-raekkefoelgen. Monotoni: ingen rytter kommer foran en rytter, der laa
 * foran ham; de to grupper faar samme tid.
 *
 * REN: input muteres aldrig. Returnerer merges i samme form som
 * `mergeGroupsDetailed`, saa segmentLoop kan emittere `group_merged` (#4971).
 */
export function mergeTailGroupsDetailed(
  groups: RaceGroup[],
  windowSeconds: number,
  minRidersAhead: number,
): { groups: RaceGroup[]; merges: GroupMerge[] } {
  if (groups.length <= 1 || !(windowSeconds > 0)) {
    return { groups: groups.map((g) => ({ ...g, rider_ids: [...g.rider_ids] })), merges: [] };
  }
  const sorted = [...groups].sort((a, b) => a.gap_seconds - b.gap_seconds || compareIds(a.id, b.id));
  const merged: RaceGroup[] = [];
  const merges: GroupMerge[] = [];
  let ridersAhead = 0;
  let prevRidersAhead = 0; // ryttere foran den (sammenlagte) gruppe `prev`
  for (const group of sorted) {
    const prev = merged[merged.length - 1];
    // Gruppen foran skal SELV vaere afhaengt (saa er denne det ogsaa): halen
    // samles, men den traekkes aldrig op i en gruppe der koerer om placeringerne.
    if (prev && prevRidersAhead >= minRidersAhead && group.gap_seconds - prev.gap_seconds < windowSeconds) {
      merges.push({ absorbed_group_id: group.id, into_group_id: prev.id, rider_ids: [...group.rider_ids] });
      const origin = mergedOrigin(prev, group);
      merged[merged.length - 1] = {
        id: prev.id,
        kind: mergedKind(prev, group),
        rider_ids: [...prev.rider_ids, ...group.rider_ids],
        gap_seconds: prev.gap_seconds,
        cohesion: Math.min(prev.cohesion, group.cohesion),
        ...(origin ? { origin } : {}),
      };
    } else {
      merged.push({ ...group, rider_ids: [...group.rider_ids] });
      prevRidersAhead = ridersAhead;
    }
    ridersAhead += group.rider_ids.length;
  }
  return { groups: merged, merges };
}

/** Gruppe-billedet omkring finale-segmentet — det udbrudsankeret doemmer paa (#5578). */
export type FinaleGroupTrace = {
  /** Grupperne ved INDGANGEN til finale-segmentet (etapens sidste segment). */
  entryGroups: RaceGroup[];
  /** Grupperne lige foer finale-hooket (efter sidste segments egne mekanikker). */
  preFinaleGroups: RaceGroup[];
  /** Grupperne lige efter finale-hooket, foer segmentets afsluttende merge. */
  postFinaleGroups: RaceGroup[];
};

const ESCAPE_KINDS: ReadonlySet<GroupKind> = new Set<GroupKind>(["breakaway", "solo"]);

function escapeGroupOf(groups: RaceGroup[], riderId: string): RaceGroup | null {
  const group = groups.find((g) => g.rider_ids.includes(riderId));
  if (!group) return null;
  return group.origin === "breakaway" && ESCAPE_KINDS.has(group.kind) ? group : null;
}

/**
 * #5578: blev etapen vundet FRA UDBRUDDET? Ja, naar alle tre holder:
 *   1. Vinderen koerte i dagens udbrud (oprindelse "breakaway", art
 *      breakaway/solo) ved INDGANGEN til finale-segmentet — udbruddet var
 *      dannet foer finalen. Et nedkoerselsangreb ud af feltet har oprindelsen
 *      "descent" og taeller aldrig; et udbrud der blev hentet foer finalen har
 *      mistet oprindelsen i merget (mergedOrigin).
 *   2. Han var det stadig lige foer finale-hooket.
 *   3. Finalen hentede ikke udbruddet: alle ryttere i finalens placerings-
 *      opgoer (de grupper finalen selv bygger, dvs. id'er der ikke fandtes
 *      foer den) kom fra udbruddet. Blev feltet taget med i opgoeret, er
 *      udbruddet hentet, ogsaa selv om en udbryder vinder spurten bagefter.
 * REN: ingen input muteres.
 */
export function isBreakawayWin(trace: FinaleGroupTrace, winnerId: string | null): boolean {
  if (!winnerId) return false;
  if (!escapeGroupOf(trace.entryGroups, winnerId)) return false;
  if (!escapeGroupOf(trace.preFinaleGroups, winnerId)) return false;

  const escapeRiderIds = new Set(
    trace.preFinaleGroups.filter((g) => g.origin === "breakaway").flatMap((g) => g.rider_ids),
  );
  const preFinaleIds = new Set(trace.preFinaleGroups.map((g) => g.id));
  const finaleBuilt = trace.postFinaleGroups.filter((g) => !preFinaleIds.has(g.id));
  const winnerInFinaleBuilt = finaleBuilt.some((g) => g.rider_ids.includes(winnerId));
  if (!winnerInFinaleBuilt) {
    // Vinderen sad i en gruppe finalen lod staa (overlevet uden opgoer).
    return escapeGroupOf(trace.postFinaleGroups, winnerId) !== null;
  }
  return finaleBuilt.every((g) => g.rider_ids.every((id) => escapeRiderIds.has(id)));
}

/**
 * #5515: goer udbruddets udfald op i tidslinjen, efter finalen.
 *
 * mechanics/breakaway.ts udsender `breakaway_survived` paa etapens SIDSTE
 * segment, foer finale-hooket. Dér betyder eventet kun "udbruddet er stadig
 * sin egen gruppe"; finalen afgoer bagefter om det holder. Loebsfilmen
 * (frontend stageTimelineFilm.js) oversaetter eventet til "udbruddet holder
 * feltet fra livet helt til stregen" og viste derfor den linje ogsaa paa en
 * etape, hvor udbruddet blev hentet (golden fixture bjerg-selektion: udbryderen
 * bliver nr. 5).
 *
 * Dommen er motorens egen udbrudsdom (`isBreakawayWin`, #5578), den samme som
 * etape-fortaellingen bruger (#5577), saa filmen og fortaellingen aldrig kan
 * vaere uenige. Et `breakaway_survived` bliver staaende, naar begge holder:
 *   1. Etapen blev vundet fra udbruddet (`breakawayWin`).
 *   2. Gruppens bedst placerede rytter kom i maal foran enhver rytter uden for
 *      udbruddet. Det skiller et andet stykke af udbruddet fra, som feltet
 *      kom forbi, paa en dag hvor udbruddet vandt.
 * Ellers skrives det om til `breakaway_caught` paa samme km (maalstregen) med
 * samme gruppe og de af dens ryttere der kom i maal (en udgaaet udbryder blev
 * ikke hentet ved stregen). Ingen ny event-type og
 * ingen ny noegle: filmen har allerede copy til begge. Er hele gruppen udgaaet
 * efter eventet, udelades udfaldet (uheldets event fortaeller historien).
 *
 * REN: input muteres ikke. Uden `breakaway_survived` returneres samme array.
 */
export function settleBreakawaySurvivedEvents(
  events: TimelineEvent[],
  args: { breakawayWin: boolean; trace: FinaleGroupTrace | null; results: readonly StageResult[]; physicalDescentOutcomes?: boolean; escapeAnyKind?: boolean },
): TimelineEvent[] {
  if (!events.some((e) => e.type === "breakaway_survived")) return events;

  const escapeRiderIds = new Set(
    (args.trace?.preFinaleGroups ?? [])
      // #6748 (KUN s5_profiles_v2, escapeAnyKind): udbruddet er alle grupper med
      // oprindelse "breakaway", enhver art, samme definition som isS5V2BreakawayWin.
      .filter((g) => g.origin === "breakaway" && (args.escapeAnyKind || ESCAPE_KINDS.has(g.kind)))
      .flatMap((g) => g.rider_ids),
  );
  // #6327: the future revision reports descent contact from actual movement.
  // Finish rank alone cannot supply an otherwise missing chase actor.
  const descentIds = new Set([
    ...(args.trace?.entryGroups ?? []), ...(args.trace?.preFinaleGroups ?? []),
  ].filter(group => group.origin === "descent").map(group => group.id));
  const morningRiders = new Set([
    ...(args.trace?.entryGroups ?? []), ...(args.trace?.preFinaleGroups ?? []),
  ].filter(group => group.origin === "breakaway").flatMap(group => group.rider_ids));
  for (const event of events) if (event.type === "breakaway_formed" && Array.isArray(event.params.rider_ids)) {
    for (const id of event.params.rider_ids) if (typeof id === "string") morningRiders.add(id);
  }
  for (const event of events) {
    if (event.type === "finale_attack" && event.params.direction === "descent"
      && typeof event.params.group_id === "string" && Array.isArray(event.params.rider_ids)
      && event.params.rider_ids.some(id => typeof id === "string" && !morningRiders.has(id))) {
      descentIds.add(event.params.group_id);
    }
  }
  const escapeAtFinale = new Set((args.trace?.preFinaleGroups ?? [])
    .filter(group => group.origin !== undefined).flatMap(group => group.rider_ids));
  const actualCaught = new Set(events.filter(event => event.type === "breakaway_caught"
    && typeof event.params.chase_group_id === "string").map(event => event.params.group_id));
  let bestRegularRank = Infinity;
  const rankOf = new Map<string, number>();
  let bestOutsideEscape = Infinity;
  for (const result of args.results) {
    if (result.status === "abandoned") continue;
    rankOf.set(result.rider_id, result.rank);
    if (!escapeAtFinale.has(result.rider_id)) bestRegularRank = Math.min(bestRegularRank, result.rank);
    if (!escapeRiderIds.has(result.rider_id)) bestOutsideEscape = Math.min(bestOutsideEscape, result.rank);
  }

  return events.flatMap((raw): TimelineEvent[] => {
    if (raw.type !== "breakaway_survived") return [raw];
    // #6912 (KUN kontakten): stedet, hvor afslutningen naaede dem, hoerer kun til en hentning (exactPlace.ts).
    const { finish_catch_6912: catchPlace, ...params } = raw.params, event = catchPlace === undefined ? raw : { ...raw, params };
    if (args.physicalDescentOutcomes && actualCaught.has(event.params.group_id)) return [];
    const riderIds = Array.isArray(event.params.rider_ids)
      ? event.params.rider_ids.filter((id): id is string => typeof id === "string")
      : [];
    // Er ingen af gruppens ryttere i maal (alle udgaaet efter eventet), har
    // udbruddet hverken holdt eller er blevet hentet: uheldets eget event
    // fortaeller historien, saa udfaldet udelades.
    // Kun ryttere der kom i maal: en udgaaet udbryder blev ikke "hentet ved stregen".
    const finisherIds = riderIds.filter((id) => rankOf.has(id));
    if (finisherIds.length === 0) return [];
    const bestInGroup = Math.min(...finisherIds.map((id) => rankOf.get(id)!));
    if (args.physicalDescentOutcomes && descentIds.has(String(event.params.group_id))) {
      const finisherSet = new Set(finisherIds);
      const joinedRegularGroup = (args.trace?.postFinaleGroups ?? []).some(group =>
        group.rider_ids.some(id => finisherSet.has(id))
        && group.rider_ids.some(id => !escapeAtFinale.has(id)));
      // The selective finale splits a single contender pool into winner/tiers.
      // Reconstruct that pool exactly as isBreakawayWin does above.
      const preFinaleIds = new Set((args.trace?.preFinaleGroups ?? []).map(group => group.id));
      const finaleBuilt = (args.trace?.postFinaleGroups ?? []).filter(group => !preFinaleIds.has(group.id));
      const enteredMixedFinale = finaleBuilt.some(group => group.rider_ids.some(id => finisherSet.has(id)))
        && finaleBuilt.some(group => group.rider_ids.some(id => !escapeAtFinale.has(id)));
      return !joinedRegularGroup && !enteredMixedFinale && bestInGroup < bestRegularRank ? [event] : [];
    }
    if (args.breakawayWin && bestInGroup < bestOutsideEscape) return [event];
    const groupId = event.params.group_id;
    // #6199 (KUN official_times_v2): the exact place travels with the outcome.
    const exact = Object.fromEntries((["exact_km", "exact_time"] as const)
      .filter((key) => typeof event.params[key] === "number").map((key) => [key, event.params[key]]));
    if (catchPlace !== undefined) Object.assign(exact, catchPlace);
    return [{
      km: event.km,
      type: "breakaway_caught",
      params: { ...(typeof groupId === "string" ? { group_id: groupId, rider_ids: finisherIds } : { rider_ids: finisherIds }), ...exact },
    }];
  });
}

/**
 * Tid-tildeling (mor-spec SS3.2, rent princip): alle ryttere i samme gruppe
 * faar PRAECIS gruppens tid (front-elapsed + gruppens gap_seconds). Ingen
 * individuel varians inden for gruppen — det er selve invarianten (SS2 §2).
 */
export function applyGroupTimes(
  groups: RaceGroup[],
  riders: Record<string, RiderState>,
  frontElapsedSeconds: number,
): Record<string, RiderState> {
  const next: Record<string, RiderState> = { ...riders };
  for (const group of groups) {
    const groupTime = frontElapsedSeconds + group.gap_seconds;
    for (const riderId of group.rider_ids) {
      const rider = next[riderId];
      if (!rider) continue;
      next[riderId] = { ...rider, group_id: group.id, time_seconds: groupTime };
    }
  }
  return next;
}

/** #6440: ét split fra stignings-hooket i dette segment (kilde -> ny gruppe). */
export type SegmentSplit = { sourceGroupId: string; groupId: string };

/** #6440: splittene i stignings-hookets events (peloton_splits med kilde og ny gruppe). */
export function segmentSplitsFromEvents(events: readonly TimelineEvent[]): SegmentSplit[] {
  const out: SegmentSplit[] = [];
  for (const e of events) {
    if (e.type !== "peloton_splits") continue;
    const source = e.params?.source_group_id;
    const group = e.params?.group_id;
    if (typeof source === "string" && typeof group === "string") out.push({ sourceGroupId: source, groupId: group });
  }
  return out;
}

/**
 * #6440 (KUN official_times_v3): en gruppe der blev sat af paa stigningen,
 * foelger med naar M5 bagefter i SAMME segment flytter kilde-gruppen frem
 * (jagtens lukning af hullet til dagens udbrud). Stigningens hul (#6199 A:
 * laengde x stejlhed x evneforskel) maales mod den gruppe rytteren koerte i,
 * saa det er afstanden til kilde-gruppen, ikke til dens gamle ur, der bevares.
 * Uden dette laegges jagtens lukning oven i hullet for alle de afsatte (fx en
 * favorit der henter udbruddet paa slutstigningen: alle bag ham taber ogsaa
 * udbruddets forspring).
 *
 * Tiderne sammenlignes absolut (frontens tid + gap), saa en ny front efter
 * M5 ikke forveksles med en flytning. En afsat gruppe M5 selv har flyttet, og
 * splits fra dagens udbrud (M5 ejer det hul), roeres ikke. Den afsatte kommer
 * aldrig foran sin kilde. Samme array naar intet aendres.
 */
export function carrySplitsWithSourceAdvance(params: {
  before: readonly RaceGroup[];
  beforeFrontSeconds: number;
  after: RaceGroup[];
  afterFrontSeconds: number;
  splits: readonly SegmentSplit[];
}): RaceGroup[] {
  const { before, beforeFrontSeconds, after, afterFrontSeconds, splits } = params;
  if (splits.length === 0) return after;
  const byIdBefore = new Map(before.map((g) => [g.id, g]));
  let out: RaceGroup[] | null = null;
  for (const split of splits) {
    const current: RaceGroup[] = out ?? after;
    const srcBefore = byIdBefore.get(split.sourceGroupId);
    const srcAfter = current.find((g) => g.id === split.sourceGroupId);
    const pieceBefore = byIdBefore.get(split.groupId);
    const pieceAfter = current.find((g) => g.id === split.groupId);
    if (!srcBefore || !srcAfter || !pieceBefore || !pieceAfter || srcBefore.origin === "breakaway") continue;
    // #6641 (alt ud-angreb, ejer 27/10): et stykke der splittede FREM fra kilden (negativt hul)
    // er ikke en afsat gruppe; dets forspring maa ikke klemmes ned til kildens hul.
    if (pieceBefore.gap_seconds < srcBefore.gap_seconds) continue;
    const advance = (beforeFrontSeconds + srcBefore.gap_seconds) - (afterFrontSeconds + srcAfter.gap_seconds);
    if (!(advance > 0)) continue;
    const pieceMoved = (afterFrontSeconds + pieceAfter.gap_seconds) - (beforeFrontSeconds + pieceBefore.gap_seconds);
    if (Math.abs(pieceMoved) > 1e-6) continue;
    const gap = round2(Math.max(srcAfter.gap_seconds, pieceAfter.gap_seconds - advance));
    if (gap === pieceAfter.gap_seconds) continue;
    out = current.map((g) => (g.id === split.groupId ? { ...g, gap_seconds: gap } : g));
  }
  return out ?? after;
}

/**
 * #7639: en gruppe der KUN bestaar af udgaaede ryttere. M10 (incidents.ts) og
 * M3's nedkoerselsstyrt (descent.ts) flytter en udgaaet rytter ud i sin egen
 * solo-gruppe langt bag feltet, saa han hverken traekker tempo, merges ind
 * igen eller arver nogens maaltid. Gruppen lever videre i motorens state, men
 * den er ikke en gruppe i loebet: tidslinjen (gap_update, group_merged) maa
 * ikke tegne ham som en rytter der stadig koerer. Han er ude ved uheldet og
 * vises kun som DNF.
 *
 * Bevidst `=== "abandoned"` og ikke `!== "racing"`: en rytter der er kommet i
 * maal ("finished") er stadig en rigtig gruppe i tidslinjen. En rytter uden
 * state taeller som koerende, saa intet skjules ved en fejl. Ren.
 */
export function isRetiredGroup(
  group: Pick<RaceGroup, "rider_ids">,
  riders: Readonly<Record<string, Pick<RiderState, "status"> | undefined>>,
): boolean {
  return group.rider_ids.length > 0 && group.rider_ids.every((id) => riders[id]?.status === "abandoned");
}

/** Per-segment gruppe-snapshot (beslutning 20) — km rundes til 2 decimaler. */
export function buildGroupSnapshot(km: number, groups: RaceGroup[]): SegmentGroupSnapshot {
  return {
    km: round2(km),
    groups: groups.map((g) => ({
      group_id: g.id,
      kind: g.kind,
      rider_ids: [...g.rider_ids],
      gap_seconds: g.gap_seconds,
    })),
  };
}
