import { privateKey, viewerKey, type DataScope } from "./queryRuntime.ts";

// #6494 trin 1: ét sted for query-nøgler pr. domæne. En side bygger aldrig en nøgle selv:
// den kalder `queryKeys.<domæne>.<ressource>(scope, ...)`. Så kan Dashboard og Indbakke dele
// en indgang (samme funktion = samme nøgle), og en invalidering staver aldrig forkert.
//
// Tre slags nøgler:
// - privat, holdbunden (`privateKey`): afhænger af spillerens hold (truppen, bud, økonomi).
// - privat, spillerbunden (`viewerKey`): afhænger af kontoen, ikke holdet (indbakke, indstillinger).
// - offentlig (`publicKey`): ens for alle (rytterprofilens faste data, løbets etaper).
// Private nøgler bærer login-generation og viewer, så et kontoskift aldrig kan ramme den
// forrige kontos indgang; runtime rydder dem desuden ved skiftet. Offentlige nøgler ryddes
// også ved kontoskift (runtime rydder hele cachen), men de deles mellem sider i samme login.
//
// Nøgler må aldrig bære tokens eller e-mailadresser (de havner i devtools og fejlrapporter):
// `assertSafeKeyPart` afviser dem.

export type KeyPart = string | number | boolean | null | undefined | Readonly<Record<string, string | number | boolean | null | undefined>>;

const JWT_PREFIX = /^eyJ[A-Za-z0-9_-]{8,}/;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

export function assertSafeKeyPart(part: unknown): void {
  if (typeof part === "string") {
    if (JWT_PREFIX.test(part) || EMAIL.test(part) || /^Bearer\s/i.test(part)) {
      throw new Error("Query key part looks like a token or e-mail address");
    }
    return;
  }
  if (part && typeof part === "object") {
    for (const value of Object.values(part)) assertSafeKeyPart(value);
  }
}

function safe(parts: readonly KeyPart[]): readonly KeyPart[] {
  for (const part of parts) assertSafeKeyPart(part);
  return parts;
}

export function publicKey(resource: string, ...parameters: KeyPart[]) {
  return ["public", resource, ...safe(parameters)] as const;
}

const team = (resource: string) => (scope: DataScope, ...parameters: KeyPart[]) =>
  privateKey(scope, resource, ...safe(parameters));
const viewer = (resource: string) => (scope: DataScope, ...parameters: KeyPart[]) =>
  viewerKey(scope, resource, ...safe(parameters));
const open = (resource: string) => (...parameters: KeyPart[]) => publicKey(resource, ...parameters);
export const MARKET_RESERVATION_RESOURCE = "market:reserved-balance";

/** Domænerne i trin 2's rækkefølge (Dashboard, Indbakke, rytterprofil, løbsside, Mit hold). */
export const queryKeys = Object.freeze({
  market: Object.freeze({
    reservation: team(MARKET_RESERVATION_RESOURCE),
    auctionRecovery: team("market:auction-recovery"),
  }),
  dashboard: Object.freeze({
    // Dashboardets eksisterende nøgler bor i dashboardData.ts (#8020) og flyttes hertil,
    // når siden røres næste gang; nye Dashboard-ressourcer oprettes her.
    core: team("dashboard:core"),
  }),
  inbox: Object.freeze({
    list: viewer("inbox:list"),
    thread: viewer("inbox:thread"),
    unreadCount: viewer("inbox:unread"),
  }),
  rider: Object.freeze({
    /** Profilen viser holdets scoutede viden (evner kan afvige pr. hold): holdbunden. */
    profile: team("rider:profile"),
    results: open("rider:results"),
  }),
  race: Object.freeze({
    overview: open("race:overview"),
    stages: open("race:stages"),
    results: open("race:results"),
    /** Holdets udtagelse til løbet. Serveren finder holdet ud fra login; ryddes også ved holdskift. */
    teamEntry: viewer("race:team-entry"),
  }),
  training: Object.freeze({
    me: viewer("training:me"),
    roster: viewer("training:roster"),
    trainNow: viewer("training:train-now"),
    raceNote: viewer("training:race-note"),
  }),
  raceCentre: Object.freeze({
    schedule: open("race-centre:schedule"),
    races: open("race-centre:races"),
    divisions: open("race-centre:divisions"),
    profile: open("race-centre:profile"),
    ownRows: team("race-centre:own-rows"),
    trainOnly: team("race-centre:train-only"),
    next: team("race-centre:next"),
    results: team("race-centre:results"),
  }),
  squad: Object.freeze({
    riders: team("squad:riders"),
    summary: team("squad:summary"),
    /** #8931: holdets plads i truppens ungdomsgruppe. */
    youthSeat: team("squad:youth-seat"),
  }),
});

/** Prefix for alle private nøgler i én login-generation (til invalidering af et helt login). */
export function privatePrefix(scope: DataScope) {
  return ["private", scope.generation, scope.viewerId] as const;
}
