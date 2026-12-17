// #9085 · Netværket i prøverne. MSW svarer på fetch i stedet for en server.
// En prøve beskriver sine egne svar med `server.use(...)`; de nulstilles efter
// hver prøve (setup.ts). Et kald uden svar fejler prøven (onUnhandledFrame:
// "error"), så intet kald forlader maskinen.
import { setupServer } from "msw/node";

export const server = setupServer();

/** Backendens adresse i prøverne (VITE_API_URL i vitest.config.ts). */
export const API = "https://api.cz.test";
/** Supabase-adressen i prøverne (VITE_SUPABASE_URL i vitest.config.ts). */
export const DB = "https://db.cz.test";
