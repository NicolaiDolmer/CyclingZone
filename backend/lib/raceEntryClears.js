// backend/lib/raceEntryClears.js
// #2599: eksplicitte "ryd"-markeringer. En række i `race_entry_clears` betyder at
// spilleren har trykket "Ryd dag"/"Ryd alt" og bekræftet dialogen, eller har ryddet og gemt
// på den nye planlægningsside (#9504), og dermed sagt at netop denne (race, team)-enhed skal stå tom. Markeringen slettes automatisk igen
// når spilleren selv udtager manuelt (raceSelection.js) eller selv beder om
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
// skrives FØR rytterne fjernes; fejler gemmet, fjerner saveWithClearMarks den igen.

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

// Skriver markeringen, hvor der ingen er, og svarer med netop de løb, den blev skrevet for. Databasen
// afgør det i samme sætning, så en markering, der fandtes før (også fra en anden fane), aldrig tælles med.
async function addClearMarks({ supabase, teamId, raceIds, cleared_at }) {
  if (!raceIds.length) return [];
  const { data, error } = await supabase.from("race_entry_clears")
    .upsert(raceIds.map((race_id) => ({ race_id, team_id: teamId, cleared_at })), { onConflict: "race_id,team_id", ignoreDuplicates: true })
    .select("race_id");
  if (error) throw new Error(`race_entry_clears upsert: ${error.message}`);
  return (data || []).map((r) => r.race_id);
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
 * #9504: gem en trup, hvor nogle løb er ryddet. Rytterne fjernes i RPC'ens egen transaktion, og
 * markeringen ligger uden for den, så rækkefølgen afgør, hvad en fejl midtvejs efterlader:
 *   1. Markeringen skrives først. Fejler det, er intet slettet, og spilleren ser fejlen.
 *   2. `save` fjerner rytterne. Fejler det, står truppen urørt, og de markeringer, trin 1 skrev,
 *      fjernes igen: ellers stod de og ventede på, at rytterne blev taget ud én for én, og holdt så
 *      holdet hjemme. En markering, der fandtes før, er spillerens egen og bliver stående.
 *   3. Markeringen skrives igen. Har en anden fane gemt ryttere og fjernet markeringen mellem 1 og
 *      2, ville truppen ellers ende tom uden markering. Best effort: 1 er allerede gemt.
 */
export async function saveWithClearMarks({ supabase, teamId, raceIds, save, clock = () => new Date(), onError = () => {} }) {
  const cleared_at = clock().toISOString();
  const added = await addClearMarks({ supabase, teamId, raceIds, cleared_at });
  try {
    await save();
  } catch (err) {
    await undoClearMarks({ supabase, teamId, raceIds: added, cleared_at, onError });
    throw err;
  }
  try {
    await markEntriesCleared({ supabase, teamId, raceIds, now: clock() });
  } catch (err) {
    // best-effort: løbet er gemt, og markeringen fra trin 1 står. Ruterne sender fejlen til Sentry via onError.
    onError(err);
  }
}

// Kun præcis de markeringer, dette gem skrev: har en anden fane ryddet løbet imens, har dens markering
// et nyere tidspunkt og bliver stående.
async function undoClearMarks({ supabase, teamId, raceIds, cleared_at, onError }) {
  if (!raceIds.length) return;
  try {
    const { error } = await supabase.from("race_entry_clears")
      .delete().eq("team_id", teamId).eq("cleared_at", cleared_at).in("race_id", raceIds);
    if (error) throw new Error(error.message);
  } catch (err) {
    // best-effort: spilleren skal se gemmets egen fejl. Ruterne sender denne til Sentry via onError.
    onError(new Error(`race_entry_clears undo: ${err.message}`));
  }
}

/**
 * Løbet har fået ryttere igen, så den gamle markering er forældet. Kun markeringer fra før gemmet
 * begyndte slettes: en nyere kommer fra en anden fane, der har ryddet løbet i mellemtiden.
 */
export async function dropClearMarks({ supabase, teamId, raceId, before }) {
  const { error } = await supabase.from("race_entry_clears")
    .delete().eq("race_id", raceId).eq("team_id", teamId).lt("cleared_at", before.toISOString());
  return { error };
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
