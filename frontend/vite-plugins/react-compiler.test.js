// Unit-tests for React Compiler-opsætningen (#9089).
//
// Standarden skal være "annotation": målingen 18/12 viste, at hele src
// kompileret gør første indlæsning 23 KB tungere og LCP op til 0,5 s
// langsommere på telefonen. Derfor må et ukendt eller manglende flag aldrig
// slå den brede kompilering til.
import { test } from "node:test";
import assert from "node:assert/strict";
import { transformSync } from "@babel/core";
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
