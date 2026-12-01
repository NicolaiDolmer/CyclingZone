// #5068: et løb, hvor hele puljen gik til AI-hold, ligger i udbetalingsplanen
// med 0 CZ$, så det kan lukkes én gang. Det er ikke en udestående præmie og
// skal derfor hverken stå i listen eller tælle med i "løb betalt".
export function splitPrizeSettlements<T extends { total_prize: number }>(races: T[] | null | undefined) {
  const list = races ?? [];
  return {
    paying: list.filter((r) => r.total_prize > 0),
    zeroCash: list.filter((r) => r.total_prize <= 0),
  };
}
