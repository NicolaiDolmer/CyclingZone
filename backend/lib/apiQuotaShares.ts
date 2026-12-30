/**
 * Fordeler API'ets samlede kvote pr. minut, så baggrundskald og hentninger ikke kan bruge den plads,
 * spillerens egne handlinger skal bruge (#9369). Selve grænserne står i backend/routes/api.js.
 *
 * - background: siden klarer sig uden svaret og prøver igen senere.
 * - read: alt andet, der kun henter, også POST-ruter, der ikke gemmer en handling.
 * - action: resten, også de opslag, en handling ikke kan sendes uden (prisen før "Forlæng"). En ny rute, som ingen har taget stilling til, får dermed den bedste plads.
 *
 * Kontakter (feature-flags, display-flags) er bevidst IKKE background: uden dem kan en fane vise
 * noget andet, end spilleren skal se.
 */
import type { Store } from "express-rate-limit";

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
  "POST /collect",
  "POST /login-streak",
  "POST /riders/names",
  "POST /scouting/estimates",
  "POST /scouting/sort-riders",
  "POST /races/strategy/preview",
]);

// Uden svaret er bekræft-knappen spærret. Prisen for at forlænge hentes også af sig selv, når spilleren
// åbner en af sine egne ryttere. Mange af dem i samme minut bruger derfor stadig af pladsen til handlinger.
const LOOKUPS_FOR_ACTIONS = new Set([
  "GET /riders/:id/extend-quote",
  "GET /riders/:id/release-quote",
  "GET /riders/:id/academy-release-quote",
  "GET /riders/:id/academy-demote-quote",
  "GET /riders/:id/move-race-impact",
  "GET /races/distribution/clear-preview",
]);

export const CLASSIFIED_ROUTES = [...BACKGROUND, ...READS_SENT_AS_POST, ...LOOKUPS_FOR_ACTIONS];

/** `path` er stien inde i API-routeren, altså uden /api. */
export function quotaClass(method: string, path: string): QuotaClass {
  // Express matcher ruter uden hensyn til store bogstaver og skråstreg til sidst.
  const clean = (path.toLowerCase().replace(/\/+$/, "") || "/").replace(/^\/riders\/[^/]+\/([a-z-]+)$/, "/riders/:id/$1");
  const key = `${method === "HEAD" ? "GET" : method} ${clean}`;
  if (BACKGROUND.has(key)) return "background";
  if (LOOKUPS_FOR_ACTIONS.has(key)) return "action";
  if (method === "GET" || method === "HEAD" || READS_SENT_AS_POST.has(key)) return "read";
  return "action";
}

/**
 * Tæller, der nulstilles, når klokken skifter minut. De tre fælles grænser skal bruge den, for så skifter
 * de samtidig. Bibliotekets egen tæller starter ved det første kald, hver grænse ser. Vinduerne kan så være
 * forskudt, og siden kan hente en hel kvote på hver side af et skift og bruge pladsen til handlinger.
 */
export class MinuteStore implements Store {
  localKeys = true;
  #windowMs = 60_000;
  #window = -1;
  #hits = new Map<string, number>();

  init(options: { windowMs: number }) {
    this.#windowMs = options.windowMs;
  }

  #roll() {
    const current = Math.floor(Date.now() / this.#windowMs);
    if (current !== this.#window) {
      this.#window = current;
      this.#hits.clear();
    }
    return new Date((current + 1) * this.#windowMs);
  }

  increment(key: string) {
    const resetTime = this.#roll();
    const totalHits = (this.#hits.get(key) ?? 0) + 1;
    this.#hits.set(key, totalHits);
    return { totalHits, resetTime };
  }

  decrement(key: string) {
    this.#roll();
    const hits = this.#hits.get(key) ?? 0;
    if (hits > 0) this.#hits.set(key, hits - 1);
  }

  resetKey(key: string) {
    this.#hits.delete(key);
  }

  resetAll() {
    this.#hits.clear();
  }
}
