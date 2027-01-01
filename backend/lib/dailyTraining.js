// Dagligt trænings-tick (#1305) — ren matematik, ingen DB.
// Genbruger L0'ens budget (growthFractionByAge) delt i daglige bidder med compounding:
// dag-rate = residual-gap × f(age)/daysPerSeason. Over en sæson ≈ gap×e^(−f) ~ L0's gap×(1−f).
// dailyBudgetBoost kalibreres i scripts/previewDailyTraining.js så peak rammer 27-28 (spec 5.2).
import { PROGRESSION_CONFIG, seededUnitMixed, youthRateForPotential, roleRateFactor, ROLE_CLASS_RATE } from "./riderProgression.js";
import { TRAINING_CONFIG, TRAINING_FOCUSES, programAbilityWeight, smartDefaultFocus } from "./training.js";
import { dayTypeForProgram, RECOVERY_INTENSITY } from "./trainingDayTypes.js";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { youthMultiplier } from "./academyFlag.ts";
import { staffTrainingBonus, facilityTrainingMultiplier } from "./staffTrainingBonus.js";
import { effortDevelopmentMultiplier } from "./raceRoles.js";
import { computeTrainingScore, TRAINING_SCORE_CONFIG } from "./trainingScore.js";
// #3564 kurve B (D-058): rent modul, kun aktivt naar `curveB` sendes med (flag development_curve_b).
// Under kurven skal `riderQualityMult` vaere alders-neutral; applyDailyTick/applyRaceDevelopmentTick sikrer det.
import { curveBBase, curveBCapSoftness, curveBSoftCeiling } from "./developmentCurveB.ts";
import { blendCurveBTransition } from "./developmentCurveBTransition7382.ts"; // #7382 blød overgang
import { developmentXpAbilityDelta, developmentXpTick, XP_RACE_DAY_FOCUS } from "./developmentXp.ts"; // #6110 XP, kun med `developmentXp`
import { developmentXpDayVariation } from "./developmentXpVariation.ts"; // #6110 dagsvariation, kun i XP-grenen
import { developmentXpRaceFitFloor } from "./developmentXpRaceFit.ts"; // #6110 R15b, kun i XP-grenen
import { TRAIN_NOW_BONUS_FACTOR } from './trainNowBonus7737.ts';

export const DAILY_TRAINING_CONFIG = Object.freeze({
  daysPerSeason: 28,        // budget-konvertering; kalibreres i sim (Task A10)
  dailyBudgetBoost: 1.0,    // kompenserer compounding-tabet; kalibreres i sim
  // #4847 B3 (ejer-go 6/9): manager-klik-bonussen (tidl. bonusMult: 1.25) er
  // FJERNET. Alle hold trænes ens uanset om manageren selv klikker eller
  // assistenten kører sweepen — se spec §3.1/§3.2/§6 B3.
  noiseSpan: 0.15,          // ±15 % dagsform-støj, seeded pr. (rytter, dato)
  intensities: Object.freeze(["rest", "recovery", "easy", "normal", "hard"]),
  // Trætheds-belastning pr. intensitet (bruges af riderCondition.js, Task A5).
  // `recovery` (#3762) ligger MELLEM hvile og let: en aktiv restitutionsdag
  // trækker træthed ned, men langsommere end at holde helt fri. Det er den
  // eneste dagstype der både sænker træthed og giver vækst, og prisen for det
  // er at den sænker mindre end hvile.
  fatigueLoad: Object.freeze({ rest: -14, recovery: -8, easy: 4, normal: 9, hard: 16 }),
});

export const DEFAULT_PROGRAM = Object.freeze({ focus: "endurance", intensity: "normal" });

// #3459 D2 — race-profil → udviklings-relevante evner. Flyttet HERTIL fra
// backend/scripts/loebsdagsModelSimulation.js (var lokal duplikat i sim'en) så sim
// og produktionsmotor deler ÉN sandhed (ejer-mandat i spec'en, D2-afsnittet).
// Dokumenteret forslag (afledt af raceFatigue.js's 9 profiltyper + eksisterende
// TRAINING_FOCUSES-grupperinger, så mapningen "føles" som den trænings-fokus
// løbstypen mest ligner) — se sim-scriptets historik for den fulde begrundelse
// pr. profiltype.
export const RACE_PROFILE_ABILITY_MAP = Object.freeze({
  flat: ["flat", "sprint", "acceleration"],
  rolling: ["punch", "tempo", "endurance"],
  hilly: ["climbing", "punch", "tempo"],
  classic: ["punch", "durability", "positioning"],
  cobbles: ["cobblestone", "durability", "flat"],
  // #4105: grus traener de samme evner som brosten, men bytter `flat` ud med
  // `endurance` — grusklassikeren er laengere og mere nedslidende end brostenens.
  gravel: ["cobblestone", "durability", "endurance"],
  mountain: ["climbing", "endurance", "durability"],
  high_mountain: ["climbing", "endurance", "recovery", "durability"],
  itt: ["time_trial", "tempo"],
  // #4850 (spec-lobsdag-udbytte 24/9, arkitekt-forslag): den bakkede enkeltstart
  // manglede og faldt tilbage til `rolling` (punch/tempo/endurance), saa den
  // traenede ingen time_trial. Flaget race_day_development_enabled er off i
  // prod, saa ingen rytter har faaet udbytte fra den gamle fallback.
  itt_hilly: ["time_trial", "climbing", "tempo"],
  ttt: ["time_trial", "tactics", "positioning"],
});

// #3459 D2 — devMult-bånd (ejer-valgt 6/8): racing udvikler ~10-20% MERE end det
// pas det erstatter, kun i løbets relevante evner. Sim-valideret (G4) midtpunkt
// 1.15 — behold medmindre målinger mod ægte population siger andet (se PR-body
// G4-scorecard).
export const RACE_DEV_CONFIG = Object.freeze({ devMult: 1.15, devMultLo: 1.10, devMultHi: 1.20 });

// #1894: ryttere uden aktiv plan trænede tidligere ALTID DEFAULT_PROGRAM
// ("endurance") uanset ryttertype (44% af trup — fejludvikling for fx sprintere).
// primaryType er VALGFRI (bagudkompatibel) — udeladt/null falder tilbage til
// smartDefaultFocus(null) som giver "endurance" (samme adfærd som DEFAULT_PROGRAM.focus).
export function resolveProgram(plan, primaryType) {
  // "rest" er gyldig daglig intensitet, men indgår bevidst IKKE i training.js' sæson-validator
  // (sæson-stien kender kun easy/normal/hard; A7 håndterer API-validering).
  if (!plan || !plan.focus || !plan.intensity) {
    return { focus: smartDefaultFocus(primaryType), intensity: DEFAULT_PROGRAM.intensity };
  }
  return { focus: plan.focus, intensity: plan.intensity };
}

// Returnér vækst-fraktionen for en given alder fra L0's growthFractionByAge-tabel
// (array af { maxAge, frac } sorteret stigende på maxAge).
export function growthFractionForAge(age) {
  const table = PROGRESSION_CONFIG.growthFractionByAge;
  for (const row of table) {
    if (age <= row.maxAge) return row.frac;
  }
  return table[table.length - 1].frac;
}

// Multiplikator pr. evne: fokus-evner får intensitetens focusGrowthMult, resten offFocusMult.
// "rest" → 0 (ingen progress på hviledage).
//
// #3709 trin 4: `cfg` er VALGFRI og defaulter til den frosne TRAINING_CONFIG, så
// enhver eksisterende caller er bit-identisk. Den findes fordi spec §4.4 kræver en
// NEGATIV-TEST: kandidaten kørt med `offFocusMult` uændret på 0,97 SKAL fejle
// gaten, og uden en injicerbar config kunne den test kun køres ved at redigere en
// frossen konstant. En gate man ikke kan køre er ikke en gate.
export function abilityMult(ability, program, cfg = TRAINING_CONFIG) {
  if (program.intensity === "rest") return 0;
  // #4850 variant A: loebsdagens "pas" (raceDayYield.js) baerer sin egen
  // fokus-liste fra etapens profil i stedet for en session-noegle. Uden
  // `focusAbilities` er alt bit-identisk med foer.
  const focusAbilities = program.focusAbilities ?? TRAINING_FOCUSES[program.focus] ?? [];
  const inFocus = focusAbilities.includes(ability);
  // #3762 aktiv restitution: KUN sessionens egen evne rører sig. Uden denne gren
  // ville off-fokus-multiplikatoren give hele resten af kroppen en smule vækst
  // på en dag der er defineret ved at kroppen hviler.
  if (program.intensity === RECOVERY_INTENSITY) {
    return inFocus ? (cfg.focusGrowthMult[RECOVERY_INTENSITY] ?? 0) : 0;
  }
  // #4631: vægten pr. (fokus, evne) ganges KUN på fokus-evner. Den er 1,0 for
  // alle fokus der ikke står i FOCUS_ABILITY_WEIGHT, så enhver eksisterende plan
  // er bit-identisk. Off-fokus-evner rører den ikke: en session må ikke kunne
  // ændre hvad den IKKE træner.
  // #4850: `offFocus: false` slaar off-fokus-vaeksten fra (simuleringens S2).
  // Kun loebsdags-programmet saetter den; en almindelig plan har den aldrig.
  if (!inFocus && program.offFocus === false) return 0;
  return inFocus
    ? (cfg.focusGrowthMult[program.intensity] ?? 1) * programAbilityWeight(program, ability)
    : cfg.offFocusMult;
}

// #2216 A4 (Task 7): staff/facilityTier/riderLevel er VALGFRIE med sikre defaults
// (staff=null → staffTrainingBonus=1.0). Eksisterende callers, der ikke sender dem,
// får et staffBonus på præcis 1.0 → bit-identisk output (nul regression, bevist i test).
// #2437: academyRateMult er en MIDLERTIDIG interim-knap — akademi-raten kollapsede
// ~9x efter #2202 (sæson-loft sendt som caps i stedet for livstids-loftet, se issue).
// VALGFRI med sikker default 1.0 (bit-identisk, samme kontrakt som staff-parametrene
// ovenfor); dailyTrainingEngine.js sender den IKKE endnu — rør ingen prod-adfærd før
// ejeren har godkendt en model ud fra careerCurveSimulation.js.
// #3709 trin 4: `primaryType`/`secondaryType` er VALGFRIE med samme
// "udeladt = 1.0 = bit-identisk"-kontrakt som staff/facility/academy ovenfor.
// Udelades de, får evnen rolle-rate 1.0 — altså den gap-proportionale model fra
// før trin 4. Det er BEVIDST: harnesses og fixtures der måler noget andet end
// rolleklasser skal kunne køre uden at kende rytterens anlæg, og produktionens
// sti (dailyTrainingEngine.js) sender dem altid.
// #4846 (fase B2): `budgetDivisor` er VALGFRI med samme "udeladt = bit-identisk"-
// kontrakt som staff/facility/academy ovenfor. Udeladt/ugyldig ⇒ cfg.daysPerSeason,
// altsaa praecis dagens model. Sat ⇒ kalibreret deler for en anden tick-kadence.
// Gate G1 kraever at T/D er konstant naar T (ticks pr. sæson) skifter; formlen og
// tallene staar i trainingRaceDayTick.js (raceDayBudgetDivisor). Siden #6711 er D
// forankret i loebsdage pr. DATO og dermed ens for alle saesoner: udbyttet pr. loebsdag
// afhaenger ikke af hvor mange loebsdage saesonen har.
// #4851 (fase A1): `riderQualityMult` er VALGFRI med samme "udeladt =
// bit-identisk"-kontrakt som staff/facility/academy/budgetDivisor ovenfor.
// Udeladt/null ⇒ den gamle inline-kaede (conditionMult × youthMultiplier ×
// youthRateForPotential × noise × facilityMult), tegn for tegn uaendret.
// Sat ⇒ rytter-leddet kommer fra TRAENINGSSCOREN (trainingScore.js), som
// ejer-beslutning 4 (6/9) kraever: scoren beregnes FOERST, og udviklingen
// udledes AF den. `staffTrainingBonus` bliver pr. evne i begge grene — den er
// dimension×niveau-specifik og maa ikke kollapse til ét rytter-tal i udbyttet.
export function dailyAbilityDelta({
  ability, current, cap, age, program, conditionMult, noise, potentiale,
  staff = null, facilityTier = null, riderLevel = null, academyRateMult = 1.0,
  primaryType = null, secondaryType = null, trainingCfg = TRAINING_CONFIG,
  budgetDivisor = null, riderQualityMult = null,
  // #3564: validerede kurve B-params (developmentCurveB.ts). Udeladt/null = dagens model, bit-identisk.
  curveB = null,
  developmentXp = null, // #6110: validerede XP-params (developmentXpFlag.ts). Udeladt/null = dagens model, bit-identisk.
  xpYieldMult = 1, // #6110: loebsdagens tillaeg for evnen, kun i XP-grenen (laegges oven paa loebsdags-gulvet)
}) {
  // #6110: XP-modellen giver XP (ikke en andel af et point) og kender intet loft (B4).
  if (developmentXp) return developmentXpAbilityDelta({ ability, age, potentiale, program, primaryType, secondaryType, staff, facilityTier, riderLevel, academyRateMult, trainingCfg, budgetDivisor, yieldMult: xpYieldMult }, developmentXp);
  const gap = Math.max(0, (cap ?? current) - current);
  if (gap === 0) return 0;
  const mult = abilityMult(ability, program, trainingCfg);
  if (mult === 0) return 0;
  const cfg = DAILY_TRAINING_CONFIG;
  const divisor = Number.isFinite(budgetDivisor) && budgetDivisor > 0 ? budgetDivisor : cfg.daysPerSeason;
  const base = curveB
    ? curveBBase({ current, cap, age, divisor, potentiale }, curveB)
    : (gap * growthFractionForAge(age) * cfg.dailyBudgetBoost) / divisor;
  // ── DEN ANDEN KNAP (#3709 trin 4, spec §2.2) ──────────────────────────────
  // Indtil nu satte loftet både hvor højt en evne kunne komme OG hvor hurtigt,
  // fordi `base` er gap-proportional. Rolle-raten er den knap der skiller de to
  // ad: en signatur-evne lukker sit gap 9x hurtigere end en svaghed (0,45 mod
  // 0,05), uden at nogen af dem har fået et andet loft af den grund.
  // Udeladt type ⇒ 1.0 ⇒ præcis den gamle model (se docblokken ovenfor).
  const baseRoleRate = primaryType == null
    ? 1
    : roleRateFactor(primaryType, secondaryType, ability);
  // ── PRISEN FOR EN FÆRDIGHEDSDAG (#3762, ejer-besluttet 14/8) ──────────────
  // En færdighedsdag træner ALTID til håndværks-raten, også når evnen er
  // rytterens signatur. Uden loftet er en lavbelastnings-færdighedsdag strengt
  // bedre end en hård dag for de to roller hvor færdigheds-evner bærer
  // halvdelen af ratingen: målt på en ægte baroudeur (aggression 4 af 12 i hans
  // opskrift, og hans egen signatur-evne) gav en løbslære-dag 211 ratingpoint
  // pr. dag mod 192 for hans bedste lange tur og 147 for intervaller. Med
  // loftet falder den til 145, og den lange tur er hans bedste dag igen.
  // Færdighedsdagen bliver dermed et VALG, ikke et genvejstræk.
  const roleRate = dayTypeForProgram(program) === "skill"
    ? Math.min(baseRoleRate, ROLE_CLASS_RATE.haandvaerk)
    : baseRoleRate;
  // Staff-trænings-bonus (dimension×niveau): ét ekstra multiplikator-led SIDST i kæden,
  // efter noise (#4847 B3: manager-klik-bonussen, cfg.bonusMult, er fjernet herfra).
  // ≥ 1.0 og = 1.0 uden staff, så rækkefølgen er ligegyldig for regression men
  // dokumenteres eksplicit for læsbarhed. staffBonus skalerer KUN denne daglige
  // delta — cap-loopet i dailyTrainingEngine.js klipper stadig hver evne ved
  // ability_caps, så et cap kan ALDRIG udvides af den.
  const staffBonus = staffTrainingBonus({ facilityTier, staff, ability, riderLevel });
  // Plan B (#1441): facilitets-MAGNITUDE (spec §2.1) — samme effectiveBonus som Klub-UI'et
  // viser. facilityTier null/0 → PRÆCIS 1.0 (nul regression for hold uden faciliteter).
  const facilityMult = facilityTrainingMultiplier({ facilityTier, staff });
  // #4851: score-stien. Den gamle gren nedenfor staar UROERT tegn for tegn, saa
  // enhver caller der ikke sender `riderQualityMult` er bit-identisk.
  if (Number.isFinite(riderQualityMult) && riderQualityMult >= 0) {
    return base * mult * roleRate * riderQualityMult
      * staffBonus * academyRateMult;
  }
  // academyRateMult (#2437) ganges SIDST i kæden — samme "ekstra multiplikator-led,
  // default 1.0" kontrakt som staffBonus/facilityMult. Interim-knap: ingen kalder i
  // dagens prod sender den, så udeladt = uændret adfærd.
  return base * mult * roleRate * conditionMult * (curveB ? 1 : youthMultiplier(age)) * youthRateForPotential(potentiale)
    * noise * staffBonus * facilityMult * academyRateMult;
}

// #2082/#1938 (ejer-godkendt 5/7): sæson-budget-loft for akademi-alder — det EFFEKTIVE
// loft for daglige ticks i indeværende sæson, IKKE livstids-loftet direkte. Væksten
// mætter dermed ved sæsonens andel af gappet uanset hvor mange dage sæsonen varer
// (sæsonlængde er ikke en fast konstant, jf. issue-diskussion — S1 var stadig åben
// efter 57+ dage). seasonStartAbilities er en snapshot taget ved sæsonens første tick.
export function computeAcademySeasonCeiling({ seasonStartAbilities, lifetimeCaps, frac }) {
  const ceiling = {};
  for (const ability of VISIBLE_ABILITIES) {
    const cur = seasonStartAbilities?.[ability];
    if (cur == null) continue;
    const life = lifetimeCaps?.[ability] ?? cur;
    const gap = Math.max(0, life - cur);
    ceiling[ability] = cur + gap * frac;
  }
  return ceiling;
}

// #4750 (ejer-beslutning 6/9): hvor meget af baren der gemmes efter bar-loopet.
// Loopet stopper af tre grunde: baren er under 1, evnens loft (potentiale eller
// 99) er naaet, eller dagsloftet (hardDailyCap, +1 pr. loebsdag) er brugt op.
// KUN den sidste gemmer resten uklippet til naeste tick — ellers mistede en rytter
// hvis fremdrift oversteg loftet point hver gang det bandt (fundet i #4801). Naar
// evnens eget loft binder, klippes der som altid (#5275/#5351): der er intet
// naeste point at bære fremdriften hen til. Uden hardDailyCap er dailyCeiling
// Infinity, saa den foerste gren er uopnaaelig og adfaerden bit-identisk.
function settleProgressBar({ bar, gained, current, cap, dailyCeiling }) {
  const dailyCeilingBound = bar >= 1
    && gained >= dailyCeiling
    && current + gained < Math.min(99, cap ?? 99);
  return dailyCeilingBound ? bar : Math.min(bar, 0.999);
}

// Ét dags-tick for én rytter. Muterer ikke input. Returnerer nye abilities/progress + rapportfelter.
// caps er PÅKRÆVET: manglende evne-nøgle ⇒ nul vækst for den evne (konservativt, jf. L0's lazy-caps).
// hardDailyCap (valgfri, #2082/#1938): maks antal hele point én evne må stige pr. dag —
// sikkerhedsnet mod enkelt-dags-spikes. Udeladt/null = ingen ekstra grænse (uændret adfærd).
// #4750: binder loftet, bæres resten af baren videre til næste tick (settleProgressBar),
// så progress kan her overstige 1 — det er udskudt fremdrift, ikke en fejl.
// #2216 A4 (Task 7): staff/facilityTier/riderLevel er VALGFRIE med sikre defaults, så
// eksisterende callers (uden staff) får bit-identisk adfærd. Trænings-motoren
// (dailyTrainingEngine.js) sender dem videre til dailyAbilityDelta pr. evne.
// #2437: academyRateMult sendes bare videre til dailyAbilityDelta pr. evne — samme
// midlertidige interim-knap, samme sikre default 1.0 (se kommentar ved dailyAbilityDelta).
// #4846 (fase B2, arkitekt-beslutning A3): `tickSeedKey` er VALGFRI og defaulter til
// `dateStr`, saa enhver eksisterende caller er bit-identisk. Med loebsdagen som
// tick-enhed sendes `${seasonId}#gd${gameDay}` i stedet — ellers ville tre loebsdage
// paa samme kalenderdato give tre IDENTISKE stoej-udfald (spec §3.2).
export function applyDailyTick({
  riderId, dateStr, age, abilities, caps, progress, program, conditionMult, potentiale, hardDailyCap,
  staff = null, facilityTier = null, riderLevel = null, academyRateMult = 1.0,
  primaryType = null, secondaryType = null, trainingCfg = TRAINING_CONFIG,
  tickSeedKey = null, budgetDivisor = null,
  // #4851: score-konfigurationen er injicerbar af samme grund som `trainingCfg`
  // ovenfor (#3709 trin 4): gate G1 kraever en FOER/EFTER-maaling, og "foer" er
  // koblingen med gamma = 0. En gate man ikke kan koere er ikke en gate.
  scoreCfg = TRAINING_SCORE_CONFIG,
  curveB = null, // #3564: sendes uændret videre til dailyAbilityDelta
  curveBTransition = null, // #7382: { weight, abilities } (rytterens, låst på tændingsdagen). Udeladt = kurve B fuldt.
  // #6950: Udviklingsscore B ({ score, devMult, kind, offFocusDevMult? }, developmentScoreWiring.js) og
  // catch-up via loeb ({ evne: multiplikator }, raceCatchUpWiring.js). Udeladt = bit-identisk.
  developmentScore = null, abilityYieldMult = null,
  developmentXp = null, // #6110: XP-modellen erstatter evne-loopet. Udeladt/null = bit-identisk.
  trainNowBonus = false,
  // #6110 R15b: { profileType, catalogV3 } fra withRaceDayRoleYieldXp, kun under XP. Laeses kun i XP-grenen.
  xpRaceDayFit = null,
  // #6110 R16 (ejervalg 16/11): evnens point tidligere paa datoen og taendingsnattens undtagelse. Kun XP.
  xpDateUsedGains = null, xpStoredBarPayout = false,
  // #6110 tændingsliste pkt. 2: bjælken ved datoens start og point betalt fra den (bar_paid). Kun XP.
  xpDateStart = null,
  // #6110 G3a (#8520): potentialet P (riders.talent_ceiling) og datoens traethed til afstanden og traetheden. Kun XP.
  xpRider = null,
}) {
  const cfg = DAILY_TRAINING_CONFIG;
  const trainNowBonusFactor = trainNowBonus === true && program?.intensity !== 'rest'
    && program?.focus !== XP_RACE_DAY_FOCUS ? TRAIN_NOW_BONUS_FACTOR : 1;
  const seedScope = tickSeedKey ?? dateStr;
  // #4987: seededUnitMixed (avalanche-finaliseret), IKKE rå seededUnit — rå FNV-1a
  // blandede for lidt når kun dato-halen skiftede, så samme rytter sad fast i
  // samme tredjedel af [0,1) i ugevis (25 % af ryttere med 0 "over"-dage/30 dage).
  const noise = 1 - cfg.noiseSpan + 2 * cfg.noiseSpan * seededUnitMixed(`dtick:${riderId}:${seedScope}`);
  const nextAbilities = { ...abilities };
  const nextProgress = { ...(progress ?? {}) };
  const gains = {};
  let score = 0;

  // ── #4851: SCOREN BEREGNES FOERST, delta'en udledes af den ─────────────────
  // Ejer-beslutning 4 (6/9) vender kausalretningen om. `trainingScore` er
  // cap-uafhaengig (ingen af dens faktorer kender `caps`), saa en rytter paa
  // loftet kan ikke laengere faa 0 efter et perfekt pas — spec §4.1, gate G4.
  // null paa hviledage (ingen kvalitet at maale) ⇒ rytter-leddet falder tilbage
  // til den gamle inline-kaede, og alle deltaer er alligevel 0.
  const scoreInput = {
    program, age, potentiale, conditionMult, noise,
    staff, facilityTier, riderLevel, primaryType, secondaryType, trainingCfg,
  };
  const trainingScore = computeTrainingScore(scoreInput, scoreCfg);
  // #3564: under kurve B driver en alders-neutral score udviklingen (alder er ikke
  // en turbo, kun belastningsevne). Den viste score er uaendret.
  const riderQualityMult = (curveB ? computeTrainingScore({ ...scoreInput, age: null }, scoreCfg) : trainingScore)
    ?.deltaQualityMult ?? null;
  // #6950: under Udviklingsscore B er devMult rytter-leddet (S22), og traeneren staar i
  // scoren, saa han ganges ikke ogsaa pr. evne (staff null = bonus 1). Under kurve B
  // erstatter scoren ogsaa kurvens alders-neutrale traeningsscore: kurven = hvor meget,
  // scoren = dagens kvalitetsled.
  const scoreB = trainingScore && Number.isFinite(developmentScore?.devMult) && developmentScore.devMult >= 0
    ? developmentScore : null;
  // Intensiteten staar ogsaa i scoren; abilityMult beholder kun fordelingen over evnerne.
  // Kun fokus-evner baerer intensitetens multiplikator (off-fokus har sin faste), saa kun de normaliseres.
  const scoreBGrowth = scoreB ? Number(trainingCfg.focusGrowthMult?.[program?.intensity]) : NaN;
  const scoreBScale = Number.isFinite(scoreBGrowth) && scoreBGrowth > 0 ? 1 / scoreBGrowth : 1;
  const scoreBFocus = scoreB ? (program?.focusAbilities ?? TRAINING_FOCUSES[program?.focus] ?? []) : null;
  // Loebsdag: loebets tillaeg kun i etapens profil-evner; off-fokus faar basis (offFocusDevMult).
  const scoreBOffFocusMult = Number.isFinite(scoreB?.offFocusDevMult) && scoreB.offFocusDevMult >= 0 ? scoreB.offFocusDevMult : scoreB?.devMult;
  // #6110: XP-grenen. Scoren og stoejen ovenfor er uaendrede; loebsdagens tillaeg ganges paa XP'en.
  // Dagsvariationen (spec §5.2, ejer 7/11) er pr. (rytter, DATO), ikke pr. tick-seed: alle
  // ticks paa en dato deler den, ogsaa paa loebsdags-aksen. Uden variationsfelter er den 1.
  if (developmentXp) {
    const xpVariation = developmentXpDayVariation({ riderId, dateStr }, developmentXp.variation);
    // #6110: den gamle regel om +1 pr. loebsdag (hardDailyCap) gaelder kun dagens model.
    // Under XP er der ingen grænse pr. dato (G3a, #8520); afstanden til P og traetheden ganges paa i developmentXpTick.
    const dayXpFor = (ability) => dailyAbilityDelta({ ability, age, program, potentiale, staff, facilityTier, riderLevel, academyRateMult, primaryType, secondaryType, trainingCfg, budgetDivisor, developmentXp,
      xpYieldMult: abilityYieldMult?.[ability] > 0 ? abilityYieldMult[ability] : 1 });
    // #6110 R15b (ejer 13/11): paa en etape, der passer rytterens primaere type, loeftes
    // loebsdagen op til hans bedste haarde pas. Foer udsvinget, saa loeftet faar dagens udsving.
    const raceFitDay = xpRaceDayFit ? developmentXpRaceFitFloor({
      day: Object.fromEntries(VISIBLE_ABILITIES.filter((a) => Number.isFinite(Number(abilities?.[a] ?? 0))).map((a) => [a, dayXpFor(a)])),
      program, fit: xpRaceDayFit, academyRateMult,
      rider: { age, potentiale, primaryType, secondaryType, staff, facilityTier, riderLevel, trainingCfg, budgetDivisor },
    }, developmentXp) : null;
    const raceDayXpMultiplier = program?.focus === XP_RACE_DAY_FOCUS ? developmentXp.raceDayXpMultiplier ?? 1 : 1;
    return { ...developmentXpTick({ abilities, progress, dateUsedGains: xpDateUsedGains, storedBarPayout: xpStoredBarPayout === true, dateStart: xpDateStart,
      rider: { age, potentiale, ...(xpRider ?? {}) }, xpFor: (ability) => (raceFitDay ? raceFitDay[ability] ?? 0 : dayXpFor(ability))
        * trainNowBonusFactor * xpVariation * raceDayXpMultiplier }, developmentXp),
    trainingScore, noise, status: noise > 1.05 ? "over" : noise < 0.95 ? "under" : "normal" };
  }

  for (const ability of VISIBLE_ABILITIES) {
    const current = Number(nextAbilities[ability] ?? 0);
    if (!Number.isFinite(current)) continue; // korrupt input må ikke forgifte score/progress
    const scoreBInFocus = scoreBFocus?.includes(ability) ?? false;
    const deltaArgs = {
      ability, current, cap: caps?.[ability], age, program, conditionMult, noise, potentiale,
      staff: scoreB ? null : staff, facilityTier: scoreB ? null : facilityTier, riderLevel, academyRateMult, primaryType, secondaryType, trainingCfg,
      budgetDivisor, riderQualityMult: scoreB ? (scoreBInFocus ? scoreB.devMult : scoreBOffFocusMult) : riderQualityMult, curveB,
    };
    // #7382: evner over det bløde loft på tændingsdagen glider fra den gamle model (alders-score) til kurve B.
    const tickDelta = curveB && curveBTransition ? blendCurveBTransition({
      ability, curveBDelta: dailyAbilityDelta(deltaArgs), transition: curveBTransition,
      oldDelta: () => dailyAbilityDelta({ ...deltaArgs, curveB: null, riderQualityMult: scoreB ? deltaArgs.riderQualityMult : trainingScore?.deltaQualityMult ?? null }),
    }) : dailyAbilityDelta(deltaArgs);
    const rawDelta = (scoreBInFocus ? tickDelta * scoreBScale : tickDelta)
      * trainNowBonusFactor;
    // #6950: catch-up-tillaegget ganges paa delta'en, uden for scorekoblingen (del 2 §5).
    const delta = abilityYieldMult?.[ability] > 0 ? rawDelta * abilityYieldMult[ability] : rawDelta;
    if (delta <= 0) continue;
    score += delta;
    let bar = Number(nextProgress[ability] ?? 0) + delta;
    const dailyCeiling = Number.isFinite(hardDailyCap) ? hardDailyCap : Infinity;
    while (
      bar >= 1
      && (gains[ability] ?? 0) < dailyCeiling
      && current + (gains[ability] ?? 0) < Math.min(99, caps?.[ability] ?? 99)
    ) {
      bar -= 1;
      gains[ability] = (gains[ability] ?? 0) + 1;
    }
    if (gains[ability]) nextAbilities[ability] = current + gains[ability];
    nextProgress[ability] = settleProgressBar({
      bar, gained: gains[ability] ?? 0, current, cap: caps?.[ability], dailyCeiling,
    });
  }

  return {
    abilities: nextAbilities,
    progress: nextProgress,
    gains,
    // `score` er fortsat KVITTERINGEN (summen af raa evne-deltaer) — den er
    // rapport-feltet frontend allerede laeser. Det NYE tal er `trainingScore`.
    score: Math.round(score * 100) / 100,
    // #4851: passets kvalitet 1-99 + faktorerne bag. null paa hviledage.
    // #6950: under Udviklingsscore B er tallet scorens, og ingen bidrag gemmes (S10).
    trainingScore: scoreB ? { ...trainingScore, score: scoreB.score, contributions: null } : trainingScore,
    noise,
    status: noise > 1.05 ? "over" : noise < 0.95 ? "under" : "normal",
  };
}

// #3459 D2 — søster-funktion til applyDailyTick ovenfor. Ren funktion, ingen DB.
// Kaldt fra dailyTrainingEngine.js's per-rytter-loop i den gren hvor D1-gaten
// (race_day_engine_enabled on + racedToday) fanger racede ryttere — GENSIDIGT
// UDELUKKENDE med applyDailyTick i samme loop (enten-eller, aldrig begge for
// samme rytter samme dag), så dobbelt-kredit er umulig by construction.
//
// Model (ejer-beslutning 6/8, docs/superpowers/specs/2026-08-06-loebsdags-model-design.md
// D2): "det erstattede pas" beregnes NØJAGTIGT som en normal træningsdag ville
// (samme program/conditionMult/staff/facility/academy-kæde, via
// dailyAbilityDelta, summeret over ALLE VISIBLE_ABILITIES — modsat sim'ens
// bevidst forenklede "gap=1"-enhedsmodel). devMult (RACE_DEV_CONFIG, 1.10-1.20,
// default 1.15) ganges på DENNE sum, og resultatet omfordeles JÆVNT over KUN
// løbsprofilens relevante evner (RACE_PROFILE_ABILITY_MAP, fallback 'rolling'
// for ukendt profil — samme fallback-semantik som raceFatigue.js's
// raceFatigueLoad). Evner allerede på cap springes over (budgettet for dén evne
// går tabt, omfordeles IKKE til de andre relevante evner — samme "hver evne
// står for sig selv"-semantik som applyDailyTick's per-ability gap-model).
//
// Returnerer SAMME kontrakt som applyDailyTick ({abilities, gains, progress,
// score, noise, status}) — skrivestien i dailyTrainingEngine.js (abilityPatch/
// gainsDetail/historyRows) er blind for kilden.
export function applyRaceDevelopmentTick({
  riderId, dateStr, age, abilities, caps, progress, program, conditionMult, potentiale, hardDailyCap,
  staff = null, facilityTier = null, riderLevel = null, academyRateMult = 1.0,
  primaryType = null, secondaryType = null,
  profileType, devMult = RACE_DEV_CONFIG.devMult,
  // #4846 (fase B2): samme valgfrie kontrakt som applyDailyTick ovenfor — udeladt
  // ⇒ dato-seed og cfg.daysPerSeason ⇒ bit-identisk med foer.
  tickSeedKey = null, budgetDivisor = null,
  // #4632 (loebsdagens intention, Model C punkt 3): dagens intention for netop
  // denne rytter paa netop denne etape (race_stage_roles.effort / race_team_
  // orders.riders[].effort). Kald-stedet i dailyTrainingEngine.js
  // sender kun et effort naar race_day_development_enabled (D2) er on.
  // Udeladt/null/ukendt vaerdi =>
  // effortDevelopmentMultiplier() giver 1.0 => BIT-IDENTISK med foer #4632.
  effort = null,
  curveB = null, // #3564: samme kontrakt som applyDailyTick
}) {
  const cfg = DAILY_TRAINING_CONFIG;
  // Egen seed-namespace ("rtick" vs. "dtick") — samme (rider,dato)-par kan ALDRIG
  // ramme begge stier samme dag (gensidigt udelukkende), men et separat namespace
  // holder de to tick-typers noise uafhængige for læsbarhed/fremtidssikring.
  // #4987: samme mixer-fix som applyDailyTick ovenfor (avalanche-finaliseret seed).
  const noise = 1 - cfg.noiseSpan + 2 * cfg.noiseSpan * seededUnitMixed(`rtick:${riderId}:${tickSeedKey ?? dateStr}`);
  const nextAbilities = { ...abilities };
  const nextProgress = { ...(progress ?? {}) };
  const gains = {};

  // "Det erstattede pas": sum af dailyAbilityDelta over ALLE VISIBLE_ABILITIES med
  // rytterens FAKTISKE program (resolveProgram + dagens intensitets-opløsning) —
  // samme faktor-kæde en normal træningsdag ville brugt.
  // #4851: "det erstattede pas" beregnes med SAMME score-kobling som en normal
  // traeningsdag — ellers ville en loebsdag og en traeningsdag for samme rytter
  // bruge to forskellige delta-modeller. Selve TALLET vises ikke paa loebsdage
  // (fladen skriver "loeb", spec §4.4), men det driver udviklingen.
  const scoreInput = {
    program, age, potentiale, conditionMult, noise,
    staff, facilityTier, riderLevel, primaryType, secondaryType,
  };
  const trainingScore = computeTrainingScore(scoreInput);
  // #3564: samme alders-neutrale udviklings-score som applyDailyTick under kurve B.
  const riderQualityMult = (curveB ? computeTrainingScore({ ...scoreInput, age: null }) : trainingScore)
    ?.deltaQualityMult ?? null;

  let replacedTotal = 0;
  for (const ability of VISIBLE_ABILITIES) {
    const current = Number(abilities[ability] ?? 0);
    if (!Number.isFinite(current)) continue;
    replacedTotal += dailyAbilityDelta({
      ability, current, cap: caps?.[ability], age, program, conditionMult, noise, potentiale,
      staff, facilityTier, riderLevel, academyRateMult, primaryType, secondaryType,
      budgetDivisor, riderQualityMult, curveB,
    });
  }

  const relevant = RACE_PROFILE_ABILITY_MAP[profileType] ?? RACE_PROFILE_ABILITY_MAP.rolling ?? [];
  // #4632: intentionen skalerer loebsdagens udbytte (grupetto lavest, all_out
  // hoejest) OVEN PAA devMult. Uden den ville valget vaere ligegyldigt for
  // progression — spec §2 "SKAL paavirke", princip B. Multiplikatoren er > 0 og
  // aendrer aldrig fortegn, saa devTotal forbliver ikke-negativ naar
  // replacedTotal er det.
  const devTotal = replacedTotal * devMult * effortDevelopmentMultiplier(effort);
  const perAbility = relevant.length > 0 ? devTotal / relevant.length : 0;
  const dailyCeiling = Number.isFinite(hardDailyCap) ? hardDailyCap : Infinity;

  let score = 0;
  for (const ability of relevant) {
    if (perAbility <= 0) continue;
    const current = Number(nextAbilities[ability] ?? 0);
    if (!Number.isFinite(current)) continue;
    const cap = caps?.[ability];
    if (cap != null && current >= cap) continue; // på cap — intet at vinde, budget tabes (ikke omfordelt)
    // #3564: under kurve B gælder det bløde loft også her, som i dailyAbilityDelta
    // (uden hårdt loft giver curveBBase 0). #7316: ingen mur. Over det bløde loft
    // får evnen samme lille, aftagende restfart som på en træningsdag
    // (curveBCapSoftness), og først det hårde loft stopper den.
    if (curveB && cap == null) continue;
    const softCeiling = curveB ? curveBSoftCeiling(cap, potentiale, curveB) : Infinity;
    const share = current >= softCeiling ? perAbility * curveBCapSoftness(current, softCeiling, curveB, cap) : perAbility;
    if (!(share > 0)) continue;
    score += share;
    let bar = Number(nextProgress[ability] ?? 0) + share;
    while (
      bar >= 1
      && (gains[ability] ?? 0) < dailyCeiling
      && current + (gains[ability] ?? 0) < Math.min(99, cap ?? 99)
    ) {
      bar -= 1;
      gains[ability] = (gains[ability] ?? 0) + 1;
    }
    if (gains[ability]) nextAbilities[ability] = current + gains[ability];
    nextProgress[ability] = settleProgressBar({
      bar, gained: gains[ability] ?? 0, current, cap, dailyCeiling,
    });
  }

  return {
    abilities: nextAbilities,
    progress: nextProgress,
    gains,
    score: Math.round(score * 100) / 100,
    // #4851: beregnet, men fladen viser "loeb" i stedet for tallet (spec §4.4).
    // Om en loebsdag SKAL have et tal paa samme skala er et AABENT punkt (§5).
    trainingScore,
    noise,
    status: noise > 1.05 ? "over" : noise < 0.95 ? "under" : "normal",
  };
}
