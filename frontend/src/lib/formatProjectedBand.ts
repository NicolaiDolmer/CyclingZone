// #9132 (ejer 4/12, "ét tal overalt"): et bånd vises som ét tal, midten, som Trup
// viser skønnet. Samme midte som sorteringen (scoutSortValue), afrundet til visning.
// `hi` mangler på et akademibånd uden top: så er tallet bunden. Erstatter #7519's
// "lo–hi"-tekst, som nu kun står i tooltip'en.
export function bandMidValue(lo: number, hi: number | null | undefined): number {
  return Math.round(hi == null ? lo : (lo + hi) / 2);
}
