// #7717 · Hvorfor?-knappen ved en rytter: eet tryk folder een saetning ud under
// raekken. Saetningen kommer fra riderWhyModel.ts og baerer ord, aldrig tal.
// Knappen er en stille tekst-knap: kortets ene guld-knap er stadig taktikken.
import { useTranslation } from "react-i18next";
import type { RiderWhy, WhyPlace } from "../../lib/riderWhyModel.ts";
import { SkeletonLines } from "./stagePageV2/ui.ts";

function usePlaceText() {
  const { t } = useTranslation("races");
  return (place: WhyPlace): string => {
    switch (place.kind) {
      case "climb": return t("stagePageV2.why.where.climb", { name: place.name });
      case "sector": return t("stagePageV2.why.where.sector", { name: place.name });
      case "lastClimb": return t("stagePageV2.why.where.lastClimb");
      case "someClimb": return t("stagePageV2.why.where.someClimb");
      case "finale": return t("stagePageV2.why.where.finale");
      default: return "";
    }
  };
}

/**
 * #8501: knappens plads i resultatlisten. "name" = efter navnet i den brede liste ved siden af højre spalte;
 * "column" = egen kolonne yderst i den smallere tabel; "time" = under tiden på telefon, hvor fladen dækker hele
 * rækkens højde (44 px, uden at gøre rækken højere); "out" = til højre i en udgåets række på telefon;
 * "under" = på linjen med holdet på telefon, når listen ingen tider har.
 */
export type RiderWhyPlace = "name" | "column" | "time" | "out" | "under";
const IN_LIST = "relative flex-none rounded-cz px-1.5 text-xs font-semibold text-cz-accent-t hover:underline";
const IN_LIST_PLACE: Record<RiderWhyPlace, string> = {
  name: "-my-2 hidden min-h-8 items-center pointer-coarse:-my-1 pointer-coarse:min-h-11 @4xl/page:@2xl/results:inline-flex",
  column: "-mx-1.5 inline-flex min-h-8 items-center whitespace-nowrap pointer-coarse:-mt-px pointer-coarse:min-h-11",
  time: "-mt-6 -mb-[5px] -me-1.5 ms-auto ps-0 flex min-w-11 justify-end pt-6 pb-[5px] font-sans leading-[1.25] @min-[32rem]/results:hidden",
  out: "-my-2 -me-1.5 ms-auto flex min-h-11 min-w-11 items-center justify-end @min-[32rem]/results:hidden",
  under: "-my-[0.9375rem] ms-auto flex min-h-11 min-w-11 items-center justify-end",
};

/** Knappen "Hvorfor?"; `place` = den står i resultatlisten. */
export function RiderWhyButton({ open, panelId, name, onToggle, place, stacked = false }: { open: boolean; panelId: string; name: string; onToggle: () => void; place?: RiderWhyPlace; /** Under tiden i en smal spalte: fladen går op over tiden, så rækken ikke bliver højere. */ stacked?: boolean }) {
  const { t } = useTranslation("races");
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={panelId}
      aria-label={t("stagePageV2.why.buttonAria", { name })}
      onClick={onToggle}
      className={place ? `${IN_LIST} ${IN_LIST_PLACE[place]}` : `min-h-11 min-w-11 flex-none rounded-cz px-1.5 font-data sm:min-w-0 text-xs font-semibold text-cz-accent-t hover:underline${stacked ? " lg:@max-[19rem]:relative lg:@max-[19rem]:-mt-5 lg:@max-[19rem]:pt-5 lg:@max-[19rem]:text-end" : ""}`}
    >
      {place ? t("stagePageV2.why.button") : (
        <>
          <span aria-hidden="true" className="sm:hidden">?</span>
          <span className="hidden sm:inline">{t("stagePageV2.why.button")}</span>
        </>
      )}
    </button>
  );
}

/** Saetningen under raekken; `why` null = historien er ikke hentet endnu. */
export function RiderWhyLine({ id, why, inList = false }: { id: string; why: RiderWhy | null; inList?: boolean }) {
  const { t } = useTranslation("races");
  const placeText = usePlaceText();
  let body = <SkeletonLines lines={1} />;
  if (why) {
    // #8045: de to svar, der kun kommer fra filmens udfald, ligger i filmens namespace (hentet i useAttackFacts8045).
    const film = why.main === "attackFailed" || why.main === "attackPartly";
    const main = t(film ? `raceFilm:why.${why.main}` : `stagePageV2.why.main.${why.main}`, { where: placeText(why.where) });
    const lead = why.lead ? t(`stagePageV2.why.lead.${why.lead}`, { where: placeText(why.leadWhere) }) : null;
    const told = lead ? t("stagePageV2.why.withLead", { main, lead }) : t("stagePageV2.why.alone", { main });
    const companions = why.companions
      ? t(`stagePageV2.why.${why.companions.more ? "attackedWithMore" : "attackedWith"}`, { names: why.companions.names })
      : null;
    body = <>{companions ? `${told} ${companions}` : told}</>;
  }
  return (
    <div id={id} role="status" className={`${inList ? "" : "mb-2 basis-full pl-[46px]"} text-sm leading-relaxed ${why?.known === false ? "text-cz-3" : "text-cz-2"}`}>
      {body}
    </div>
  );
}
