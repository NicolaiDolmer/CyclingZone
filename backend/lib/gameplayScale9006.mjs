// Fælles måling til gameplayScale9006.test.js. Modulerne gives ind, så præcis samme måling
// kan køres på koden fra før #9006 (det er sådan, de frosne tal er lavet).
import { createHash } from "node:crypto";

const ABILITIES = ["climbing", "time_trial", "recovery", "endurance", "tempo", "durability", "descending", "punch", "sprint", "flat", "cobblestone", "acceleration"];
const print = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const makeRng = (seed) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

export function birthPrint({ academyBirthSeed }) {
  const rng = makeRng(9006);
  const seeds = [];
  for (let i = 0; i < 240; i++) {
    seeds.push(academyBirthSeed({ seed: Math.floor(rng() * 4294967296) >>> 0, primary: "gc", secondary: ["climber", "tt"][i % 2], age: 16 + (i % 6), potentiale: 1 + (i % 6) }));
  }
  return print(seeds);
}

export function fillPrint({ applyAbilityCap, FILL_CAP_MODE_SCALED }) {
  const rng = makeRng(7560);
  const riders = [];
  for (let i = 0; i < 400; i++) {
    const abilities = Object.fromEntries(ABILITIES.map((key) => [key, 5 + Math.floor(rng() * 70)]));
    riders.push(applyAbilityCap(abilities, 30, { mode: FILL_CAP_MODE_SCALED }));
  }
  return print(riders);
}
