/**
 * Fordeler API'ets samlede kvote pr. minut, så kald, siden selv laver, aldrig kan bruge den plads,
 * spillerens egne handlinger skal bruge (#9369). Selve grænserne står i backend/routes/api.js.
 *
 * - background: siden klarer sig uden svaret og prøver igen senere.
 * - read: alt andet, der kun henter, også POST-ruter, der ikke gemmer en handling.
 * - action: resten. En ny rute, som ingen har taget stilling til, får dermed den bedste plads.
 *
 * Kontakter (feature-flags, display-flags) er bevidst IKKE background: uden dem kan en fane vise
 * noget andet, end spilleren skal se.
 */
export type QuotaClass = "background" | "read" | "action";

export const API_TOTAL_PER_MINUTE = 600;
export const API_NON_ACTION_PER_MINUTE = 540;
export const API_BACKGROUND_PER_MINUTE = 300;

const BACKGROUND = new Set([
  "POST /presence",
  "POST /achievements/check",
  "POST /riders/:id/view",
  "GET /online-count",
  "GET /me/seen-markers",
  "PUT /me/seen-markers",
  "GET /me/selection-reminder",
  "GET /forum/unread-status",
  "GET /inbox/pending",
  "GET /messages/unread-count",
]);

const READS_SENT_AS_POST = new Set([
  "POST /login-streak",
  "POST /riders/names",
  "POST /riders/extend-contracts/quote",
  "POST /scouting/estimates",
  "POST /scouting/sort-riders",
  "POST /races/strategy/preview",
  "POST /board/request/preview",
]);

export const CLASSIFIED_ROUTES = [...BACKGROUND, ...READS_SENT_AS_POST];

/** `path` er stien inde i API-routeren, altså uden /api. */
export function quotaClass(method: string, path: string): QuotaClass {
  // Express matcher ruter uden hensyn til store bogstaver og skråstreg til sidst.
  const clean = (path.toLowerCase().replace(/\/+$/, "") || "/").replace(/^\/riders\/[^/]+\/view$/, "/riders/:id/view");
  const key = `${method === "HEAD" ? "GET" : method} ${clean}`;
  if (BACKGROUND.has(key)) return "background";
  if (method === "GET" || method === "HEAD" || READS_SENT_AS_POST.has(key)) return "read";
  return "action";
}
