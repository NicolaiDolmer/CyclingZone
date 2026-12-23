// #9667: Do not update the injured rider. Save the substitute's effective
// role in the same INSERT as the rest of the start supplement.
const key = (entry, role) => entry.team_id + ":" + role;

export function startRescueRows(rows, occupiedEntries) {
  const occupied = new Set(occupiedEntries.map(e => key(e, e.race_role)));
  return rows.map(row => {
    const role = row.race_role;
    if ((role !== "captain" && role !== "sprint_captain") ||
        !occupied.has(key(row, role))) return row;
    return { ...row, race_role: "helper", start_rescue_role: role };
  });
}

// During schema rollout, retry only the specific undefined-column error.
export async function readStartRoles(read, columns = "race_id, rider_id, team_id, race_role") {
  const result = await read(columns + ", start_rescue_role");
  if (result.error?.code === "42703" && result.error.message?.includes("start_rescue_role")) {
    return read(columns);
  }
  return result;
}

export function firstStageIds(row) {
  if (row?.stage_number !== 1 || !Array.isArray(row.entrant_snapshot)) return [];
  const ids = row.entrant_snapshot.map(x => typeof x === "string" ? x : x?.rider_id);
  return ids.every(Boolean) ? ids : [];
}

// Read the first stage only. Missing historical evidence leaves the selection intact.
export async function confirmedStartEntries(supabase, entries) {
  const raceIds = [...new Set(entries.filter(e => e.start_rescue_role).map(e => e.race_id))];
  if (!raceIds.length) return entries;
  // pagination-safe: one stage per affected race for one team on a single race day.
  const { data, error } = await supabase.from("race_simulation_runs")
    .select("race_id, stage_number, entrant_snapshot").eq("stage_number", 1).in("race_id", raceIds);
  if (error) throw new Error(`race_simulation_runs (start roles): ${error.message}`);
  const fields = new Map();
  for (const row of data ?? []) {
    const ids = firstStageIds(row);
    if (ids.length) fields.set(row.race_id, new Set(ids));
  }
  const resolved = new Map();
  for (const [raceId, field] of fields) {
    const starters = entries.filter(e => e.race_id === raceId && field.has(e.rider_id));
    starters.sort((a, b) => a.rider_id < b.rider_id ? -1 : a.rider_id > b.rider_id ? 1 : 0);
    resolved.set(raceId, effectiveStartRoles(starters));
  }
  return entries.filter(e => !fields.has(e.race_id) || fields.get(e.race_id).has(e.rider_id))
    .map(e => resolved.has(e.race_id) ? { ...e, race_role: resolved.get(e.race_id).get(e.rider_id) } : e);
}

// Roles belong to starters. The first-stage snapshot excludes any rider who
// recovered later but never started. A valid selection always takes priority.
// A prior substitute may itself have been ruled out before a retry.
export function effectiveStartRoles(entries, startField = null) {
  const roles = new Map(entries.map(e => [e.rider_id, e.race_role]));
  if (!entries.some(e => e.start_rescue_role)) return roles;
  const starters = startField && new Set(startField);
  const eligible = starters ? entries.filter(e => starters.has(e.rider_id)) : entries;
  const occupied = new Set(eligible.map(e => key(e, e.race_role)));
  // raceRunner reads stored entries in stable team/rider order.
  for (const e of eligible) {
    const role = e.start_rescue_role;
    if (!role || occupied.has(key(e, role))) continue;
    roles.set(e.rider_id, role);
    occupied.add(key(e, role));
  }
  return roles;
}
