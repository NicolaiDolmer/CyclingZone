// Scouting & skjult potentiale (#1138 / epic #1136) — RENE ledger- og estimat-funktioner.
//
// Ejer-besluttet 2026-06-07/08: scouting = BEGRÆNSET KAPACITET (slots/sæson),
// ingen penge (fair-premium), per-manager estimat, trinvis indsnævring.
//
// Backend ejer ledgeren (scout_actions): hver scout-handling = én row.
//   • scout-niveau pr. (hold, rytter) = antal rows  (capped på maxLevel)
//   • brugte slots pr. (hold, sæson)   = antal rows i den aktive sæson
//
// #1162: Backend ejer nu OGSÅ estimat-beregningen (flyttet fra
// frontend/src/lib/scouting.js display-lag v1). Den sande riders.potentiale
// forlader aldrig serveren for ikke-admin-klienter — kun det maskerede
// {lo, hi, level}-resultat sendes (POST /api/scouting/estimates).
// Denne fil er ren JS uden DB/Math.random, så den kan unit-testes isoleret
// og genbruges deterministisk.
//
// #2244 (Fase 3): spejder-rating driver nu et halvbredde-GULV på rest-båndet
// (fuldt scoutet / egen rytter) via scoutEngine.scoutHalfWidth — se
// residualHalfWidthFor nedenfor. `exact`-feltet er FJERNET fra det maskerede
// output: egne ryttere viser altid et bånd (aldrig et eksakt tal), blot
// smallere end fremmede rytteres (min-bånd × 0.8).
import { DEFAULT_SCOUT, minHalfWidthByScoutRating } from "./scoutEngine.js";

export const SCOUTING_CONFIG = Object.freeze({
  // Antal aktive scout-handlinger en manager har pr. sæson. Genopfyldes implicit
  // ved sæson-skifte (slots udledes pr. aktiv sæson — ingen reset-hook nødvendig).
  // 3 → 15 (ejer-beslutning 7/7, sammen med Fase 1): med scouting-fanen som reel
  // beslutningsflade var 3 pr. sæson for stramt til at udforske markedet.
  slotsPerSeason: 15,
  // Hvor mange gange samme rytter kan scoutes før estimatet er fuldt afdækket
  // (niveau == maxLevel ⇒ smallest mulige rest-bånd — ALDRIG eksakt, #1543).
  maxLevel: 3,
});

// Udled scout-state for ÉT hold ud fra dets scout_actions-rows.
//   rows           : [{ rider_id, season_id }, ...]  (kun dette holds rows)
//   activeSeasonId : den aktive sæsons id (slots tælles kun her)
// Returnerer { slots:{total,used,remaining}, maxLevel, levels:{<rider_id>:level}, looks:{<rider_id>:antal} }.
// #8878: levels er niveauet (capped på maxLevel), looks er det faktiske antal kig. De er
// ens, indtil holdet kigger igen på en fuldt scoutet rytter; kun looks må vises som antal.
export function deriveScoutState(rows, activeSeasonId, cfg = SCOUTING_CONFIG) {
  const levels = {};
  const looks = {};
  let used = 0;
  for (const row of rows ?? []) {
    const rid = row.rider_id;
    looks[rid] = (looks[rid] ?? 0) + 1;
    levels[rid] = Math.min((levels[rid] ?? 0) + 1, cfg.maxLevel);
    if (activeSeasonId != null && row.season_id === activeSeasonId) used++;
  }
  const total = cfg.slotsPerSeason;
  return {
    slots: { total, used, remaining: Math.max(0, total - used) },
    maxLevel: cfg.maxLevel,
    levels,
    looks,
  };
}

// Kan dette hold scoute denne rytter lige nu? Ren guard (samme regler backend
// håndhæver + frontend kan vise inaktiv knap).
//   currentLevel   : holdets nuværende niveau på rytteren (0..maxLevel)
//   slotsRemaining : tilbageværende slots i sæsonen
// Returnerer { ok, reason } hvor reason ∈ "no_slots" | "max_level" | null.
export function canScout(currentLevel, slotsRemaining, cfg = SCOUTING_CONFIG) {
  if ((currentLevel ?? 0) >= cfg.maxLevel) return { ok: false, reason: "max_level" };
  if ((slotsRemaining ?? 0) <= 0) return { ok: false, reason: "no_slots" };
  return { ok: true, reason: null };
}

// ─── Estimat-beregning (#1162 — flyttet fra frontend display-lag v1) ───────────

// FNV-1a → [0,1). Samme familie som riderProgression.seededUnit.
export function seededUnit(key) {
  const s = String(key ?? "");
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // murmur3-finalizer: FNV-1a alene klynger for nøgler der kun afviger i sidste
  // tegn (fx team-id'er) → svag per-manager-spredning. Avalanche-mixet sikrer
  // jævn fordeling uanset nøgle-lighed.
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const roundHalf = (n) => Math.round(n * 2) / 2; // til nærmeste 0,5 (stjerne-trin)

// Ejer-justerbare display-konstanter (#1138). Bredderne er bevidst MODERATE:
// et level-0-estimat skal være usikkert, men stadig informativt (~3-stjerners
// spænd for de yngste), ellers er "1–6" = ingen viden og per-manager-biasen
// drukner i clamping.
export const SCOUT_DISPLAY_CONFIG = Object.freeze({
  // Usikkerheds-halvbredde (stjerne-enheder) ved level 0, efter alder.
  // Kholkine-peak ~27 → ≥28 = etableret, smallere usikkerhed.
  baseHalfWidthByAge: Object.freeze([
    { maxAge: 20, half: 1.5 },
    { maxAge: 23, half: 1.2 },
    { maxAge: 27, half: 0.8 },
    { maxAge: 99, half: 0.5 },
  ]),
  // Andel af halvbredden som center-biasen (per-manager skævhed) kan udgøre.
  biasFactor: 0.7,
  // #1543 beslutning 3+4: INGEN når 100% præcision. Ved fuldt scout-niveau (og
  // for egne ryttere, som altid behandles som maxLevel) er der et REST-BÅND:
  residualHalfWidth: 0.5,   // stjerne-halvbredde ved fuld viden
  // PERSISTENT anker-bias (seeded pr. rytter+hold, uniform ±anchorBias): lægges
  // til centeret på ALLE levels, inkl. rest-båndet. Fordi den er KONSTANT på
  // tværs af levels kan ingen kombination af observationer (gennemsnit,
  // least-squares) fjerne den — det er det der gør rest-båndet ikke-inverterbart
  // (#1162; valideret empirisk i scripts/scoutingInversionHarness.js). Den
  // level-skalerede bias (biasFactor ovenfor) giver derudover VARIERENDE
  // skævhed der konvergerer mod 0 — ankeret konvergerer aldrig.
  // 0.6: kvantisering (0,5-trin) + clamping ved 1/6 trækker den effektive
  // fejl ned — 0.5 gav median-rekonstruktionsfejl 0.227 (< 0.25-gaten).
  anchorBias: 0.6,
});

function baseUncertainty(age, cfg = SCOUT_DISPLAY_CONFIG) {
  const a = age == null ? 22 : age;
  for (const row of cfg.baseHalfWidthByAge) if (a <= row.maxAge) return row.half;
  return cfg.baseHalfWidthByAge[cfg.baseHalfWidthByAge.length - 1].half;
}

// Stjerne-skala-konvertering af scoutEngine's rating-point-gulv: gulvet er
// kalibreret så et TOP-spejder (overall 99, gulv 3.0 rating-pt) matcher det
// EKSISTERENDE residualHalfWidth (0.5 stjerne). En dårligere spejder (fx
// default-spejderen, overall 40) får dermed et BREDERE rest-bånd end den
// gamle scout-uafhængige konstant.
//
// #3671: 3-tallet VAR CEIL_HALF_WIDTH_BY_LEVEL[3] — en skjult kobling til
// rating-sporets basis-array. Da #3666 rekalibrerer den basis til [9,6,4,3],
// ville stjerne-båndets gulv have drevet med i det stille, og det er præcis
// den størrelse scoutingInversionHarness gater. Konstanten står derfor
// eksplicit her nu. Værdien er UÆNDRET, så rest-båndet er bit-identisk med før.
const STAR_GULV_RATING_POINTS = 3;
const STAR_GULV_UNIT_SCALE = SCOUT_DISPLAY_CONFIG.residualHalfWidth / STAR_GULV_RATING_POINTS;

// Rest-bånds-halvbredde (fuldt scoutet / egen rytter) for en given spejder:
// max(residualHalfWidth, spejder-gulv-i-stjerne-enheder). Kalder gulvet direkte
// i stedet for gennem scoutHalfWidth, som efter #3671 er RELATIV og derfor
// ingen virkning ville have på et 1-element-array (base[0] == base[level]).
function residualHalfWidthFor(scout) {
  const floor = minHalfWidthByScoutRating(scout?.overall ?? DEFAULT_SCOUT.overall) * STAR_GULV_UNIT_SCALE;
  return Math.max(SCOUT_DISPLAY_CONFIG.residualHalfWidth, floor);
}

// Estimat-interval for én rytter set fra ét hold.
//   truePotentiale : riders.potentiale (1.0–6.0) — forlader ALDRIG serveren rå
//   scoutLevel     : 0..maxLevel  (0 = uscoutet)
//   age            : rytterens alder (bredde-input)
//   riderId,teamId : seed for per-manager bias
//   maxLevel       : SCOUTING_CONFIG.maxLevel
//   scout          : spejder-objekt ({overall,...}, #2244) — driver rest-bånds-gulvet.
//                    Default DEFAULT_SCOUT (overall 40, teams uden hyret scouting-staff).
//   bandFactor     : yderligere skalering af rest-båndets halvbredde (egne ryttere:
//                    0.8 — smallere end fremmede, men ALDRIG eksakt, #2244/A3).
// Returnerer { lo, hi, exact, scoutLevel } i potentiale/stjerne-enheder. `exact`
// er altid false (bevaret internt for harness/tests — API-laget dropper feltet).
export function estimatePotentialRange(
  truePotentiale, scoutLevel, age, riderId, teamId,
  maxLevel = SCOUTING_CONFIG.maxLevel, scout = DEFAULT_SCOUT, bandFactor = 1,
) {
  if (truePotentiale == null) return null;
  const truth = Number(truePotentiale);
  if (!Number.isFinite(truth)) return null;
  const level = clamp(Number(scoutLevel) || 0, 0, maxLevel);

  // Persistent per-(rytter, hold) anker-bias — konstant på tværs af levels.
  const anchor = (seededUnit(`scout-anchor:${riderId}:${teamId}`) * 2 - 1)
    * SCOUT_DISPLAY_CONFIG.anchorBias;

  // Fuldt scoutet (eller maxLevel==0) → REST-BÅND (#1543 beslutning 3+4): selv
  // fuld viden er et smalt interval om det ankrede center — aldrig eksakt.
  // Halvbredden er nu spejder-rating-afhængig (#2244): gulvet stiger for en
  // dårligere spejder, og bandFactor snævrer yderligere ind for egne ryttere.
  if (level >= maxLevel) {
    const half = residualHalfWidthFor(scout) * bandFactor;
    const center = clamp(truth + anchor, 1, 6);
    return {
      lo: clamp(roundHalf(center - half), 1, 6),
      hi: clamp(roundHalf(center + half), 1, 6),
      exact: false,
      scoutLevel: level,
    };
  }

  const knowledge = level / maxLevel;            // 0..1, stiger med scouting
  const base = baseUncertainty(age);
  const halfWidth = base * (1 - knowledge);       // → residual ved fuld viden
  // Center = anker (persistent) + level-skaleret skævhed (konvergerer mod 0).
  const bias = (seededUnit(`scout:${riderId}:${teamId}`) * 2 - 1)
    * base * SCOUT_DISPLAY_CONFIG.biasFactor * (1 - knowledge);
  const center = clamp(truth + anchor + bias, 1, 6);

  const lo = clamp(roundHalf(center - halfWidth), 1, 6);
  const hi = clamp(roundHalf(center + halfWidth), 1, 6);
  return { lo, hi, exact: false, scoutLevel: level };
}

// Egne ryttere: bånd-halvbredde × denne faktor ift. en fremmed rytter på
// samme (fulde) scout-niveau — smallere fordi egen stab kender rytteren
// bedst, men ALDRIG eksakt (#1543 beslutning 4 / #2244 A3).
const OWN_RIDER_BAND_FACTOR = 0.8;

// Det maskerede estimat én viewer (team) må se for én rytter. Dette er det
// ENESTE potentiale-output der må forlade serveren til ikke-admin-klienter.
//   rider        : { id, potentiale, birthdate, team_id }
//   level        : viewerens scout-niveau på rytteren (0..maxLevel)
//   viewerTeamId : viewerens team-id
//   scout        : viewer-holdets spejder-objekt (#2244) — driver bånd-gulvet.
//                  Default DEFAULT_SCOUT (teams uden hyret scouting-staff).
// Returnerer:
//   • null                       — rytter uden potentiale (intet at vise).
//   • { hidden: true, level: 0 } — ikke-egen, uscoutet rytter (#1543): potentialet
//                                  er SKJULT indtil det er scoutet. Hverken den rå
//                                  potentiale eller et lo–hi-spænd forlader serveren
//                                  før et scout-slot er brugt — intet gratis level-0
//                                  hint længere.
//   • { lo, hi, level }          — egen rytter (smalleste rest-bånd, #1543
//                                  beslutning 4) eller scoutet (level > 0). `exact`
//                                  findes IKKE i dette output (#2244 A3): egne
//                                  ryttere er ALTID et bånd, aldrig et eksakt tal.
export function buildScoutEstimate(rider, level, viewerTeamId, cfg = SCOUTING_CONFIG, currentYear = new Date().getFullYear(), scout = DEFAULT_SCOUT) {
  if (!rider || rider.potentiale == null) return null;
  const isOwn = rider.team_id != null && viewerTeamId != null && rider.team_id === viewerTeamId;
  // #1543: en ikke-egen rytter som endnu ikke er scoutet (level 0) har INTET
  // synligt potentiale. Vi beregner ikke et lo–hi-interval og lækker dermed
  // ingen sandhed (heller ikke gennem clamping/bias) før et slot er brugt.
  if (!isOwn && (Number(level) || 0) <= 0) return { hidden: true, level: 0 };
  // Egne ryttere er fuldt kendte (samme regel som POST /scouting/:riderId håndhæver),
  // men vises stadig som et smallere bånd (#2244), aldrig eksakt.
  const effectiveLevel = isOwn ? cfg.maxLevel : level;
  const bandFactor = isOwn ? OWN_RIDER_BAND_FACTOR : 1;
  const age = rider.birthdate ? currentYear - new Date(rider.birthdate).getFullYear() : null;
  const range = estimatePotentialRange(rider.potentiale, effectiveLevel, age, rider.id, viewerTeamId, cfg.maxLevel, scout, bandFactor);
  if (!range) return null;
  return { lo: range.lo, hi: range.hi, level: range.scoutLevel };
}

// ─── Viden om en tidligere rytter (#7455, ejerens valg A 12/11) ────────────────
//
// Holdet beholder fuld viden om en rytter, der har forladt holdet, resten af den
// sæson han forlod det i. Samme regel for en rytter, holdet har scoutet (ejer-scope
// 27/11): fuld viden resten af sæsonen for det seneste kig. Derefter falder viden ét trin pr. sæson, ned til det
// laveste trin, og den forsvinder aldrig helt. Et trin er ét sikkerhedsord på det
// gemte skøn (#6110): Sikker → Rimelig → Usikker. Kun ordet falder; tallet følger stadig
// det gemte skøn, som søndagskørslen holder opdateret (#7455 review).
// Rene funktioner; indlæsningen af afgangene bor i formerRiderKnowledge.js.

// Sikkerhedsordene fra mest til mindst sikker (samme ord som potentialEstimate.js).
export const FORMER_RIDER_CERTAINTY_STEPS = Object.freeze(["sure", "fair", "unsure"]);

// Sæsonnummeret en afgang hører til. Afgang inde i en sæson → den sæson. Afgang
// i pausen mellem to sæsoner (fx transfervinduet før sæsonstart) → den kommende
// sæson, så en rytter solgt dagen før sæsonstart ikke mister et trin dagen efter.
//   leftOn  : afgangens dato (YYYY-MM-DD, København)
//   seasons : [{ number, start_date, end_date }] (end_date null = ikke slut)
// Returnerer null uden brugbare sæsoner.
export function departureSeasonNumber(leftOn, seasons) {
  const list = (seasons ?? []).filter((s) => s?.start_date && Number.isFinite(Number(s.number)));
  if (!leftOn || !list.length) return null;
  let inside = null;
  for (const s of list) {
    const n = Number(s.number);
    if (s.start_date <= leftOn && (s.end_date == null || leftOn <= s.end_date)) {
      if (inside == null || n > inside) inside = n;
    }
  }
  if (inside != null) return inside;
  let coming = null;
  for (const s of list) {
    const n = Number(s.number);
    if (s.start_date > leftOn && (coming == null || n < coming)) coming = n;
  }
  if (coming != null) return coming;
  return Math.max(...list.map((s) => Number(s.number)));
}

// Sæsonen lige nu: den senest startede sæson (også i pausen efter en afsluttet).
export function currentSeasonNumber(today, seasons) {
  let current = null;
  for (const s of seasons ?? []) {
    const n = Number(s?.number);
    if (!s?.start_date || !Number.isFinite(n) || s.start_date > today) continue;
    if (current == null || n > current) current = n;
  }
  return current;
}

// Hvor mange trin holdet har mistet: 0 resten af afgangssæsonen, derefter ét pr. sæson.
export function formerRiderStepsLost(departureSeason, currentSeason) {
  if (!Number.isFinite(departureSeason) || !Number.isFinite(currentSeason)) return 0;
  return Math.max(0, Math.floor(currentSeason - departureSeason));
}

// Sikkerhedsordet efter tabte trin, aldrig under det laveste trin. Ukendt ord → uændret.
export function decayCertainty(certainty, stepsLost) {
  const idx = FORMER_RIDER_CERTAINTY_STEPS.indexOf(certainty);
  const steps = Math.max(0, Math.floor(Number(stepsLost) || 0));
  if (idx < 0 || steps === 0) return certainty;
  return FORMER_RIDER_CERTAINTY_STEPS[Math.min(FORMER_RIDER_CERTAINTY_STEPS.length - 1, idx + steps)];
}

// Spillerens visning (potentialView fra det gemte skøn) for en tidligere rytter.
// Skjulte visninger og visninger uden tabte trin returneres uændret (samme objekt).
export function decayFormerRiderView(view, stepsLost) {
  if (!view || view.hidden) return view;
  const certainty = decayCertainty(view.certainty, stepsLost);
  return certainty === view.certainty ? view : { ...view, certainty };
}
