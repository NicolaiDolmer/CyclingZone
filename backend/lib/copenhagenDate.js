// Dagens kalenderdato i Europe/Copenhagen som YYYY-MM-DD (#8681), til sammenligning med
// datoer uden klokkeslæt (seasons.start_date) og med en mails "gyldig til"-dato.
export function copenhagenDate(now) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Copenhagen", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}
