// Akademi-graduerings-sweep (#932). Auto-resolverer pending graduates hvor
// override-vinduet (deadline) er udløbet, via default-kæden (promover→sælg).
// Spejler trainingSweep.js: kun efter kl. 22 dansk tid, gated på academy_enabled,
// idempotent (kun status='pending' med passeret deadline; resolveGraduation flytter
// status, så gentaget kørsel er en no-op). Per-rytter try/catch isolerer fejl.
//
// #5133: sweepet ÅBNER nu også vinduer, ikke kun lukker dem. Første skridt hver
// nat er missedGraduateSweep — en akademirytter der faldt ud af sæson-
// transitionens batch fik tidligere først en ny chance ved næste sæsonskifte
// (op mod fem uger stillestående). Rækkefølgen er bevidst: den nyoprettede
// række har deadline = now + DEADLINE_DAYS og bliver derfor IKKE auto-resolveret
// i samme kørsel — manageren får sit fulde override-vindue.

import type { SupabaseClient } from "@supabase/supabase-js";

import { shouldSweepNow } from "./trainingSweep.js";
import { isAcademyEnabled } from "./academyFlag.js";
import { fetchAllRows } from "./supabasePagination.js";
import { defaultResolveGraduate } from "./academyGraduation.js";
import { runMissedGraduateSweep } from "./missedGraduateSweep.js";

// #7474: ét sweep ad gangen i processen. Et tick med mange udløbne vinduer (701
// den 1/11) tog over 5 minutter, så næste tick startede oven i det og afgjorde de
// samme ryttere en gang til (dobbeltbesked til 7 managere).
let sweepInFlight = false;

type ActiveSeason = { id: string; number: number };

type PendingGraduationRow = { team_id: string; rider_id: string; deadline: string };

type BackfillResult = {
  created: number;
  duplicates: number;
  failed: number;
  checked: number;
  errors: object[];
  error?: string;
};

type SweepArgs = {
  supabase: SupabaseClient;
  now?: Date;
  resolveFn?: (
    supabase: SupabaseClient,
    graduate: { teamId: string; riderId: string; seasonNumber: number; now: Date },
  ) => Promise<unknown>;
  isEnabled?: (supabase: SupabaseClient) => Promise<boolean>;
  backfillFn?: (args: {
    supabase: SupabaseClient;
    now: Date;
    season: ActiveSeason;
    isEnabled: () => Promise<boolean>;
  }) => Promise<BackfillResult>;
};

export async function runAcademyGraduationSweep(args: SweepArgs = {} as SweepArgs) {
  if (sweepInFlight) return { processed: 0, skipped: "already_running" };
  sweepInFlight = true;
  try {
    return await runSweepOnce(args);
  } finally {
    sweepInFlight = false;
  }
}

async function runSweepOnce({
  supabase, now = new Date(),
  resolveFn = defaultResolveGraduate, isEnabled = isAcademyEnabled,
  backfillFn = runMissedGraduateSweep,
}: SweepArgs = {} as SweepArgs) {
  if (!shouldSweepNow(now)) return { processed: 0, skipped: "before_window" };
  if (!(await isEnabled(supabase))) return { processed: 0, skipped: "flag_off" };

  const { data: season } = await supabase
    .from("seasons").select("id, number").eq("status", "active").maybeSingle();
  if (!season) return { processed: 0, skipped: "no_active_season" };

  // Flaget er allerede tjekket her, så backfillen får isEnabled injiceret som
  // "ja" i stedet for at slå det op igen.
  let backfill: BackfillResult;
  try {
    backfill = await backfillFn({ supabase, now, season, isEnabled: async () => true });
  } catch (err) {
    // best-effort: backfillen er en TILFØJELSE til sweepet og må aldrig kunne
    // blokere auto-resolveringen af udløbne override-vinduer. Fejlen sluges
    // ikke — den bæres videre i resultatet og captures i cron.js.
    const message = (err as Partial<Error> | null | undefined)?.message;
    backfill = { created: 0, duplicates: 0, failed: 0, checked: 0, errors: [], error: message || String(err) };
    console.error("graduation backfill failed:", message || err);
  }

  const pending: PendingGraduationRow[] = await fetchAllRows(() =>
    supabase.from("academy_graduation")
      .select("team_id, rider_id, deadline").eq("status", "pending").order("created_at"));

  let resolved = 0, failed = 0, alreadyResolved = 0;
  // #4484: fejlbeskederne SKAL med ud af sweepet. Den aggregerede Sentry-capture
  // i cron.js bar kun tallet "1 ryttere fejlede", så en rytter der låste sweepet
  // fast 23 nætter i træk krævede en DB-udgravning for at identificere. Spejler
  // starterSquadHealSweep.js's errors[].
  const errors: { riderId: string; teamId: string; message: string }[] = [];
  for (const g of pending) {
    if (new Date(g.deadline) > now) continue; // override-vinduet ikke udløbet endnu
    try {
      await resolveFn(supabase, { teamId: g.team_id, riderId: g.rider_id, seasonNumber: season.number, now });
      resolved++;
    } catch (err) {
      // #7474: rækken blev afgjort efter listen blev læst (manageren selv, eller
      // en anden proces). Det er ikke en fejl, bare ikke længere vores opgave.
      if (err instanceof Error && err.message === "not_pending") { alreadyResolved++; continue; }
      failed++;
      const message = (err as Partial<Error> | null | undefined)?.message;
      errors.push({ riderId: g.rider_id, teamId: g.team_id, message: message || String(err) });
      console.error(`graduation sweep failed (${g.rider_id}):`, (err as Error).message);
    }
  }
  return { processed: resolved + failed, resolved, failed, alreadyResolved, errors, backfill };
}
