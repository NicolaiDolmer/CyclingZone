// #8746, #9659: navne til et kuld nye ryttere.
//
// Navnene deles ud som et spil kort pr. navnetradition, så et efternavn først kommer igen, når alle er
// brugt. Rammer en rytter et navn, der er optaget, trækker kun den rytter om, fra sin egen strøm. Et optaget
// navn ændrer derfor ikke resten af kuldet (kun i en meget kort navneliste kan en rytter mere få et andet
// navn), og ingen får et ekstra bogstav i midten.

import { makeRng } from "../fictionalRiderGenerator.js";
import { foldNameNordic } from "../pcmRiderMatcher.js";
import { deriveTeamSeed } from "../starterSquadAllocator.js";
import { shuffled, type Rng } from "./balancedDraw.ts";
import type { NameTradition } from "./nameTradition.ts";

/** Længste navn, siderne viser i dag. Et længere bliver skåret af på telefonen. */
export const MAX_FULL_NAME_LENGTH = 25;
const REDRAW_TRIES = 400;

export interface NameSlot {
  /** Rytterens faste nøgle i kuldet. Den bestemmer rytterens egen strøm ved et nyt træk. */
  readonly key: string;
  readonly names: NameTradition;
}
export interface RiderName { readonly firstname: string; readonly lastname: string }

const fold = (name: RiderName): string => foldNameNordic(`${name.firstname} ${name.lastname}`);
const stream = (seed: number, key: string): Rng => makeRng(deriveTeamSeed(seed, key));

/** Det samme navn i to former (Søren Sørensen, Hunter Hunt). De findes, men ligner en fejl i listen. */
function repeatsItself(name: RiderName): boolean {
  const [short, long] = [name.firstname, name.lastname].map(foldNameNordic).sort((a, b) => a.length - b.length) as [string, string];
  return short === long || (short.length > 2 && long.includes(short));
}

function* deck(cards: readonly string[], rng: Rng): Generator<string, never> {
  for (;;) yield* shuffled(cards, rng);
}

export function dealNames(slots: readonly NameSlot[], { taken, avoid, seed }: {
  /** Navne, der allerede er i spillet, foldet med foldNameNordic. */
  taken: ReadonlySet<string>;
  /** Navne på rigtige ryttere, foldet med foldNameNordic. */
  avoid: ReadonlySet<string>;
  seed: number;
}): RiderName[] {
  const allowed = (name: RiderName): boolean =>
    !repeatsItself(name)
    && `${name.firstname} ${name.lastname}`.length <= MAX_FULL_NAME_LENGTH
    && !taken.has(fold(name)) && !avoid.has(fold(name));

  const decks = new Map<NameTradition, { first: Generator<string, never>; last: Generator<string, never> }>();
  const dealt = slots.map(({ names }): RiderName => {
    let d = decks.get(names);
    if (!d) {
      const key = names.last.join();
      d = { first: deck(names.first, stream(seed, `fornavne:${key}`)), last: deck(names.last, stream(seed, `efternavne:${key}`)) };
      decks.set(names, d);
    }
    return { firstname: d.first.next().value, lastname: d.last.next().value };
  });

  // Alle uddelte navne er optaget fra start, også længere nede på listen, så et nyt træk ikke breder sig.
  const claimed = new Set(dealt.map(fold));
  const kept = new Set<string>();
  return dealt.map((name, i) => {
    if (allowed(name) && !kept.has(fold(name))) {
      kept.add(fold(name));
      return name;
    }
    const { key, names } = slots[i]!;
    const rng = stream(seed, `nyt navn:${key}`);
    const pick = (list: readonly string[]): string => list[Math.floor(rng() * list.length)]!;
    for (let attempt = 0; attempt < REDRAW_TRIES; attempt++) {
      const candidate = { firstname: pick(names.first), lastname: pick(names.last) };
      if (!allowed(candidate) || claimed.has(fold(candidate))) continue;
      claimed.add(fold(candidate));
      return candidate;
    }
    throw new Error("Der er ikke navne nok i en af navnelisterne til kuldet");
  });
}
