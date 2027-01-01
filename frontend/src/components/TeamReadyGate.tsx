import { useEffect, useState, type ReactNode } from "react";
import { supabase, authHeaders } from "../lib/supabase.ts";
import { leaveIfSessionLost } from "../lib/lostSession.ts";
import { readOwnTeam, ERRORS_BEFORE_MESSAGE } from "../lib/ownTeamRead.ts";
import TeamUnknown from "./TeamUnknown.tsx";
import { apiFetch } from "../lib/apiFetch.ts";
import { resolveSignupAttribution } from "../lib/attribution.js";
import AuthLoading from "./ui/AuthLoading.tsx";
import TeamSetupScreen from "./TeamSetupScreen.tsx";
import SetupWizardModal from "./SetupWizardModal";
import {
  TEAM_SETUP_POLL_MS,
  TEAM_SETUP_FINAL_BEAT_MS,
  TEAM_SETUP_HARD_CAP_MS,
  TEAM_SETUP_WINDOW_MS,
  readTeamSetupProgress,
  isTeamStillBeingSetUp,
  isTeamSetupComplete,
  deriveTeamSetupSteps,
  hasTeamReadyMarker,
  writeTeamReadyMarker,
  safeLocalStorage,
  isNewAccount,
  type TeamSetupProgress,
} from "../lib/teamSetupProgress.ts";

// #8940: første oplevelse efter bekræftelseslinket. Står OVER Layout (App.jsx),
// så hverken siderne eller Layouts egne hooks (Klub/Scouting-nav, indbakke m.fl.)
// monteres, før holdet findes og er gjort klar. Før kørte de parallelt med en
// 12 s holdoprettelse, fik "intet hold"-svar og blev først rettet af #2102's
// hårde reload; den er nu væk.
//
// Faser: "checking" (ukendt om holdet findes; kun på en enhed der aldrig har set
// brugerens hold), "creating" (klar-skærmen), "wizard" (navne mangler eller
// auto-oprettelsen fejlede), "ready" (vis spillet). Skærmen står aldrig længere
// end TEAM_SETUP_HARD_CAP_MS; derefter vises spillet (fail-open).

const API = import.meta.env.VITE_API_URL;

type Phase = "checking" | "creating" | "wizard" | "ready";

type TeamRow = {
  id: string;
  name: string | null;
  manager_name: string | null;
  created_at: string | null;
  starter_squad_allocated_at: string | null;
};

export default function TeamReadyGate({
  viewerId,
  accountCreatedAt,
  children,
}: { viewerId?: string | null; accountCreatedAt?: string | null; children: ReactNode }) {
  // Kun en ny konto (under et døgn) uden markør på denne enhed tjekkes; alle
  // andre spillere går lige igennem til spillet som før.
  const [phase, setPhase] = useState<Phase>(() =>
    !viewerId
      || !isNewAccount(accountCreatedAt, Date.now())
      || hasTeamReadyMarker(safeLocalStorage(), viewerId) ? "ready" : "checking");
  const [progress, setProgress] = useState<TeamSetupProgress | null>(null);
  const [finished, setFinished] = useState(false);
  const [teamUnknown, setTeamUnknown] = useState(false);
  const [prefill, setPrefill] = useState({ teamName: "", managerName: "" });

  useEffect(() => {
    if (phase === "ready") return undefined;
    let cancelled = false;
    // Selvstændigt loft (Codex P1): frigiver spillet, også mens et database- eller
    // API-kald stadig hænger. Alt herefter i effekten ser `cancelled` og bailer.
    // Slås fra, når spilleren står i SetupWizard (de skal kunne skrive i fred).
    let deadline: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (cancelled) return;
      cancelled = true;
      console.warn("[team-ready-gate] hard cap reached, showing the game");
      setPhase("ready");
    }, TEAM_SETUP_HARD_CAP_MS);
    const clearDeadline = () => { if (deadline) { clearTimeout(deadline); deadline = null; } };
    const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

    const finish = (userId: string, complete: boolean) => {
      if (cancelled) return;
      // Markøren skrives kun når holdet faktisk er klar; et fail-open efter
      // loftet giver næste besøg samme tjek igen.
      if (complete) writeTeamReadyMarker(safeLocalStorage(), userId);
      clearDeadline();
      setPhase("ready");
    };
    const toWizard = () => {
      if (cancelled) return;
      clearDeadline();
      setPhase("wizard");
    };

    // Læser fremskridtet igen og igen, til `isDone` siger stop, eller loftet /
    // afmonteringen sætter `cancelled`.
    async function pollUntil(userId: string, isDone: (p: TeamSetupProgress | null) => boolean) {
      let last: TeamSetupProgress | null = null;
      for (;;) {
        if (cancelled) return { progress: last, done: false };
        const next = await readTeamSetupProgress(supabase, userId).catch(() => {
          void leaveIfSessionLost(() => !cancelled);
          return null;
        });
        if (cancelled) return { progress: last, done: false };
        if (next) { last = next; setProgress(next); }
        if (isDone(next)) return { progress: last, done: true };
        await sleep(TEAM_SETUP_POLL_MS);
      }
    }

    async function showLastTick(complete: boolean) {
      if (!complete || cancelled) return;
      setFinished(true);
      await sleep(TEAM_SETUP_FINAL_BEAT_MS);
    }

    async function run() {
      const { data: { session } } = await supabase.auth.getSession();
      if (cancelled) return;
      if (!session) { finish("", false); return; }
      const userId = session.user.id;
      const meta = (session.user.user_metadata || {}) as Record<string, unknown>;
      const metaTeamName = String(meta.team_name ?? "").trim();
      const metaManagerName = String(meta.manager_name ?? "").trim();
      setPrefill({ teamName: metaTeamName, managerName: metaManagerName });

      const team = await readOwnTeam<TeamRow | null>(() => supabase
        .from("teams")
        .select("id, name, manager_name, created_at, starter_squad_allocated_at")
        .eq("user_id", userId)
        .maybeSingle(), () => cancelled, (errors) => {
        if (errors >= ERRORS_BEFORE_MESSAGE) setTeamUnknown(true);
        void leaveIfSessionLost(() => !cancelled);
      }, sleep);
      if (cancelled) return;

      if (team?.manager_name) {
        // Kun et helt nyt hold kan være midt i oprettelsen (fx genindlæst af
        // spilleren); alle andre slipper igennem efter dette ene opslag.
        const fresh = Date.now() - Date.parse(team.created_at ?? "") <= TEAM_SETUP_WINDOW_MS;
        if (!fresh) { finish(userId, true); return; }
        const first = await readTeamSetupProgress(supabase, userId).catch(() => null);
        if (cancelled) return;
        if (!first || !isTeamStillBeingSetUp(first, Date.now())) { finish(userId, true); return; }
        setProgress(first);
        setPhase("creating");
        const result = await pollUntil(userId, (p) => Boolean(p)
          && (isTeamSetupComplete(p, Date.now()) || !isTeamStillBeingSetUp(p, Date.now())));
        await showLastTick(result.done);
        finish(userId, result.done);
        return;
      }

      if (!team && metaTeamName && metaManagerName && API) {
        setPhase("creating");
        let putSettled = false;
        let putOk = false;
        void (async () => {
          try {
            const headers = await authHeaders();
            // #4347/#4348: sessionen fandtes lige før; mangler den nu, er det en
            // ægte undtagelse, og vi falder tilbage til SetupWizard.
            if (!headers) return;
            const res = await apiFetch(`${API}/api/teams/my`, {
              method: "PUT",
              headers,
              body: JSON.stringify({
                name: metaTeamName,
                manager_name: metaManagerName,
                // #2079/#5304: cross-device-fallback til attribution fra
                // auth-metadata, saniteret i attribution.js.
                attribution: resolveSignupAttribution(meta.attribution),
              }),
            }, { source: "team-bootstrap" });
            putOk = res.ok;
            if (!res.ok) console.warn("[team-bootstrap] team create failed, falling back to SetupWizard", res.status);
          } catch (err) {
            console.warn("[team-bootstrap] team create failed, falling back to SetupWizard", err);
          } finally {
            putSettled = true;
          }
        })();

        // Codex P1: serveren gør mere efter sponsoren (akademi, AI-fyld, kalender
        // for en sovende pulje, ungdomsgrupper). Siderne cacher fx puljens
        // kalender, så spillet vises først, når vores egen PUT har svaret.
        // Loftet ovenfor er fallback, hvis svaret aldrig kommer.
        const result = await pollUntil(userId, () => putSettled);
        if (cancelled) return;
        if (putSettled && !putOk && !(result.progress && isTeamSetupComplete(result.progress, Date.now()))) {
          // Fejlede (fx holdnavnet blev taget): findes der alligevel et hold med
          // navne, vises spillet; ellers SetupWizard, forudfyldt.
          // Et opslag, der fejler, er ikke et svar: prøv igen, til vi ved det.
          const { progress: after } = await pollUntil(userId, (p) => p !== null);
          if (cancelled) return;
          if (after?.team) { finish(userId, false); return; }
          toWizard();
          return;
        }
        if (putSettled) {
          // Ét sidste ægte opslag, så alle hak står rigtigt før dashboardet.
          const final = await readTeamSetupProgress(supabase, userId).catch(() => null);
          if (cancelled) return;
          if (final) setProgress(final);
        }
        const complete = result.done && putOk;
        await showLastTick(complete);
        finish(userId, complete);
        return;
      }

      // Hold uden navne, eller ingen metadata at oprette fra.
      toWizard();
    }

    run().catch((err) => {
      // Aldrig en evig skærm: ved en uventet fejl vises spillet.
      console.warn("[team-ready-gate] setup check failed", err);
      if (!cancelled) { clearDeadline(); setPhase("ready"); }
    });
    return () => { cancelled = true; clearDeadline(); };
    // Kører én gang pr. montering; fasen styres herinde.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  }, []);

  if (phase === "checking" && teamUnknown) return <div className="min-h-screen bg-cz-body px-4 pt-7"><TeamUnknown /></div>;
  if (phase === "checking") return <AuthLoading fullPage />;
  if (phase === "creating") {
    return (
      <TeamSetupScreen
        teamName={prefill.teamName || progress?.team?.name || ""}
        steps={deriveTeamSetupSteps(progress, { finished })}
      />
    );
  }
  if (phase === "wizard") {
    return (
      <div className="min-h-screen bg-cz-body">
        <SetupWizardModal
          initialTeamName={prefill.teamName}
          initialManagerName={prefill.managerName}
          onComplete={() => {
            writeTeamReadyMarker(safeLocalStorage(), viewerId);
            setPhase("ready");
          }}
        />
      </div>
    );
  }
  return <>{children}</>;
}
