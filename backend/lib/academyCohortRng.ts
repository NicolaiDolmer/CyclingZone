// Hvor et nyt ungdomskulds tilfældige tal kommer fra.
//
// I driften kommer de fra styresystemet, så hvert kuld er sit eget. Prøver og tørkørsler sender et frø
// med og får det samme kuld igen. Intet i driften må have brug for det samme kuld to gange: en fejlet
// hentning ryddes helt op, før den kan prøves igen, og et hold får kun sit første kuld én gang.
import { randomBytes } from "node:crypto";
import { makeRng } from "./fictionalRiderGenerator.js";

// Deterministisk 32-bit hash (FNV-1a), samme algoritme som starterSquadAllocator.hashStringToSeed.
// Bevidst dupliceret (få linjer) for ikke at koble akademi-intake til startholds-allokatoren.
export function hashStringToSeed(text: string | null | undefined): number {
  let h = 0x811c9dc5;
  const s = String(text ?? "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const osRandom = (): number => randomBytes(6).readUIntBE(0, 6) / 2 ** 48;

/** Tallene til ét kuld. `key` holder kuldene adskilt, når flere trækkes med samme frø. */
export function cohortRng(seed: number | null | undefined, key: string): () => number {
  if (seed == null) return osRandom;
  return makeRng(((seed >>> 0) ^ hashStringToSeed(key)) >>> 0);
}
