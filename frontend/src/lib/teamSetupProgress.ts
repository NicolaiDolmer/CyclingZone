// Første oplevelse efter bekræftelseslinket (#8940): holdet oprettes af ét
// langsomt PUT /api/teams/my (målt 12,1 s), som indsætter holdrækken FØRST og
// derefter tildeler start-trup, sponsoraftale, akademi osv. Før viste Layout
// dashboardet parallelt og genindlæste siden bagefter (#2102), så en ny spiller
// så tomme kort, kort der hoppede ind og fire fulde sideindlæsninger.
//
// Her bor de rene regler for "er holdet klar?" og "hvilke trin er færdige?", så
// Layout kan vise én rolig klar-skærm og først montere siderne, når holdet er
// klar. Hakkerne er ægte: de læses fra databasen, aldrig fra et ur.

/** Et hold yngre end dette kan være "under oprettelse"; ældre hold aldrig. */
export const TEAM_SETUP_WINDOW_MS = 90_000;

/**
 * Sponsoraftalen oprettes kun mens en sæson kører (midSeasonSponsor.js springer
 * over mellem sæsoner). Er truppen på plads, og der stadig ingen aftale er så
 * længe efter oprettelsen, kommer den ikke, så venter vi ikke på den.
 */
export const SPONSOR_GRACE_MS = 25_000;

/**
 * Klar-skærmen står aldrig længere end dette (målt på enhedens eget ur, ikke
 * serverens): så vises spillet, fail-open, uanset hvad netværket gør. Målt
 * normaltid er ca. 12 s.
 */
export const TEAM_SETUP_HARD_CAP_MS = 45_000;

/**
 * Kun konti yngre end dette kan møde klar-skærmen. Alle andre spillere går lige
 * igennem, præcis som før (ingen ekstra ventetid, ingen ny loader).
 */
export const NEW_ACCOUNT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Er kontoen ny nok til, at holdet kan mangle eller være under oprettelse? */
export function isNewAccount(accountCreatedAt: string | null | undefined, nowMs: number): boolean {
  const createdMs = Date.parse(accountCreatedAt ?? "");
  if (!Number.isFinite(createdMs)) return false;
  return nowMs - createdMs <= NEW_ACCOUNT_WINDOW_MS;
}

/** Hvor ofte klar-skærmen læser fremskridtet. */
export const TEAM_SETUP_POLL_MS = 800;

/** Kort pause så spilleren når at se det sidste hak, før dashboardet kommer. */
export const TEAM_SETUP_FINAL_BEAT_MS = 700;

const READY_MARKER_PREFIX = "cz-team-ready:";

export type TeamSetupTeam = {
  id: string;
  name?: string | null;
  created_at?: string | null;
  starter_squad_allocated_at?: string | null;
};

export type TeamSetupProgress = {
  team: TeamSetupTeam | null;
  riderCount: number;
  hasSponsor: boolean;
};

export type TeamSetupStepKey = "team" | "riders" | "sponsor";

export type TeamSetupStep = { key: TeamSetupStepKey; done: boolean; count?: number };

/** Minimal lagerflade, så tests ikke skal bygge et helt `Storage`. */
export type MarkerStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * Er holdet stadig midt i oprettelsen? Bruges når siden indlæses (fx genindlæst
 * af spilleren) mens serveren endnu er i gang: holdrækken findes allerede med
 * manager-navn, men truppen eller sponsoraftalen mangler.
 */
export function isTeamStillBeingSetUp(progress: TeamSetupProgress | null, nowMs: number): boolean {
  const team = progress?.team;
  if (!progress || !team?.id) return false;
  const createdMs = Date.parse(team.created_at ?? "");
  // Ukendt alder eller ældre hold: aldrig en klar-skærm. Fail-open, så et
  // gammelt hold uden sponsor ikke kan låses ude af spillet.
  if (!Number.isFinite(createdMs)) return false;
  if (nowMs - createdMs > TEAM_SETUP_WINDOW_MS) return false;
  return !isTeamSetupComplete(progress, nowMs);
}

export function isTeamSetupComplete(progress: TeamSetupProgress | null, nowMs: number): boolean {
  const team = progress?.team;
  if (!progress || !team?.starter_squad_allocated_at) return false;
  if (progress.hasSponsor) return true;
  const createdMs = Date.parse(team.created_at ?? "");
  return !Number.isFinite(createdMs) || nowMs - createdMs > SPONSOR_GRACE_MS;
}

/**
 * De tre trin på klar-skærmen, i den rækkefølge serveren udfører dem. Er
 * oprettelsen færdig uden sponsoraftale (mellem sæsoner), vises sponsortrinnet
 * ikke: et hak der aldrig kommer, må ikke stå og vente.
 */
export function deriveTeamSetupSteps(
  progress: TeamSetupProgress | null,
  { finished = false }: { finished?: boolean } = {},
): TeamSetupStep[] {
  const teamDone = Boolean(progress?.team?.id);
  const riderCount = progress?.riderCount ?? 0;
  const ridersDone = teamDone && Boolean(progress?.team?.starter_squad_allocated_at) && riderCount > 0;
  const sponsorDone = ridersDone && Boolean(progress?.hasSponsor);
  const steps: TeamSetupStep[] = [
    { key: "team", done: teamDone },
    { key: "riders", done: ridersDone, count: ridersDone ? riderCount : undefined },
  ];
  if (sponsorDone || !finished) steps.push({ key: "sponsor", done: sponsorDone });
  return steps;
}

type CountResult = { count?: number | null; error?: unknown } | null | undefined;

/** Den del af supabase-klienten, som fremskridtsopslaget bruger. */
export type TeamSetupClient = {
  // supabase-js' query-builder er dybt generisk; kun kæden nedenfor bruges.
  from(table: string): any;
};

/**
 * Læser fremskridtet direkte fra databasen (RLS: teams og riders er offentlige,
 * sponsor_contracts kun for ejeren). En fejl i et delkald tæller som "ikke
 * færdig endnu", aldrig som færdig. Fejler selve holdopslaget, kastes fejlen:
 * den må aldrig læses som "intet hold".
 */
export async function readTeamSetupProgress(supabase: TeamSetupClient, userId: string): Promise<TeamSetupProgress> {
  const { data: team, error } = await supabase
    .from("teams")
    .select("id, name, created_at, starter_squad_allocated_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!team?.id) return { team: null, riderCount: 0, hasSponsor: false };

  const [riders, sponsor]: [CountResult, CountResult] = await Promise.all([
    supabase.from("riders").select("id", { count: "exact", head: true }).eq("team_id", team.id),
    supabase.from("sponsor_contracts").select("team_id", { count: "exact", head: true }).eq("team_id", team.id),
  ]);
  return {
    team,
    riderCount: riders?.error ? 0 : (riders?.count ?? 0),
    hasSponsor: !sponsor?.error && (sponsor?.count ?? 0) > 0,
  };
}

/**
 * Har denne enhed set brugerens hold før? Så slipper eksisterende spillere for
 * at vente på holdopslaget, før siden tegnes. Kun en genvej: uden markør venter
 * Layout blot på det ene opslag, den viser aldrig noget forkert.
 */
export function hasTeamReadyMarker(storage: MarkerStorage | null | undefined, userId: string | null | undefined): boolean {
  if (!userId) return false;
  try {
    return storage?.getItem(READY_MARKER_PREFIX + userId) === "1";
  } catch {
    return false;
  }
}

export function writeTeamReadyMarker(storage: MarkerStorage | null | undefined, userId: string | null | undefined): void {
  if (!userId) return;
  try {
    storage?.setItem(READY_MARKER_PREFIX + userId, "1");
  } catch {
    // Blokeret lager: næste besøg venter blot på holdopslaget igen.
  }
}

export function safeLocalStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}
