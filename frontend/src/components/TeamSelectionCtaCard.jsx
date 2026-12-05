// #1681 — gør holdudtagelse synlig fra dashboardet. Tidligere var den begravet 3
// klik nede (Races → vælg løb → scroll til RaceSelectionPanel) — selv ejeren
// kunne ikke finde den. Dette kort vises når der findes mindst ét kommende
// (scheduled) løb og linker MANAGEREN DIREKTE til det løbs detalje-side, hvor
// udtagelses-panelet bor.
//
// #2328: kortet linkede tidligere til det tidligst SCHEDULEDE løb uanset om
// udtagelse allerede var lavet (pickNextSelectableRace kender ikke til
// race_entries) — så CTA'en kunne pege på et løb manageren allerede havde
// udtaget til, mens et senere løb reelt manglede udtagelse. Kortet modtager nu
// direkte det næste løb der MANGLER udtagelse (samme kilde som DashboardPage's
// "Næste træk"-nudge: race_entries.is_auto_filled=false, count===0), i stedet
// for at udlede sit eget (potentielt forkerte) løb fra den rå races-liste.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Card, FlagIcon, Skeleton } from "./ui";
import { buttonClass } from "./ui/buttonStyles.js";
import { formatCountdown } from "../lib/stageScheduleConfig.js";

// #3243 — startAtMs/nowMs (valgfri): ægte race_stage_schedule-countdown til
// løbsstart, samme kilde+format som dashboardets "Kommende løb"-kort. Et helt
// nyt hold har intet andet signal for HVORNÅR deres første løb kører end dette
// kort, og uden countdown'en ved de kun AT det kommer, ikke hvornår de skal
// vende tilbage (funnel-fund #3243: 12% af nye hold venter 4+ dage på deres
// første resultat — transparens om timingen er billigere end at gætte).
// placeholderMinHeight (#9181): kortet erstattede pladsholderen nedenfor og
// beholder dens tekstkolonne (71 px med nedtælling, 54 px uden), også når
// teksten er kortere.
export default function TeamSelectionCtaCard({ nextRace, startAtMs = null, nowMs = null, primary = true, placeholderMinHeight = null }) {
  const { t } = useTranslation("races");
  if (!nextRace) return null;

  const bodyKey = nextRace.race_type === "stage_race" ? "discoverCta.bodyStage" : "discoverCta.bodyOneDay";
  const showCountdown = Number.isFinite(startAtMs) && Number.isFinite(nowMs);

  return (
    <Card className="p-5 flex flex-col sm:flex-row sm:items-center gap-4" data-testid="team-selection-cta">
      <div className="flex items-start gap-3 min-w-0 flex-1">
        <span className="shrink-0 mt-0.5 text-cz-accent-t" aria-hidden="true">
          <FlagIcon size={20} />
        </span>
        <div className="min-w-0" style={placeholderMinHeight ? { minHeight: placeholderMinHeight } : undefined}>
          <h2 className="font-semibold text-cz-1 text-sm">{t("discoverCta.title")}</h2>
          <p className="text-cz-3 text-xs mt-0.5">{t(bodyKey, { race: nextRace.name })}</p>
          {showCountdown && (
            <p className="text-cz-3 text-3xs mt-1 tabular-nums">{formatCountdown(startAtMs, nowMs, t)}</p>
          )}
        </div>
      </div>
      {/* #2288 F — landede tidligere øverst på race-siden uden at vise
          udtagelses-panelet; #selection-anchoret får RaceDetailPage til at
          scrolle direkte ned til RaceSelectionPanel ved load. */}
      <Link
        to={`/races/${nextRace.id}#selection`}
        className={`shrink-0 self-start sm:self-auto ${buttonClass({ variant: primary ? "primary" : "secondary", size: "sm" })}`}
      >
        {t("discoverCta.action")}
      </Link>
    </Card>
  );
}

// #9181 · Holder kortets plads, mens dashboardet venter på udtagelses-kontrollen
// (kun når holdet manglede en udtagelse sidst). Samme ramme og linjehøjder som
// kortet ovenfor: titel 20 px, to linjer brødtekst 2 x 16 px, nedtælling 13 px
// (kun når kortet havde en sidst), lille knap 30 px (44 px på touch), så byttet
// til det rigtige kort ikke flytter noget.
export const PLACEHOLDER_COLUMN_PX = { withCountdown: 71, withoutCountdown: 54 };

export function TeamSelectionCtaSkeleton({ countdown = true }) {
  return (
    <Card className="p-5 flex flex-col sm:flex-row sm:items-center gap-4 h-full" aria-hidden="true" data-testid="team-selection-cta-skeleton">
      <div className="flex items-start gap-3 min-w-0 flex-1">
        <span className="shrink-0 mt-0.5 w-5 h-5" />
        <div className="min-w-0 flex-1">
          <div className="h-5 flex items-center"><Skeleton className="h-3.5 w-36 max-w-full" /></div>
          <div className="mt-0.5 h-8 flex flex-col justify-center gap-1.5">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
          {countdown && <div className="mt-1 h-[13px] flex items-center"><Skeleton className="h-2.5 w-20" /></div>}
        </div>
      </div>
      <Skeleton className="shrink-0 self-start sm:self-auto h-[30px] w-32 [@media(max-width:640px),(pointer:coarse)]:h-11" />
    </Card>
  );
}

// #9181 · Én plads til pladsholder og kort. Når pladsholderen har været vist,
// beholder det rigtige kort dens højde (samme mønster som ReservedBody), så
// et kort uden nedtælling eller med kortere tekst ikke trækker siden op.
// children: (placeholderMinHeight) => <TeamSelectionCtaCard ... />.
export function TeamSelectionCtaSlot({ pending, countdown = true, children }) {
  const [placeholderShown, setPlaceholderShown] = useState(pending);
  useEffect(() => { if (pending) setPlaceholderShown(true); }, [pending]);
  if (pending) return <TeamSelectionCtaSkeleton countdown={countdown} />;
  const column = countdown ? PLACEHOLDER_COLUMN_PX.withCountdown : PLACEHOLDER_COLUMN_PX.withoutCountdown;
  return children(placeholderShown ? column : null);
}
