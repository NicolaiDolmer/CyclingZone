// backend/lib/raceEntryClears.js
// #2599: eksplicitte "ryd"-markeringer. En række i `race_entry_clears` betyder at
// spilleren har trykket "Ryd dag"/"Ryd alt" og bekræftet dialogen, eller har ryddet og gemt
// på den nye planlægningsside (#9504), og dermed sagt at netop denne (race, team)-enhed skal stå tom. Markeringen slettes automatisk igen
// når spilleren selv udtager manuelt (replace_manager_race_selections, i samme transaktion
// som truppen, #9504) eller selv beder om
// auto-fill/udfyld-manglende (/races/distribution/regenerate) — først da må en
// assistent-sti fylde ud igen.
//
// Hvorfor tabellen findes: FØR den fandtes var et tomt race_entries-sæt umuligt at
// skelne fra "aldrig rørt". Den skelnen er hele pointen — #4174's ejer-beslutning
// ("har man ikke udtaget en time før, udtager assistenten") gælder hold der IKKE har
// valgt, ikke hold der har valgt tomt og bekræftet det.
//
// #4200 anden halvdel: markeringen blev respekteret af den proaktive sweep
// (raceEntryGenerator.js) men IKKE af løbs-tidens autofyld (raceRunner.
// fillMissingTeamEntries), som er den anden — og sidste — push-sti. Tre spillere
// rapporterede 24/8 at ryddede trupper kom tilbage. #4222 lukkede sweepen ved at
// springe hold med en ejer over; denne fil lukker løbs-tids-stien.
//
// NB: en ryddet enhed er IKKE en afmelding. Holdet er stadig tilmeldt løbet
// (race_withdrawals er den separate mekanik) — det stiller bare ingen ryttere.
//
// #9504: markeringen gælder KUN, mens truppen er tom. raceRunner, raceDayFloorPlan, trainNow og
// GET /selection ser bort fra den, så snart holdet har ryttere i løbet. Generatoren
// (raceEntryGenerator.js, isCleared) ser kun bort fra den ved MANUELT udtagne ryttere: står der kun
// assistentens egne, springer den stadig enheden over og lader rækkerne stå. Derfor kan markeringen
// skrives FØR rytterne fjernes; fejler gemmet, fjerner saveWithClearMarks den igen, men kun når databasen har bekræftet afvisningen.

import { fetchAllRowsChunkedIn } from "./supabasePagination.js";

// Set af team_id der eksplicit har ryddet deres udtagelse til ét løb.
export async function loadClearedTeamIds({ supabase, raceId }) {
  const { data, error } = await supabase
    .from("race_entry_clears").select("team_id").eq("race_id", raceId);
  if (error) throw new Error(`race_entry_clears select: ${error.message}`);
  return new Set((data || []).map((r) => r.team_id));
}

// #9504: den nye planlægningsside gemmer en ryddet trup som et almindeligt gem (tom
// rider_ids) plus `cleared: true`. Kun det eksplicitte flag tæller: et tomt gem uden flag
// (den gamle side, andre klienter) betyder fortsat "assistenten må udtage" som før.
export function isConfirmedClear(body, riderIds) {
  return body?.cleared === true && Array.isArray(riderIds) && riderIds.length === 0;
}

// Cloudflare-fejl (520-525) og netværksfejl (PostgREST-klienten svarer med status 0): svaret siger intet
// om, hvorvidt databasen nåede at skrive.
export const isLostResponse = (status) => status === 0 || (status >= 520 && status <= 525);
const MARK_RETRY_DELAYS_MS = [300, 1000];

// #9504 (kontrol 4): kun en fejlkode fra databasen selv (SQLSTATE, fem tegn) bekræfter, at en
// sætning blev afvist og rullet tilbage. Et gateway-svar (502/503/504) kan komme, efter at
// databasen har skrevet, og et tabt svar siger intet; begge er ukendt udfald. Det samme gælder
// SQLSTATE-klasse 08 (forbindelsen røg), og koder fra PostgREST selv (PGRST...), der ikke er databasens.
const GATEWAY_STATUSES = new Set([502, 503, 504]);
export function isConfirmedDbRejection(error, status) {
  if (!error || isLostResponse(status) || GATEWAY_STATUSES.has(status)) return false;
  const code = typeof error.code === "string" ? error.code : "";
  return /^[0-9A-Z]{5}$/.test(code) && !code.startsWith("08");
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Skriver markeringen, hvor der ingen er; en, der fandtes før (også fra en anden fane), røres ikke.
// supabaseFetchRetry prøver ikke ignoreDuplicates igen, så det sker her. Det er sikkert: nåede første
// forsøg at skrive, gør næste intet, og oprydningen kender rækken på tidspunktet, ikke på svaret.
async function addClearMarks({ supabase, teamId, raceIds, cleared_at, sleep }) {
  if (!raceIds.length) return;
  const rows = raceIds.map((race_id) => ({ race_id, team_id: teamId, cleared_at }));
  for (let attempt = 0; ; attempt += 1) {
    const { error, status } = await supabase.from("race_entry_clears")
      .upsert(rows, { onConflict: "race_id,team_id", ignoreDuplicates: true });
    if (!error) return;
    if (!isLostResponse(status) || attempt >= MARK_RETRY_DELAYS_MS.length) throw new Error(`race_entry_clears upsert: ${error.message}`);
    await sleep(MARK_RETRY_DELAYS_MS[attempt]);
  }
}

// Skriver markeringen for de løb spilleren selv har ryddet og gemt. Kaster ved fejl: uden
// markeringen ville assistenten fylde løbet igen, så et gem må aldrig melde "gemt" uden den.
// Idempotent, så spilleren trygt kan trykke Gem igen. Tidspunktet sættes ved hver skrivning,
// så dropClearMarks kan skelne en gammel markering fra en, der kom til under et andet gem.
export async function markEntriesCleared({ supabase, teamId, raceIds, now }) {
  if (!raceIds.length) return;
  const cleared_at = now.toISOString();
  const { error } = await supabase.from("race_entry_clears")
    .upsert(raceIds.map((race_id) => ({ race_id, team_id: teamId, cleared_at })), { onConflict: "race_id,team_id" });
  if (error) throw new Error(`race_entry_clears upsert: ${error.message}`);
}

/**
 * #9504: "Ryd dag/alt" (/races/distribution/clear). Holdudtagelsens to PUT-ruter bruger den ikke længere:
 * dér skriver replace_manager_race_selections mærket i samme transaktion som truppen.
 * Rytterne fjernes i `save`, og
 * markeringen ligger uden for den, så rækkefølgen afgør, hvad en fejl midtvejs efterlader:
 *   1. Markeringen skrives først. Fejler det, er intet slettet, og spilleren ser fejlen.
 *   1b. I løb, der var tomme ved læsningen, slettes assistentens auto-rækker fra før mærket
 *       (autoFillTargets); løb med en manuel rytter røres ikke.
 *   2. `save` fjerner rytterne.
 *   Fejler 1 eller 2, fjernes de markeringer, dette gem skrev (se undoClearMarks):
 *   - Afvisningen er bekræftet (1 fejlede, eller `save` kaster en fejl med `rejected: true`): intet er
 *     fjernet, så alle dette gems nye markeringer fjernes. Ellers stod de og holdt holdet hjemme.
 *   - Udfaldet er ukendt (svaret gik tabt, gateway-fejl): markeringerne bliver stående. En genlæsning
 *     kan se rytterne, mens sletningen endnu ikke er committet, og må derfor ikke fjerne noget (kontrol 5).
 *     Undtagen løb, der var tomme FØR gemmet (læst før trin 1): dem kan sletningen ikke ændre, så mærket
 *     er det eneste, gemmet skrev, og spilleren fik en fejl (Codex P1 på #9507).
 *   En markering, der fandtes før, er spillerens egen og bliver stående.
 *   3. Markeringen skrives igen. Har en anden fane gemt ryttere og fjernet markeringen mellem 1 og
 *      2, ville truppen ellers ende tom uden markering. Fejler det, og står et løb tomt uden markering,
 *      får spilleren en fejl (Gem igen retter det); ellers er løbet gemt.
 */
export async function saveWithClearMarks({ supabase, teamId, raceIds, save, clock = () => new Date(), sleep = wait, onError = () => {} }) {
  const cleared_at = clock().toISOString();
  // Hvilke løb var tomme før? Kan det ikke læses, er intet skrevet endnu, og spilleren ser fejlen.
  const emptyBefore = raceIds.length ? await racesWithoutRiders({ supabase, teamId, raceIds }) : [];
  let saveRan = false;
  let touched = []; // tomme-før-løb, hvor assistentens rester kan være slettet
  try {
    await addClearMarks({ supabase, teamId, raceIds, cleared_at, sleep });
    // Samme liste beskytter mærkerne og afgrænser DELETE, også hvis kaldet aldrig svarer.
    touched = await autoFillTargets({ supabase, teamId, raceIds: emptyBefore });
    if (touched.length) {
      // pagination-safe: kun race_id fra de slettede auto-ryttere i de udvalgte løb.
      const { data, error, status } = await supabase.from("race_entries").delete()
        .eq("team_id", teamId).eq("is_auto_filled", true).in("race_id", touched).select("race_id");
      if (error) {
        if (isConfirmedDbRejection(error, status)) touched = [];
        throw new Error(`race_entries purge (clear): ${error.message}`);
      }
      touched = [...new Set(data.map((r) => r.race_id))];
    }
    saveRan = true;
    // Løb, der var tomme før, sendes ikke med i sletningen (Codex P1 på #9506, kontrol 9): så kan gemmet
    // ikke fjerne ryttere, en anden fane har sat ind siden læsningen, og oprydningen nedenfor er sikker.
    const toEmpty = raceIds.filter((id) => !emptyBefore.includes(id));
    await save(toEmpty);
  } catch (err) {
    // Afvisningen er bekræftet, hvis gemmet aldrig kørte, eller hvis `save` siger det (err.rejected).
    await undoClearMarks({ supabase, teamId, raceIds, cleared_at, confirmed: !saveRan || err?.rejected === true, emptyBefore, touched, onError });
    throw err;
  }
  try {
    await markEntriesCleared({ supabase, teamId, raceIds, now: clock() });
  } catch (err) {
    // Ruterne sender fejlen til Sentry via onError. Står markeringen fra trin 1 stadig, er løbet ryddet og
    // gemt. Har en anden fane fjernet den, og er truppen tom, må gemmet ikke melde succes: så ville
    // assistenten fylde løbet igen, uden at spilleren fik at vide, at noget gik galt.
    onError(err);
    const unmarked = await findEmptyUnmarkedRaces({ supabase, teamId, raceIds });
    if (unmarked.length) throw new Error(`race_entry_clears: ${unmarked.length} cleared race(s) left empty without a mark`, { cause: err });
  }
}

// Codex P1 på #9506 (69c9972e): assistenten kan indsætte ryttere i et løb, der var tomt ved læsningen,
// før mærket er skrevet. Når mærket står, afviser apply_race_entry_unit_batch nye inserts under holdlåsen,
// så auto-rækker i de løb er rester fra før mærket. De slettes, medmindre løbet nu har en manuel rytter: så
// har en anden fane udtaget holdet, og det valg vinder over mærket (assistenten må top-fylde).
async function autoFillTargets({ supabase, teamId, raceIds }) {
  if (!raceIds.length) return [];
  const withAuto = new Set();
  const withManual = new Set();
  async function readEntries(ids) {
    const entries = await fetchAllRowsChunkedIn(ids, (chunk) => supabase.from("race_entries")
      .select("race_id,is_auto_filled").eq("team_id", teamId).in("race_id", chunk).order("race_id").order("rider_id"));
    for (const entry of entries) {
      if (entry.is_auto_filled) withAuto.add(entry.race_id);
      else withManual.add(entry.race_id);
    }
  }
  await readEntries(raceIds);
  const stillEmpty = raceIds.filter((id) => !withAuto.has(id) && !withManual.has(id));
  if (stillEmpty.length) {
    // #9581: en assistent kan have passeret mærketjekket uden at have committet endnu.
    // En tom batch tager samme holdlås uden at skrive. Når den er igennem, er tidligere
    // inserts synlige, og senere batches ser mærket. Først nu kan tomme løb udelukkes.
    const { error } = await supabase.rpc("apply_race_entry_unit_batch", { p_team_id: teamId, p_units: [] });
    if (error) throw new Error(`race_entries clear team lock: ${error.message}`);
    await readEntries(stillEmpty);
  }
  return raceIds.filter((id) => withAuto.has(id) && !withManual.has(id));
}

// Løb, der hverken har markering eller ryttere. Kaster, hvis det ikke kan læses: så kan gemmet ikke
// love, at løbet bliver tomt, og spilleren skal se en fejl og kan trykke Gem igen.
async function findEmptyUnmarkedRaces({ supabase, teamId, raceIds }) {
  // pagination-safe: hoejst en raekke pr. raceId (team_id+race_id er unik i race_entry_clears).
  const { data: marks, error } = await supabase.from("race_entry_clears")
    .select("race_id").eq("team_id", teamId).in("race_id", raceIds);
  if (error) throw new Error(`race_entry_clears check: ${error.message}`);
  const marked = new Set((marks || []).map((r) => r.race_id));
  const unmarked = raceIds.filter((id) => !marked.has(id));
  if (!unmarked.length) return [];
  const entries = await fetchAllRowsChunkedIn(unmarked, (ids) => supabase.from("race_entries")
    .select("race_id").eq("team_id", teamId).in("race_id", ids).order("race_id").order("rider_id"));
  const withRiders = new Set(entries.map((r) => r.race_id));
  return unmarked.filter((id) => !withRiders.has(id));
}

// Kun præcis de markeringer, dette gem skrev: en ældre, eller en fra en anden fane, har et andet
// tidspunkt og bliver stående (#9504, kontrol 3).
// - Bekræftet afvisning (`confirmed`, databasen afviste): intet er fjernet, så dette gems markeringer fjernes.
// - Ukendt udfald: intet fjernes. Sletningen kan stadig være i gang og committe efter en genlæsning,
//   så et mærke fjernet på grundlag af den ville efterlade et tomt løb uden mærke (kontrol 5).
//   Det sikre valg er, at løbet forbliver ryddet. Spilleren har fået gemmets fejl og kan gemme igen.
// - Løb, der var tomme FØR gemmet (`emptyBefore`), mister altid dette gems markering: sletningen kan ikke
//   have ændret dem (de sendes ikke med i sletningen), så et ukendt udfald er her kendt (Codex P1 på #9507).
// - Løb, hvor assistentens rester kan være slettet (`touched`), beholder altid mærket: de kan stå tomme nu.
async function undoClearMarks({ supabase, teamId, raceIds, cleared_at, confirmed, emptyBefore = [], touched = [], onError }) {
  const drop = (confirmed ? raceIds : emptyBefore).filter((id) => !touched.includes(id));
  if (!drop.length) return;
  try {
    const { error } = await supabase.from("race_entry_clears")
      .delete().eq("team_id", teamId).eq("cleared_at", cleared_at).in("race_id", drop);
    if (error) throw new Error(error.message);
  } catch (err) {
    // best-effort: spilleren skal se gemmets egen fejl. Ruterne sender denne til Sentry via onError.
    onError(new Error(`race_entry_clears undo: ${err.message}`));
  }
}

// Løb uden ryttere fra holdet lige nu. Kaster, hvis det ikke kan læses.
async function racesWithoutRiders({ supabase, teamId, raceIds }) {
  const entries = await fetchAllRowsChunkedIn(raceIds, (ids) => supabase.from("race_entries")
    .select("race_id").eq("team_id", teamId).in("race_id", ids).order("race_id").order("rider_id"));
  const withRiders = new Set(entries.map((r) => r.race_id));
  return raceIds.filter((id) => !withRiders.has(id));
}

// GET /selection: er løbet ryddet nu? Kun når truppen er tom (se øverst). Kan mærket ikke læses,
// er svaret null (ukendt): udtagelsen må ikke lukke for en oplysning, og hverken "ryddet" eller
// "assistenten udtager" må påstås. Klienterne siger, at det ikke kan ses lige nu.
export async function isRaceClearedForTeam({ supabase, teamId, raceId, riderCount, onError = () => {} }) {
  if (riderCount > 0) return false;
  try {
    const { data, error } = await supabase
      .from("race_entry_clears").select("race_id").eq("race_id", raceId).eq("team_id", teamId).maybeSingle();
    if (error) throw new Error(error.message);
    return Boolean(data);
  } catch (err) {
    // best-effort: ruten sender fejlen til Sentry via onError.
    onError(new Error(`race_entry_clears (selection): ${err.message}`));
    return null;
  }
}
