// Race Hub Fase 1 — delt kontekstbånd: scope-skifter + sæson-tidslinje.
// Fase 5 (#1835 / S6): "division"/"others" er nu aktive (read-only browse via
// DivisionStartLists). Ejer ikke URL — RaceHubBoard/DivisionStartLists sender
// day/scope + callbacks ned.
// #9447: scope-skifteren er kittets `Segmented` (PAGE_TEMPLATES: "never hand-roll a
// fourth"). Den afløser tre håndlavede piller med guldfyld og versaler: guld er sidens
// ene knap, og små labels står i sætningsstil. `Segmented` har selv #1919's regel (det
// aktive segment har ingen klik-handler) og P16's trykflade på telefon.
import { useTranslation } from "react-i18next";
import { ChevronLeftIcon, ChevronRightIcon } from "../ui/icons/index.jsx";
import Segmented from "../ui/Segmented.jsx";

const SCOPES = ["mine", "division", "others"];

export default function ContextBand({ scope, day, currentDay, timeline, onScopeChange, onDayChange }) {
  const { t } = useTranslation("races");
  const days = timeline?.days ?? [];
  // #3107: ingen opdigtet 60-dages-fallback. Backend leverer altid sæsonens faktiske
  // antal KALENDERDAGE (28 i S2); mangler tallet, er de dage vi rent faktisk fik det
  // ærlige svar — ikke et gæt der lækker ud som "60 løbsdage" i UI'et (#1774).
  const total = timeline?.totalDays ?? days.length;
  return (
    <div className="bg-cz-subtle border border-cz-border rounded-cz px-4 py-3 mb-4">
      <div className="mb-3 flex">
        <Segmented
          label={t("racehub.heading")}
          value={scope}
          onChange={onScopeChange}
          options={SCOPES.map((key) => ({ value: key, label: t(`racehub.scope.${key}`) }))}
        />
      </div>
      {/* #4165: dag-rækken kræver en tidslinje. Uden dage ville den tegne en tom
          stribe og skrive "Dag N af 0" - et opdigtet tal af præcis den slags
          #3107 forbød. Fejl-fladerne monterer båndet UDEN tidslinje netop for at
          beholde scope-skifteren (vejen tilbage til "Mine løb"), så her falder
          dag-navigationen bare væk indtil et svar lander. */}
      {days.length > 0 && (
        <>
        <div className="flex items-center gap-2">
          <button type="button" aria-label={t("racehub.timeline.prev")} disabled={day <= 1}
            onClick={() => onDayChange(day - 1)} className="text-cz-3 hover:text-cz-1 disabled:opacity-30 px-1">
            <ChevronLeftIcon size={14} aria-hidden="true" />
          </button>
          <div className="flex gap-px flex-1" role="group" aria-label={t("racehub.timeline.dayOf", { day, total })}>
            {days.map((d) => {
              const isFocus = d.day === day;
              const isToday = d.day === currentDay;
              const base = isFocus
                ? "bg-cz-accent"
                : d.hasMyRace
                ? "bg-cz-day-cell-mine hover:bg-cz-day-cell-hover"
                : "bg-cz-day-cell hover:bg-cz-day-cell-hover";
              // #6768: dagscellerne ligger paa kontrol-tokens (>= 3:1 mod baandet);
              // bg-cz-card paa bg-cz-subtle var 1,02:1 i moerkt tema.
              // "I dag" markeres med inset-ring når den ikke i forvejen er den fokuserede dag.
              // #6768 (review): ringen maales mod de nye cellefarver (accent-t forsvandt paa dem); text-1 holder >= 3:1.
              const todayRing = isToday && !isFocus ? "ring-2 ring-inset ring-cz-1" : "";
              return (
                <button
                  key={d.day}
                  type="button"
                  title={`${t("racehub.timeline.dayOf", { day: d.day, total })}${isToday ? ` · ${t("racehub.timeline.youAreHere")}` : ""}`}
                  aria-current={isFocus ? "true" : undefined}
                  // #1919: klik på den allerede-fokuserede dag er en no-op → dead click.
                  onClick={() => { if (d.day !== day) onDayChange(d.day); }}
                  className={`flex-1 h-4 rounded-sm transition-colors ${base} ${todayRing}`}
                />
              );
            })}
          </div>
          <button type="button" aria-label={t("racehub.timeline.next")} disabled={day >= total}
            onClick={() => onDayChange(day + 1)} className="text-cz-3 hover:text-cz-1 disabled:opacity-30 px-1">
            <ChevronRightIcon size={14} aria-hidden="true" />
          </button>
        </div>
        <div className="flex justify-end mt-1.5">
          <span className="text-xs text-cz-accent-t font-medium">
            {t("racehub.timeline.dayOf", { day, total })}
            {day === currentDay ? ` · ${t("racehub.timeline.youAreHere")}` : ""}
          </span>
        </div>
        </>
      )}
    </div>
  );
}
