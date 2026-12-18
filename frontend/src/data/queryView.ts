import { DataError, readFailurePresentation } from "./apiQuery.ts";

// #6494 trin 1 + #9082: hvad en side viser for én læsning. Ren funktion, så reglen kan prøves
// uden React. Reglerne følger sideskabelonerne (docs/design/PAGE_TEMPLATES.md):
// - indlæsning: statiske skeletlinjer, aldrig en spinner i et kort;
// - kendte data bliver stående, når en baggrundsopdatering fejler (ingen blink til fejl);
// - 429/401 uden data: et stille pladsholder-skelet med en manuel "Prøv igen" (ingen timer);
// - fejl uden data: ErrorState, der siger hvad der er sikkert, med "Prøv igen" OG "Gå tilbage",
//   så der altid er en vej videre;
// - tomt svar: sidens egen EmptyState (med sin ene handling).

export type QueryView =
  | { kind: "loading" }
  | { kind: "waiting" }
  | { kind: "error"; network: boolean }
  | { kind: "empty" }
  | { kind: "content"; refreshFailed: boolean };

export interface QueryViewInput {
  error: unknown;
  hasData: boolean;
  /** Svaret er der, men er tomt (sidens egen vurdering). */
  isEmpty?: boolean;
}

export function queryView({ error, hasData, isEmpty = false }: QueryViewInput): QueryView {
  const failure = readFailurePresentation(error, hasData);
  if (failure === "waiting") return { kind: "waiting" };
  if (failure === "error") {
    return { kind: "error", network: error instanceof DataError && error.kind === "network" };
  }
  // Intet svar og ingen fejl: indlæser (også en læsning der venter på scope/holdet).
  if (!hasData) return { kind: "loading" };
  if (isEmpty) return { kind: "empty" };
  return { kind: "content", refreshFailed: failure === "retain" };
}
