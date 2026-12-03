import { Flag } from "../Flag";
import { getCountryCode3 } from "../../lib/countryUtils";

// Kompakt nation-visning: flag + IOC 3-bogstavskode (fx 🇫🇷 FRA).
// Bruges som <td>-indhold — kaldersiden styrer selv <td>-wrapper, bredde og
// responsiv-klasse. Tom/ugyldig kode → ingenting (tom celle).
// #9065 (ejer godkendt 01c 3/12): `flagOnly` viser kun flaget. Flaget bærer
// selv landets navn som aria-label og title, så koden ikke er nødvendig.
export default function NationCell({ code, className = "", flagOnly = false }) {
  const code3 = getCountryCode3(code);
  if (!code3) return null;
  if (flagOnly) {
    return (
      <span className={`inline-flex items-center ${className}`}>
        <Flag code={code} className="shrink-0" title={undefined} />
      </span>
    );
  }
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap ${className}`}>
      <Flag code={code} className="shrink-0" title={undefined} />
      <span className="text-cz-3 text-xs font-mono">{code3}</span>
    </span>
  );
}
