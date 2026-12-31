// #8419 · Vejen fra planlaegningen til loebssiden og tilbage til samme loeb og samme visning.
// Ren logik, saa den kan testes med `node --test`.

const WORKBENCH_PATH = "/planning/workbench";

export interface PlanningLinkState {
  from: "planning";
  search: string;
}

/** Det, et link fra planlaegningen til loebssiden tager med: adressen, som den stod, med loebet i. */
export function planningLinkState(search: string, raceId: string): PlanningLinkState {
  const p = new URLSearchParams(search);
  p.set("race", raceId);
  return { from: "planning", search: `?${p.toString()}` };
}

/** Loebssidens "Tilbage": samme sted i planlaegningen, eller sidens forside, hvis adressen mangler. */
export function planningPath(search: unknown): string {
  return typeof search === "string" && search.startsWith("?") ? `${WORKBENCH_PATH}${search}` : WORKBENCH_PATH;
}
