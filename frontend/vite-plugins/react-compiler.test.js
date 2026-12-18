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
import { transformSync } from "@babel/core";
import { createServer } from "vite";
import { reactCompilerMode, reactCompilerPlugin } from "./react-compiler.js";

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
const compile = (code, compilationMode) =>
  transformSync(code, {
    filename: "/src/Example.jsx",
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["jsx"] },
    plugins: [["babel-plugin-react-compiler", { panicThreshold: "none", compilationMode }]],
  }).code;

test("annotation kompilerer kun komponenter med \"use memo\"", () => {
  const plain = "export function Row({ name }) { return <td>{name}</td>; }";
  const opted = "export function Row({ name }) { \"use memo\"; return <td>{name}</td>; }";
  assert.ok(!compile(plain, "annotation").includes("react/compiler-runtime"));
  assert.ok(compile(opted, "annotation").includes("react/compiler-runtime"));
  assert.ok(compile(plain, "infer").includes("react/compiler-runtime"));
});

// Kontrol 18/12: prøven ovenfor vælger selv Babel-tilstanden. Her køres den
// faktiske vite.config.js, så en forkert kobling (fx `infer` i stedet for
// annotation, eller compileren i SSR) fanges. Samme modul har en annoteret og
// en uannoteret komponent; `_c(` er compilerens cache-kald pr. komponent.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE_ID = path.join(ROOT, "src/__compiler_fixture__.jsx").replaceAll("\\", "/");
const FIXTURE = [
  "export function Plain({ name }) { return <td>{name}</td>; }",
  'export function Opted({ name }) { "use memo"; return <td>{name}</td>; }',
].join("\n");

async function compiledComponents(mode) {
  const before = process.env.CZ_REACT_COMPILER;
  if (mode === undefined) delete process.env.CZ_REACT_COMPILER;
  else process.env.CZ_REACT_COMPILER = mode;
  const server = await createServer({
    configFile: path.join(ROOT, "vite.config.js"),
    root: ROOT,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, ws: false },
  });
  try {
    const plugin = server.config.plugins.find((p) => p.name === "@rolldown/plugin-babel");
    const result = {};
    for (const name of ["client", "ssr"]) {
      const environment = server.environments[name];
      if (!plugin || plugin.applyToEnvironment(environment) === false) {
        result[name] = 0;
        continue;
      }
      const out = await plugin.transform.handler.call({ environment }, FIXTURE, FIXTURE_ID);
      const code = typeof out === "string" ? out : out?.code ?? "";
      result[name] = (code.match(/\b_c\(/g) || []).length;
    }
    return result;
  } finally {
    await server.close();
    if (before === undefined) delete process.env.CZ_REACT_COMPILER;
    else process.env.CZ_REACT_COMPILER = before;
  }
}

test("vite.config.js: standarden kompilerer kun den annoterede komponent, aldrig SSR", async () => {
  assert.deepEqual(await compiledComponents(undefined), { client: 1, ssr: 0 });
});

test("vite.config.js: off kompilerer intet, all kompilerer begge i klienten og intet i SSR", async () => {
  assert.deepEqual(await compiledComponents("off"), { client: 0, ssr: 0 });
  assert.deepEqual(await compiledComponents("all"), { client: 2, ssr: 0 });
});
