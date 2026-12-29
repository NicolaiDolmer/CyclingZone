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

test("onQuickEffort lægger angrebsstedet på igen", () => {
  const body = handlerBody("onQuickEffort");
  assert.match(body, /attackPlace && !oldAttack7884\(next\) \? planWithAttack7884\(next, attackPlace, planRoute\) : null/);
  assert.match(body, /attackPlace \? setRiderPlan7884\(o, id, withAttack \?\? next\)/);
});

test("onQuickEffort falder tilbage til den rene plan, når stedet ikke passer", () => {
  const body = handlerBody("onQuickEffort");
  assert.match(body, /setRiderPlan\(o, id, next\)/);
});

test("genvejsordrer genpålægger og gemmer angrebsstedet, når det passer", () => {
  const start = source.indexOf("const tryExtraPlan =");
  const write = source.slice(start, source.indexOf("const firstOff", start));
  assert.match(write, /attackPlace && !instead \? planWithAttack7884\(legsNext, attackPlace, planRoute\) : null/);
  assert.match(write, /return withAttack \? \{ legs: withAttack, base: legsNext, withAttack: true \} : \{ legs: legsNext, base: legsNext, withAttack: false \}/);
  assert.match(write, /attackPlace \? setRiderPlan7884\(o, id, next.legs\) : setRiderPlan\(o, id, next.legs\)/);
});

test("rutedelens ordre genpålægger angrebsstedet eller spærrer valget", () => {
  const start = source.indexOf("const orderParts =");
  const choices = source.slice(start, source.indexOf("const tryExtraPlan =", start));
  assert.match(choices, /const attackLegs = planWithAttack7884\(option.legs, attackPlace, planRoute\);/);
  assert.match(choices, /return \{ \.\.\.option, attackLegs, error: attackLegs \? null : "stage_plan_invalid_leg" \}/);
  assert.match(source, /attackPlace \? setRiderPlan7884\(o, id, attackLegs \?\? pickedLegs\) : setRiderPlan\(o, id, pickedLegs\)/);
});
