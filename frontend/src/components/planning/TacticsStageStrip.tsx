// #8419 · Etapestriben over Taktik i et etapeloeb: loebssidens egen stribe (V6StageStrip) med etapens tid og
// planens tilstand (Gemt, Standardplan, Ikke gemt), ogsaa i loeb paa mange etaper og paa telefon. Data er de
// samme to kald, som taktik-fanen selv laeser fra; de hentes igen efter hvert gem.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import V6StageStrip from "../race/v6/V6StageStrip.tsx";
import { v6SavedStages, v6StripCells, v6WhenLabel } from "../race/v6/racePageV6Model.ts";
import { profileLabelKey } from "../../lib/stageProfileConfig.js";
import { intlLocale } from "../../lib/intlLocale.ts";
import { loadTacticsStages, type StageProfileRow, type TacticsStages } from "../../lib/planningWorkbenchData.ts";

/** Etapernes tider og gemte planer; null, til de er hentet (eller naar de ikke kan hentes). */
export function useTacticsStages(raceId: string, enabled: boolean, version: string): TacticsStages | null {
  const [state, setState] = useState<{ raceId: string; data: TacticsStages } | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    void loadTacticsStages(raceId).then((data) => {
      if (!cancelled && data) setState({ raceId, data });
    });
    return () => {
      cancelled = true;
    };
  }, [raceId, enabled, version]);
  return state?.raceId === raceId ? state.data : null;
}

export default function TacticsStageStrip({ profiles, total, stagesCompleted, raceFinished, stages, winners, myBest, selected, onSelect }: {
  profiles: StageProfileRow[];
  total: number;
  stagesCompleted: number;
  raceFinished: boolean;
  stages: TacticsStages | null;
  winners: Record<number, string>;
  myBest: Record<number, { rank: number; name: string }>;
  /** 0-baseret, som ruteprofilen. */
  selected: number;
  onSelect: (index: number) => void;
}) {
  const { i18n } = useTranslation();
  const profileByStage = useMemo(() => Object.fromEntries(profiles.map((p) => [Number(p.stage_number ?? 1), p])), [profiles]);
  // Uret gaar videre, mens siden staar aaben: en etape skifter til "undervejs", naar den starter, som paa loebssiden.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const cells = useMemo(() => {
    const nowMs = Math.max(stages?.loadedAt ?? 0, clock);
    return v6StripCells({
      totalStages: total,
      stagesCompleted,
      raceFinished,
      schedule: stages?.schedule ?? [],
      nowMs,
      profileTypeByStage: Object.fromEntries(Object.entries(profileByStage).map(([n, p]) => [n, profileLabelKey(p.profile_type ?? null) ? p.profile_type : null])),
      winners,
      myBest,
      riders: stages?.riders ?? [],
      overrides: stages?.overrides ?? [],
      savedStages: v6SavedStages(stages?.teamOrders),
      whenFor: (d) => v6WhenLabel(d, nowMs, intlLocale(i18n.language)),
    });
  }, [profileByStage, total, stagesCompleted, raceFinished, stages, winners, myBest, i18n.language, clock]);
  return (
    <div data-testid="planning-tactics-strip">
      <V6StageStrip cells={cells} profileByStage={profileByStage as never} selected={selected + 1} onSelect={(n) => onSelect(n - 1)} />
    </div>
  );
}
