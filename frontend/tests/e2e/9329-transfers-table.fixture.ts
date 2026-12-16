// #9329 · Opdigtede opslag til billederne og målingerne af Transfers (Marked)
// på tabelstandarden. Kun mock-data: navne, hold og tal er fundet på.
//
// Preview-mocken (VITE_PREVIEW_MOCK) svarer [] på /api/transfers. Den fanger
// kaldet i sidens egen fetch, så en Playwright-route ser det aldrig. Derfor
// lægges opslagene ind foran mocken med et init-script (`installListings`).
import type { Page } from "@playwright/test";

export const ABILITY_KEYS = [
  "climbing", "time_trial", "flat", "tempo", "sprint", "acceleration", "punch", "endurance",
  "recovery", "durability", "descending", "cobblestone", "positioning", "aggression", "tactics",
];

const FIRST = ["Tobias", "Mathis", "Jonas", "Sander", "Lucas", "Emil", "Noah", "Felix", "Hugo", "Anton", "Viktor", "Oskar"];
const LAST = ["Lund", "Girard", "Vermeer", "Vik", "Moreno", "Holm", "Keller", "Rossi", "Novak", "Dahl", "Berg", "Costa", "Meyer"];
const NATIONS = ["dk", "fr", "nl", "no", "es", "de", "it", "be", "si", "se"];
const TEAMS = [
  { id: "team-rival-9329", name: "Regression VC" },
  { id: "team-north-9329", name: "Northwind Cycling" },
  { id: "team-harbor-9329", name: "Harbor Wheelers" },
];
const TYPES = ["climber", "sprinter", "puncheur", "rouleur", "time_trialist"];

/** Holdet preview-mocken logger ind som (src/preview/seedData.js TEST_TEAM). */
export const OWN_TEAM = { id: "team-e2e", name: "E2E Racing" };

function abilities(seed: number): Record<string, number> {
  return Object.fromEntries(ABILITY_KEYS.map((key, i) => [key, 50 + ((seed * 7 + i * 11) % 40)]));
}

/** `count` opslag med faste, opdigtede værdier (samme liste hver gang). */
export function buildListings(count = 40): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, i) => {
    // Hvert syvende opslag er spillerens eget (rækketone og «Administrér»).
    const seller = i % 7 === 3 ? OWN_TEAM : TEAMS[i % TEAMS.length];
    const value = 400000 + ((i * 137) % 23) * 55000;
    const rider = {
      id: `r9329-${i}`,
      firstname: FIRST[i % FIRST.length],
      lastname: LAST[(i * 5) % LAST.length],
      nationality_code: NATIONS[i % NATIONS.length],
      birthdate: `${1994 + (i % 11)}-0${1 + (i % 9)}-1${i % 9}`,
      base_value: value,
      market_value: value,
      salary: 30000 + ((i * 53) % 17) * 4000,
      contract_length: 2,
      contract_end_season: 8,
      is_u25: false,
      primary_type: TYPES[i % TYPES.length],
      secondary_type: null,
      team_id: seller.id,
      team: seller,
      ...abilities(i + 1),
    };
    const day = String(1 + (i % 14)).padStart(2, "0");
    return {
      id: `l9329-${i}`,
      rider,
      asking_price: Math.round((value * (90 + (i % 5) * 6)) / 100),
      seller,
      created_at: `2026-12-${day}T10:00:00.000Z`,
    };
  });
}

/**
 * Lægger opslagene ind foran preview-mockens fetch. Kører før sidens egne
 * scripts: `window.fetch` får en setter, og hvert lag siden lægger på (mocken,
 * fejlmåling) pakkes ind, så GET /api/transfers besvares her. Et lag, der
 * gemmer den forrige fetch som sin vej videre, får netop det forrige lag.
 */
export async function installListings(page: Page, listings: Record<string, unknown>[]): Promise<void> {
  await page.addInitScript((rows) => {
    type Input = Parameters<typeof fetch>[0];
    type Init = Parameters<typeof fetch>[1];
    const isListings = (input: Input, init: Init) => {
      const request = typeof input === "object" && "url" in input ? input : null;
      const url = typeof input === "string" ? input : request?.url ?? String(input);
      const method = String(init?.method || request?.method || "GET").toUpperCase();
      return method === "GET" && /\/api\/transfers(\?.*)?$/.test(url);
    };
    const answer = () => new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } });
    const wrap = (next: typeof fetch): typeof fetch => (input, init) => (isListings(input, init) ? Promise.resolve(answer()) : next(input, init));
    let current = wrap(window.fetch.bind(window));
    Object.defineProperty(window, "fetch", {
      configurable: true,
      get: () => current,
      set: (next: typeof fetch) => { current = wrap(next); },
    });
  }, listings);
}
