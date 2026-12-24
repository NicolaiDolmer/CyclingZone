// #8389 / #9392: opvarmning af læsningerne bag et "Træn nu"-tryk.
//
// loadInstantConditions (trainNowInstantCondition7737.js) læser datoens spor én tabel ad gangen.
// Den bruges også af løbsmotoren og røres derfor ikke. En side kan i stedet starte de samme
// læsninger her; svarene ligger så klar i sidens klient (pageReads8389.js).
//
// Rækkefølgen mellem runderne SKAL blive: kvitteringerne læses før løbets belastning og datoens
// afregning, og rytterens form til sidst. Så ses en etape eller afregning, der gemmes imens,
// aldrig som en kvittering uden sit bevis.
import { loadTrainNowInstantRiderIds } from "./trainNowLock.js";
import { firstPage } from "./pageReads8389.js";

const DATE_FIELDS = 5;

/** @param {{ db: any, riderIds: string[], tickDate: string }} args  `db` = sidens klient */
export async function warmInstantEvidence({ db, riderIds, tickDate }) {
  if (!riderIds.length) return;
  const stamped = [...await loadTrainNowInstantRiderIds({ supabase: db, tickDate, riderIds })];
  if (!stamped.length) return;
  const read = async (query) => (await query).data ?? [];
  // pagination-safe: ét stempel pr. rytter på datoen, én trup.
  // schema-columns-ok: instant_entry_snapshot er tilføjet af #7737.
  const locks = await read(db.from("training_train_now_locks")
    .select("rider_id, team_id, season_id, instant_entry_snapshot").eq("tick_date", tickDate).in("rider_id", stamped));
  const groups = new Map();
  for (const lock of locks) {
    const key = `${lock.team_id}:${lock.season_id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(lock);
  }
  await Promise.all([...groups.values()].map(async (group) => {
    const ids = group.map((lock) => lock.rider_id);
    const dateQuery = (table) => db.from(table).select("*").eq("tick_date", tickDate).eq("season_id", group[0].season_id);
    // pagination-safe: ét holds dato og én trup.
    const [, receipts] = await Promise.all([
      read(dateQuery("training_date_work").eq("team_id", group[0].team_id)),
      read(dateQuery("training_rider_ticks").in("rider_id", ids).order("game_day")),
    ]);
    const [settlements] = await Promise.all([
      read(dateQuery("training_condition_settlements").in("rider_id", ids)),
      firstPage(dateQuery("training_race_loads").in("rider_id", ids)
        .order("rider_id").order("game_day").order("race_id").order("stage_number")),
    ]);
    const settled = settlements.map((row) => row.rider_id);
    // Kun ryttere, hvis dag ikke er færdig, får deres form læst én ad gangen.
    const unfinished = group.filter((lock) => {
      const done = receipts.filter((row) => row.rider_id === lock.rider_id).map((row) => Number(row.game_day));
      const reserved = (lock.instant_entry_snapshot?.slots ?? []).map((slot) => Number(slot.gameDay));
      return !settled.includes(lock.rider_id) && (!done.length || new Set([...done, ...reserved]).size < DATE_FIELDS);
    });
    await Promise.all([
      // pagination-safe: én række pr. rytter i én trup.
      settled.length ? read(db.from("rider_condition").select("rider_id, form, fatigue").in("rider_id", settled)) : null,
      // pagination-safe: højst én række (rider_id er nøgle).
      ...unfinished.map((lock) => read(db.from("rider_condition").select("rider_id, form, fatigue").eq("rider_id", lock.rider_id))),
    ]);
  }));
}
