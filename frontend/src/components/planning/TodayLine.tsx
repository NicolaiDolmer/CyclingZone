// #8419 (ejer 25/12): dagens løb på én smal linje øverst i Uge. Computer: tid, løb og status, og et tryk åbner
// løbet. Telefon: antal og hvor mange trupper der mangler, og knappen åbner dagens første løb uden fuld trup.
// Løbene er ugeoversigtens: færdige løb er kun med, når "Vis tidligere" er slået til.
// Statusordene er løbslistens (useReadinessLabel). Har holdet ingen løb i dag, vises linjen ikke.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./primitives.ts";
import { useReadinessLabel } from "./planningUi.tsx";
import { racesAround, todayRaces, type StageTime } from "./todayLineModel.ts";
import { loadStageTimesToday } from "../../lib/planningWorkbenchData.ts";
import { intlLocale } from "../../lib/intlLocale.ts";
import type { ReadinessState, SeasonRace } from "../../lib/planningWorkbench.ts";

const TONE: Record<ReadinessState, string> = {
  ready: "text-cz-success",
  missing: "text-cz-warning",
  didNotStart: "text-cz-warning",
  locked: "text-cz-3",
  withdrawn: "text-cz-3",
};
const BOX = "mb-3.5 rounded-cz border border-cz-border bg-cz-card text-[13px]";

export default function TodayLine({
  races,
  dates,
  today,
  counts,
  withdrawn,
  injured,
  phone,
  onSelect,
}: {
  races: SeasonRace[];
  dates: Map<number, string>;
  today: string;
  counts: Map<string, number>;
  withdrawn: Set<string>;
  injured: Map<string, number>;
  phone: boolean;
  onSelect: (id: string) => void;
}) {
  const { t, i18n } = useTranslation("planning");
  // Samme skrivemåde som løbets starttid længere nede på siden (24 timer, spillerens eget ur).
  const clock = new Intl.DateTimeFormat(intlLocale(i18n.language), { hour: "2-digit", minute: "2-digit" });
  const label = useReadinessLabel();
  const ids = useMemo(() => racesAround(races, dates, today).sort().join(","), [races, dates, today]);
  const [loaded, setLoaded] = useState<{ ids: string; times: StageTime[] | null } | null>(null);
  useEffect(() => {
    if (!ids) return undefined;
    let alive = true;
    void loadStageTimesToday(ids.split(",")).then((times) => {
      if (alive) setLoaded({ ids, times });
    });
    return () => {
      alive = false;
    };
  }, [ids]);
  const ready = loaded?.ids === ids;
  const times = ready ? loaded.times : null;
  const items = useMemo(() => {
    const around = new Set(ids.split(","));
    return todayRaces(races.filter((r) => around.has(r.id)), times, today, counts, withdrawn, injured);
  }, [ids, races, times, today, counts, withdrawn, injured]);

  if (!ids) return null;
  // Pladsen holdes, mens tiderne hentes, så ugen ikke hopper.
  if (!ready) return <div aria-hidden="true" data-testid="planning-today-loading" className={`${BOX} ${phone ? "h-[66px]" : "h-10"}`} />;
  if (items.length === 0) return null;

  const title = t("today.title", { count: items.length });
  if (phone) {
    const missing = items.filter((i) => i.readiness.state === "missing");
    const states = new Set(items.map((i) => i.readiness.state));
    return (
      <section aria-label={title} data-testid="planning-today-line" className={`${BOX} flex min-h-[66px] items-center justify-between gap-2 px-3.5 py-2.5`}>
        <p className="min-w-0">
          <b className="block font-semibold text-cz-1">{title}</b>
          {missing.length > 0 ? (
            <span className="font-semibold text-cz-warning">{t("subtitle.needSquadShort", { count: missing.length })}</span>
          ) : states.has("ready") && !states.has("didNotStart") ? (
            <span className="font-semibold text-cz-success">{t("today.allReady")}</span>
          ) : (
            // Kun låste eller afmeldte løb, eller et hold, der ikke stillede op: "klar" ville være forkert, så statusordene står selv.
            <span className="font-semibold text-cz-3">{[...new Set(items.map((i) => label(i.readiness)))].join(" · ")}</span>
          )}
        </p>
        {missing[0] && (
          <Button variant="secondary" size="sm" className="min-h-11 shrink-0" onClick={() => onSelect(missing[0].race.id)}>
            {t("today.pick")}
          </Button>
        )}
      </section>
    );
  }
  return (
    <section aria-label={title} data-testid="planning-today-line" className={`${BOX} flex min-h-10 flex-wrap items-center gap-x-[22px] gap-y-1 px-4 py-2`}>
      <b className="whitespace-nowrap font-semibold text-cz-1">{title}</b>
      {items.map(({ race, startAt, stage, readiness }) => (
        <button
          key={race.id}
          type="button"
          onClick={() => onSelect(race.id)}
          className="text-left text-cz-1 underline-offset-2 hover:underline"
        >
          {startAt && <><b className="font-semibold tabular-nums">{clock.format(new Date(startAt))}</b>{" "}</>}
          {race.name}
          {stage != null && ` · ${t("profile.stageOf", { n: stage, total: race.stages })}`}
          {" · "}
          <span className={`font-semibold ${TONE[readiness.state]}`}>{label(readiness)}</span>
        </button>
      ))}
    </section>
  );
}
