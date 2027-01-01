// #7417: i hvilket felt et gemt skift stod. Planen har stedet og opgaven, men ikke feltet, og valget må ikke flytte felt,
// når siden hentes igen. Kun visning: passer det ikke til planen, bruges det ikke (boundariesOf). Kun det seneste løb huskes.
const KEY = "cz-when-7417";
type Places = Record<string, readonly string[]>;

export function savedWhen7417(raceId: string): Places {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { race?: unknown; places?: unknown } | null;
    if (saved?.race !== raceId || !saved.places || typeof saved.places !== "object") return {};
    return Object.fromEntries(Object.entries(saved.places).filter(([, keys]) => Array.isArray(keys) && keys.every((k) => typeof k === "string"))) as Places;
  } catch { return {}; }
}

/** Efter et gem: de gemte etapers felter, som de står nu. */
export function rememberWhen7417(raceId: string, stages: readonly number[], places: Places): void {
  const mine = ([id]: [string, unknown]) => stages.includes(Number(id.split(":")[0]));
  const next = Object.fromEntries([...Object.entries(savedWhen7417(raceId)).filter((e) => !mine(e)), ...Object.entries(places).filter(mine)]);
  try { localStorage.setItem(KEY, JSON.stringify({ race: raceId, places: next })); } catch { /* lageret er lukket: felterne står som standard */ }
}
