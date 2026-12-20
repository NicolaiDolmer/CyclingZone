// React Compiler (#9089, #8737 punkt 7 og 13): automatisk memoisering af
// komponenter og hooks, så en komponent kun tegnes igen, når dens input faktisk
// ændrer sig.
//
// Kører via Babel (babel-plugin-react-compiler 1.0, den stabile udgave) gennem
// @rolldown/plugin-babel, som @vitejs/plugin-react 6 anbefaler. Den Rust-baserede
// `react({ compiler: true })` er stadig eksperimentel og bruges ikke.
//
// Sikkerhed: panicThreshold "none" betyder, at en funktion compileren ikke kan
// bevise er sikker (regelbrud som at læse en ref under render, eller syntaks den
// ikke understøtter endnu som try/finally), springes over og kører uændret. Den
// kompileres aldrig halvt. Kun klient-bygget kompileres (presettets egen
// applyToEnvironmentHook); SSR-prerender af de offentlige sider er uændret.
//
// Udrulning side for side (ejer 25/11, #8737 punkt 13), målt 18/12 (#9089):
// hele src kompileret halverer gengivelserne på Mit hold, rytterdatabasen og
// løbssiden, men gør al JS 26 % tungere (første indlæsning +23 KB gzip) og
// LCP op til 0,5 s langsommere på mellemklasse-Android, uden målbar INP-gevinst.
// Derfor er standarden "annotation": kun en komponent eller hook med direktivet
// "use memo" øverst kompileres. Slå den til dér, hvor en måling viser for mange
// gengivelser (tests/perf/render-count.spec.ts), og mål før og efter.
//
// CZ_REACT_COMPILER (kun bygge-tid, til måling og nødstop):
//   off  ingen compiler (samme pakker, samme kode)
//   ui   alt i src/components/ui kompileres (måling)
//   all  alt i src kompileres (måling; hele e2e-suiten gav ingen nye fejl 18/12)
import process from "node:process";
import type { Plugin } from "vite";
import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";

type Env = Record<string, string | undefined>;
export type ReactCompilerMode = "off" | "ui" | "all" | "annotation";

const SRC = /\/src\/.*\.[jt]sx?$/;
const UI = /\/src\/components\/ui\/.*\.[jt]sx?$/;
// Prøver, stories og mocks kommer aldrig i appen og skal ikke kompileres.
const NEVER = /\.(test|spec|stories)\.[jt]sx?$|\/__tests__\/|\/node_modules\//;

export function reactCompilerMode(env: Env = process.env): ReactCompilerMode {
  const mode = env.CZ_REACT_COMPILER;
  return mode === "off" || mode === "ui" || mode === "all" ? mode : "annotation";
}

export function reactCompilerPlugin({ env = process.env }: { env?: Env } = {}) {
  const mode = reactCompilerMode(env);
  if (mode === "off") return null;
  const preset = reactCompilerPreset({
    panicThreshold: "none",
    ...(mode === "annotation" ? { compilationMode: "annotation" } : {}),
  });
  preset.rolldown.filter = { ...preset.rolldown.filter, id: { include: mode === "ui" ? UI : SRC, exclude: NEVER } };
  return babel({ presets: [preset] });
}

// Kun e2e-bygget (VITE_E2E=1): skriver den byggede tilstand som
// dist/react-compiler-mode.txt. Gengivelsestælleren læser filen fra den kørende
// server og afviser målingen, hvis bygget har en anden tilstand end den, der
// står i resultatet (kontrol 18/12). Prod-bygget får ingen fil.
export const REACT_COMPILER_MODE_FILE = "react-compiler-mode.txt";

export function reactCompilerModeMarker({ env = process.env }: { env?: Env } = {}): Plugin | null {
  if (env.VITE_E2E !== "1") return null;
  const mode = reactCompilerMode(env);
  return {
    name: "cz-react-compiler-mode",
    apply: "build",
    applyToEnvironment: (environment) => environment.name === "client",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: REACT_COMPILER_MODE_FILE, source: mode });
    },
  };
}
