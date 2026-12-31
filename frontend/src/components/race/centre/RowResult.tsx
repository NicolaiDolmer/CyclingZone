// #9723 · Resultatet i en kørt række (ejer 25/12): top 3 med egen rytter markeret, som på det gamle
// Løbscenter, og holdets bedste, når ingen af dem nåede top 3. Vises først, når løbet er afsluttet
// for spilleren (stageCardState), så et løb, der stadig afspilles, ikke røbes.
import { useTranslation } from "react-i18next";
import type { StageResult } from "./raceCentreModel.ts";

const BLOCK = "mt-1 min-w-0 flex-1 basis-60 xl:basis-40";

/** undefined = hentes stadig, null = kunne ikke hentes (siges én gang over listen). Kun et hentet, tomt svar siger "intet resultat". */
export default function RowResult({ result, entered }: { result: StageResult | null | undefined; entered: boolean }) {
  const { t } = useTranslation("races");
  if (result === null) return null;
  // Samme bredde og højde som svaret (holdets bedste er en fjerde linje), så rækken ikke hopper.
  if (result === undefined) return <div aria-hidden="true" className={`${BLOCK} ${entered ? "min-h-20" : "min-h-15"}`} />;
  if (!result.podium.length) return <p className="m-0 mt-1 text-cz-2">{t("raceCentre.card.noResults")}</p>;
  return (
    <div data-row-result className={BLOCK}>
      <ol className="m-0 list-none p-0">
        {result.podium.map((row) => (
          <li key={`${row.rank}-${row.rider_id}`} className={`flex min-h-5 items-baseline gap-2 ${row.isOwn ? "font-semibold text-cz-1" : "text-cz-2"}`}>
            <span className="w-3 shrink-0 font-data font-semibold text-cz-2">{row.rank}</span>
            <span className="min-w-0 wrap-anywhere">{row.rider_name}</span>
            {row.isOwn && <span className="shrink-0 whitespace-nowrap text-xs text-cz-accent-t">{t("raceCentre.card.yourRider")}</span>}
          </li>
        ))}
      </ol>
      {result.ownBest && <p className="m-0 min-h-5 font-semibold text-cz-1">{t("raceCentre.card.yourBest", { rank: result.ownBest.rank, rider: result.ownBest.rider_name })}</p>}
    </div>
  );
}
