import { statStyle } from "../../lib/statColor.js";

// TASTE-tabel (ejer 4/12, Discord): én brik for en evneværdi i alle tabeller.
// Før havde Ryttere, Mit hold, Trup og Auktioner hver sin udgave (min-w 24 eller
// 28 px, `rounded` 4 px eller `rounded-cz`). Brikken er 24 px bred, tabulære tal,
// 5 px radius, og farven fra den delte statStyle. Bruges i en kolonne med
// `tight: "matrix"`, så brikkerne står 4 px fra hinanden og læses som én blok.
export default function AbilityValue({ value, empty = "-" }: { value: number | null | undefined; empty?: string }) {
  const n = Number(value) || 0;
  return (
    <span
      className="inline-block min-w-6 rounded-cz px-1 py-0.5 text-center font-mono text-xs tabular-nums"
      style={statStyle(n)}
      data-ability-value={n || undefined}
    >
      {n || empty}
    </span>
  );
}
