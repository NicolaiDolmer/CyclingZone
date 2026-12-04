import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "../ui";
import { bandMidValue } from "../../lib/formatProjectedBand";

// #9132 (ejer 4/12, "ét tal overalt"): et potentialebånd vises som ét tal (midten),
// som Trup viser skønnet (PotentialEstimate). Intervallet og hvor sikkert det er,
// står i tooltip'en, der åbner ved hover, fokus og tryk på telefon. Knappen er kun
// et anker og må ikke åbne rytteren i en klikbar tabelrække.
// Ejer 4/12: tooltip'en er højst to korte linjer, tallet med buddet og hvornår
// det bliver skarpere (`note`). Forklaringen om trænerstab og dage står i Hjælp.
export default function PotentialBandValue({ lo, hi, note = null, after = null, testId = "potential-band-value" }: {
  lo: number;
  hi: number | null;
  note?: string | null;
  after?: ReactNode;
  testId?: string;
}) {
  const { t } = useTranslation("academy");
  const value = bandMidValue(lo, hi);
  const top = hi ?? lo;
  const first = top === lo ? t("prognosis.bandTipSingle", { value }) : t("prognosis.bandTip", { value, lo, hi: top });
  const label = (
    <>
      <span className="block">{first}</span>
      {note ? <span className="block">{note}</span> : null}
    </>
  );
  return (
    <span className="inline-flex items-center gap-1.5" data-testid={testId}>
      <Tooltip label={label} id={undefined}>
        <button
          type="button"
          // Safari giver ikke en knap fokus ved tryk; fokus åbner tooltip'en.
          onClick={(e) => { e.stopPropagation(); e.currentTarget.focus(); }}
          className="font-mono text-[13px] tabular-nums whitespace-nowrap text-cz-1 rounded-cz px-1 -mx-1 focus-visible:outline-2 focus-visible:outline-cz-accent"
          data-potential-band-value={value}
          data-potential-band-lo={lo}
          data-potential-band-hi={hi ?? lo}
        >
          {value}
        </button>
      </Tooltip>
      {after}
    </span>
  );
}
