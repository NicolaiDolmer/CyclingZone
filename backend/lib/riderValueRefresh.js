// #1364 — base_value følger udviklede evner (Model 1, objektiv rating).
// recomputeRiderValue: ren kæde (typer → base_value), samme som relaunch-backfill
// + fictionalPopulationPreview. refreshChangedRiderValues: genberegn alle, skriv
// kun de ændrede (ingen daglig churn). base_value afrundes (INTEGER-kolonne).
//
// #2594 CUTOVER: modellen er nu v4 (karriere-NPV, riderValuationModelV4.json).
// v4 kræver alder + potentiale (fremskriver karrieren), så sweepen henter
// birthdate/potentiale og en aktiv sæson. Sweepen skriver desuden
// current_production_value (sæson-0-leddet) — løn-basen (#2428 løn-decoupling).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { readAll } from "./readAll.ts";
import { resolveRiderTypes } from "./riderTypes.js";
import { selectTypesBaseline } from "./riderTypesBaselineSelect.js";
import { predictBaseValue, VALUATION_ABILITY_COLUMNS } from "./riderValuation.js";
import { currentProductionValue } from "./riderCareerNpv.js";
import { ageForSeason } from "./riderProgressionEngine.js";
import {
  DEFAULT_VALUATION_MODEL_ID,
  loadProductionValueModelStrict,
  loadValuationModelById,
  loadValuationModelStrict,
} from "./riderValuationModelSelect.js";
import { isTypefreeModel, valueTypefree } from "./valuationTypefree/typefreeValuation.js";
// #7560: bedste-rolle-reglen og fødsels-cachen bor i riderBestRoleCache.js, så
// starter-squad-allokeringen kan skrive cachen uden at trække hele værdi-kæden med.
// Re-eksporteret her, så eksisterende importører er uændrede.
import { bestRoleForAbilities, writeBestRoleCacheForRiders, writeRiderPatches } from "./riderBestRoleCache.js";
export { bestRoleForAbilities, writeBestRoleCacheForRiders };

const __dirname = dirname(fileURLToPath(import.meta.url));
const TYPES_BASELINE_PATH = join(__dirname, "./riderTypesBaseline.json");
// #3570: unge (< 22 år) klassificeres mod DENNE baseline — se riderTypesBaselineSelect.js.
const TYPES_BASELINE_YOUTH_PATH = join(__dirname, "./riderTypesBaselineYouth.json");
const noop = () => {};

// riderRow skal bære age + potentiale (v4-krav); mangler age → begge værdier null
// (rytteren springes over i sweepen — samme kontrakt som manglende abilities).
//
// #3325: typen klassificeres mod ability_caps (POTENTIALE — stabil hele karrieren),
// IKKE mod de live `abilities` der bruges til selve værdisætningen. `typeAbilities`
// er derfor et separat, eksplicit argument — falder tilbage til `abilities` KUN hvis
// caps ikke er givet (fx en rytter der endnu ikke har fået caps deriveret; degraderer
// til den gamle live-baserede klassifikation for den ene rytter frem for at kaste).
// #3570: youthBaseline (opts) er OPT-IN og BAGUDKOMPATIBEL — udeladt/null ⇒
// funktionen bruger `baseline` for ALLE aldre, PRÆCIS som før #3570 (ingen
// eksisterende caller/test ændrer adfærd uden eksplicit at sende den med).
// Når den sendes med, vælges den for ryttere med riderRow.age < 22 (se
// riderTypesBaselineSelect.js). age skal være sæson-alder (ageForSeason) —
// samme konvention som resten af værdi-kæden.
// #5443 (ejer-beslutning 2, 20/9 aften): `productionModel` er modellen
// LØNGRUNDLAGET (current_production_value) regnes med. Udeladt/null ⇒ samme
// model som prisen, PRÆCIS som før denne parameter fandtes — så enhver
// eksisterende caller (tests, harnesses, tørkørsler) er bit-identisk.
// Sendes den med, vælger prisen og løngrundlaget model hver for sig, og en
// v5-pris kan gå live mens lønnen bliver stående på v4.
//
// #5497 v3 (25/9): er `model` den typefri model (nøgle `v6`), regnes PRISEN af
// valueTypefree (typefri grundværdi, elitepræmie på trin `phaseStep` 0-4,
// markeds-fittet fra model.market_fit eller opts.market). Typen læses ikke af
// prisen; primary/secondary klassificeres stadig til visning som før.
// LØNGRUNDLAGET følger aldrig v6: uden en eksplicit productionModel falder det
// tilbage til v4 (ikke til prisens model som for v4/v5). Intet i stien kigger
// på team_id — menneskeholds ryttere regnes præcis som alle andre.
// v4/v5 er bit-identiske med før; de ekstra opts ignoreres for dem.
// Trin-tælleren (#5497): udeladt phaseStep ⇒ modellens current_phase_step
// (loaderen lægger app_config-trinnet på), ellers 0. Et eksplicit phaseStep
// vinder altid — søndagskørslen sender nøgle + 1, den ekstraordinære kørsel 0.
export function recomputeRiderValue(riderRow, abilities, baseline, model, { typeAbilities, youthBaseline, productionModel, phaseStep, market, freezeProductionValue = false } = {}) {
  const typeSource = (typeAbilities && Object.keys(typeAbilities).length > 0) ? typeAbilities : abilities;
  const typeModel = selectTypesBaseline(riderRow?.age, baseline, youthBaseline);
  // #3570 (ejer-beslutning 10/8): bærer rytteren et PERSISTERET anlæg
  // (riders.archetype_draw), er DET identiteten — nattens sweep omdøber ham ikke.
  // Det var her løkken lukkede sig: caps blev formet af typen (dailyTrainingEngine)
  // og typen udledt af de samme caps her, hver nat. Se resolveRiderTypes.
  // Ryttere uden draw klassificeres præcis som før — bit-identisk.
  const { primary, secondary } = resolveRiderTypes(riderRow?.archetype_draw, typeSource, typeModel);
  // #3345: primary_type/secondary_type overskrives ALTID med den friske
  // klassifikation ovenfor (de må frit reklassificeres — #3325/#3343). Bemærk at
  // valuation_type IKKE overskrives her — den flyder ureguleret igennem fra
  // riderRow via spreadet, så predictBaseValue/currentProductionValue (som læser
  // valuation_type FØR primary_type, se riderValuation.js) fortsætter med at bruge
  // den FROSNE type. Mangler riderRow.valuation_type helt (fixtures/tests/en
  // rytter uden det felt), falder value-funktionerne selv tilbage til
  // withType.primary_type (den friske type ovenfor) — uændret adfærd.
  const withType = { ...riderRow, primary_type: primary.key, secondary_type: secondary.key };
  if (isTypefreeModel(model)) {
    const tf = valueTypefree(withType, abilities, model, { phaseStep, market });
    const cpv = freezeProductionValue ? riderRow.current_production_value
      : currentProductionValue(withType, abilities, productionModel || loadValuationModelById(DEFAULT_VALUATION_MODEL_ID));
    return {
      primary_type: primary.key,
      secondary_type: secondary.key,
      base_value: tf.value,
      current_production_value: cpv == null ? null : Math.round(cpv),
      // Kun for v6: nedbrydningen admin-forhåndsvisningen (#5686) kan vise.
      valuation_components: {
        model_id: model.model_id,
        base: tf.base,
        market_factor: tf.market_factor,
        market_applied: tf.market_applied,
        phase_step: tf.phase_step,
        phase_factor: tf.phase_factor,
      },
    };
  }
  const raw = predictBaseValue(withType, abilities, model);
  const cpv = freezeProductionValue ? riderRow.current_production_value
    : currentProductionValue(withType, abilities, productionModel || model);
  return {
    primary_type: primary.key,
    secondary_type: secondary.key,
    base_value: raw == null ? null : Math.round(raw),
    current_production_value: cpv == null ? null : Math.round(cpv),
  };
}

// Ren diff: returnér KUN ryttere hvor base_value, current_production_value eller
// type ændrede sig. capsByRider er valgfri (bagudkompatibel) — udeladt/tom Map ⇒
// recomputeRiderValue falder tilbage til abilities for typen (se ovenfor).
// #5497: phaseStep (valgfri) videresendes til recomputeRiderValue; kun v6 læser den.
// #5443 (v6-kørslen): freezeProductionValue=true lader current_production_value
// URØRT — kolonnen hverken sammenlignes eller skrives. Den ekstraordinære
// kørsel bruger det, så løngrundlaget beviseligt ikke flytter sig (runbookens
// post-verify: 0 mod backuppen), heller ikke af den almindelige v4-drift fra
// ugens træning; den tager den ordinære søndagskørsel som altid. Default false.
export function selectChangedValueUpdates(riders, abilityByRider, baseline, model, capsByRider = new Map(), youthBaseline, productionModel, phaseStep, { freezeProductionValue = false } = {}) {
  const updates = [];
  for (const r of riders) {
    const ab = abilityByRider.get(r.id);
    if (!ab) continue; // ingen abilities → spring over (kan ikke værdisættes)
    const next = recomputeRiderValue(r, ab, baseline, model, {
      typeAbilities: capsByRider.get(r.id), youthBaseline, productionModel, phaseStep, freezeProductionValue,
    });
    // #7560: the tie-break reads the types that will be ON THE ROW after this
    // run (what the frontend mirror reads back): the fresh classification when
    // the value is written below, the stored types when it is not.
    const typesAfter = next.base_value == null
      ? { primaryType: r.primary_type ?? null, secondaryType: r.secondary_type ?? null }
      : { primaryType: next.primary_type, secondaryType: next.secondary_type };
    const best = bestRoleForAbilities(ab, typesAfter);
    const bestChanged = best.best_role !== (r.best_role ?? null)
      || best.best_role_rating !== (r.best_role_rating ?? null);
    if (next.base_value == null) {
      // A missing age/potential must not prevent caching an available rating.
      if (bestChanged) updates.push({ id: r.id, ...best });
      continue;
    }
    const valueChanged =
      next.base_value !== r.base_value ||
      next.current_production_value !== (r.current_production_value ?? null) ||
      next.primary_type !== r.primary_type ||
      next.secondary_type !== r.secondary_type;
    if (valueChanged) {
      updates.push({
        id: r.id,
        ...best,
        primary_type: next.primary_type,
        secondary_type: next.secondary_type,
        base_value: next.base_value,
        ...(freezeProductionValue ? {} : { current_production_value: next.current_production_value }),
      });
    } else if (bestChanged) {
      updates.push({ id: r.id, ...best });
    }
  }
  return updates;
}


// Genberegn type+base_value+current_production_value for (evt. ét holds) ryttere;
// skriv kun de ændrede. baseline/model defaulter fra de committede JSON-filer
// (som runBaseValueBackfill).
// #5443: `dryRun` beregner ALT og skriver INTET. Den findes for at den
// ekstraordinære kørsel (backend/scripts/riderValueExtraordinaryRun5443.js) kan
// vise ejeren præcis det den bagefter vil skrive — gennem den SAMME funktion.
// Et separat tørkørsels-regnestykke ville før eller siden divergere fra det der
// faktisk køres, og så er tørkørslen værre end ingenting. Defaulten er false,
// så søndagskørslen er uændret.
// #5497 trin-tælleren: `phaseStep` (0-4, default 0) er elitepræmiens trin for
// HELE kørslen. Det sendes altid eksplicit videre, så et trin der står på
// modellen (current_phase_step fra app_config) aldrig tavst overtager en
// skrivende kørsel: den ekstraordinære kørsel er trin 0, søndagskørslen
// vælger selv sit trin (sundayValueSweep.js). v4/v5 ignorerer det.
// #5443 `freezeProductionValue` (default false): se selectChangedValueUpdates.
// Kun den ekstraordinære kørsel sætter den; søndagen er uændret.
export async function refreshChangedRiderValues(supabase, { baseline, youthBaseline, model, productionModel, log = noop, teamId, seasonNumber: seasonNumberOverride, dryRun = false, phaseStep = 0, freezeProductionValue = false, onProductionModelError } = {}) {
  const bl = baseline || JSON.parse(readFileSync(TYPES_BASELINE_PATH, "utf8"));
  // #3570: OPT-IN via param, samme mønster som backfillCores.js — produktionens
  // CLI/sweep-callere sender ikke youthBaseline eksplicit og får derfor den
  // committede ungdoms-JSON (alders-gated by default); test-callere der IKKE
  // ønsker gating kan sende `youthBaseline: null` eksplicit for at slå den fra.
  const youthBl = youthBaseline !== undefined
    ? youthBaseline
    : JSON.parse(readFileSync(TYPES_BASELINE_YOUTH_PATH, "utf8"));
  // #5443: modellen VÆLGES pr. kørsel af app_config-nøglen rider_valuation_model
  // (riderValuationModelSelect.js) — defaulten er v4, så en merge ændrer intet.
  // Læsefejl → v4. Dæmpnings-behandlingen sker inde i loaderen, som før.
  // STRIKS: denne kørsel skriver hele populationen. Kan nøglen ikke læses,
  // stopper vi hellere end at revaluere alle med en gættet model — søndags-
  // pipelinen frigiver dagens claim og prøver igen næste time.
  const m = model || await loadValuationModelStrict(supabase);
  // #5443 ejer-beslutning 2 (20/9 aften): løngrundlaget har sin EGEN nøgle
  // (rider_production_value_model, seedet 'v4'). Prisen kan altså flippes til
  // v5 uden at fremtidige lønkrav flytter sig. Begge læses ÉN gang pr. kørsel,
  // så hele populationen regnes med det samme par modeller.
  // Har kalderen PINNET prismodellen, følger løngrundlaget den — som før de
  // to nøgler fandtes. Kun en kørsel der selv vælger model, slår begge op.
  // #5497 v3: en pinnet v6 trækker IKKE løngrundlaget med (løn følger ikke værdi).
  let pm = productionModel || (isTypefreeModel(model) ? null : model);
  let productionSkipped = false;
  if (!pm && !freezeProductionValue) {
    try {
      pm = await loadProductionValueModelStrict(supabase);
    } catch (error) {
      // En læsefejl går over: hele kørslen prøves igen næste time, som før #9003.
      if (!onProductionModelError || error?.retryable) throw error;
      onProductionModelError(error);
      freezeProductionValue = true;
      productionSkipped = true;
    }
  }

  // v4-alder forankres i den aktive sæson (samme ageForSeason som progression).
  // Cutover-fix 23/8: mellem "Afslut sæson" og transitionen er der INGEN aktiv
  // sæson, og '?? 1' ankrede hele populationen ét år for ungt (Riva 4,17M i
  // stedet for de ejer-godkendte 3,74M). seasonNumberOverride lader cutover-
  // værktøjet ankre eksplicit; fallback uden aktiv sæson er nu seneste
  // completed sæson (aldrig 1).
  let seasonNumber = Number(seasonNumberOverride) || null;
  if (!seasonNumber) {
    const { data: season, error: seasonErr } = await supabase
      .from("seasons").select("number").eq("status", "active").maybeSingle();
    if (seasonErr) throw new Error(`value-refresh season lookup: ${seasonErr.message}`);
    seasonNumber = season?.number ?? null;
  }
  if (!seasonNumber) {
    const { data: lastDone, error: doneErr } = await supabase
      .from("seasons").select("number").eq("status", "completed")
      .order("number", { ascending: false }).limit(1).maybeSingle();
    if (doneErr) throw new Error(`value-refresh season lookup (completed): ${doneErr.message}`);
    seasonNumber = lastDone?.number ?? 1;
  }

  const riderQuery = () => {
    // #3345: valuation_type (den FROSNE type) skal med i selectet — recomputeRiderValue
    // videresender den uændret til predictBaseValue/currentProductionValue via spread.
    // #3570: archetype_draw med i selectet — rytterens persisterede anlæg er hans
    // identitet, og uden den i rækken ville sweepen gætte typen forfra hver nat.
    let q = supabase.from("riders")
      // schema-columns-ok: best_role fields added by 2026-09-22-5443-best-role-data.sql; apply before refresh.
      .select("id, primary_type, secondary_type, valuation_type, base_value, current_production_value, birthdate, potentiale, archetype_draw, best_role, best_role_rating");
    if (teamId) q = q.eq("team_id", teamId);
    return q;
  };
  // #9003: readAll læser videre fra sidste id. Med sidetal kom en rytter med to gange, når en ny
  // blev oprettet imens, og så fejler hele søndagens samlede publicering (21000).
  const riders = await readAll(riderQuery);
  for (const r of riders) r.age = ageForSeason(r.birthdate, seasonNumber);
  const riderIds = new Set(riders.map((r) => r.id));
  // #3325: ability_caps hentes med — typen klassificeres mod POTENTIALET, ikke
  // dagens form, så træning/progression ikke længere flytter type-labelen.
  const abilities = await readAll(() =>
    // #5443: VALUATION_ABILITY_COLUMNS, ikke ABILITY_KEYS — positioning/tactics
    // skal med, ellers regner v5 på et andet evne-sæt end rating-tallet.
    supabase.from("rider_derived_abilities").select(`rider_id, ability_caps, ${VALUATION_ABILITY_COLUMNS.join(", ")}`), { key: "rider_id" });
  const abilityByRider = new Map(abilities.filter((a) => riderIds.has(a.rider_id)).map((a) => [a.rider_id, a]));
  const capsByRider = new Map(abilities.filter((a) => riderIds.has(a.rider_id)).map((a) => [a.rider_id, a.ability_caps]));

  const updates = selectChangedValueUpdates(riders, abilityByRider, bl, m, capsByRider, youthBl, pm, phaseStep, { freezeProductionValue });
  const productionChanged = countProductionValueChanges(updates, riders);
  const typefree = isTypefreeModel(m);
  const modelId = m?.model_id ?? (Number(m?.version) >= 4 ? DEFAULT_VALUATION_MODEL_ID : null);
  const wageModelId = pm?.model_id ?? (Number(pm?.version) >= 4 ? DEFAULT_VALUATION_MODEL_ID : null);
  const wageStatus = productionSkipped ? "skipped" : wageModelId ?? (freezeProductionValue ? "frozen" : "?");
  log(`value-refresh${teamId ? ` (team ${teamId})` : ""}: ${riders.length} scannet · ${updates.length} ændret · price model ${modelId ?? "?"} · wage model ${wageStatus}${typefree ? ` · phase step ${phaseStep}` : ""} · production_value changed: ${productionChanged}${freezeProductionValue ? " (frosset)" : ""}${dryRun ? " · TØRKØRSEL, intet skrevet" : ""}`);
  const meta = { modelId, wageModelId, productionSkipped, typefree, phaseStep: typefree ? phaseStep : null, productionChanged };
  if (dryRun) {
    // `updates` returneres KUN i tørkørsel — den rigtige kørsel skal ikke bære
    // hele populationen tilbage til kalderen ved hver søndag.
    return { scanned: riders.length, changed: updates.length, written: 0, dryRun: true, ...meta, updates, before: riders };
  }
  const written = await writeRiderPatches(supabase, updates);
  return { scanned: riders.length, changed: updates.length, written, ...meta };
}

/**
 * Hvor mange ryttere får et nyt LØNGRUNDLAG (current_production_value) af
 * denne kørsel? Løn følger ikke værdi, så tallet skal være 0 så længe løn-
 * nøglen står på v4 og kun prisen skifter model. Står i søndagens log-linje,
 * så post-verify kan læses direkte i Railway (#5497).
 */
export function countProductionValueChanges(updates, riders) {
  const beforeById = new Map(riders.map((r) => [r.id, r]));
  let n = 0;
  for (const u of updates) {
    if (!Object.hasOwn(u, "current_production_value")) continue;
    const before = beforeById.get(u.id);
    if ((u.current_production_value ?? null) !== (before?.current_production_value ?? null)) n += 1;
  }
  return n;
}
