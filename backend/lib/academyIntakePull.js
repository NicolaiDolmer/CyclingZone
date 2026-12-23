// backend/lib/academyIntakePull.js
// #3550 — ungdomspakken (løn-design-session 19/8, ejer-beslutning). Erstatter det
// løbende søndags-drip (sundayIntakeTick.js) med en PULL-mekanik: ét kuld pr. hold
// pr. uge, hentet med en knap i stedet for auto-genereret. Henter holdet ikke inden
// ugens udløb (lørdag 23:59 Europe/Copenhagen, ejer 25/10), genereres kuldet ALDRIG og forfalder
// stille — ingen rider-rows, ingen auktioner. Signup-seedingen af det allerførste
// kuld for nye hold (runAcademyIntakeForTeam) er UBERØRT af denne fil.
//
// Genbruger den delte kerne (seedAcademyCohortForTeam) + samme claim-tabel som det
// gamle drip (academy_intake_ticks, PK team_id+tick_date) — men "tick_date" er her
// UGENS LØRDAG (kan claimes en hvilken som helst dag i ugen), ikke selve kørselsdagen.
// Flag-gated: academy_intake_pull_enabled (academyIntakePullFlag.ts), seedet OFF —
// cron.js's søndags-drip fortsætter uændret indtil flaget flippes ved cutover.
import {
  fetchActiveSeason,
  fetchExistingFoldedRiderNames,
  hashStringToSeed,
  referenceYearForSeason,
  seedAcademyCohortForTeam,
} from "./academyIntake.js";
import { loadWeeklyAgeFocus } from "./academyAgeFocus.ts";
import { isAcademyIntakePullEnabled } from "./academyIntakePullFlag.ts";
import { makeRng } from "./fictionalRiderGenerator.js";
import { deriveForRiderIds } from "./backfillCores.js";
import { loadAcademyPotentialP } from "./potentialP6110Load.js";
import {
  buildProfileGeneratorOptions,
  candidatesForTier,
  loadAcademyProfileState,
} from "./academyIntakeProfile.ts";

const PULL_SEED_BASE = 3550;
export const INTAKE_PULL_SOURCE = "pull";

// ── Symbolsk start (ejer-beslutning 19/8, punkt 2) ────────────────────────────
// Ved hentning trækkes kandidatens market_value uniformt i dette interval — IKKE
// den normale karriere-NPV-afledte værdi. market_value = GENERATED(base_value +
// prize_earnings_bonus); en frisk kandidat har ALDRIG præmier, så det er nok at
// skrive base_value. Signing-fee-formlen er UÆNDRET (25 % af markedsværdien,
// academyFlag.ACADEMY.SIGNING_FEE_RATE) — den bliver symbolsk AF SIG SELV fordi
// værdien er lav. Rækkefølgen der betyder noget: denne værdi skrives FØR nogen
// signing kan ske (kandidaten er stadig kun 'offered' på dette tidspunkt).
export const INTAKE_PULL_VALUE_MIN = 1_000;
export const INTAKE_PULL_VALUE_MAX = 5_000;

function randomProvisionalValue(rng) {
  const span = INTAKE_PULL_VALUE_MAX - INTAKE_PULL_VALUE_MIN + 1;
  return INTAKE_PULL_VALUE_MIN + Math.floor(rng() * span);
}

async function applyProvisionalValues(supabase, riderIds, rng) {
  for (const id of riderIds) {
    const baseValue = randomProvisionalValue(rng);
    const { error } = await supabase.from("riders").update({ base_value: baseValue }).eq("id", id);
    if (error) throw new Error(`academy-intake-pull provisional value ${id}: ${error.message}`);
  }
}

// ── Uge-bucket (Europe/Copenhagen, kalenderdag-baseret) ───────────────────────
// Ejer 25/10 (#6666/#7153): "der skal komme nye hver søndag". Ugen er derfor
// SØNDAG-LØRDAG; nøglen er datoen for den LØRDAG der afslutter ugen "nu" falder
// i. Er det lørdag (en hvilken som helst time før 23:59:59 lokal tid), returneres
// DAGENS dato; bucket'en flipper søndag 00:00 Europe/Copenhagen, som er lørdag
// 23:59-fristen. Lørdags-nøglen kolliderer aldrig med rækker fra den gamle
// mandag-søndag-model (de er nøglet på en søndag), så et hold der hentede i den
// gamle uge, kan hente den nye uges kuld fra søndag. Konstrueret via UTC-
// kalenderaritmetik (Date.UTC på Y-M-D-dele hentet via Intl for Europe/Copenhagen)
// for at undgå DST-fælder i direkte Date-aritmetik.
export function copenhagenDateParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Copenhagen", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

export function currentIntakeWeekKey(now = new Date()) {
  const { year, month, day } = copenhagenDateParts(now);
  const cal = new Date(Date.UTC(year, month - 1, day));
  const dow = cal.getUTCDay(); // 0=søn..6=lør
  const daysUntilSaturday = 6 - dow; // 0 hvis allerede lørdag, 6 hvis søndag
  cal.setUTCDate(cal.getUTCDate() + daysUntilSaturday);
  return cal.toISOString().slice(0, 10); // YYYY-MM-DD
}

/**
 * Har holdet allerede hentet denne uges kuld? Læse-only — bruges af GET
 * /api/academy/me til at afgøre om intake-sektionen viser knappen eller
 * (evt. tomme) kandidat-kort.
 */
export async function hasPulledThisWeek(supabase, { teamId, now = new Date() } = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!teamId) throw new Error("teamId required");
  const weekKey = currentIntakeWeekKey(now);
  const { data, error } = await supabase
    .from("academy_intake_ticks")
    .select("team_id")
    .eq("team_id", teamId)
    .eq("tick_date", weekKey)
    .maybeSingle();
  if (error) throw new Error(`academy-intake-pull status: ${error.message}`);
  return Boolean(data);
}

/**
 * Hent (generér) ét akademi-kuld for ét hold — den manager-udløste erstatning
 * for søndags-drippet. Idempotent pr. (hold, uge) via academy_intake_ticks-claim
 * (samme tabel/PK som det gamle drip, men tick_date = UGENS lørdag).
 *
 * @returns {Promise<{ok:true, alreadyPulled:boolean, weekKey:string, candidates:string[]}
 *   | {ok:false, reason:string}>}
 */
export async function pullWeeklyAcademyIntake(supabase, {
  teamId,
  now = new Date(),
  seed = PULL_SEED_BASE,
  deriveRiders = deriveForRiderIds,
  isEnabled = isAcademyIntakePullEnabled,
  seedCohortFn = seedAcademyCohortForTeam,
  loadProfileState = loadAcademyProfileState,
  loadPotentialP = loadAcademyPotentialP,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!teamId) throw new Error("teamId required");

  if (!(await isEnabled(supabase))) return { ok: false, reason: "flag_off" };

  const season = await fetchActiveSeason(supabase);
  if (!season) return { ok: false, reason: "no_active_season" };

  const weekKey = currentIntakeWeekKey(now);
  // #8521: fordelingen læses, før ugen reserveres. Fejler læsningen, er ugen ikke brugt.
  const potentialP = await loadPotentialP({ supabase });

  // Claim-FØRST (samme TOCTOU-forsvar som sundayIntakeTick): PK-kollision på
  // (team_id, tick_date) betyder "allerede hentet denne uge" — idempotent mod
  // dobbeltklik OG mod at prøve igen efter at have signet/afvist alle kandidater.
  const { data: claim, error: claimErr } = await supabase
    .from("academy_intake_ticks")
    .upsert({ team_id: teamId, tick_date: weekKey }, { onConflict: "team_id,tick_date", ignoreDuplicates: true })
    .select("team_id");
  if (claimErr) throw new Error(`academy-intake-pull claim: ${claimErr.message}`);
  if (!claim?.length) return { ok: true, alreadyPulled: true, weekKey, candidates: [] };

  // #6666 (CodeRabbit Major): claim + kuld + derive + provisoriske værdier er ÉN
  // handling. Fejler et trin efter claimet, fjernes kuldets rækker OG claimet før
  // fejlen kastes videre, så samme uge kan hentes igen (ingen halve kuld, intet
  // "allerede hentet" uden kandidater). Claimet slettes SIDST: mens oprydningen
  // kører, blokerer det stadig et parallelt klik.
  /** @type {string[]} */
  let newIds = [];
  try {
    const { data: teamRow, error: teamErr } = await supabase
      .from("teams").select("id, season_1_identity_basis").eq("id", teamId).maybeSingle();
    if (teamErr) throw new Error(`academy-intake-pull team lookup: ${teamErr.message}`);

    const referenceYear = referenceYearForSeason(season);
    const existingNames = await fetchExistingFoldedRiderNames(supabase);
    const rng = makeRng(((seed >>> 0) ^ hashStringToSeed(`${teamId}:${weekKey}`)) >>> 0);

    // #6666 punkt 4: akademi-facilitetens niveau afgør kuldets størrelse og hvor
    // meget den AKTIVE profil (den der er trådt i kraft, punkt 5) må overvægte.
    // Potentiale-trækket er urørt: profilen flytter nationalitet og anlæg, ikke talent.
    const profileState = await loadProfileState(supabase, { teamId, now });
    const profileOptions = buildProfileGeneratorOptions(profileState.effective, profileState.tier);
    const ageFocus = await loadWeeklyAgeFocus(supabase, { teamId, tier: profileState.tier, now });
    const generatorOptions = ageFocus
      ? {
        ...profileOptions,
        ageFocus: {
          ...ageFocus,
          rng: makeRng(((seed >>> 0) ^ hashStringToSeed([teamId, weekKey, "age-focus"].join(":"))) >>> 0),
        },
      }
      : profileOptions;

    newIds = await seedCohortFn(supabase, {
      teamId,
      season,
      referenceYear,
      existingNames,
      rng,
      identityBasis: teamRow?.season_1_identity_basis || null,
      countOverride: candidatesForTier(profileState.tier),
      generatorOptions,
      source: INTAKE_PULL_SOURCE, // #6155: kortet viser kun 'provisional value' på pull-kandidater
      loadPotentialP: async () => potentialP,
    });

    if (newIds.length > 0) {
      await deriveRiders(supabase, newIds, { dryRun: false });
      // #3550 punkt 2: provisorisk værdi skrives EFTER derive (som ellers ville
      // regne den "rigtige" værdi ud fra evnerne) og FØR noget kan signes.
      await applyProvisionalValues(supabase, newIds, rng);
    }
  } catch (err) {
    // Codex 16/10: fejlede kuld-oprettelsen OG dens egen oprydning, bærer fejlen
    // de efterladte ryttere; så ryddes de her, og lykkes det ikke, beholdes claimet.
    const orphanIds = /** @type {any} */ (err)?.orphanRiderIds;
    const ids = newIds.length > 0 ? newIds : (Array.isArray(orphanIds) ? orphanIds : []);
    await rollbackPull(supabase, { teamId, weekKey, riderIds: ids, cause: err });
    throw err;
  }

  return { ok: true, alreadyPulled: false, weekKey, candidates: newIds };
}

/**
 * Kompenserende oprydning for en fejlet hentning (#6666). Sletter kuldets
 * intake-rækker og ryttere (derive-rækkerne følger med via ON DELETE CASCADE på
 * riders) og derefter claimet. Fejler sletningen af kuldet, BEHOLDES claimet:
 * et nyt forsøg ville ellers lægge et andet kuld oven i resterne. Fejlen bærer
 * så begge årsager, så den kan ryddes manuelt.
 *
 * @param {any} supabase
 * @param {{ teamId: string, weekKey: string, riderIds: string[], cause: unknown }} ctx
 */
async function rollbackPull(supabase, { teamId, weekKey, riderIds, cause }) {
  const failures = [];
  let keepClaim = false;
  if (riderIds.length > 0) {
    // Codex 16/10 (P1): kun kandidater der STADIG er 'offered' må slettes. En
    // kandidat der er signeret (gebyr betalt) eller afvist i en anden fane i
    // mellemtiden, røres ikke, og så beholdes ugens claim også.
    const { error: intakeErr } = await supabase.from("academy_intake")
      .delete().in("rider_id", riderIds).eq("status", "offered");
    if (intakeErr) failures.push(`intake rows: ${intakeErr.message}`);
    // Det der er tilbage, er afgjort (signeret/afvist) og skal blive.
    const { data: kept, error: keptErr } = await supabase.from("academy_intake")
      .select("rider_id").in("rider_id", riderIds);
    if (keptErr) failures.push(`intake check: ${keptErr.message}`);
    const keptIds = new Set((kept ?? []).map((/** @type {{ rider_id: string }} */ r) => r.rider_id));
    if (keptIds.size > 0) keepClaim = true;
    const toDelete = riderIds.filter((id) => !keptIds.has(id));
    if (!intakeErr && !keptErr && toDelete.length > 0) {
      const { error: riderErr } = await supabase.from("riders").delete().in("id", toDelete);
      if (riderErr) failures.push(`riders: ${riderErr.message}`);
    }
  }
  if (failures.length === 0 && !keepClaim) {
    const { error: claimErr } = await supabase
      .from("academy_intake_ticks").delete().eq("team_id", teamId).eq("tick_date", weekKey);
    if (claimErr) failures.push(`claim: ${claimErr.message}`);
  }
  if (failures.length > 0 && cause instanceof Error) {
    cause.message = `${cause.message} (academy-intake-pull rollback incomplete for team ${teamId}, week ${weekKey}: ${failures.join("; ")})`;
  }
}
