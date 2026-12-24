import * as ui from "../ui";

// De delte komponenter er .jsx og faar deres prop-typer udledt af default-vaerdier (samme greb som SeasonMatrixView).
type AnyComponent = (props: any) => any;
type Translate = (...args: any[]) => any;
const Section = ui.Section as AnyComponent;
const CalendarIcon = ui.CalendarIcon as AnyComponent;
const XIcon = ui.XIcon as AnyComponent;

export interface NudgeSeason { number: number; status?: string }

// #2883: tre testere rapporterede 25/7, at planneren var "låst til den aktive sæson". Sæson-vælgeren understøtter
// et vilkårligt sæsonnummer, men var let at overse. Beskeden gør muligheden synlig med ét klik. Afvisningen gælder
// kun, til siden åbnes igen. Deles af Formplan og Form på den nye planlægningsside (#8419).
export default function NextSeasonNudge({ t, nextSeason, onSwitch, onDismiss }: {
  // Baade en t med og uden faste noegler (siden er .jsx, Form er .tsx).
  t: Translate;
  nextSeason: NudgeSeason;
  onSwitch: () => void;
  onDismiss: () => void;
}) {
  return (
    <Section borderClass="border-cz-accent-t" className="mb-[14px] bg-cz-subtle" data-testid="next-season-nudge">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <CalendarIcon size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-cz-accent-t" />
          <div>
            <p className="text-[15px] font-semibold text-cz-1">{t("nextSeasonBanner.title", { number: nextSeason.number })}</p>
            {/* #3018: "you can set peaks for it now" er ikke sandt for en sæson, hvor divisionen først afgøres ved
                sæsonskiftet, så teksten vælges efter sæsonens status. */}
            <p className="mt-1 text-[13px] text-cz-2">
              {t(nextSeason.status === "upcoming" ? "nextSeasonBanner.bodyUpcoming" : "nextSeasonBanner.body", { number: nextSeason.number })}
            </p>
            <button
              type="button"
              className="mt-2 min-h-11 text-xs border border-cz-accent-t text-cz-accent-t rounded-cz px-2.5 py-1.5 hover:bg-cz-subtle sm:min-h-8"
              onClick={onSwitch}
            >{t("nextSeasonBanner.cta", { number: nextSeason.number })}</button>
          </div>
        </div>
        <button type="button" className="relative shrink-0 text-cz-2 after:absolute after:-inset-4 hover:text-cz-1" aria-label={t("nextSeasonBanner.dismiss")} onClick={onDismiss}>
          <XIcon size={14} aria-hidden="true" />
        </button>
      </div>
    </Section>
  );
}
