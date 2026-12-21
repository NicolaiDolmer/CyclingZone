// backend/lib/engine/v4/mechanics/incidents.ts
// Race Engine v4 F3 (#4030 #4080): M10 - incidents med km-maerke + 3 km-reglen.
// SSOT: docs/superpowers/specs/2026-08-20-race-engine-v4-intra-stage-design.md
// §4 M10 + §8 beslutning 8 ("styrt sidste 3 km paa flade etaper = gruppens
// tid, kun placeringen ryger; ingen regel paa bjergetaper").
// F2-kerne: docs/superpowers/specs/2026-08-21-race-engine-v4-f2-core-design.md
// §3/§4 (segment-loop + mekanik-hook-kontrakten denne fil bygger imod).
//
// REN — ingen import fra oevrigt backend, ingen IO/Date/Math.random. Rene
// funktioner: input-state muteres aldrig, nyt state/array returneres (samme
// determinisme-krav som segmentLoop.ts/groups.ts).
//
// BYGGER OVEN PAA M3 (descent.ts): descent.ts taeller I DAG kun incidents op
// for descent-angribere (ren information, ingen tid/gruppe-effekt — se dens
// egen topkommentar). Denne fil GENBRUGER moenstret (seedet rng-stream pr.
// rytter, kmFrac-udtraekning inden for segmentet, `rider.incidents`-taelleren)
// men er BEVIDST BREDERE: incidentHook() rammer ALLE ryttere der stadig raser
// (status "racing"), paa ALLE segment-kinds — ikke kun descent-angribere — og
// har en REEL konsekvens (M10 ejer eksplicit "abandon/tidsstraf" jf. descent.ts's
// egen kommentar): et styrt UDEN 3 km-reglens beskyttelse splitter rytteren
// bagud i en ny solo-gruppe med et sekund-tab (rent gruppe-princip, groups.ts).
//
// ── #2944 TRAPPEN (ejer-beslutning 6/9, LAAST) ──────────────────────────────
// Ejerens klage (Discord 1/8, #2944): et styrt er i dag et BINAERT totaltab —
// enten intet, eller ude af loebet med skadedage. Varians uden mitigering
// opleves som uretfaerdighed, ikke spaending. Trappen erstatter det binaere:
//
//   TRIN 1  let styrt        tidstab, koerer videre               (ingen skade)
//   TRIN 2  haardt styrt     stort tidstab + skade i dage
//   TRIN 3  alvorligt styrt  udgaar (status "abandoned") + skadedage. SJAELDENT
//   TRIN 4  mekanisk uheld   ALTID kun tidstab. ALDRIG udgaaelse, ALDRIG skade.
//                            En hjaelper taet paa => hurtigere hjulskift =>
//                            STRENGT mindre tidstab.
//
// SKADE-REGLEN (#4520, allerede v3's regel i raceIncidents.js:108-117 og
// raceRunner.js:1431): KUN et styrt kan skade en rytter. Det er haandhaevet
// STRUKTURELT her — `resolveIncident` har praecis ÉN gren der kan saette
// injury_days, og den ligger inde i styrt-grenen. En mekanisk hændelse kan
// pr. konstruktion ikke naa den (property-testet over 500 seeds).
//
// HYPPIGHED: ejerens maal er ca. 1-2 % af rytterne pr. etape (#2944). To ting
// baerer det: (a) risikoen skaleres PR. KM (referenceSegmentKm) i stedet for
// pr. segment, saa rute-modellens granularitet ikke bestemmer raten, og (b) et
// HAARDT LOFT pr. etape arvet fra v3 (INCIDENT_MAX_FIELD_SHARE = 5 % af
// feltet). Loftet er regressionsvagt; maalet er basis-risikoen.
//
// 3 KM-REGLEN (mor-spec §8 beslutning 8): et styrt med km-maerke INDEN FOR
// tuning.threeKmRuleWindowKm af maalstregen PAA EN FLAD ETAPE (INCIDENTS_EXTRA_
// TUNING.flatProfileTypes) giver INGEN tidskonsekvens — rytteren bliver i sin
// gruppe med gruppens tid. Konsekvensen er REN PLACERING: incidentHook emitterer
// blot et "incident"-event med outcome "protected_three_km_rule" (ingen state-
// aendring); den faktiske placerings-demotion sker i EN SEPARAT postprocessing-
// funktion (applyThreeKmRuleToResults) fordi rank/placering foerst eksisterer
// EFTER hele segment-loopet (index.ts's buildResults, som denne fil ikke maa
// aendre — frosset for mig, jf. haarde regler). Se filens bundtekst for
// WIRING-BEHOV (index.ts skal kalde begge eksporter — arkitekt-scope).
//
// MONOTONI-BEMAERKNING: styrt er UHELD, ikke en testet evne-sammenligning (til
// forskel fra M2/klatring og M3/nedkoersel) — SS2 invariant 3's monotoni-krav
// gaelder kun mekanikker der SAMMENLIGNER ryttere paa en evne segmentet tester.
// incidentProbability() daemper DOG risikoen strengt monotont af positioning-
// evnen (samme "aldrig omvendt fortegn"-disciplin som descent.ts's
// incidentProbability), og unprotectedTimeLossSecondsRange er BEVIDST IKKE
// evne-skaleret (et uheld rammer lige haardt uanset offerets evner).

import type {
  EngineState,
  Entrant,
  IncidentChaseMode,
  IncidentKind,
  IncidentOutcome,
  IncidentSeverity,
  ProfileType,
  RaceGroup,
  RiderState,
  Segment,
  SegmentHookContext,
  SegmentHookResult,
  SegmentKind,
  StageIncident,
  StageResult,
  TimelineEvent,
} from "../types.ts";
import { splitGroup } from "../groups.ts";
import { incidentEvent } from "../timeline.ts";
import { INCIDENTS_EXTRA_TUNING } from "../tuning.ts";
import { compareIds } from "../../../compareIds.ts";

// Eksporteret (#4915) saa holdtidskoerslen (mechanics/teamTimeTrial.ts), der
// ruller den SAMME trappe uden for segment-loopet, kan tage en rigget tuning
// ind i tests paa samme maade som createIncidentHook.
export type IncidentsTuning = typeof INCIDENTS_EXTRA_TUNING;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

// ── Pure helpers (eksporteret for direkte kontrakt-tests) ────────────────────

/**
 * Seedet styrt-risiko for én rytter i ét segment (genbruger descent.ts's
 * incidentProbability-moenster): basis-risiko pr. segment-kind daempet
 * lineaert af positioning-evnen (0-99-skala, point-for-point). ALDRIG omvendt
 * fortegn: clamp [0,1] fanger baade "ingen risiko" og "daempning overstiger basis".
 */
export function incidentProbability(
  positioningAbility: number,
  segmentKind: SegmentKind,
  tuning: Pick<typeof INCIDENTS_EXTRA_TUNING, "baseRiskPerSegment" | "positioningDampening">,
): number {
  const ability = clamp(Number(positioningAbility) || 0, 0, 99);
  const base = tuning.baseRiskPerSegment[segmentKind] ?? 0;
  return clamp(base - tuning.positioningDampening * ability, 0, 1);
}

/** Er `profileType` en "flad etape" i 3 km-reglens forstand (mor-spec §8 beslutning 8)? */
export function isFlatStageForThreeKmRule(
  profileType: ProfileType,
  tuning: Pick<typeof INCIDENTS_EXTRA_TUNING, "flatProfileTypes">,
): boolean {
  return tuning.flatProfileTypes.includes(profileType);
}

/** Er `km` inden for `tuning.threeKmRuleWindowKm` af maalstregen (`distanceKm`)? */
export function isWithinThreeKmWindow(
  km: number,
  distanceKm: number,
  tuning: Pick<typeof INCIDENTS_EXTRA_TUNING, "threeKmRuleWindowKm">,
): boolean {
  return km >= 0 && km <= distanceKm && distanceKm - km <= tuning.threeKmRuleWindowKm;
}

/**
 * 3 km-reglen (mor-spec §8 beslutning 8): begge betingelser skal holde —
 * flad etape OG styrtet inden for vinduet fra maalstregen. Ingen regel paa
 * bjergetaper, uanset km-maerke.
 */
export function threeKmRuleApplies(
  km: number,
  distanceKm: number,
  profileType: ProfileType,
  tuning: Pick<typeof INCIDENTS_EXTRA_TUNING, "flatProfileTypes" | "threeKmRuleWindowKm">,
): boolean {
  return isFlatStageForThreeKmRule(profileType, tuning) && isWithinThreeKmWindow(km, distanceKm, tuning);
}

// ── #2944: laengde-skalering, felt-loft, hjaelper-naerhed, trappen ───────────

/**
 * Laengde-faktoren for ét segment: `baseRiskPerSegment` er defineret for et
 * segment paa `referenceSegmentKm`, og skaleres LINEAERT med den faktiske
 * laengde. Uden den bestemmer rute-modellens SEGMENT-ANTAL uheldsraten pr.
 * etape i stedet for etapens laengde (en bjergetape splittes i 12 segmenter,
 * en flad i 3 — samme risiko pr. segment ville give 4x raten paa bjerget).
 *
 * Aldrig negativ; et 0-km segment giver praecis 0.
 */
export function segmentLengthFactor(
  segment: Pick<Segment, "from_km" | "to_km">,
  tuning: Pick<IncidentsTuning, "referenceSegmentKm">,
): number {
  const lengthKm = Math.max(0, (Number(segment.to_km) || 0) - (Number(segment.from_km) || 0));
  const reference = tuning.referenceSegmentKm > 0 ? tuning.referenceSegmentKm : 1;
  return lengthKm / reference;
}

/**
 * v3's HAARDE LOFT pr. etape (raceIncidents.rollIncidents' INCIDENT_MAX_FIELD_
 * SHARE, default 0,05), arvet 1:1 inkl. `Math.ceil`-afrundingen — et lille felt
 * faar altid mindst ét muligt uheld.
 *
 * FORSKEL FRA v3 (bevidst): v3 ruller HELE etapen paa én gang og beholder ved
 * overskridelse de "mest afgoerende" hits (lavest u1). v4's hook kaldes pr.
 * SEGMENT og kan ikke se fremad, saa loftet er KRONOLOGISK: etapens foerste N
 * uheld staar. Begge er deterministiske haarde graenser ved samme andel.
 */
export function maxIncidentsForField(
  fieldSize: number,
  tuning: Pick<IncidentsTuning, "maxIncidentsFieldShare">,
): number {
  const n = Math.max(0, Math.floor(Number(fieldSize) || 0));
  if (n === 0) return 0;
  return Math.ceil(tuning.maxIncidentsFieldShare * n);
}

/**
 * "En hjaelper taet paa" (ejer-beslutning 6/9). "TAET PAA" er defineret som:
 * en ANDEN rytter der stadig raser og ligger i SAMME GRUPPE i dette segment.
 * Gruppen ER naerheds-modellen i v4 (mor-spec §3.2) — der findes ingen finere
 * positions-akse at maale afstand paa.
 *
 * HVEM der er "en hjaelper" er ejerens formulering ordret: **rollen `helper`
 * ELLER en holdkammerat** (RACE_ENGINE_RULES §2c). Da #2944 blev wiret 6/9
 * baerte `Entrant` intet team_id, saa kun rolle-halvdelen kunne afgoeres her,
 * og §2c bar noten "naar feltet lander, strammes definitionen ét sted".
 * M16 (#4246) landede feltet; DETTE er det ene sted.
 *
 * En HOLDKAMMERAT taeller uanset rolle — ogsaa `free_role` og kaptajnen selv.
 * Ejeren sagde "holdkammerat", ikke "arbejdende holdkammerat", og virkeligheden
 * giver ham ret: enhver holdkammerat stopper og giver sit hjul. Det er en
 * ANDEN afgraensning end holdspillets (mechanics/teamPlay.ts's WORKER_ROLES,
 * hvor `free_role` per ejer-beslutning #2376 har 0 holdbidrag) — bevidst, fordi
 * det er to forskellige spoergsmaal: "hvem arbejder for holdet i dag" mod "hvem
 * ville raekke dig et hjul".
 *
 * Udvidelsen er strengt ADDITIV (et OR): en startliste uden team_id doemmer
 * praecis som foer, saa de fire golden fixtures er bit-uaendrede.
 */
export function hasHelperNearby(
  groupRiderIds: readonly string[],
  entrants: Readonly<Record<string, Entrant>>,
  riders: Readonly<Record<string, RiderState>>,
  victimRiderId: string,
): boolean {
  const victimTeamId = teamIdOf(entrants[victimRiderId]);
  for (const riderId of groupRiderIds) {
    if (riderId === victimRiderId) continue;
    if (riders[riderId]?.status !== "racing") continue;
    const entrant = entrants[riderId];
    if (entrant?.role === "helper") return true;
    if (victimTeamId !== null && teamIdOf(entrant) === victimTeamId) return true;
  }
  return false;
}

/**
 * Hold-id som en ikke-tom streng, ellers `null` (M16, #4246). Tom/manglende
 * team_id maa ALDRIG matche et andet tomt team_id — ellers ville hele feltet
 * af holdloese ryttere vaere holdkammerater, og enhver mekanisk defekt ville
 * faa hjaelp. Samme normalisering som adapters/entrantAdapter.normalizeTeamId
 * (genimplementeret her, ikke importeret: mechanics/ maa ikke afhaenge af
 * adapters/, jf. renheds-raekken i designdoc §1).
 */
function teamIdOf(entrant: Entrant | undefined): string | null {
  const raw = entrant?.team_id;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** De fire uafhaengige lodtraekninger ét uheld bruger. Alle uniform [0, 1). */
export type IncidentRolls = {
  kind: number; // art: mekanisk vs. styrt
  severity: number; // alvorstrin (kun laest for styrt)
  magnitude: number; // sekunder inden for trinnets spaend
  injury: number; // dage inden for trinnets spaend
};

export type ResolvedIncident = {
  kind: IncidentKind;
  severity: IncidentSeverity | null;
  outcome: IncidentOutcome;
  timeLossSeconds: number | null;
  injuryDays: number | null;
  helperAssist: boolean;
};

/**
 * TRAPPEN, som REN funktion (#2944, ejer-beslutning 6/9). Fire lodtraekninger
 * ind, ét udfald ud — ingen state, ingen rng, ingen tid.
 *
 * STRUKTUREL GARANTI: der findes praecis ÉN `return` der kan baere
 * `injuryDays !== null` eller `outcome === "abandoned"`, og den ligger INDE i
 * styrt-grenen efter `if (isMechanical) return ...`. En mekanisk haendelse kan
 * derfor ikke naa dem — det er #4520's regel haandhaevet af kontrolstroemmen,
 * ikke af et filter der kan glemmes.
 *
 * 3 KM-REGLEN og ALVOREN er UAFHAENGIGE akser: reglen beskytter TIDEN (mor-spec
 * §8 beslutning 8 handler om etapetiden), ikke kroppen. Et haardt styrt inden
 * for de sidste 3 km giver derfor stadig skadedage — rytteren faar gruppens tid,
 * men han er lige saa forslaaet. Et ALVORLIGT styrt udgaar uanset km-maerket:
 * en rytter der ikke koerer over stregen kan ikke faa gruppens tid.
 */
export function resolveIncident(
  rolls: IncidentRolls,
  context: { protectedByRule: boolean; helperNearby: boolean; seriousShare?: number },
  tuning: IncidentsTuning,
): ResolvedIncident {
  const spanValue = (range: readonly [number, number], u: number): number => range[0] + u * (range[1] - range[0]);

  // ── TRIN 4: mekanisk uheld. Kan pr. konstruktion KUN koste tid. ──────────
  if (rolls.kind < tuning.mechanicalShare) {
    const helperAssist = context.helperNearby;
    const raw = spanValue(tuning.mechanicalTimeLossSecondsRange, rolls.magnitude);
    const scaled = helperAssist ? raw * tuning.mechanicalHelperTimeLossFactor : raw;
    return {
      kind: "mechanical",
      severity: null,
      outcome: context.protectedByRule ? "protected_three_km_rule" : "time_loss",
      timeLossSeconds: context.protectedByRule ? null : round2(scaled),
      injuryDays: null,
      helperAssist,
    };
  }

  // ── Styrt: alvorstrinnet afgoeres af sin EGEN lodtraekning. ──────────────
  // #6938 U2 (KUN s5_profiles_v3): andelen af styrt der ender med udgaaelse
  // kommer fra terraenet (crashSeriousShareFor); udeladt = tuningens egen.
  const { hard } = tuning.crashSeverityShares;
  const serious = context.seriousShare ?? tuning.crashSeverityShares.serious;
  const severity: IncidentSeverity =
    rolls.severity < serious ? "serious" : rolls.severity < serious + hard ? "hard" : "light";

  // TRIN 3: alvorligt styrt — udgaar. Ingen etapetid at tabe.
  if (severity === "serious") {
    return {
      kind: "crash",
      severity,
      outcome: "abandoned",
      timeLossSeconds: null,
      injuryDays: Math.round(spanValue(tuning.seriousCrashInjuryDaysRange, rolls.injury)),
      helperAssist: false,
    };
  }

  // TRIN 1 (let) og TRIN 2 (haardt). Kun trin 2 skader.
  const injuryDays =
    severity === "hard" ? Math.round(spanValue(tuning.hardCrashInjuryDaysRange, rolls.injury)) : null;
  const lossRange =
    severity === "hard" ? tuning.hardCrashTimeLossSecondsRange : tuning.unprotectedTimeLossSecondsRange;
  return {
    kind: "crash",
    severity,
    outcome: context.protectedByRule ? "protected_three_km_rule" : "time_loss",
    timeLossSeconds: context.protectedByRule ? null : round2(spanValue(lossRange, rolls.magnitude)),
    injuryDays,
    helperAssist: false,
  };
}

/**
 * TRAPPEN for et uheld hvis ART allerede er givet af årsagen (#4934). M3's
 * nedkørsels-styrt ER et styrt — der er ingen mekanisk defekt at trække lod om,
 * så `kind`-lodtrækningen springes over og resten af trappen (alvorstrin,
 * tidstab, skadedage, 3 km-reglen) er ORDRET den samme som M10's egen.
 *
 * Det er dét der gør trappen til ÉN model i stedet for to: descent.ts leverer
 * kun "her skete et uheld for rytter X på km Y", og konsekvensen bor her.
 *
 * `kind: 1` ligger pr. konstruktion over `tuning.mechanicalShare` (som er en
 * andel, altså strengt under 1), så `resolveIncident` tager styrt-grenen —
 * ingen kopi af grenvalget, ingen risiko for at de to kan drive fra hinanden.
 */
export function resolveCrashIncident(
  rolls: Omit<IncidentRolls, "kind">,
  context: { protectedByRule: boolean; helperNearby: boolean; seriousShare?: number },
  tuning: IncidentsTuning,
): ResolvedIncident {
  return resolveIncident({ ...rolls, kind: 1 }, context, tuning);
}

/**
 * M10-mekanikken: incidents med km-maerke + #2944's trappe, kaldt paa ETHVERT
 * segment (til forskel fra M2/M3, som kun kaldes paa hhv. climb/descent).
 *
 * Pr. stadig-racende rytter rulles en seedet, positioning-daempet og
 * laengde-skaleret risiko. Ved hit afgoer `resolveIncident` trinnet, og
 * konsekvensen paafoeres:
 *   - `protected_three_km_rule`  ingen gruppe-/tidsaendring (kun event +
 *                                evt. skadedage ved haardt styrt)
 *   - `time_loss`                split til egen solo-gruppe med sekund-tabet
 *   - `abandoned`                status "abandoned" + split ud af feltet, saa
 *                                han hverken traekker tempo eller merges tilbage
 *
 * REN: intet input muteres, samme (state, ctx) -> samme output.
 *
 * RNG-STREAMS ER SEGMENT-NOEGLEDE — af KERNEN, ikke af denne fil (#4886).
 * `ctx.rngFor` er allerede bundet til baade etapens seed og DETTE segment
 * (segmentLoop.ts -> rng.ts's segmentRngFor), saa en rytter der styrter paa
 * segment 0 ikke styrter paa hvert oevrige segment. Filen bar selv suffikset
 * (`incident:s3`) indtil 6/9; det er fjernet igen, fordi en mekanik der laegger
 * segment-indekset i mekanik-strengen nu dobbelt-noegler streamen. Per-rytter-
 * hash-egenskaben er uaendret: udfaldet afhaenger KUN af (seed, segment,
 * rider_id) — ikke af hvem andre der er med i loebet.
 *
 * Fabrikken er eksporteret separat (i stedet for at hardkode INCIDENTS_EXTRA_
 * TUNING inde i funktionskroppen) saa tests kan injicere en rigget tuning —
 * fx risiko=1 for at gøre et styrt deterministisk uden at braekke
 * rng-stream-kontrakten — uden at aendre den rigtige eksports to-argument
 * (state, ctx)-signatur, som er strukturelt identisk med de oevrige hooks.
 */
/**
 * #4993 (bifund fra #4971-workeren): climbSelection.ts/descent.ts/cobbles.ts
 * navngiver ALLE deres nye grupper med samme formel som M10 herunder —
 * `segmentIndex * 1000 + lokal-seq`, hver med sin egen tæller der starter ved
 * 0. M10 er den ENESTE mekanik der kører på ALLE segment-kinds (de andre er
 * gensidigt udelukkende via segment.kind), så den er den ene mekanik der reelt
 * kan dele et segment med en af de andre — og dermed den ene der kan
 * kollidere med dem alle. Kollisionen er reel, ikke teoretisk: groups.ts's
 * splitGroup() tjekker ALDRIG om et id allerede findes, så to grupper kan ende
 * med SAMME group_id i state.groups (se incidents.test.ts's #4993-test).
 *
 * FOERSTE fix-forsoeg (revideret efter PR #4998-review, bade CodeRabbit og
 * manuel): et fast `+500`-offset ind i den SAMME `0..999`-taeller-plads.
 * Det er IKKE uforbeholdent kollisionsfrit — det forudsaetter stiltiende at
 * ingen af de andre mekanikkers lokale `seq` nogensinde naar 500 i ét
 * segment. Den antagelse staar ingen steder haandhaevet i kode (intet
 * assert/clamp), kun i denne kommentar — og CodeRabbit fandt netop dette:
 * en tilstraekkelig stor gyldig `StageInput.startlist` kan i princippet
 * drive fx descent.ts's egen lokale `seq` forbi 500 i ét segment, hvorved
 * dens `solo-<segmentIndex*1000+500+n>` genbruger M10s id igen.
 *
 * ANDET fix-forsoeg (revideret igen efter en 2. CodeRabbit-runde paa PR
 * #4998): et modul-taeg baget ind i id-strengen — men stadig med den
 * MULTIPLIKATIVE `segmentIndex * 1000 + seq`-kombinering fra det forkastede
 * offset-forsoeg. Den kombinering har SIN EGEN aliasing-risiko, uafhaengigt
 * af 500-graensen: `seq` er ikke haandhaevet < 1000 noget sted, saa
 * (segmentIndex=5, seq=1000) og (segmentIndex=6, seq=0) regner begge til
 * det samme produkt (6000) og giver dermed SAMME id — praecis den slags
 * uhaandhaevet oevre-graense-antagelse denne fix i forvejen forsoeger at
 * fjerne. CodeRabbit fandt det praecise modeksempel.
 *
 * Endeligt fix: brug en AFGRAENSET (delimited) encoding —
 * `solo-m10-<segmentIndex>-<seq>` — i stedet for at kombinere de to tal til
 * ét via multiplikation. Ingen kombination af segmentIndex/seq kan give
 * samme streng som en anden kombination (bindestregerne er faste
 * separatorer, og begge tal er ikke-negative heltal skrevet uden
 * foranstillede tegn) — id'et er UBETINGET injektivt i (segmentIndex, seq),
 * ingen oevre-graense-antagelse paa NOGEN af de to tal noedvendig laengere.
 * Giver M10 sit EGET navnerum via modul-taegget "m10", ubetinget disjunkt
 * fra enhver anden mekaniks `${kind}-${seq}`-format (ingen af dem indeholder
 * "-m10-"). Verificeret risikofrit: `grep -rn "solo-"` over backend +
 * frontend viser INGEN parser/regex der antager et bestemt id-format — id'et
 * bruges udelukkende til streng-lighed/`.localeCompare()` (groups.ts,
 * finale.ts, breakaway.ts m.fl.), aldrig splittet/parset paa bindestreg.
 * `kind` forbliver "solo" (GroupKind er upaavirket) — kun den opake
 * id-streng aendres. Ingen af de fire fixtures rammer M10s hook i dag (0
 * incidents i alle), saa aendringen flytter ingen golden fixture;
 * §7b-ankerpaavirkningen er den samme klasse som ved de forkastede forsoeg
 * (tie-break i groups.ts's `localeCompare()`), ikke en ny effekt.
 */
export function makeIncidentSoloGroupId(segmentIndex: number, seq: number): string {
  return `solo-m10-${segmentIndex}-${seq}`;
}

// ── #5582: JAGTEN TILBAGE bag foelgebilerne (ejer-beslutning 23/9) ──────────
//
// Fundet (flip-klar-rapporten #5523, roede punkt 1): uheldets solo-gruppe
// havde intet lae. `groupDraftSpeedGain` giver en gruppe paa én rytter 0, og
// hans kollektive CP er hans egen i stedet for de staerkeste i feltet, saa
// hullet VOKSEDE resten af etapen. Det faktiske tidstab blev mange gange det
// lovede (det spilleren og `race_incidents` ser), og tidsgraensen sendte
// uheldsofre hjem, som oftest efter en punktering.
//
// I virkeligheden koerer offeret tilbage BAG FOELGEBILERNE: bilerne giver lae,
// og han holder tempoet i gruppen foran ham (maalgruppen: den naermeste
// almindelige gruppe foran, `incidentChaseTargetGroup`). Modellen:
//   - Paa terraen hvor bilerne kan hjaelpe (`pacedSegmentKinds`) koerer
//     jagtgruppen MINDST lige saa hurtigt som maalgruppen. Hullet holdes
//     derfor paa uheldets tidstab: det lovede tal. Han betaler for det som en
//     rytter paa hjul i maalgruppen (samme krav, lae-faktoren), dvs. praecis
//     hvad det ville have kostet ham uden uheldet.
//   - Venter en holdkammerat/hjaelper (maerket "assisted"), lukker de hullet
//     med `assistedClosingSecondsPerKm`, men aldrig forbi maalgruppen.
//     Kommer han inden for merge-graensen, smelter han ind (segmentLoop's
//     merge-trin) og er inde igen.
//   - Paa stigning og brosten er loebet i gang, og bilerne kan ikke hjaelpe.
//     Holder hans reserve til maalgruppens tempo (W' > 0 efter et tick paa
//     hjul i maalgruppen, samme absolutte graense som M2's `wprimeForced`
//     inde i en gruppe), holder han hullet. Braender han ud, taber han tid:
//     op til `crackedLossSecondsPerKm` pr. km, aldrig mere end hans eget
//     solo-tempo ville koste. Loftet findes, fordi et solo-tempo i motoren er
//     langt langsommere end en sat rytter i en gruppe faar (M2 saetter en
//     afhaengt rytter et begraenset hul bagud); uden loftet ville en punktering
//     foer en stigning stadig koste mange gange det lovede.
//   - Er han hurtigere alene end maalgruppen, koerer han sit eget tempo og
//     henter selv ind (ingen overstyring, intet ekstra tick).
//
// Invariant 2 (samme gruppe = samme tid) er uroert: offeret er sin egen
// gruppe, indtil merge-trinnet samler ham op. Invariant 3 er uroert:
// overstyringen er en funktion af gruppernes tider, og reserve-reglen er den
// samme for alle evner.
//
// Konstanterne er STARTGAET (samme forbehold som tuning.ts) og kalibreres i
// harnesset. De bor her og ikke i tuning.ts, fordi de kun laeses af denne fil
// og segmentLoop's ene kaldssted.
export const INCIDENT_CHASE_TUNING = Object.freeze({
  pacedSegmentKinds: Object.freeze(["flat", "rolling", "descent"]) as readonly SegmentKind[],
  assistedClosingSecondsPerKm: 0.5,
  crackedLossSecondsPerKm: 15,
});

export type IncidentChaseTuning = {
  pacedSegmentKinds: readonly SegmentKind[];
  assistedClosingSecondsPerKm: number;
  crackedLossSecondsPerKm: number;
};

/**
 * Saetter et uheldsoffer paa jagt tilbage (#5582). Ren: nyt objekt. Et offer
 * der allerede jager, beholder "assisted", hvis et af uheldene havde hjaelp.
 * Eksporteret, saa M3's nedkoerselsstyrt (descent.ts) registrerer sit offer
 * paa praecis samme maade som M10.
 */
export function addIncidentChaser(
  chasers: Readonly<Record<string, IncidentChaseMode>> | undefined,
  riderId: string,
  mode: IncidentChaseMode,
): Record<string, IncidentChaseMode> {
  const current = chasers?.[riderId];
  return { ...(chasers ?? {}), [riderId]: current === "assisted" ? "assisted" : mode };
}

/**
 * Hvem jager stadig, og hvilke grupper er jagtgrupper (#5582). Kaldes af
 * segmentLoop.ts ved hvert segments start. Ren.
 *
 * - En gruppe hvor ALLE stadig-koerende ryttere er ofre paa jagt, er en
 *   jagtgruppe. Den er "assisted", hvis et af ofrene har hjaelp.
 * - Et offer i en gruppe med en rytter UDEN jagt er inde igen: han slettes af
 *   registret og jager ikke mere, heller ikke hvis han senere bliver sat.
 */
export function resolveIncidentChasers(
  groups: readonly RaceGroup[],
  riders: Readonly<Record<string, RiderState>>,
  chasers: Readonly<Record<string, IncidentChaseMode>>,
): { chasers: Record<string, IncidentChaseMode>; modeByGroupId: Map<string, IncidentChaseMode> } {
  let next: Record<string, IncidentChaseMode> | null = null;
  const modeByGroupId = new Map<string, IncidentChaseMode>();
  for (const group of groups) {
    const racing = group.rider_ids.filter((id) => riders[id]?.status === "racing");
    const chasing = racing.filter((id) => chasers[id] !== undefined);
    if (chasing.length === 0) continue;
    if (chasing.length < racing.length) {
      next ??= { ...chasers };
      for (const id of chasing) delete next[id];
      continue;
    }
    modeByGroupId.set(group.id, chasing.some((id) => chasers[id] === "assisted") ? "assisted" : "alone");
  }
  return { chasers: next ?? { ...chasers }, modeByGroupId };
}

/**
 * #5582: bogfoer jagtens ekstra tidstab (segment-tid ud over maalgruppens) paa
 * hvert offer i jagtgruppen. Ren: nyt objekt, eller samme reference naar der
 * intet er at bogfoere. Juryen laeser summen (mechanics/timeLimit.ts).
 */
export function addIncidentChaseLoss(
  losses: Readonly<Record<string, number>> | undefined,
  riderIds: readonly string[],
  seconds: number,
): Readonly<Record<string, number>> | undefined {
  if (!(Number.isFinite(seconds) && seconds > 0) || riderIds.length === 0) return losses;
  const next: Record<string, number> = { ...(losses ?? {}) };
  for (const id of riderIds) next[id] = Math.round(((next[id] ?? 0) + seconds) * 100) / 100;
  return next;
}

/** #5582: kan foelgebilerne holde et uheldsoffer oppe paa denne terraen? */
export function isIncidentChasePacedSegment(
  kind: SegmentKind,
  tuning: Pick<IncidentChaseTuning, "pacedSegmentKinds"> = INCIDENT_CHASE_TUNING,
): boolean {
  return tuning.pacedSegmentKinds.includes(kind);
}

/**
 * Maalgruppen for en jagtgruppe (#5582): den NAERMESTE almindelige gruppe
 * foran (stoerste gap under jagtgruppens eget, tie-break paa id). En anden
 * jagtgruppe er aldrig maal. `null` naar der ingen gruppe er foran (han ER
 * fronten) eller gruppen ikke er en jagtgruppe. Ren.
 */
export function incidentChaseTargetGroup(
  chaseGroup: RaceGroup,
  groups: readonly RaceGroup[],
  modeByGroupId: ReadonlyMap<string, IncidentChaseMode>,
  sharedTempo8828?: ReadonlyMap<string, { dtSeconds: number }>,
): RaceGroup | null {
  if (!modeByGroupId.has(chaseGroup.id)) return null;
  let target: RaceGroup | null = null;
  for (const g of groups) {
    if (g.id === chaseGroup.id || modeByGroupId.has(g.id)) continue;
    if (!(g.gap_seconds < chaseGroup.gap_seconds)) continue;
    // #8828: efter et fælles afsæt er den bageste af de adskilte
    // grupper nærmest uheldsofferet. Kun identiske tider har brug for id.
    const later = target && sharedTempo8828
      ? sharedTempo8828.get(g.id)!.dtSeconds - sharedTempo8828.get(target.id)!.dtSeconds : 0;
    if (!target || g.gap_seconds > target.gap_seconds ||
      (g.gap_seconds === target.gap_seconds && (later > 0 || (later === 0 && compareIds(g.id, target.id) < 0)))) {
      target = g;
    }
  }
  return target;
}

/**
 * Holder jagtgruppen maalgruppens tempo i dette segment (#5582)? Paa terraen
 * med bil-lae altid. Paa stigning/brosten kun hvis ingen af ofrene er braendt
 * ud (W' > 0 efter et tick paa maalgruppens tempo, paa hjul), samme absolutte
 * graense som M2's `wprimeForced`. Ren.
 */
export function incidentChaseHoldsPace(paced: boolean, wprimeAfterTick: readonly number[]): boolean {
  if (paced) return true;
  return wprimeAfterTick.every((w) => Number.isFinite(w) && w > 0);
}

/**
 * Segment-tiden for en jagtgruppe (#5582). Ren aritmetik, ingen rng.
 *
 * - Holder han tempoet (`holdsPace`): maalgruppens tid, aldrig langsommere
 *   end den (er han hurtigere alene, gaelder hans egen). Med hjaelp
 *   ("assisted") og bil-lae lukkes hullet desuden med
 *   `assistedClosingSecondsPerKm`, men aldrig mere end helt: han kommer aldrig
 *   forbi maalgruppen paa grund af hjaelpen. Paa stigning hjaelper ingen bil,
 *   saa dér er der ingen lukning.
 * - Braendt ud (`holdsPace` falsk): maalgruppens tid plus hoejst
 *   `crackedLossSecondsPerKm` pr. km, og aldrig langsommere end hans eget
 *   solo-tempo.
 */
export function incidentChaseDtSeconds(
  args: {
    mode: IncidentChaseMode;
    ownDtSeconds: number;
    targetDtSeconds: number;
    /** Hullet til maalgruppen ved segmentets start (sekunder, >= 0). */
    holeSeconds: number;
    segment: Pick<Segment, "kind" | "from_km" | "to_km">;
    holdsPace: boolean;
  },
  tuning: IncidentChaseTuning = INCIDENT_CHASE_TUNING,
): number {
  const own = Number(args.ownDtSeconds);
  const target = Number(args.targetDtSeconds);
  if (!Number.isFinite(own) || !Number.isFinite(target)) return Math.max(0, Number.isFinite(own) ? own : 0);
  const lengthKm = Math.max(0, (Number(args.segment.to_km) || 0) - (Number(args.segment.from_km) || 0));
  if (!args.holdsPace) {
    const crackedLoss = Math.max(0, tuning.crackedLossSecondsPerKm) * lengthKm;
    return Math.max(0, Math.min(own, target + crackedLoss));
  }
  let dt = Math.min(own, target);
  if (args.mode === "assisted" && isIncidentChasePacedSegment(args.segment.kind, tuning)) {
    const closing = Math.max(0, tuning.assistedClosingSecondsPerKm) * lengthKm;
    const hole = Math.max(0, Number(args.holeSeconds) || 0);
    dt = Math.min(dt, target - Math.min(closing, hole));
  }
  return Math.max(0, dt);
}

/**
 * #7008 (KUN s5_profiles_v2): intet uheld lige efter starten. Gaelder alle
 * uheldsveje (M10, nedkoersel, brosten, tidskoersel) via incidentKmSpan.
 */
export const INCIDENT_START_FLOOR_KM = 1;

/**
 * #7008: det stykke af segmentet et uheld kan placeres paa. Uden gulv: hele
 * segmentet (byte-identisk). Med gulv: fra INCIDENT_START_FLOOR_KM, og null
 * naar segmentet slutter inden gulvet (der loddes da intet uheld). REN.
 */
export function incidentKmSpan(
  segment: Pick<Segment, "from_km" | "to_km">,
  startFloor: boolean,
): { fromKm: number; toKm: number } | null {
  if (!startFloor) return { fromKm: segment.from_km, toKm: segment.to_km };
  if (segment.to_km <= INCIDENT_START_FLOOR_KM) return null;
  return { fromKm: Math.max(segment.from_km, INCIDENT_START_FLOOR_KM), toKm: segment.to_km };
}

/** #7008: uheldets km paa spannet (samme lodtraek `kmFrac` som foer). */
export function incidentKmAt(span: { fromKm: number; toKm: number }, kmFrac: number): number {
  return round2(span.fromKm + kmFrac * (span.toKm - span.fromKm));
}

// ── #6938 U2: styrt-udgang pr. terraen (KUN s5_profiles_v3, slukket) ─────────
//
// Baselinen (spec 2026-10-23-6804-v3-tilvalg-design.md §2.2): styrt-udgang er
// naesten fraevaerende paa alle terraener, fordi "alvorligt" er én fast andel
// af ALLE styrt. Under v3 afgoer segmentets terraen andelen: brosten og
// nedkoersler hoejest (hoej fart, ujaevnt underlag), stigning lavest (lav fart).
// Hyppigheden af styrt er uaendret; kun hvor mange af dem der ender loebet.
// Trappen er ellers den samme (skadedage, 3 km-reglen, mekanisk = kun tid).
// Startgaet; kalibreres mod G17's private baand (balance-internals/).
export const CRASH_ABANDON_V3_TUNING = Object.freeze({
  seriousShareByKind: Object.freeze({
    flat: 0.1,
    rolling: 0.1,
    climb: 0.06,
    descent: 0.2,
    cobbles: 0.2,
  }) as Readonly<Record<SegmentKind, number>>,
});

/**
 * #6938 U2: andelen af styrt paa dette terraen der ender med udgaaelse, eller
 * undefined (tuningens egen fælles andel) naar v3 ikke er taendt. REN.
 */
export function crashSeriousShareFor(
  segmentKind: SegmentKind,
  s5ProfilesV3: boolean,
  tuning: { seriousShareByKind: Readonly<Record<SegmentKind, number>> } = CRASH_ABANDON_V3_TUNING,
): number | undefined {
  if (!s5ProfilesV3) return undefined;
  const share = tuning.seriousShareByKind[segmentKind];
  return Number.isFinite(share) ? clamp(share, 0, 1) : undefined;
}

export function createIncidentHook(
  tuning: IncidentsTuning,
): (state: EngineState, ctx: SegmentHookContext) => SegmentHookResult {
  return function incidentHookImpl(state: EngineState, ctx: SegmentHookContext): SegmentHookResult {
    const { segment, route, entrants, rngFor, segmentIndex } = ctx;
    const events: TimelineEvent[] = [];

    const logged: StageIncident[] = state.stage_incidents ?? [];
    const fieldSize = Object.keys(state.riders).length;
    let budget = maxIncidentsForField(fieldSize, tuning) - logged.length;
    if (budget <= 0) return { state, events };

    const lengthFactor = segmentLengthFactor(segment, tuning);
    if (lengthFactor <= 0) return { state, events };
    const span = incidentKmSpan(segment, ctx.s5ProfilesV2 === true);
    if (!span) return { state, events };
    // #6938 U2 (KUN s5_profiles_v3): undefined = fælles andel, byte-identisk.
    const seriousShare = crashSeriousShareFor(segment.kind, ctx.s5ProfilesV3 === true);

    // Kandidaterne behandles i STABIL rider_id-orden paa tvaers af ALLE grupper
    // (ikke gruppe-for-gruppe), saa etape-loftet fordeles uafhaengigt af hvilken
    // raekkefoelge grupperne tilfaeldigvis staar i — samme disciplin som v3's
    // rollIncidents, der ogsaa sorterer feltet paa rider_id foer lodtraekningen.
    const candidates: Array<{ riderId: string; group: RaceGroup }> = [];
    for (const group of state.groups) {
      for (const riderId of group.rider_ids) {
        const riderState = state.riders[riderId];
        if (!entrants[riderId] || !riderState || riderState.status !== "racing") continue;
        candidates.push({ riderId, group });
      }
    }
    candidates.sort((a, b) => compareIds(a.riderId, b.riderId));

    let groups: RaceGroup[] = state.groups;
    let riders: Record<string, RiderState> = state.riders;
    let chasers = state.incident_chasers;
    const newIncidents: StageIncident[] = [];
    let seq = 0;
    let changed = false;

    for (const { riderId, group } of candidates) {
      if (budget <= 0) break;

      const entrant = entrants[riderId]!;
      const rng = rngFor("incident", riderId);
      const p = clamp(incidentProbability(entrant.abilities.positioning, segment.kind, tuning) * lengthFactor, 0, 1);
      if (rng() >= p) continue;

      const incidentKm = incidentKmAt(span, rng());
      const protectedByRule = threeKmRuleApplies(incidentKm, route.distance_km, route.profile_type, tuning);
      const rolls = {
        kind: rngFor("incident_kind", riderId)(),
        severity: rngFor("incident_severity", riderId)(),
        magnitude: rngFor("incident_time_loss", riderId)(),
        injury: rngFor("incident_injury", riderId)(),
      };
      budget -= 1;
      const resolve = (helperNearby: boolean) => resolveIncident(rolls,
        seriousShare === undefined ? { protectedByRule, helperNearby } : { protectedByRule, helperNearby, seriousShare },
        tuning);
      if (ctx.descentPlan8828) {
        // Ét træk på hele segmentet. Hjælpen afgøres i gruppen på uheldsstedet.
        ctx.descentPlan8828.hits.push({
          riderId, km: incidentKm, resolve, abandonedGap: tuning.abandonedGapSeconds,
          soloId: makeIncidentSoloGroupId(segmentIndex, seq++),
        });
        continue;
      }
      const helperNearby = hasHelperNearby(group.rider_ids, entrants, riders, riderId);
      const resolved = resolve(helperNearby);

      const rs = riders[riderId];
      riders = {
        ...riders,
        [riderId]: {
          ...rs,
          incidents: rs.incidents + 1,
          status: resolved.outcome === "abandoned" ? "abandoned" : rs.status,
        },
      };

      if (resolved.outcome !== "protected_three_km_rule") {
        // Baade et tidstab og en udgaaelse tager rytteren UD af sin gruppe:
        // han skal hverken traekke tempo eller arve gruppens maaltid.
        const gapDelta =
          resolved.outcome === "abandoned" ? tuning.abandonedGapSeconds : (resolved.timeLossSeconds ?? 0);
        const soloId = makeIncidentSoloGroupId(segmentIndex, seq);
        groups = splitGroup(groups, group.id, [riderId], {
          id: soloId,
          kind: "solo",
          gapSecondsDelta: gapDelta,
        });
        // #5582: et tidstab (ikke en udgaaelse) sender ham paa jagt tilbage
        // bag foelgebilerne. Hjaelperen er den samme, der gav hjulskift-
        // rabatten: en holdkammerat/hjaelper i hans gruppe i dette segment.
        if (resolved.outcome === "time_loss") {
          chasers = addIncidentChaser(chasers, riderId, helperNearby ? "assisted" : "alone");
        }
        seq += 1;
        changed = true;
      }

      newIncidents.push({
        rider_id: riderId,
        km: incidentKm,
        kind: resolved.kind,
        severity: resolved.severity,
        outcome: resolved.outcome,
        time_loss_seconds: resolved.timeLossSeconds,
        injury_days: resolved.injuryDays,
        helper_assist: resolved.helperAssist,
      });

      events.push(
        incidentEvent(incidentKm, {
          riderId,
          kind: resolved.kind,
          outcome: resolved.outcome,
          timeLossSeconds: resolved.timeLossSeconds,
          severity: resolved.severity,
          injuryDays: resolved.injuryDays,
          helperAssist: resolved.helperAssist,
        }),
      );
    }

    if (newIncidents.length === 0) return { state, events };
    const stageIncidents = [...logged, ...newIncidents];
    if (!changed) return { state: { ...state, riders, stage_incidents: stageIncidents }, events };
    const withChasers = chasers === state.incident_chasers ? {} : { incident_chasers: chasers };
    return { state: { ...state, groups, riders, stage_incidents: stageIncidents, ...withChasers }, events };
  };
}

/** M10-hook wired til den rigtige INCIDENTS_EXTRA_TUNING — se createIncidentHook's JSDoc. */
export const incidentHook = createIncidentHook(INCIDENTS_EXTRA_TUNING);

// ── Postprocessing: 3 km-reglens placerings-demotion (§4 M10) ────────────────

/**
 * Samler rider_id'er hvis SENESTE incident-event denne etape var
 * 3-km-reglen-beskyttet (outcome "protected_three_km_rule"). Ren funktion paa
 * selve tidslinjen — ingen state-afhaengighed.
 */
export function collectThreeKmRuleProtectedRiderIds(timelineEvents: readonly TimelineEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const e of timelineEvents) {
    if (e.type !== "incident") continue;
    if (e.params?.outcome !== "protected_three_km_rule") continue;
    const riderId = e.params?.rider_id;
    if (typeof riderId === "string") ids.add(riderId);
  }
  return ids;
}

/**
 * 3 km-reglens placerings-konsekvens (mor-spec §8 beslutning 8: "kun
 * placeringen ryger"). Ren postprocessing PAA StageOutput.results: en
 * beskyttet rytters `time_seconds` (og dermed `group_id`) er allerede
 * uaendret af incidentHook (den blev aldrig splittet) — denne funktion
 * flytter KUN rytterens rank til sidst inden for sin egen time_seconds-klynge
 * (resten af klyngen rykker tilsvarende op), uden at røre nogen `time_seconds`.
 * Flere beskyttede ryttere i samme klynge ordnes indbyrdes efter rider_id
 * (determinisme). Ingen protected-ryttere => samme array-indhold (nyt array,
 * uaendret raekkefolge).
 *
 * WIRING (arkitekt-scope, index.ts er frosset for mig): kald denne EFTER
 * buildResults(state) og FOER buildFinishEvent(results, ...), med den
 * SORTEREDE tidslinje (inkl. incidentHook's events) som andet argument:
 *   let results = buildResults(state);
 *   results = applyThreeKmRuleToResults(results, sortTimeline(timeline));
 *   const finishEvent = buildFinishEvent(results, input.route.distance_km);
 */
export function applyThreeKmRuleToResults(
  results: readonly StageResult[],
  timelineEvents: readonly TimelineEvent[],
): StageResult[] {
  const protectedIds = collectThreeKmRuleProtectedRiderIds(timelineEvents);
  if (protectedIds.size === 0) return [...results];

  const clusters: StageResult[][] = [];
  for (const r of results) {
    const last = clusters[clusters.length - 1];
    if (last && last[0].time_seconds === r.time_seconds) {
      last.push(r);
    } else {
      clusters.push([r]);
    }
  }

  const reordered: StageResult[] = [];
  for (const cluster of clusters) {
    const unprotected = cluster.filter((r) => !protectedIds.has(r.rider_id));
    const protectedInCluster = cluster
      .filter((r) => protectedIds.has(r.rider_id))
      .sort((a, b) => compareIds(a.rider_id, b.rider_id));
    reordered.push(...unprotected, ...protectedInCluster);
  }

  return reordered.map((r, index) => ({ ...r, rank: index + 1 }));
}

// ── WIRING (KOBLET IND 6/9, #2944) ──────────────────────────────────────────
//
// Mekanikken er ikke laengere doed kode. Den er wired praecis som M10's gamle
// WIRING-BEHOV-note foreslog (mulighed (a)):
//
// 1. `MechanicHooks.incidents` (types.ts, VALGFRIT felt) + et ubetinget kald i
//    segmentLoop.ts's loop — efter climb/descent-grenen og efter M5 (udbrud),
//    FOER finale-hooket og foer merge-trinnet, saa et uheld i finalen tager
//    rytteren ud af frontgruppen inden opgoeret, og saa uheldets solo-gruppe
//    gaar gennem samme merge-regel som alle andre splits i segmentet. Den
//    smelter IKKE tilbage i rytterens egen gruppe samme segment: det mindste
//    tidstab resolveIncident kan give (bunden af tidstabs-intervallerne i
//    INCIDENTS_EXTRA_TUNING, inkl. hjaelper-faktoren) ligger over
//    `tuning.groups.mergeThresholdSeconds`. Kun en ANDEN gruppe inden for
//    merge-graensen af den nye tid kan samle ham op (#5579).
// 2. `applyThreeKmRuleToResults()` kaldes i index.ts's simulateStageV4 EFTER
//    buildResults(state) og FOER buildFinishEvent(...) — se JSDoc'en ovenfor.
// 3. Rider-status "abandoned" saettes NU af denne fil, men KUN paa trin 3
//    (alvorligt styrt) — ejer-beslutning 6/9. Et mekanisk uheld kan pr.
//    konstruktion aldrig naa dertil (#4520-reglen, se resolveIncident).
// 4. Skadedage baeres videre som `StageResult.injury_days` +
//    `StageOutput.incidents[]` (begge additive/valgfrie), saa flip-
//    infrastrukturen kan persistere dem praecis som v3 goer
//    (raceRunner.persistIncidents -> race_incidents + rider_condition).
