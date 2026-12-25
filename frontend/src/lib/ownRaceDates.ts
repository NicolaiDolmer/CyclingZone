// #9090: står et løbs datoer ved siden af starttiden i spillerens egen tid, skal de følge samme ur.
const onClock = (at: Date, timeZone?: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone,
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
};
const instant = (iso: string | null | undefined) => {
  const at = new Date(iso ?? NaN);
  return Number.isNaN(at.getTime()) ? null : at;
};

/**
 * Løbets første og sidste dag på spillerens eget ur, eller null når der ikke er en periode at vise.
 * Etaperne i ét løb ligger på forskellige klokkeslæt, så hver ende regnes af sin egen etapes start.
 * Spildagene ("YYYY-MM-DD", dansk tid) bruges kun, når tidspunktet mangler og de to ure går ens.
 */
export function ownRaceRange(
  raceStart: string | null | undefined, raceEnd: string | null | undefined,
  firstStart: string | null | undefined, lastStart: string | null | undefined,
): [string, string] | null {
  const first = instant(firstStart);
  const last = instant(lastStart);
  const sameClock = !first || onClock(first).time === onClock(first, "Europe/Copenhagen").time;
  const start = first ? onClock(first).day : raceStart;
  const end = last && first ? onClock(last).day : sameClock ? raceEnd : null;
  return start && end && start !== end ? [start, end] : null;
}
