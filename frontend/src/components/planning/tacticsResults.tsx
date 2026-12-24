// #8419 · Taktik paa planlaegningssiden viser det samme om koerte etaper og den naeste frist som loebssidens
// Taktik-fane (RacePageV6): vinder og egen bedste i etapestriben, planen mod det der skete, laasefrist med
// nedtaelling, advarslen foer laasning og hvor mange der koerer assistentens plan. Reglerne er loebssidens
// egne funktioner; her er kun hentningen og visningen. Spoiler-skjoldet gaelder ogsaa her.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangleIcon, Button, ErrorState } from "./primitives.ts";
import { ColumnHelp } from "./SquadTable.tsx";
import V6TacticsAfter from "../race/v6/V6TacticsAfter.tsx";
import {
  tacticsCta,
  v6NamesFromResults,
  v6PlanState,
  v6SavedStages,
  v6StripWinners,
  v6WinnerIdsByStage,
  v6WinnersByStage,
  type StageResultsState,
  type V6ResultRow,
} from "../race/v6/racePageV6Model.ts";
import { myBestByStage, type ResultRow, type StageProfile } from "../race/stagePageV2/stagePageV2Model.ts";
import { useRacePageSpoiler } from "../spoiler/useRacePageSpoiler.tsx";
import { useRiderNames } from "../../lib/useRiderNames.js";
import { RACE_TIMEZONE, countdownParts, countdownSegments } from "../../lib/stageScheduleConfig.js";
import { intlLocale } from "../../lib/intlLocale.ts";
import { showLockWarning } from "../../lib/lockWarning7866.ts";
import { loadMyTeamId, loadRaceStageRows, loadStageResultRows, type StageProfileRow, type TacticsStages } from "../../lib/planningWorkbenchData.ts";

const NO_ROWS: ResultRow[] = [];
const NOOP = () => undefined;

export interface TacticsResults {
  winners: Record<number, string>;
  myBest: Record<number, { rank: number; name: string }>;
  /** Skjuler spoiler-skjoldet den valgte etape? Saa viser etapeplanen kun planen. */
  hidden: boolean;
  /** Planen mod det der skete, over editoren; null for en etape der ikke er koert. */
  after: ReactNode;
}

/** Resultaterne bag Taktik. Uden koerte etaper (eller foer fanen er aabnet) hentes intet. */
export function useTacticsResults({ raceId, enabled, stage, stagesCompleted, isStageRace, stages, profiles }: {
  raceId: string;
  enabled: boolean;
  /** Den viste etape (1-baseret). */
  stage: number;
  stagesCompleted: number;
  isStageRace: boolean;
  stages: TacticsStages | null;
  profiles: StageProfileRow[];
}): TacticsResults {
  const { t } = useTranslation("planning");
  const active = enabled && stagesCompleted > 0;
  const ridden = active && stage <= stagesCompleted;
  const spoiler = useRacePageSpoiler({ raceId: active ? raceId : null, selectedStage: stage, stagesCompleted, onShowResults: NOOP });
  const [race, setRace] = useState<{ raceId: string; teamId: string | null; rows: ResultRow[] } | null>(null);
  // Fejler det, viser striben "Koert" uden vinder, og en koert etape viser fejlen med "Proev igen".
  const [raceFailed, setRaceFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    setRaceFailed(false);
    Promise.all([loadMyTeamId(), loadRaceStageRows(raceId)])
      .then(([teamId, rows]) => alive && setRace({ raceId, teamId, rows }))
      .catch(() => alive && setRaceFailed(true));
    return () => {
      alive = false;
    };
  }, [active, raceId, stagesCompleted, attempt]);

  const [stageRows, setStageRows] = useState<{ key: string; state: StageResultsState; rows: ResultRow[] } | null>(null);
  const key = `${raceId}:${stage}`;
  useEffect(() => {
    if (!ridden) return undefined;
    let alive = true;
    setStageRows({ key, state: "loading", rows: NO_ROWS });
    loadStageResultRows(raceId, stage)
      .then((rows) => alive && setStageRows({ key, state: "loaded", rows }))
      .catch(() => alive && setStageRows({ key, state: "failed", rows: NO_ROWS }));
    return () => {
      alive = false;
    };
  }, [ridden, key, raceId, stage, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const known = race?.raceId === raceId ? race : null;
  const shown = stageRows?.key === key ? stageRows : null;
  const rows = shown?.rows ?? NO_ROWS;
  const riderNames = useMemo(() => new Map((stages?.riders ?? []).map((r) => [String(r.rider_id), r.name ?? ""])), [stages]);
  const winnerIds = useMemo(() => (isStageRace && known ? v6WinnerIdsByStage(known.rows) : {}), [isStageRace, known]);
  const resultNames = useMemo(() => v6NamesFromResults(rows as V6ResultRow[]), [rows]);
  const unnamed = useMemo(() => [...new Set(Object.values(winnerIds))].filter((id) => !riderNames.get(id)).sort(), [winnerIds, riderNames]);
  const lookedUp = useRiderNames(unnamed) as Record<string, string | null>;
  const visible = spoiler.visible;
  const winners = useMemo(
    () => visible(v6StripWinners({ winnerIds, nameById: (id) => resultNames.get(id) ?? riderNames.get(id) ?? lookedUp[id], fromResults: v6WinnersByStage(rows as V6ResultRow[]) })),
    [visible, winnerIds, resultNames, riderNames, lookedUp, rows],
  );
  const myBest = useMemo(() => visible(known ? myBestByStage(known.rows, known.teamId, riderNames) : {}), [visible, known, riderNames]);

  const loaded = shown?.state === "loaded" && !known ? (raceFailed ? "failed" : "loading") : shown?.state ?? "loading";
  const hiddenSlot = ridden ? spoiler.hiddenSlotFor(stage) : null;
  const profile = profiles.find((p) => Number(p.stage_number ?? 1) === stage) ?? null;
  const after = ridden ? (
    <div className="border-t border-cz-border p-3 empty:hidden sm:p-4" data-testid="planning-tactics-after">
      <V6TacticsAfter
        key={key}
        raceId={raceId}
        stageNumber={stage}
        isStageRace={isStageRace}
        results={rows}
        myTeamId={known?.teamId ?? null}
        stageRoles={stages ? { riders: stages.riders, overrides: stages.overrides } : null}
        profile={profile as unknown as StageProfile | null}
        resultsState={loaded}
        spoilerSlot={hiddenSlot}
        resultsErrorSlot={loaded === "failed" ? (
          <ErrorState
            title={t("error.title")}
            description={t("error.description")}
            action={<Button variant="secondary" size="sm" onClick={retry}>{t("error.retry")}</Button>}
          />
        ) : null}
      />
    </div>
  ) : null;
  return { winners, myBest, hidden: hiddenSlot != null, after };
}

/** Naeste etapes frist med nedtaelling, advarslen foer laasning og assistentens antal (loebssidens linje i hovedet). */
export function TacticsLockLine({ total, isStageRace, stagesCompleted, raceFinished, stages, assistantNote }: {
  total: number;
  isStageRace: boolean;
  stagesCompleted: number;
  raceFinished: boolean;
  stages: TacticsStages | null;
  assistantNote: string | null;
}) {
  const { t, i18n } = useTranslation("races");
  const { t: tp } = useTranslation("planning");
  const { t: tt } = useTranslation("tactics", { useSuspense: false });
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const riders = stages?.riders ?? [];
  const overrides = stages?.overrides ?? [];
  const next = stages?.teamOrders ? tacticsCta({ stagesCompleted, totalStages: Math.max(1, total), raceFinished, schedule: stages.schedule, riders, overrides, nowMs }) : null;
  const locksAt = next?.locksAt ?? null;
  const parts = locksAt ? countdownParts(locksAt.getTime() - nowMs) : null;
  const countdown = parts
    ? `${t("detail.stageSchedule.countdownPrefix")} ${countdownSegments(parts).map((s: { unit: string; count: number }) => t(`detail.stageSchedule.countdown${s.unit[0].toUpperCase()}${s.unit.slice(1)}`, { count: s.count })).join(" ")}`
    : t("detail.stageSchedule.startingNow");
  const lock = !next ? null : locksAt
    ? t(isStageRace ? "racePageV6.hero.stageLocks" : "racePageV6.hero.locks", {
        number: next.stage,
        time: new Intl.DateTimeFormat(intlLocale(i18n.language), { timeZone: RACE_TIMEZONE, hour: "2-digit", minute: "2-digit" }).format(locksAt),
        countdown,
      })
    : t("racePageV6.hero.notScheduled", { number: next.stage });
  const warn = next != null && showLockWarning({
    locksAt,
    nowMs,
    planState: v6PlanState({ stage: next.stage, savedStages: v6SavedStages(stages?.teamOrders), riders, overrides }),
  });
  return (
    <div className="flex min-h-9 items-center justify-between gap-3 border-t border-cz-border px-4 py-1.5" data-testid="planning-tactics-lock">
      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 font-data text-xs tabular-nums text-cz-2">
        {warn && (
          <span className="inline-flex items-center gap-1.5 font-semibold text-cz-warning-t" data-testid="planning-tactics-lock-warning">
            <AlertTriangleIcon size={13} aria-hidden="true" className="shrink-0" />
            {tt("hero.lockWarning")}
          </span>
        )}
        <span>{[lock, assistantNote].filter(Boolean).join(" · ")}</span>
      </p>
      <ColumnHelp text={tp("tactics.shared")} column={tp("views.tactics")} />
    </div>
  );
}
