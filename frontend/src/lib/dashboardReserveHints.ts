// #9181 · Dashboardet vises efter højst 1,5 s, også når "Dagens etaper" og
// holdudtagelsens kontrol ikke er færdige. Det gav to hop i feltet:
//   - striben reserverede plads til et kort og forsvandt igen på dage uden
//     løb, så hele siden rykkede ~265 px op;
//   - "Udtag dit løbshold" kom efter visning og skubbede alt under sig ned.
// Pladsen reserveres derfor kun, når enheden ved, hvad svaret plejer at være:
// det seneste svar huskes pr. hold (og for striben pr. København-dag) og
// bruges, indtil det friske svar er hentet. Ukendt svar = samme opførsel som
// før. Huskes kun for en indlogget spiller med et hold (kalderen sørger for det).

export const DASHBOARD_RESERVE_KEY = "cz_dashboard_reserve_9181";

type Hints = {
  teamId: string;
  /** København-dagen svaret om dagens etaper gælder for. */
  day?: string | null;
  stages?: boolean;
  squad?: boolean;
  /** Havde det manglende løb en nedtælling? Skelettet viser kun linjen, hvis ja. */
  squadCountdown?: boolean;
};

type ReadStore = Pick<Storage, "getItem"> | null | undefined;
type WriteStore = Pick<Storage, "getItem" | "setItem"> | null | undefined;

function defaultStorage(): Storage | undefined {
  return globalThis.localStorage;
}

function read(teamId: string | null | undefined, storage?: ReadStore): Hints | null {
  if (!teamId) return null;
  try {
    const store = storage === undefined ? defaultStorage() : storage;
    const raw = store?.getItem(DASHBOARD_RESERVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Hints;
    return parsed && parsed.teamId === teamId ? parsed : null;
  } catch {
    return null;
  }
}

function write(teamId: string, patch: Partial<Hints>, storage?: WriteStore): void {
  try {
    const store = storage === undefined ? defaultStorage() : storage;
    if (!store) return;
    const current = read(teamId, store) ?? { teamId };
    store.setItem(DASHBOARD_RESERVE_KEY, JSON.stringify({ ...current, ...patch, teamId }));
  } catch {
    // Blokeret lager: intet huskes, siden opfører sig som før.
  }
}

/** Havde holdet etaper i dag sidst vi så efter? null = ukendt (ny dag, nyt hold, intet lager). */
export function readTodayStagesHint(teamId: string | null | undefined, day: string | null | undefined, storage?: ReadStore): boolean | null {
  const hints = read(teamId, storage);
  if (!hints || !day || hints.day !== day || typeof hints.stages !== "boolean") return null;
  return hints.stages;
}

export function writeTodayStagesHint(teamId: string, day: string | null | undefined, stages: boolean, storage?: WriteStore): void {
  if (!day) return;
  write(teamId, { day, stages }, storage);
}

/** Manglede holdet en udtagelse sidst vi så efter? null = ukendt. */
export function readSquadCtaHint(teamId: string | null | undefined, storage?: ReadStore): boolean | null {
  const hints = read(teamId, storage);
  return hints && typeof hints.squad === "boolean" ? hints.squad : null;
}

/** Havde kortet en nedtælling sidst? null = ukendt (så antages ja, som før). */
export function readSquadCtaCountdownHint(teamId: string | null | undefined, storage?: ReadStore): boolean | null {
  const hints = read(teamId, storage);
  return hints && typeof hints.squadCountdown === "boolean" ? hints.squadCountdown : null;
}

export function writeSquadCtaHint(teamId: string, missing: boolean, storage?: WriteStore, countdown?: boolean): void {
  write(teamId, typeof countdown === "boolean" ? { squad: missing, squadCountdown: countdown } : { squad: missing }, storage);
}

/** Ved logud: næste spiller på enheden må ikke arve forrige holds svar. */
export function clearDashboardReserveHints(storage?: Pick<Storage, "removeItem"> | null): void {
  try {
    const store = storage === undefined ? defaultStorage() : storage;
    store?.removeItem(DASHBOARD_RESERVE_KEY);
  } catch {
    // Blokeret lager: intet at rydde.
  }
}

/** Efter et gemt hold er det huskede "mangler" forældet; næste visning reserverer ikke. */
export function forgetSquadCtaHint(storage?: WriteStore): void {
  try {
    const store = storage === undefined ? defaultStorage() : storage;
    const raw = store?.getItem(DASHBOARD_RESERVE_KEY);
    if (!store || !raw) return;
    const parsed = JSON.parse(raw) as Hints;
    if (parsed?.teamId) store.setItem(DASHBOARD_RESERVE_KEY, JSON.stringify({ ...parsed, squad: false }));
  } catch {
    // Blokeret eller ødelagt lager: intet at glemme.
  }
}
