// Kontrol af e4c14870 (#9479): "Max lån lige nu" må ikke stå for et nyt hold, som
// serverens lånespærre (#3134, backend/lib/newAccountGates.js) afviser. Reglen
// spejles her, uden at røre backend:
//
//   - tærsklerne står i app_config (loan_gate_min_race_days og
//     loan_gate_min_account_age_days), som alle indloggede kan læse;
//   - 0 eller ingen række = betingelsen er slået fra; begge 0 = ingen spærre;
//   - en betingelse tæller kun, når dens tærskel er over 0, og holdet slipper
//     igennem, når én af dem er opfyldt (alder i dage ELLER kørte løbsdage);
//   - løbsdage = distinkte game_day_start blandt holdets afsluttede løb.
//
// Status: "allowed" (kan låne), "blocked" (serveren afviser, med grund og tal)
// eller "unknown" (et opslag fejlede). Ved "unknown" står intet maks., men
// knappen blokeres ikke: serveren afgør (den er selv fail-open på sin konfig).

import { readAll, readAllIn } from "../../lib/readAll.ts";

type Client = typeof import("../../lib/supabase.ts").supabase;
type GateInput = {
  minRaceDays: number;
  minAccountAgeDays: number;
  raceDaysRun: number | null;
  teamCreatedAt: string | null;
  now?: number;
};
type GateResult =
  | { status: "allowed" | "unknown" }
  | { status: "blocked"; reason: "either" | "raceDaysOnly" | "accountAgeOnly"; params: {
      minRaceDays: number | null; minAccountAgeDays: number | null;
      raceDaysRun: number; accountAgeDays: number;
    } };

const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const LOAN_GATE_KEYS = ["loan_gate_min_race_days", "loan_gate_min_account_age_days"];

/** Som serverens toNonNegativeInt: alt andet end et ikke-negativt tal er 0. */
function threshold(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
}

/** Tærsklerne fra app_config-rækkerne ({ key, value }). */
export function loanGateConfig(rows: { key: string; value: unknown }[] | null) {
  const byKey = new Map((rows || []).map((row) => [row.key, row.value]));
  return {
    minRaceDays: threshold(byKey.get(LOAN_GATE_KEYS[0])),
    minAccountAgeDays: threshold(byKey.get(LOAN_GATE_KEYS[1])),
  };
}

/** Holdets alder i dage (som serverens accountAgeDays). */
export function accountAgeDays(createdAt: string | null, now = Date.now()) {
  if (!createdAt) return 0;
  const created = Date.parse(String(createdAt));
  if (!Number.isFinite(created)) return 0;
  return Math.max(0, (now - created) / MS_PER_DAY);
}

/**
 * Samme regel som serverens evaluateLoanGate. `raceDaysRun` kan være null, når
 * løbsdagene ikke er talt (fordi alderen allerede afgør det, eller opslaget fejlede).
 */
export function evaluateLoanGate({ minRaceDays, minAccountAgeDays, raceDaysRun, teamCreatedAt, now = Date.now() }: GateInput): GateResult {
  const raceDaysEnabled = minRaceDays > 0;
  const ageEnabled = minAccountAgeDays > 0;
  if (!raceDaysEnabled && !ageEnabled) return { status: "allowed" };
  const ageDays = accountAgeDays(teamCreatedAt, now);
  if (ageEnabled && ageDays >= minAccountAgeDays) return { status: "allowed" };
  if (raceDaysEnabled) {
    if (raceDaysRun == null || !Number.isFinite(raceDaysRun)) return { status: "unknown" };
    if (raceDaysRun >= minRaceDays) return { status: "allowed" };
  }
  const reason = raceDaysEnabled && ageEnabled ? "either" : raceDaysEnabled ? "raceDaysOnly" : "accountAgeOnly";
  return {
    status: "blocked",
    reason,
    params: {
      minRaceDays: raceDaysEnabled ? minRaceDays : null,
      minAccountAgeDays: ageEnabled ? minAccountAgeDays : null,
      raceDaysRun: raceDaysRun ?? 0,
      accountAgeDays: Math.floor(ageDays * 10) / 10,
    },
  };
}

/** Distinkte løbsdage blandt holdets afsluttede løb (som serverens getTeamRaceDaysRun). */
export async function countRaceDaysRun(supabase: Client, teamId: string) {
  // Kun løbs-id'er skal bruges. Flere ryttere i samme løb må derfor dele nøgle,
  // også når en side slutter midt i løbets tilmeldinger.
  const entries = await readAll<{ race_id: string }>(() => supabase
    .from("race_entries")
    .select("race_id")
    .eq("team_id", teamId), { key: "race_id" });
  const races = await readAllIn<{ game_day_start: number | null }>(
    entries.map((entry) => entry.race_id), "id",
    () => supabase.from("races").select("id, game_day_start, status").eq("status", "completed"),
  );
  const days = new Set<number>();
  for (const race of races) {
    const day = race.game_day_start;
    if (day == null || !Number.isFinite(Number(day))) continue;
    days.add(Number(day));
  }
  return days.size;
}

/** Henter tærsklerne og, kun hvis det er nødvendigt, holdets løbsdage. */
export async function loadLoanGate(supabase: Client, teamId: string, teamCreatedAt: string | null, now = Date.now()): Promise<GateResult> {
  try {
    const { data, error } = await supabase.from("app_config").select("key, value").in("key", LOAN_GATE_KEYS);
    if (error) return { status: "unknown" };
    const config = loanGateConfig(data);
    const first = evaluateLoanGate({ ...config, raceDaysRun: null, teamCreatedAt, now });
    if (first.status !== "unknown") return first;
    const raceDaysRun = await countRaceDaysRun(supabase, teamId);
    return evaluateLoanGate({ ...config, raceDaysRun, teamCreatedAt, now });
  } catch (e) {
    console.error("FinancePage loan gate lookup failed", e);
    return { status: "unknown" };
  }
}
