// #5115: preview-override for "Holdets udseende" (KUN preview-mocken, aldrig prod).
//
// Kontakten team_identity_5115 er slukket for alle. ?teamLook=on svarer som om den er tændt, så siden
// /team/look og knappen i Indstillinger kan prøves med opdigtede data. ?teamLook=off slukker igen.
// Huskes i localStorage. Det gemte valg lever, til siden genindlæses. Uden parameteren er alt uændret.
import { TEST_TEAM } from "./seedData.js";

const STORAGE_KEY = "cz_mock_team_look";
let identity: Record<string, unknown> = {
  team_id: TEST_TEAM.id, team_name: TEST_TEAM.name, livery: null, version: 0, team_country: null, team_country_next: null,
  team_country_next_season: null, manager_country: null,
};
const COUNTRIES = ["DK", "NO", "SE", "FI", "NL", "BE", "FR", "IT", "ES", "DE", "GB", "US", "AU", "CO", "PT", "CH", "AT", "SI", "PL", "CZ", "IE", "CA", "NZ", "JP", "EC", "ER"];

export function previewTeamLookEnabled() {
  try {
    const param = new URLSearchParams(window.location.search).get("teamLook");
    if (param === "on") localStorage.setItem(STORAGE_KEY, "1");
    if (param === "off") localStorage.setItem(STORAGE_KEY, "0");
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false; // storage kan være blokeret; preview uden override
  }
}
// Læses ved indlæsning, så parameteren virker, før en side omskriver URL'en.
previewTeamLookEnabled();

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

/** Svar for holdets udseende; null = ikke vores route (eller overriden er ikke tændt). */
export function teamLookPreviewRoute(url: string, method: string, init?: { body?: unknown }): Response | null {
  if (!previewTeamLookEnabled()) return null;
  if (/\/api\/teams\/identities$/.test(url)) return json({ enabled: true, teams: [{ team_id: identity.team_id, livery: identity.livery, country: identity.team_country }] });
  if (method === "GET" && /\/rest\/v1\/countries\?/.test(url)) return json(COUNTRIES.map((iso2) => ({ iso2 })));
  if (!/\/api\/teams\/my\/identity$/.test(url)) return null;
  if (method === "PUT") {
    const { team_country, ...change } = JSON.parse(String(init?.body ?? "{}"));
    // Som serveren: det første land gælder nu, et senere skift gælder fra næste sæson.
    const country = team_country === undefined ? {}
      : identity.team_country ? { team_country_next: team_country, team_country_next_season: 3 } : { team_country };
    identity = { ...identity, ...change, ...country, version: Number(identity.version) + 1 };
    return json({ identity });
  }
  return json({ identity, sponsors: { chest: "Meridian Bank", sleeve: "Meridian Bank" } });
}
