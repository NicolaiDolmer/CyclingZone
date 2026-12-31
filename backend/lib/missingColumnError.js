/**
 * #9561 · Fejl fra en kolonne, der ikke findes endnu (Postgres 42703, PostgREST PGRST204).
 * @param {any} error
 * @param {string} column
 * @returns {boolean}
 */
export function isMissingColumnError(error, column) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (code === "42703" || code === "PGRST204") && message.includes(column);
}
