// #9090: står et løbs datoer ved siden af starttiden i spillerens egen tid, skal de følge samme ur.
const plainDate = (at: Date, timeZone?: string) =>
  new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(timeZone ? { timeZone } : {}) }).format(at);

/** Flytter en spildag ("YYYY-MM-DD") til spillerens egen dato, ud fra hvor løbets start falder på de to ure. */
export function ownRaceDate(gameDay: string, startIso: string | null | undefined): string {
  const start = new Date(startIso ?? NaN);
  const day = Date.parse(`${gameDay}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(day)) return gameDay;
  const shift = Date.parse(`${plainDate(start)}T00:00:00Z`) - Date.parse(`${plainDate(start, "Europe/Copenhagen")}T00:00:00Z`);
  return new Date(day + shift).toISOString().slice(0, 10);
}
