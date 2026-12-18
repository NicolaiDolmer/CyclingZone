// backend/lib/raceEntryAutoFillSource.js
// #5246: hvem skrev en auto-fyldt race_entries-raekke? Kilden gemmes i
// race_entries.auto_filled_source (database/2026-09-23-5246-late-fill-log.sql),
// saa assistentens late-fill kan maales for sig selv uden at blive blandet sammen
// med spillerens egen "Auto-udfyld" eller AI-holdenes generator-raekker.
//
// Kilden saettes EKSPLICIT af hver skriver. DB-triggeren giver ingen default:
// en auto-raekke uden kilde (alt fra foer #5246, eller en ny skriver der glemmer
// feltet) staar som NULL og taelles som "unknown" i maalingen, aldrig som
// late_fill. Vaerdierne skal matche CHECK-constrainten
// race_entries_auto_filled_source_check i migrationen.
export const AUTO_FILL_SOURCES = Object.freeze({
  // Assistenten fyldte et menneskeholds tomme trup kort foer start (sweep, mode=late_fill).
  LATE_FILL: "late_fill",
  // Assistenten fyldte et menneskehold der selv har slaaet den til (sweep, mode=opt_in).
  OPT_IN: "opt_in",
  // raceRunner.fillMissingTeamEntries ved loebsstart (fuld trup fra nul eller op til gulvet).
  START_RESCUE: "start_rescue",
  // Managerens egen knap: POST /races/:raceId/selection/auto og Race Hubs
  // POST /races/distribution/regenerate.
  MANAGER_AUTO: "manager_auto",
  // Generatoren fylder et AI-hold (sweep i alle tilstande, saesonskifte, admin-genvej).
  AI_GENERATOR: "ai_generator",
});

export const AUTO_FILL_SOURCE_COLUMN = "auto_filled_source";

// Deploy-raekkefoelge (#5246): Railway deployer backend FOER auto-migrate.yml har
// koert migrationen (ca. 3 min senere). I det vindue findes kolonnen ikke, og en
// skrivning der sender feltet afvises. PostgREST svarer PGRST204 ("Could not find
// the 'auto_filled_source' column ... in the schema cache"); raa Postgres svarer
// 42703 (undefined_column). Begge skal naevne netop denne kolonne, saa vi aldrig
// sluger en anden fejl.
export function isMissingAutoFillSourceColumn(err) {
  if (!err) return false;
  const code = String(err.code ?? "");
  if (code !== "PGRST204" && code !== "42703") return false;
  const text = `${err.message ?? ""} ${err.details ?? ""} ${err.hint ?? ""}`;
  return text.includes(AUTO_FILL_SOURCE_COLUMN);
}

export function stripAutoFillSource(rows) {
  return rows.map((row) => {
    if (!Object.prototype.hasOwnProperty.call(row, AUTO_FILL_SOURCE_COLUMN)) return row;
    const { [AUTO_FILL_SOURCE_COLUMN]: _omit, ...rest } = row;
    return rest;
  });
}

/**
 * Skriv race_entries-raekker med auto_filled_source, og proev EEN gang igen uden
 * feltet hvis kolonnen ikke findes endnu (vinduet mellem backend-deploy og
 * migrationen). Alle andre fejl returneres uaendret til kalderen, som selv
 * klassificerer dem (#3420-invarianten, #4959-draening osv.).
 *
 * @param {{ supabase: object, rows: Array<object>, upsertOptions?: object,
 *   dropRejectedRiders?: boolean, busyRetries?: number, sleep?: (ms: number) => Promise<void> }} args
 *   upsertOptions sat → .upsert(rows, upsertOptions), ellers .insert(rows); writeRows sat → den.
 *   #9231 fund 3: startliste-triggeren svarer "optaget", mens en rytters dato afregnes; det
 *   proeves igen op til busyRetries gange (kort pause). dropRejectedRiders (kun systemets egne
 *   skrivere: loebsstart og generator) tager en rytter, triggeren afviser paa en afregnet dato,
 *   ud og skriver resten, saa een rytter aldrig vaelter hele batchen. Spillerens egne gem faar
 *   afvisningen som fejl (409 med den sande tekst).
 * @returns {Promise<{ error: object|null, sourceDropped: boolean, writtenRows: Array<object>, droppedRiderIds: string[] }>}
 */
export async function writeRaceEntriesWithSource({
  supabase, rows, upsertOptions, dropRejectedRiders = false, busyRetries = 3,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), writeRows = null,
}) {
  // #9504: writeRows (valgfri) erstatter selve skrivningen, fx en RPC under holdlaasen;
  // genforsoeg og afregnede ryttere haandteres ens for begge veje. Svarer { error }.
  const write = (payload) => (writeRows ? writeRows(payload) : upsertOptions
    ? supabase.from("race_entries").upsert(payload, upsertOptions)
    : supabase.from("race_entries").insert(payload));
  let sourceDropped = false;
  const writeOnce = async (payload) => {
    if (sourceDropped) return (await write(stripAutoFillSource(payload)))?.error ?? null;
    const err = (await write(payload))?.error ?? null;
    if (!isMissingAutoFillSourceColumn(err)) return err;
    console.warn(
      "⚠️  race_entries.auto_filled_source findes ikke endnu (migrationen #5246 er ikke koert) — skriver uden kilden",
    );
    sourceDropped = true;
    return (await write(stripAutoFillSource(payload)))?.error ?? null;
  };
  // #9231 fund 3: DB-triggeren laaser (rytter, dato) pr. raekke. Raekker i rytterorden
  // giver alle skrivere samme laaseraekkefoelge.
  let current = sortRowsByRider(rows);
  const droppedRiderIds = [];
  let busy = 0;
  for (;;) {
    if (!current.length) return { error: null, sourceDropped, writtenRows: current, droppedRiderIds };
    const error = await writeOnce(current);
    const code = startListDateErrorCode(error);
    if (code === START_LIST_DATE_BUSY_ERROR && busy < busyRetries) {
      busy += 1;
      await sleep(150 * busy);
      continue;
    }
    if (code === START_LIST_DATE_SETTLED_ERROR && dropRejectedRiders) {
      const riderId = startListRejectedRiderId(error);
      const kept = riderId ? current.filter((row) => row.rider_id !== riderId) : current;
      if (kept.length < current.length) {
        console.warn(`⚠️  race_entries: rytter ${riderId} er afregnet paa en etapedato; skrevet uden ham (#9231)`);
        droppedRiderIds.push(riderId);
        current = kept;
        continue;
      }
    }
    return { error, sourceDropped, writtenRows: error ? [] : current, droppedRiderIds };
  }
}

/**
 * #9231 fund 3 (Codex P1 paa #9247): erstat et holds startliste for eet loeb atomisk via
 * replace_team_race_entries. Afviser startliste-triggeren en rytter, ruller hele kaldet tilbage,
 * og holdets tidligere startliste staar uroert. "Optaget" proeves igen som i
 * writeRaceEntriesWithSource. Findes RPC'en ikke endnu (vinduet mellem backend-deploy og
 * migrationen), bruges den gamle slet-og-indsaet.
 *
 * @returns {Promise<{ error: object|null, stage: "replace"|"delete"|"insert"|null, oldRowsDeleted: boolean }>}
 *   oldRowsDeleted: holdets gamle raekker for loebet er vaek (ved succes, eller hvis den gamle
 *   vej slettede og saa fejlede paa indsaetningen).
 */
export async function replaceTeamRaceEntries({
  supabase, teamId, raceId, rows, busyRetries = 3,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const payload = sortRowsByRider(rows).map((row) => ({
    rider_id: row.rider_id,
    race_role: row.race_role ?? null,
    is_auto_filled: row.is_auto_filled ?? true,
    auto_filled_source: row.auto_filled_source ?? null,
  }));
  let busy = 0;
  for (;;) {
    const { error } = await supabase.rpc("replace_team_race_entries", { p_team_id: teamId, p_race_id: raceId, p_rows: payload });
    if (isMissingReplaceTeamRaceEntriesRpc(error)) break;
    if (startListDateErrorCode(error) === START_LIST_DATE_BUSY_ERROR && busy < busyRetries) {
      busy += 1;
      await sleep(150 * busy);
      continue;
    }
    return { error: error ?? null, stage: error ? "replace" : null, oldRowsDeleted: !error };
  }
  console.warn("⚠️  replace_team_race_entries findes ikke endnu (migrationen #9231 er ikke koert) — sletter og indsaetter");
  const { error: delErr } = await supabase.from("race_entries").delete().eq("race_id", raceId).eq("team_id", teamId);
  if (delErr) return { error: delErr, stage: "delete", oldRowsDeleted: false };
  const { error: insErr } = await writeRaceEntriesWithSource({ supabase, rows, busyRetries, sleep });
  return { error: insErr ?? null, stage: insErr ? "insert" : null, oldRowsDeleted: true };
}

/** PostgREST: funktionen findes ikke (PGRST202), eller Postgres' 42883. */
export function isMissingReplaceTeamRaceEntriesRpc(err) {
  if (!err) return false;
  const message = String(err.message ?? "");
  return (err.code === "PGRST202" || err.code === "42883" || /could not find the function/i.test(message))
    && message.includes("replace_team_race_entries");
}

/** #9231 fund 3: rytteren, triggeren afviste (beskeden: "... rider <uuid> already trained ..."). */
export function startListRejectedRiderId(err) {
  return /rider ([0-9a-f-]{36}) already trained/i.exec(String(err?.message ?? ""))?.[1] ?? null;
}

/** #9231 fund 3: raekker i fast (rytter, loeb)-orden; kopi, input roeres ikke. */
export function sortRowsByRider(rows) {
  if (!Array.isArray(rows)) return rows;
  const key = (row) => `${row?.rider_id ?? ""}|${row?.race_id ?? ""}`;
  return [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/**
 * #9231 fund 3: startliste-triggeren (database/2026-12-06-9231-start-list-owns-date.sql)
 * afviser en rytter, hvis dag paa en etapedato allerede er gjort op, og svarer "optaget",
 * mens datoen afregnes. Begge koder staar i fejlbeskeden. Returnerer koden eller null.
 */
export const START_LIST_DATE_SETTLED_ERROR = "selection_rider_date_settled";
export const START_LIST_DATE_BUSY_ERROR = "selection_save_busy";
export function startListDateErrorCode(err) {
  const message = String(err?.message ?? "");
  if (message.includes(START_LIST_DATE_SETTLED_ERROR)) return START_LIST_DATE_SETTLED_ERROR;
  if (message.includes(START_LIST_DATE_BUSY_ERROR)) return START_LIST_DATE_BUSY_ERROR;
  return null;
}
