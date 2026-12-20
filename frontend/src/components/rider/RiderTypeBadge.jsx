import { useTranslation } from "react-i18next";
import { RIDER_TYPE_KEYS } from "../../lib/riderTypeKeys";
import { SENTENCE_CASE } from "../ui/sentenceCase.ts"; // #8816

// Ryttertype-badge (#49) — viser en rytters primær + sekundær type (top-2).
// Læser de persisterede riders.primary_type/secondary_type-kolonner (beregnet
// server-side af backfillRiderTypes.js) og slår labels op i `riderTypes`-ns.
// Frontend beregner IKKE typer selv.
//
// #5435 (D-049, spec §1.5): badget ER anlægget —
// "Natural role / Naturlig rolle", født til og låst hele karrieren — mens
// ratingen ved siden af er bedste rolle NU. De to kan pege på hver sin rolle,
// og det er meningen. Detalje-størrelsen (md) får en synlig "NATURAL"-etiket;
// i tabeller (sm) bærer kolonne-overskriften ordet, og badget siger det i
// tooltip/aria, så rækkerne ikke bliver dobbelt så høje.
//
// Brug:
//   <RiderTypeBadge primaryType={r.primary_type} secondaryType={r.secondary_type} />
//   size: "sm" (tabel-rækker) | "md" (detalje-side). Returnerer null uden data.

const VALID = new Set(RIDER_TYPE_KEYS);

// #2888 (Discord 24/7): `stacked` sætter sekundærtypen på sin EGEN linje. To
// sammensatte typenavne ("Etapeløbsrytter / Bjergrytter") er ~180px på én
// nowrap-linje og var den enkeltkolonne der trak trup-tabellen bredest.
// #9329 (ejer valg A 17/12): `oneLine` gælder kun tekstformen og sætter begge
// roller på én linje ("Bjergrytter / Rouleur"), afkortet med den fulde tekst i
// titlen, så tabelrækken holder én linje. Uden prop er visningen som før.
export default function RiderTypeBadge({ primaryType, secondaryType, size = "sm", stacked = false, appearance = "badge", oneLine = false, className = "" }) {
  const { t } = useTranslation("riderTypes");
  if (!primaryType || !VALID.has(primaryType)) return null;

  const primaryLabel = t(`types.${primaryType}`);
  const hasSecondary = secondaryType && VALID.has(secondaryType) && secondaryType !== primaryType;
  const secondaryLabel = hasSecondary ? t(`types.${secondaryType}`) : null;

  const full = hasSecondary
    ? t("natural.ariaLabel", { primary: primaryLabel, secondary: secondaryLabel })
    : t("natural.ariaLabelSingle", { primary: primaryLabel });

  const text = size === "sm" ? "text-3xs" : "text-xs";
  const pad = size === "sm" ? "px-1.5 py-0.5" : "px-2 py-1";
  // Synlig etiket kun i detalje-størrelsen (se header-kommentaren).
  const naturalTag = size === "md" ? (
    <span
      className={`font-data text-3xs font-semibold uppercase tracking-widest text-cz-3 ${SENTENCE_CASE}`}
      data-testid="rider-type-natural-label"
    >
      {t("natural.label")}
    </span>
  ) : null;

  // #9065 (ejer godkendt 01c 3/12): i rytterdatabasen er den naturlige rolle
  // almindelig tekst, ikke en guld-tonet pille. Guld er sidens ene primary.
  if (appearance === "text" && oneLine) {
    return (
      <span title={full} className={`inline-block max-w-full truncate whitespace-nowrap align-middle text-cz-2 ${className}`}>
        <span className="sr-only">{full}</span>
        <span aria-hidden="true">{secondaryLabel ? `${primaryLabel} / ${secondaryLabel}` : primaryLabel}</span>
      </span>
    );
  }

  if (appearance === "text") {
    return (
      // Ingen aria-label på en rolleløs span (axe aria-prohibited-attr); skærmlæseren
      // får den fulde tekst via sr-only, de synlige linjer er aria-hidden.
      <span title={full} className={`inline-block whitespace-nowrap text-cz-2 ${className}`}>
        <span className="sr-only">{full}</span>
        <span aria-hidden="true">{primaryLabel}</span>
        {secondaryLabel && (
          <span aria-hidden="true" className="block text-2xs leading-tight text-cz-3">{secondaryLabel}</span>
        )}
      </span>
    );
  }

  // #9329: begge roller på én linje i den færdige tabel, så en rytter med to roller
  // ikke gør rækken højere end 33 px. Telefonen må bryde mellem rollerne.
  if (appearance === "line") {
    return (
      <span title={full} className={`text-cz-2 ${className}`}>
        <span className="sr-only">{full}</span>
        <span aria-hidden="true">
          {primaryLabel}
          {secondaryLabel && <span className="text-cz-3"> / {secondaryLabel}</span>}
        </span>
      </span>
    );
  }

  if (stacked) {
    return (
      <span
        aria-label={full}
        title={full}
        className={`inline-flex flex-col items-start gap-px rounded-cz font-medium leading-tight whitespace-nowrap ${text} ${pad} bg-cz-accent/10 text-cz-accent-t ${className}`}
      >
        {naturalTag}
        <span className={text}>{primaryLabel}</span>
        {secondaryLabel && <span className={`${text} text-cz-2`}>{secondaryLabel}</span>}
      </span>
    );
  }

  return (
    <span
      aria-label={full}
      title={full}
      className={`inline-flex items-center gap-1 rounded-cz font-medium leading-none whitespace-nowrap ${text} ${pad} bg-cz-accent/10 text-cz-accent-t ${className}`}
    >
      {naturalTag}
      <span className={text}>{primaryLabel}</span>
      {secondaryLabel && (
        <>
          <span aria-hidden="true" className={`${text} text-cz-3`}>/</span>
          <span className={`${text} text-cz-2`}>{secondaryLabel}</span>
        </>
      )}
    </span>
  );
}
