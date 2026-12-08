// #9289 (8/12): spaerre mod fuld lokal e2e uden frontend-aendring.
//
// Hvorfor: en Codex-session skulle kun bekraefte, at #9176 allerede var loest paa
// main (ingen kodeaendring), men koerte TIER FULL og bad om at koere hele
// Playwright-suiten oven i. Suiten tester saa bare main, som CI allerede har
// testet, og den tager halvdelen af kernerne paa en maskine, hvor 3-4 andre
// sessioner bygger. Reglen "E2E FULD = frontend/i18n-PR'er" stod i
// docs/AI_OPS_REFERENCE.md, men en regel i prosa bliver overset; her er den en gate.
//
// Spaerren rammer KUN: lokalt (ikke CI) + hele suiten (ingen spec-filter) + ingen
// aendring under frontend/ i forhold til origin/main (committet, staged,
// uncommitted eller untracked). Maalrettede koersler (`playwright test foo.spec.ts`)
// er altid tilladt. Bevidst fuld koersel uden diff (fx orkestratorens baseline):
// saet E2E_ALLOW_NO_DIFF=1. Kan git ikke svare, slipper spaerren igennem
// (fail-open): den maa aldrig blokere en rigtig verifikation.
import { execFileSync } from "node:child_process";

export const ALLOW_ENV = "E2E_ALLOW_NO_DIFF";

/** Positionelle argumenter efter "test" er spec-filtre (fil eller regex). */
export function hasSpecFilter(argv: readonly string[]): boolean {
  const i = argv.findIndex((a) => a === "test");
  if (i < 0) return false;
  const rest = argv.slice(i + 1);
  for (let j = 0; j < rest.length; j++) {
    const a = rest[j];
    if (a === "-g" || a === "--grep" || a.startsWith("--grep=")) return true;
    // Delmaengde, ingen test eller interaktiv undersoegelse: aldrig en fuld suite.
    if (["--list", "--only-changed", "--last-failed", "--ui", "--debug"].includes(a) || a.startsWith("--only-changed=")) return true;
    if (a.startsWith("-")) {
      // Flag med vaerdi som separat argument (fx --project desktop-chromium).
      if (!a.includes("=") && ["--project", "--config", "-c", "--workers", "-j", "--reporter", "--shard", "--retries", "--timeout", "--repeat-each", "--max-failures", "--output", "--grep-invert"].includes(a)) j++;
      continue;
    }
    return true;
  }
  return false;
}

/** Afgoer om koerslen skal spaerres. Ren funktion, saa den kan testes uden git. */
type Env = Record<string, string | undefined>;
export type GateDecision = { block: boolean; reason: "ci" | "override" | "targeted" | "git-unknown" | "frontend-diff" | "no-frontend-diff" };

export function decide({ env, argv, changedFiles }: { env: Env; argv: readonly string[]; changedFiles: readonly string[] | null }): GateDecision {
  if (env.CI) return { block: false, reason: "ci" };
  if (env[ALLOW_ENV] === "1") return { block: false, reason: "override" };
  if (hasSpecFilter(argv)) return { block: false, reason: "targeted" };
  if (changedFiles === null) return { block: false, reason: "git-unknown" };
  if (changedFiles.some((f) => f.replace(/\\/g, "/").startsWith("frontend/"))) {
    return { block: false, reason: "frontend-diff" };
  }
  return { block: true, reason: "no-frontend-diff" };
}

function gitLines(cwd: string, args: string[]): string[] {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 })
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Filer der afviger fra origin/main i dette checkout, relativt til repo-roden. null = ukendt. */
export function changedFilesVsMain(cwd: string): string[] | null {
  try {
    const root = gitLines(cwd, ["rev-parse", "--show-toplevel"])[0];
    const base = gitLines(root, ["merge-base", "HEAD", "origin/main"])[0];
    return [
      ...gitLines(root, ["diff", "--name-only", base]),
      ...gitLines(root, ["ls-files", "--others", "--exclude-standard"]),
    ];
  } catch {
    return null;
  }
}

export function assertE2eNeeded({ cwd, env = process.env, argv = process.argv }: { cwd: string; env?: Env; argv?: readonly string[] }): void {
  // git kaldes kun, naar svaret kan aendre noget (lokal, fuld suite, ingen override).
  const skipGit = Boolean(env.CI) || env[ALLOW_ENV] === "1" || hasSpecFilter(argv);
  const { block } = decide({ env, argv, changedFiles: skipGit ? [] : changedFilesVsMain(cwd) });
  if (!block) return;
  throw new Error(
    [
      "Fuld e2e-suite stoppet: der er ingen aendring under frontend/ i forhold til origin/main.",
      "Suiten ville kun teste main, som CI allerede har testet (#9289, docs/AI_OPS_REFERENCE.md: E2E FULD = frontend/i18n-PR'er).",
      "Koer en maalrettet spec (npx playwright test <spec>) eller brug `node scripts/verify-affected.mjs`.",
      `Bevidst fuld koersel uden diff (fx baseline): saet ${ALLOW_ENV}=1.`,
    ].join("\n"),
  );
}
