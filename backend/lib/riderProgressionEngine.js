// Udviklings-motor ved sæsonskiftet (#1137, Udvikling 2.0 #6499) — DB-orchestrator for season-transition.
//
// Kører ÉN gang pr. (rytter, sæson) i processSeasonStart, EFTER payroll. Muterer
// rider_derived_abilities (current ability: kun tilbagegang, #6499) og lofterne, ældes
// ryttere (is_u25), og pensionerer semi-auto med notifikation.
//
// #5842 (ejer 27/9 + 28/9): sæsonskiftet skriver INGEN rytterværdier. base_value
// og current_production_value regnes kun af søndagskørslen (sundayValueSweep.js →
// riderValueRefresh.js), som på skiftedagen venter til skiftet er fuldført. Før
// #5842 genberegnede denne motor begge kolonner for hele populationen midt i
// skiftet, så spillerne så værdierne flytte sig uden for søndagsopdateringen.
// Sikkert for økonomien i SAMME skifte: payroll og kontraktfornyelser kører
// før denne motor (economyEngine.processSeasonStart + seasonTransition.js) og
// læste aldrig den nye værdi; faserne efter (pensions-frigivelse, trup-tjek,
// sæsonstart-hooks, kalender) læser ikke værdikolonnerne.
//
// Idempotent + ATOMISK PR. RYTTER (#2361): dev-log-insert + ability-update +
// rider-update sker i ÉN Postgres-transaktion pr. rytter via RPC'en
// apply_rider_development (database/2026-07-20-rider-development-atomic-rpc.sql).
// rider_development_log(rider_id, season_id) er UNIQUE og fungerer som RPC'ens
// interne idempotens-guard (INSERT ... ON CONFLICT DO NOTHING → returnerer false
// hvis rækken allerede fandtes, UDEN at røre evner/rytter). Før #2361 blev
// dev-loggen skrevet FØRST for ALLE ryttere, dernæst evner/rytter i separate
// batch-loops — en fejl midtvejs i den sidste update-loop efterlod loggen skrevet
// men evnerne/pensionering aldrig anvendt for de resterende ryttere, og en re-run
// ville springe dem over (uoprettelig inkonsistens — loggen sagde "udviklet", men
// var det ikke). RPC'en gør "logget" og "anvendt" atomisk: fejler ét RPC-kald, er
// alle FORUDGÅENDE ryttere i loopet allerede committet korrekt, og en re-run
// behandler kun de reelt uafsluttede. Deterministisk: al variation seedes pr.
// (rider_id, sæson) i riderProgression.js — men KUN ift. INPUT (nuværende evner);
// da RPC'en forhindrer dobbelt-anvendelse rammes determinismen aldrig af en
// re-run (en allerede-committet rytter genudvikles aldrig fra sin NYE evne).

import { buildAgingPlan, prepareSeasonAging } from "./gradualAging8531.ts"; // #8531
import { fetchAllRows } from "./supabasePagination.js";
import { readAll, readAllIn } from "./readAll.ts";
import { SEASON_RIDER_PROGRESSION_ENABLED } from "./economyConstants.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import {
  developRiderSeasonV2, buildCapsForRider, sameCaps, resolveSeasonRetirement, xpAgingConfig,
} from "./riderProgression.js";
import { loadSeasonDevelopmentLoad } from "./seasonDevelopmentLoad.js";
import { loadRiderWear, addWear, ABILITY_WEAR_PATCH_KEY } from "./riderWear6110.js";
import {
  RETIREMENT_NOTICE_COLUMNS,
  frozenNoticeFor,
  isInSeededWindow,
  noticeFreezePatch,
} from "./retirementNotice.js";
import { notifyTeamOwner } from "./notificationService.js";
import { getRidersInActiveStageRace } from "./stageRaceTransferDefer.js";
import { captureException } from "./sentry.js";

// Sæson 1 = launch-året (2026). Alder er SÆSON-drevet (ikke real-world-tid), så
// ryttere ældes troværdigt over sæsoner. ageForSeason(birthdate, N) = år N − fødselsår.
//
// Formlen bor nu i riderSeasonAge.js (dependency-fri SSOT) og re-eksporteres her, så
// de fem eksisterende importører af denne fil er upåvirkede. Flytningen fjernede to
// duplikater der kun fandtes fordi DENNE fil trækker DB + node:fs med sig, og libs med
// en renheds-kontrakt derfor ikke kunne importere den. Se riderSeasonAge.js for de to
// bugs duplikaterne kostede (#3071, #3081).
export { LAUNCH_REFERENCE_YEAR, ageForSeason } from "./riderSeasonAge.js";
import { ageForSeason } from "./riderSeasonAge.js";


// #5842: kun de felter udviklingen, aldringen og pensionen bruger.
// valuation_type og base_value hentes ikke længere: motoren regner ingen
// værdi (se headeren). secondary_type er med for evne-loftet (buildCapsForRider).
export const SEASON_RIDER_COLUMNS =
  "id, primary_type, secondary_type, potentiale, birthdate, is_u25, is_retired, team_id, firstname, lastname";

// #5073: varsel-kolonnerne SKAL med — cutover læser det svar spilleren allerede
// har set i stedet for at rulle et nyt (se resolveSeasonRetirement).
//
// Men de må ikke kunne vælte hele sæsonskiftet: er migrationen ikke applied endnu
// (deploy før auto-migrate, eller en database uden migrationen), fejler selectet,
// developRidersForSeason kaster, og economyEngine's try/catch sluger fejlen og
// gennemfører sæsonskiftet UDEN nogen rytterudvikling og uden en eneste
// pensionering — tavst, og først synligt en hel sæson senere. Fallbacken koster
// ét ekstra kald i præcis det tilfælde og gør adfærden identisk med før #5073
// (alt rulles, intet fryses; RPC'ens eksplicitte kolonneliste ignorerer bare
// varsel-nøglerne i patchen). Fejlen logges så railway-log-watch kan se den.
// schema-columns-ok: retirement_notice_* tilfoejes af
// database/2026-09-10-5073-retirement-notice-column.sql i SAMME PR; snapshottet
// opdateres foerst efter merge.
async function fetchRidersForSeason(supabase, teamId = null) {
  const load = (columns) => fetchAllRows(() => {
    const query = supabase.from("riders").select(columns).eq("is_retired", false);
    return (teamId == null ? query : query.eq("team_id", teamId)).order("id");
  });
  try {
    return await load(`${SEASON_RIDER_COLUMNS}, ${RETIREMENT_NOTICE_COLUMNS}`);
  } catch (err) {
    const message = err?.message || String(err);
    if (!/retirement_notice/.test(message)) throw err;
    console.error(
      "[retirement-notice] cutover koerer UDEN varsel-kolonnerne (migration 2026-09-10-5073 ikke applied):",
      message,
    );
    return load(SEASON_RIDER_COLUMNS);
  }
}

/**
 * #4153 · Motorens pensions-input for ÉN rytter ved sæsonstart `seasonNumber`.
 * Det ENESTE sted input'et sammensættes: developRidersForSeason bruger det selv,
 * og willRetireAtSeasonStart (sæson-payrollens spørgsmål) bruger det også.
 *
 * Returnerer null når motoren springer rytteren over (mangler type, potentiale
 * eller en alder) — en sådan rytter pensioneres ikke i skiftet.
 *
 * `endingSeason` er null ved kald uden sæsonnummer (tests/orchestrator), og så
 * er der intet frosset varsel at læse (#5073).
 */
export function seasonStartRetirementInputs(riderRow, seasonNumber) {
  if (!riderRow?.primary_type || riderRow.potentiale == null) return null;
  const age = ageForSeason(riderRow.birthdate, seasonNumber);
  if (age == null) return null;
  const endingSeason = seasonNumber != null ? Number(seasonNumber) - 1 : null;
  const frozenRetirementNotice = endingSeason != null ? frozenNoticeFor(riderRow, endingSeason) : null;
  return { age, endingSeason, frozenRetirementNotice };
}

/**
 * #4153 · Pensioneres rytteren af motoren, når sæson `seasonNumber` starter?
 * Samme input (seasonStartRetirementInputs) og samme regel
 * (riderProgression.resolveSeasonRetirement) som developRiderSeasonV2 bruger i
 * developRidersForSeason — ingen kopi af reglen.
 */
export function willRetireAtSeasonStart(riderRow, seasonNumber) {
  const inputs = seasonStartRetirementInputs(riderRow, seasonNumber);
  if (!inputs) return false;
  return resolveSeasonRetirement(
    { id: riderRow.id, frozenRetirementNotice: inputs.frozenRetirementNotice },
    inputs.age,
    seasonNumber,
  ).retire;
}

/**
 * #4153 · Id'erne på de ryttere developRidersForSeason vil pensionere ved
 * sæsonstart `seasonNumber`. Samme rytter-grundlag som motoren
 * (fetchRidersForSeason: aktive ryttere + varsel-kolonnerne, med samme
 * fallback) og samme spring-over-regel for ryttere uden evne-række.
 * Kun ryttere på et hold er relevante for lønnen.
 *
 * Read-only. Kaldes af sæson-payrollen FØR motoren kører, så en rytter der
 * pensioneres i skiftet ikke får den nye sæsons løn trukket.
 *
 * @returns {Promise<Set<string>>}
 */
export async function loadRetiringRiderIds({ supabase, seasonNumber }) {
  if (!supabase?.from) throw new Error("Supabase client required");
  const [riders, abilityRows] = await Promise.all([
    fetchRidersForSeason(supabase),
    fetchAllRows(() => supabase.from("rider_derived_abilities").select("rider_id").order("rider_id")),
  ]);
  const hasAbilities = new Set(abilityRows.map((a) => a.rider_id));
  return new Set(
    riders
      .filter((r) => r.team_id != null && hasAbilities.has(r.id) && willRetireAtSeasonStart(r, seasonNumber))
      .map((r) => r.id),
  );
}

/**
 * #4025 · Samme svar som loadRetiringRiderIds, kun for ét hold: de ryttere, der
 * går på pension, når sæson `seasonNumber` starter. Bruges af prognosen på
 * Økonomi-siden, så den tæller de samme lønninger, som lønkørslen trækker.
 * Svaret er det varsel, spilleren allerede kan se på rytterens side.
 *
 * @returns {Promise<Set<string>>}
 */
export async function loadTeamRetiringRiderIds({ supabase, teamId, seasonNumber }) {
  // Samme gate som lønkørslen (economyEngine: progressionWillRun).
  if (!SEASON_RIDER_PROGRESSION_ENABLED || !Number.isFinite(seasonNumber) || seasonNumber < 2) return new Set();
  const retiring = (await fetchRidersForSeason(supabase, teamId)).filter((r) => willRetireAtSeasonStart(r, seasonNumber));
  if (retiring.length === 0) return new Set();
  const abilityRows = await readAllIn(retiring.map((r) => r.id), "rider_id",
    () => supabase.from("rider_derived_abilities").select("rider_id"),
    { key: "rider_id" });
  const hasAbilities = new Set(abilityRows.map((a) => a.rider_id));
  return new Set(retiring.filter((r) => hasAbilities.has(r.id)).map((r) => r.id));
}

async function runBatched(items, concurrency, fn) {
  for (let i = 0; i < items.length; i += concurrency) {
    await Promise.all(items.slice(i, i + concurrency).map(fn));
  }
}

/**
 * #6110 (ejervalg 19/11): skiftets danske dato. Dommer-fund F3: reglen vælges efter en
 * STABIL dato, ikke efter uret ved en genkørsel. Datoen er den nye sæsons start_date,
 * som seasonTransition sætter til skiftets tidspunkt, før rytterudviklingen kører; en
 * genkørsel af samme skifte læser derfor samme dato. Mangler den, bruges uret (dansk).
 */
export async function seasonTransitionDate({ supabase, seasonId, now = new Date() }) {
  if (seasonId) {
    const { data, error } = await supabase.from("seasons").select("start_date").eq("id", seasonId).maybeSingle();
    if (error) throw new Error(`agingXp: season start_date read failed: ${error.message ?? error}`);
    const start = data?.start_date ? new Date(data.start_date) : null;
    if (start && Number.isFinite(start.getTime())) return { date: copenhagenDateString(start), source: "season_start" };
  }
  return { date: copenhagenDateString(now), source: "clock" };
}

/**
 * #6110 (ejervalg 19/11): aldrings-cfg for sæsonskiftet. XP-kontakten og startdatoen
 * læses for skiftets danske dato (seasonTransitionDate). Kontakt off, dato før
 * startdatoen eller talfil uden `aging` = null (dagens aldring).
 */
export async function loadXpAgingCfg({ supabase, now = new Date(), seasonId = null }) {
  const { date } = await seasonTransitionDate({ supabase, seasonId, now });
  // Dynamisk import: holder XP-kontaktens modulgraf (dailyTraining m.fl.) ude af
  // sæsonmotorens statiske graf og dermed ude af frontendens typetjek (#7148).
  const XP_FLAG_MODULE = "./developmentXpFlag.ts";
  const { loadDevelopmentXp } = await import(XP_FLAG_MODULE);
  const params = await loadDevelopmentXp({ supabase, tickDate: date, strict: true });
  return xpAgingConfig(params);
}

/**
 * Udvikl alle aktive ryttere én sæson frem. Idempotent + deterministisk.
 *
 * Udvikling 2.0 del 1 (#6499) er eneste vej: ingen sæsonvækst for nogen, kun
 * tilbagegang (developRiderSeasonV2). Den gamle gren (vækst mod loft + fald efter
 * peak, træningsfokus #1163, anti-double-dip #1305) blev fjernet efter S5-skiftet
 * 25/10, hvor den nye regel kørte i prod og efterkontrollen ramte prøvekørslen.
 *
 * @param {object}  args
 * @param {object}  args.supabase       — service-role client
 * @param {string}  args.seasonId       — UUID på den NYE sæson (udviklingen hører til)
 * @param {number}  args.seasonNumber   — sæson-nummer (alder + seed); ≥ 2 medmindre
 *                  seasonLoadByRider injiceres (belastningen hører til sæson N − 1).
 * (#5842: ingen værdimodel-parametre længere. Motoren skriver ikke
 *  base_value/current_production_value; søndagskørslen gør.)
 * @param {boolean} [args.notify=true]  — send retirement-notifikationer
 * @param {Date}    [args.now]          — til notifikations-dedup (default new Date())
 * @param {Map}     [args.seasonLoadByRider] — injiceret belastning (rider_id → { raceDays, hardDays })
 *                  for den afsluttede sæson; udeladt → hentes af loadSeasonDevelopmentLoadFn.
 * @param {Function} [args.loadAgingCfgFn] aldrings-cfg under XP (sag 6110, ejervalg 19/11),
 *                  eller null for dagens aldring. Default læser XP-kontakten for skiftets
 *                  danske dato; tests injicerer.
 * @param {Function} [args.ridersInActiveStageRaceFn] hvem der kører et etapeløb lige nu (#9258); tests injicerer.
 * @returns {Promise<object>} summary
 */
export async function developRidersForSeason({
  supabase, seasonId, seasonNumber,
  notify = true, now = new Date(),
  notifyTeamOwnerFn = notifyTeamOwner,
  seasonLoadByRider,
  loadSeasonDevelopmentLoadFn = loadSeasonDevelopmentLoad,
  loadAgingCfgFn = loadXpAgingCfg,
  ridersInActiveStageRaceFn = getRidersInActiveStageRace,
}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!seasonId) throw new Error("seasonId required");
  const finish = () => finishSeasonDevelopment({ supabase, seasonId, seasonNumber, notify, now, notifyTeamOwnerFn });
  let summary;
  try {
    summary = await ageRidersForSeason({
      supabase, seasonId, seasonNumber, now, seasonLoadByRider, loadSeasonDevelopmentLoadFn, loadAgingCfgFn, ridersInActiveStageRaceFn,
    });
  } catch (err) {
    // De, der nåede at blive ældet, gøres færdige nu. Aldringens egen fejl kommer uændret ud.
    await finish();
    throw err;
  }
  // Et svar med error stopper skiftet før frigivelsen (throwOnFailedCutoverPhase), og næste kørsel prøver igen.
  const error = await finish();
  return error ? { ...summary, error } : summary;
}

async function ageRidersForSeason({
  supabase, seasonId, seasonNumber, now,
  seasonLoadByRider: seasonLoadByRiderArg,
  loadSeasonDevelopmentLoadFn, loadAgingCfgFn, ridersInActiveStageRaceFn,
}) {
  // #8531: resten af sidste sæsons gradvise fald trækkes, før noget læses, så den nye aldring
  // regnes af rytterens rigtige niveau. null = kontakten er slukket (hele faldet nu, som før).
  const gradualAging = await prepareSeasonAging({ supabase, seasonId, seasonNumber: Number(seasonNumber), now });

  // #6110 (ejervalg 19/11, kandidat B): er XP tændt for skiftets dato, og har talfilen en
  // aldring, ældes kroppen efter den. Ellers dagens AGING_V2_CONFIG, bit-identisk.
  // Læses strengt FØR noget skrives: en fejlet læsning kaster, og skiftet kan køres igen
  // (idempotent via dev-loggen), så ingen rytter ældes efter den forkerte regel.
  const agingCfg = await loadAgingCfgFn({ supabase, now, seasonId });

  // #8522 (G3a): under procent-aldringen bliver det tabte varigt slid. Sliddet læses
  // strengt FØR noget skrives: kan det ikke læses (fx migrationen mangler), kaster
  // skiftet og kan køres igen, i stedet for at skrive et slid regnet fra nul.
  // Med XP slukket (eller kandidat B's trin-form) røres slid-tabellen aldrig.
  const wearByRider = agingCfg?.percent ? await loadRiderWear({ supabase }) : null;

  // ── Belastningen for den AFSLUTTEDE sæson (seasonNumber − 1) hentes FØR noget
  //    skrives. Fejler den, kaster vi: uden belastning ville alle få fuldt fald,
  //    og skiftet kan køres igen (idempotent via dev-loggen).
  let seasonLoad;
  if (seasonLoadByRiderArg instanceof Map) {
    seasonLoad = seasonLoadByRiderArg;
  } else {
    if (!Number.isFinite(Number(seasonNumber)) || Number(seasonNumber) < 2) {
      throw new Error("agingV2: seasonNumber >= 2 is required to find the ending season");
    }
    const loaded = await loadSeasonDevelopmentLoadFn({ supabase, seasonNumber: Number(seasonNumber) - 1 });
    seasonLoad = loaded.byRider;
  }

  // ── Idempotens: hvilke ryttere er allerede udviklet for denne sæson? ──────────
  const alreadyRows = await fetchAllRows(() =>
    supabase.from("rider_development_log").select("rider_id").eq("season_id", seasonId).order("id"));
  const alreadyDeveloped = new Set(alreadyRows.map((r) => r.rider_id));

  // #6499/D6: tilbagegangens bremse skal vide, hvem der er managerryttere
  // (hårde træningsdage tæller kun for dem).
  const humanTeamIds = new Set();
  const teamRows = await fetchAllRows(() => supabase
    .from("teams")
    .select("id")
    .eq("is_ai", false)
    .eq("is_bank", false)
    .eq("is_frozen", false)
    .eq("is_test_account", false)
    .order("id"));
  for (const t of teamRows) humanTeamIds.add(t.id);

  // ── Load aktive ryttere + abilities (+ loft) ──────────────────────────────────
  const [riders, abilityRows] = await Promise.all([
    // Kolonnelisten (og fallbacken når varsel-kolonnerne mangler) bor i
    // fetchRidersForSeason ovenfor — se dér for #3345 og #5073.
    fetchRidersForSeason(supabase),
    fetchAllRows(() => supabase.from("rider_derived_abilities").select("*").order("rider_id")),
  ]);
  const abilityByRider = new Map(abilityRows.map((a) => [a.rider_id, a]));

  const perRider = [];         // { id, abilityPatch, riderPatch, logPayload } → apply_rider_development RPC
  const retiringOnTeam = [];   // id'er; beskederne bygges af loggen (finishSeasonDevelopment)
  const summary = {
    season_id: seasonId, season_number: seasonNumber,
    candidates: 0, skipped_already_done: 0, developed: 0,
    grew: 0, declined: 0, retired: 0, caps_initialised: 0,
    retirement_notice_frozen: 0,  // ryttere hvis pensionsvarsel blev skrevet ned her (#5073)
    retirement_notice_read: 0,    // ryttere hvor cutover LÆSTE et allerede frosset varsel (#5073)
    aging_v2: { riders_with_load: 0, ability_points_declined: 0, rule: agingCfg ? (agingCfg.percent ? "xp_pct" : "xp") : "v2" },
  };
  if (wearByRider) Object.assign(summary.aging_v2, { riders_with_new_wear: 0, wear_points_added: 0 });

  for (const r of riders) {
    if (alreadyDeveloped.has(r.id)) { summary.skipped_already_done++; continue; }
    // #4153: alder + frosset varsel sammensættes ét sted (seasonStartRetirementInputs),
    // så sæson-payroll kan spørge "pensioneres han i dette skifte?" med præcis
    // samme input som motoren selv bruger nedenfor.
    const retirementInputs = seasonStartRetirementInputs(r, seasonNumber);
    if (!retirementInputs) continue;
    const { age, endingSeason, frozenRetirementNotice } = retirementInputs;
    const abRow = abilityByRider.get(r.id);
    if (!abRow) continue;

    summary.candidates++;

    const abilities = {};
    for (const k of VISIBLE_ABILITIES) if (abRow[k] != null) abilities[k] = Number(abRow[k]);

    // Livstidsloftet genberegnes hver sæson (ikke lazy-initeret) — ren funktion af
    // potentiale + anlæg + nuværende evne, så en forkert persisteret værdi ikke kan
    // overleve. Se buildCapsForRider for hvorfor lazy-init var selve fejlen.
    // age medsendes (#2472, 16/7) så buildCapsForRider kan aftrappe det absolutte
    // loft efter peakAge — uden den ville post-peak-ryttere ikke aldres (blocker-fund).
    const caps = buildCapsForRider(abilities, { ...r, age }, r.primary_type, r.secondary_type);
    const capsChanged = !sameCaps(abRow.ability_caps, caps);
    if (capsChanged) summary.caps_initialised++;

    // #5073: pensionen for den AFSLUTTEDE sæson (seasonNumber − 1) er et løfte
    // rytterkortet allerede har vist. Er svaret frosset for netop den sæson,
    // læses det (frozenRetirementNotice ovenfor); ellers rulles som hidtil — og
    // resultatet skrives ned nedenfor, så det aldrig kan flytte sig igen.
    if (frozenRetirementNotice !== null) summary.retirement_notice_read++;

    const riderInput = { id: r.id, primary_type: r.primary_type, potentiale: r.potentiale, age, frozenRetirementNotice };
    // #6499: ingen vækst for nogen; kun fysiske evner + brosten falder, bremset
    // af rytterens egne løbsdage og hårde træningsdage i den afsluttede sæson.
    // D6 (ejer 11/10): uden for managerhold bremser kun rytterens egne løbsdage;
    // hårde træningsdage tæller kun for managerryttere.
    const rawLoad = seasonLoad.get(r.id) ?? null;
    const isManagerRider = r.team_id != null && humanTeamIds.has(r.team_id);
    const load = rawLoad && !isManagerRider ? { ...rawLoad, hardDays: 0 } : rawLoad;
    if (load) summary.aging_v2.riders_with_load++;
    const developed = developRiderSeasonV2(riderInput, abilities, seasonNumber, agingCfg ? { load, cfg: agingCfg } : { load });
    summary.aging_v2.ability_points_declined += developed.aging.totalDrop;
    const { next, retirement } = developed;

    // Vækst/fald-tælling (signaturen er den højeste evne-bevægelse).
    const before = abilitySum(abilities);
    const after = abilitySum(next);
    if (after > before) summary.grew++; else if (after < before) summary.declined++;

    // #5842: ingen base_value/current_production_value her. Søndagskørslen
    // regner begge ud fra de nye evner og den nye sæson-alder, efter skiftet er
    // fuldført. Én kaldevej til værdikolonnerne; vagt i valuationRatingParity.test.js.
    // #8531: med kontakten tændt gemmes faldet som en plan og falder gennem sæsonen. Ryttere på
    // AI-hold og ryttere, der går på pension nu, får hele faldet med det samme, som før.
    const gradual = gradualAging && !retirement.retire && !gradualAging.aiTeamIds.has(r.team_id);
    const levels = gradual
      ? Object.fromEntries(Object.entries(abilities).map(([key, value]) => [key, Math.round(value)])) : next;
    const abilityPatch = gradual ? {} : { ...next };
    if (capsChanged) abilityPatch.ability_caps = caps;

    // #8522: det aldringen tog i dette skifte lægges til rytterens slid. RPC'en skriver
    // det i samme transaktion som evnerne, så slid og fald altid følges ad.
    if (wearByRider && !gradual) { // #8531: med en plan tilskrives slid, når pointet falder
      const drops = {};
      let added = 0;
      for (const k of VISIBLE_ABILITIES) {
        if (abilities[k] == null || next[k] == null) continue;
        const d = Math.round(abilities[k]) - next[k];
        if (d > 0) { drops[k] = d; added += d; }
      }
      if (added > 0) {
        abilityPatch[ABILITY_WEAR_PATCH_KEY] = addWear(wearByRider.get(r.id), drops);
        summary.aging_v2.riders_with_new_wear++;
        summary.aging_v2.wear_points_added += added;
      }
    }

    // U25 = UCI-reglen (ejer-beslutning 2/9-2026): sæson-alder ≤ 25 (ikke < 25).
    // `age` er allerede sæson-korrekt (ageForSeason ovenfor); grænsen selv bor
    // i riderSeasonAge.isU25ForReferenceYear (samme "≥ referenceår-25"-formel).
    const riderPatch = { is_u25: age <= 25 };
    if (retirement.retire) { riderPatch.is_retired = true; summary.retired++; }

    // #5073: rullede motoren selv (intet frosset svar fandtes), skrives svaret
    // ned nu — men KUN for ryttere i det seedede vindue, hvor der overhovedet er
    // et rul der kan flytte sig. Uden for vinduet er svaret en ren alders-regel,
    // og en frysning dér ville bare skjule en fremtidig bevidst ændring af
    // windowStartAge/guaranteedAge. `apply_rider_development` skriver felterne
    // i samme transaktion som pensioneringen selv (migration 2026-09-10-5073).
    if (retirement.source === "rolled" && endingSeason != null
        && isInSeededWindow(r, endingSeason)) {
      Object.assign(riderPatch, noticeFreezePatch(endingSeason, retirement.retire));
      summary.retirement_notice_frozen++;
    }

    perRider.push({
      id: r.id,
      abilityPatch,
      riderPatch,
      // #5842: base_value i dev-loggen er null; motoren regner ingen værdi længere.
      logPayload: { age, abilities: levels, base_value: null, retired_this_season: retirement.retire },
      ...(gradual ? { agingPlan: buildAgingPlan({ riderId: r.id, seasonNumber: Number(seasonNumber), before: levels, after: next,
        dates: gradualAging.dates, addsWear: Boolean(wearByRider) }) } : {}),
    });

    if (retirement.retire && r.team_id) {
      retiringOnTeam.push(r.id);
    }
    summary.developed++;
  }

  // #9258: en rytter midt i et etapeløb kører det færdigt. Pensionen skrives i loggen
  // (retired_this_season), men is_retired og beskeden venter, til retirementRelease.js
  // og løbets afslutning har frigivet ham. Kan løbene ikke læses, venter de alle;
  // frigivelses-fasen spørger igen og frigiver dem, der ikke kører.
  const held = await holdRetirementsDuringRace(supabase, retiringOnTeam, ridersInActiveStageRaceFn);
  for (const p of perRider) if (held.has(p.id)) delete p.riderPatch.is_retired;
  if (held.size) summary.retirement_held_by_race = held.size;

  // ── Skriv (ATOMISK PR. RYTTER, #2361) ─────────────────────────────────────────
  // apply_rider_development committer dev-log-insert + ability-update + rider-update
  // i ÉN transaktion pr. rytter. RPC returnerer false hvis dev-log-rækken allerede
  // fandtes (INSERT ... ON CONFLICT (rider_id,season_id) DO NOTHING) — i så fald har
  // RPC'en GARANTERET ikke rørt evner/rytter, så det tælles som allerede-udviklet i
  // stedet for developed. Dette er kun en race (fx en samtidig anden kørsel) — det
  // indledende alreadyDeveloped-filter fanger den almindelige re-run-sti. Fejler et
  // RPC-kald, kaster vi straks: alle FORUDGÅENDE ryttere i dette loop er allerede
  // committet atomisk (logget OG anvendt sammen), så en re-run kun genoptager de
  // reelt uafsluttede — ingen dobbelt-udvikling, ingen "logget men ikke anvendt".
  await runBatched(perRider, 25, async ({ id, abilityPatch, riderPatch, logPayload, agingPlan }) => {
    const { data, error } = await supabase.rpc(agingPlan ? "apply_rider_development_gradual" : "apply_rider_development", {
      p_rider_id: id,
      p_season_id: seasonId,
      p_season_number: seasonNumber ?? null,
      p_ability_patch: abilityPatch,
      p_rider_patch: riderPatch,
      p_log: logPayload,
      ...(agingPlan ? { p_plan: agingPlan } : {}),
    });
    if (error) throw new Error(`apply_rider_development ${id}: ${error.message}`);
    if (data === false) {
      summary.skipped_already_done++;
      summary.developed--;
    }
  });

  return summary;
}

/**
 * #9302 · Historik og pensionsbeskeder for ALLE ryttere i sæsonens udviklingslog, ikke kun dem, denne kørsel
 * nåede. Stoppes skiftet midt i aldringen, springer genoptagelsen de færdige over, og loggen er det eneste,
 * der husker dem. Kan køres igen og igen: ét punkt pr. rytter (UNIQUE rider_id,snapshot_date,source) og én
 * besked pr. rytter (season_cutover_key). Alle punkter får samme dato, den første i loggen, også når midnat
 * passeres undervejs eller før en genoptagelse.
 *
 * Beskeden går til det hold, rytteren stadig står på: retirementRelease.js frigiver ham først bagefter.
 * En pension, der venter på et etapeløb (#9258), er ikke sat endnu; den besked sender frigivelsen.
 *
 * Kaster aldrig. Kan loggen eller de pensionerede ikke læses, er svaret fejlens tekst: efter frigivelsen findes
 * modtagerne ikke længere. En enkelt besked eller historikken, der ikke kan skrives, meldes, men stopper intet.
 *
 * @returns {Promise<string|null>}
 */
async function finishSeasonDevelopment({ supabase, seasonId, seasonNumber, notify, now, notifyTeamOwnerFn }) {
  try {
    const log = await readAll(() => supabase
      .from("rider_development_log")
      .select("rider_id, age, abilities, retired_this_season, created_at")
      .eq("season_id", seasonId), { key: "rider_id" }); // UNIQUE (rider_id, season_id)
    await saveDevelopmentHistory({ supabase, log, seasonNumber, now }).catch(reportUnfinished);
    if (notify) await notifyRetirements({ supabase, log, seasonId, now, notifyTeamOwnerFn });
    return null;
  } catch (err) {
    reportUnfinished(err);
    return err?.message || String(err);
  }
}

function reportUnfinished(err) {
  console.error("  ⚠️ #9302: historik eller pensionsbeskeder fejlede:", err?.message || err);
  captureException(err, { tags: { flow: "season-transition", stage: "rider-progression-finish" } });
}

// #2000 Udvikling-fane: season-snapshot af evnevektoren for ALLE udviklede ryttere (dækker
// AI/free-agents + giver ejede ryttere et rent sæson-grænsepunkt).
async function saveDevelopmentHistory({ supabase, log, seasonNumber, now }) {
  const first = log.reduce((earliest, row) => (row.created_at ? Math.min(earliest, Date.parse(row.created_at)) : earliest), Infinity);
  const snapshotDate = copenhagenDateString(Number.isFinite(first) ? new Date(first) : now);
  const rows = log.map((row) => {
    const abilities = {};
    for (const k of VISIBLE_ABILITIES) abilities[k] = row.abilities?.[k];
    return {
      rider_id: row.rider_id,
      snapshot_date: snapshotDate,
      source: "season_transition",
      season_number: seasonNumber ?? null,
      abilities,
    };
  });
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase
      .from("rider_derived_ability_history")
      .upsert(rows.slice(i, i + 500), { onConflict: "rider_id,snapshot_date,source", ignoreDuplicates: true });
    if (error) throw new Error(`ability history (season): ${error.message}`);
  }
}

async function notifyRetirements({ supabase, log, seasonId, now, notifyTeamOwnerFn }) {
  const ageByRider = new Map(log.filter((row) => row.retired_this_season).map((row) => [row.rider_id, row.age]));
  const riders = await readAllIn([...ageByRider.keys()], "id", () => supabase
    .from("riders")
    .select("id, firstname, lastname, team_id")
    .eq("is_retired", true));
  const onTeam = riders.filter((rider) => rider.team_id && ageByRider.has(rider.id));
  await runBatched(onTeam, 10, (rider) => {
    const name = `${rider.firstname} ${rider.lastname}`.trim();
    const age = ageByRider.get(rider.id);
    return notifyTeamOwnerFn({
      supabase, teamId: rider.team_id, type: "rider_retired", relatedId: rider.id, now,
      cutoverKey: `rider_retired:${seasonId}:${rider.id}`,
      title: `${name} has retired`,
      // #2748: pensionen frigiver nu OGSÅ trup-pladsen (retirementRelease.js kører
      // som egen fase lige efter denne motor) — beskeden skal sige det, ellers
      // gætter manageren på om han selv skal rydde op.
      message: `${name} has retired from professional cycling at age ${age}. His place in your squad is now free.`,
      metadata: {
        // Koderne hed før `notification.rider_retired.*`, som IKKE følger
        // `notif.`-konventionen i backendMessages-namespacet — de fandtes derfor
        // ikke som nøgler, og renderBackendMessage faldt altid tilbage til den
        // engelske råtekst. Danske managere fik aldrig en oversat besked.
        titleCode: "notif.riderRetired.title",
        titleParams: { name },
        messageCode: "notif.riderRetired.message",
        messageParams: { name, age },
      },
    }).catch(reportUnfinished);
  });
}

async function holdRetirementsDuringRace(supabase, riderIds, ridersInActiveStageRaceFn) {
  if (!riderIds.length) return new Set();
  try {
    return new Set(await ridersInActiveStageRaceFn(supabase, riderIds));
  } catch (err) {
    // Fejl lukket, ikke best-effort: ingen tages ud af et løb på en læsefejl. Logges her; frigivelses-fasen kaster selv ved samme fejl.
    console.error(`  ⚠️ #9258: stage race lookup failed, ${riderIds.length} retirements wait for the release phase:`, err);
    return new Set(riderIds);
  }
}

function abilitySum(abilities) {
  let s = 0;
  for (const k of VISIBLE_ABILITIES) if (abilities[k] != null) s += Number(abilities[k]);
  return s;
}
