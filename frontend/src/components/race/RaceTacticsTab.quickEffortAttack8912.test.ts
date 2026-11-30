// #8912: hurtig indsats (Let / Normal / Hård) må ikke slette det valgte angrebssted (#8828).
// Repoet kører node --test uden jsdom, så handler-kontrakten pinnes på kilden
// (samme mønster som RaceTacticsTab.contract.test.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(__dirname, "RaceTacticsTab.jsx"), "utf8");

function handlerBody(name: string): string {
  const start = source.indexOf(`${name}: (`);
  assert.ok(start > -1, `${name} findes i RaceTacticsTab.jsx`);
  const end = source.indexOf("followTeam:", start);
  assert.ok(end > start, `${name} efterfølges af followTeam`);
  return source.slice(start, end);
}

test("onQuickEffort lægger angrebsstedet på igen, som writeTasks", () => {
  const body = handlerBody("onQuickEffort");
  assert.match(body, /attackPlace \? planWithAttack7884\(next, attackPlace, planRoute\) : null/);
  assert.match(body, /setRiderPlan7884\(o, id, withAttack\)/);
});

test("onQuickEffort falder tilbage til den rene plan, når stedet ikke passer", () => {
  const body = handlerBody("onQuickEffort");
  assert.match(body, /setRiderPlan\(o, id, next\)/);
});

test("onQuickEffort og writeTasks bruger samme genpålægning", () => {
  const quick = handlerBody("onQuickEffort");
  const writeStart = source.indexOf("const writeTasks = (next) =>");
  const write = source.slice(writeStart, source.indexOf("const firstOff", writeStart));
  for (const body of [quick, write]) {
    assert.match(body, /planWithAttack7884\(/);
    assert.match(body, /setRiderPlan7884\(/);
  }
});
