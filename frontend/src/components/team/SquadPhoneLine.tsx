import { useTranslation } from "react-i18next";
import { Flag } from "../Flag";
import Tooltip from "../ui/Tooltip.jsx";
import { getCountryName } from "../../lib/countryUtils";

/**
 * #9447 (ejer 17/12, "Under navnet"): telefonens linje 2 på Mit hold er flag, alder og
 * Bedste rolle nu med hele ordet. Et tryk på flaget viser landets navn, og flaget bærer
 * det selv til skærmlæsere.
 *
 * Står Bedste rolle nu eller Alder også som kolonne (valgt til, eller i Fuld tabel), skjules
 * den her, så den kun står ét sted. Kolonnernes celler bærer `data-best-role` og `data-age`.
 */
export default function SquadPhoneLine({ code, age, role }: { code?: string | null; age: number | null; role: string | null }) {
  const { t, i18n } = useTranslation(["team", "riderTypes"]);
  const country = /^[a-z]{2}$/i.test(code?.trim() ?? "") ? getCountryName(code!.trim().toUpperCase(), i18n.language) : null;
  return (
    <span className="flex items-start font-sans text-xs normal-case tracking-normal text-cz-2">
      {country && (
        <Tooltip label={country} visualOnly id={undefined} anchorClassName="inline-flex shrink-0">
          <button
            type="button"
            // Rækken åbner rytteren, så trykket stoppes her. Safari fokuserer ikke selv en
            // knap ved tryk, og fokus er det, der viser landets navn. Trykfladen vokser ned i
            // cellens luft og ud mod kanten, aldrig ind over navnet ovenover.
            onClick={(e) => { e.stopPropagation(); e.currentTarget.focus(); }}
            className="-mt-px -mb-2 -ml-2 inline-flex items-start rounded-cz pt-1 pb-2.5 pl-2 pr-1.5 text-3xs leading-none focus-visible:outline-2 focus-visible:outline-cz-accent"
          >
            <Flag code={code} className="shrink-0" title={undefined} />
          </button>
        </Tooltip>
      )}
      <span className="min-w-0">
        {age != null && <span className="group-has-[[data-age]]/squad:hidden">{t("squad.summary.averageAge", { age: String(age) })}</span>}
        {age != null && role && <span className="group-has-[[data-age]]/squad:hidden group-has-[[data-best-role]]/squad:hidden"> · </span>}
        {role && <span className="group-has-[[data-best-role]]/squad:hidden">{t(`riderTypes:types.${role}`)}</span>}
      </span>
    </span>
  );
}
