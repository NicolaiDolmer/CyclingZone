// Unit-tests for React Compiler-opsætningen (#9089).
//
// Standarden skal være "annotation": målingen 18/12 viste, at hele src
// kompileret gør første indlæsning 23 KB tungere og LCP op til 0,5 s
// langsommere på telefonen. Derfor må et ukendt eller manglende flag aldrig
// slå den brede kompilering til.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
// @ts-expect-error -- @babel/core har ingen typer i projektet (kun en transitiv afhængighed).
import { transformSync } from "@babel/core";
import { build, loadConfigFromFile, type Plugin } from "vite";
import { REACT_COMPILER_MODE_FILE, reactCompilerMode, reactCompilerModeMarker, reactCompilerPlugin } from "./react-compiler.ts";

test("standarden er annotation; kun off, ui og all genkendes", () => {
  assert.equal(reactCompilerMode({}), "annotation");
  assert.equal(reactCompilerMode({ CZ_REACT_COMPILER: "" }), "annotation");
  assert.equal(reactCompilerMode({ CZ_REACT_COMPILER: "ALL" }), "annotation");
  assert.equal(reactCompilerMode({ CZ_REACT_COMPILER: "1" }), "annotation");
  for (const mode of ["off", "ui", "all"]) assert.equal(reactCompilerMode({ CZ_REACT_COMPILER: mode }), mode);
});

test("off giver intet plugin, de andre giver Babel-pluginet", () => {
  assert.equal(reactCompilerPlugin({ env: { CZ_REACT_COMPILER: "off" } }), null);
  for (const env of [{}, { CZ_REACT_COMPILER: "ui" }, { CZ_REACT_COMPILER: "all" }]) {
    const plugin = reactCompilerPlugin({ env });
    assert.ok(plugin && typeof plugin === "object", `plugin for ${JSON.stringify(env)}`);
  }
});

// Selve compilerens annotation-tilstand: uden direktiv røres komponenten ikke,
// med "use memo" memoiseres den. Samme Babel-plugin og samme valg som bygget.
const compile = (code: string, compilationMode: string) =>
  transformSync(code, {
    filename: "/src/Example.jsx",
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["jsx"] },
    plugins: [["babel-plugin-react-compiler", { panicThreshold: "none", compilationMode }]],
  })?.code ?? "";

test("annotation kompilerer kun komponenter med \"use memo\"", () => {
  const plain = "export function Row({ name }) { return <td>{name}</td>; }";
  const opted = "export function Row({ name }) { \"use memo\"; return <td>{name}</td>; }";
  assert.ok(!compile(plain, "annotation").includes("react/compiler-runtime"));
  assert.ok(compile(opted, "annotation").includes("react/compiler-runtime"));
  assert.ok(compile(plain, "infer").includes("react/compiler-runtime"));
});

// Kontrol 18/12: prøven ovenfor vælger selv Babel-tilstanden. Her laves et
// rigtigt Vite-produktionsbuild (klient og SSR) af et modul med en annoteret og
// en uannoteret komponent, med React- og compiler-plugins hentet fra den
// faktiske vite.config.js. Resten af appens plugins (prerender, Sentry,
// patch notes m.fl.) er udeladt, fordi de kræver hele appen. Hver komponent
// tjekkes for sig: en kompileret komponent kalder compilerens cache-funktion
// (`c` fra react/compiler-runtime) i sin egen krop.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE_ID = path.join(ROOT, "src/__compiler_fixture__.jsx").replaceAll("\\", "/");
const FIXTURE = [
  "export function Plain({ name }) { return <td>{name}</td>; }",
  'export function Opted({ name }) { "use memo"; return <td>{name}</td>; }',
].join("\n");
const COMPONENTS = ["Plain", "Opted"];

const fixturePlugin: Plugin = {
  name: "cz-compiler-fixture",
  enforce: "pre",
  resolveId: (id: string) => (id.replaceAll("\\", "/").endsWith("src/__compiler_fixture__.jsx") ? FIXTURE_ID : null),
  load: (id: string) => (id === FIXTURE_ID ? FIXTURE : null),
};

function componentBody(code: string, name: string): string {
  const start = code.indexOf(`function ${name}(`);
  assert.ok(start !== -1, `${name} mangler i bygget`);
  const next = COMPONENTS.map((other) => code.indexOf(`function ${other}(`, start + 1)).filter((i) => i > start);
  return code.slice(start, next.length ? Math.min(...next) : undefined);
}

async function configPlugins(mode: string | undefined): Promise<Plugin[]> {
  const before = process.env.CZ_REACT_COMPILER;
  if (mode === undefined) delete process.env.CZ_REACT_COMPILER;
  else process.env.CZ_REACT_COMPILER = mode;
  try {
    const loaded = await loadConfigFromFile({ command: "build", mode: "production" }, path.join(ROOT, "vite.config.js"), ROOT, "silent");
    const configured = (loaded?.config.plugins ?? []) as unknown[];
    const plugins = (await Promise.all(configured.flat(Infinity))).flat(Infinity).filter(Boolean) as Plugin[];
    return plugins.filter((p) => p.name === "@rolldown/plugin-babel" || String(p.name).startsWith("vite:react"));
  } finally {
    if (before === undefined) delete process.env.CZ_REACT_COMPILER;
    else process.env.CZ_REACT_COMPILER = before;
  }
}

async function compiledInBuild(mode: string | undefined): Promise<Record<string, string[]>> {
  const result: Record<string, string[]> = {};
  for (const target of ["client", "ssr"]) {
    const output = await build({
      configFile: false,
      root: ROOT,
      logLevel: "silent",
      mode: "production",
      plugins: [fixturePlugin, ...(await configPlugins(mode))],
      build: {
        write: false,
        minify: false,
        ssr: target === "ssr" ? FIXTURE_ID : false,
        lib: target === "client" ? { entry: FIXTURE_ID, formats: ["es"], fileName: "fixture" } : undefined,
        rollupOptions: { external: [/^react(\/|$)/, /^react-dom/] },
      },
    });
    const chunks = (Array.isArray(output) ? output : [output]).flatMap((o) => ("output" in o ? o.output : []));
    const code = chunks.filter((c) => c.type === "chunk").map((c) => c.code).join("\n");
    // Compilerens cache-funktion importeres som `c` (evt. omdøbt) fra
    // react/compiler-runtime; en kompileret komponent kalder den i sin krop.
    const runtime = code.match(/import\s*\{\s*c(?:\s+as\s+([\w$]+))?\s*\}\s*from\s*["']react\/compiler-runtime["']/);
    // Alle regex-specialtegn escapes (et omdøbt navn kan indeholde flere $).
    const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const cache = runtime ? new RegExp(`\\b${escapeRegExp(runtime[1] || "c")}\\(`) : null;
    result[target] = COMPONENTS.filter((name) => cache !== null && cache.test(componentBody(code, name)));
  }
  return result;
}

test("vite build: standarden kompilerer kun den annoterede komponent, aldrig SSR", async () => {
  assert.deepEqual(await compiledInBuild(undefined), { client: ["Opted"], ssr: [] });
});

test("vite build: off kompilerer ingen, all kompilerer begge i klienten og ingen i SSR", async () => {
  assert.deepEqual(await compiledInBuild("off"), { client: [], ssr: [] });
  assert.deepEqual(await compiledInBuild("all"), { client: ["Plain", "Opted"], ssr: [] });
});

test("tilstandsmærket skrives kun i e2e-bygget", () => {
  assert.equal(reactCompilerModeMarker({ env: {} }), null);
  assert.equal(reactCompilerModeMarker({ env: { VITE_E2E: "0" } }), null);
  const emitted: unknown[] = [];
  const marker = reactCompilerModeMarker({ env: { VITE_E2E: "1", CZ_REACT_COMPILER: "all" } });
  assert.ok(marker);
  // Hookene kaldes direkte med netop det, de bruger.
  const hooks = marker as unknown as {
    generateBundle: (this: { emitFile: (file: unknown) => void }) => void;
    applyToEnvironment: (environment: { name: string }) => boolean;
  };
  hooks.generateBundle.call({ emitFile: (file) => emitted.push(file) });
  assert.deepEqual(emitted, [{ type: "asset", fileName: REACT_COMPILER_MODE_FILE, source: "all" }]);
  assert.equal(hooks.applyToEnvironment({ name: "ssr" }), false);
});
