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
