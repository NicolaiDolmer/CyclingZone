// #8501 · "Hvorfor?" ved egne ryttere i resultatlisten (før: kortet "Din dag").
// Samme kontakt (rider_why_button), samme historie og samme sætning som på den nuværende side;
// tabellen ejer rækkerne og spørger her om knappen, sætningen og årsagen til en udgåelse.
import { useId, useMemo, useState, type ReactNode } from "react";
import { asStory, castFrom } from "../stagePageV2/raceStoryModel.ts";
import { sortedClimbs, type DnfRowInput, type ResultRow, type RoleRider, type StageProfile } from "../stagePageV2/stagePageV2Model.ts";
import { RiderWhyButton, RiderWhyLine, type RiderWhyPlace } from "../RiderWhy.tsx";
import { useAttackFacts8045 } from "../AttackStory8045.tsx"; // #8045
import { useStageTimeline } from "../../../hooks/useStageTimeline.js";
import { stageRouteMatch } from "../../../lib/lineupInsight.js";
import { withTimeLimitFatigue } from "../../../lib/raceRecap.js";
import { useRiderWhyEnabled } from "../../../lib/riderWhyFlag.ts";
import { buildV6RowWhy, v6RouteFits } from "./v6RowWhy.ts";

export interface V6WhyRow { key: string; riderId: string | null; name: string; rank: number | null; status?: "dnf" | "dns"; reasonKey?: string }

export interface V6RowWhyApi {
  /** Knappen på sin plads i rækken og, når den er åben, sætningen under rækken. null = ingen knap. */
  forRow: (row: V6WhyRow) => { button: (place: RiderWhyPlace) => ReactNode; line: ReactNode } | null;
  /** false = ingen knapper: kontakten er slukket, eller historien kan ikke hentes. */
  available: boolean;
  /** Årsagen til en udgåelse, med "træt" når løbets hændelse siger det. */
  withReasons: (rows: DnfRowInput[]) => DnfRowInput[];
}

export interface V6RowWhyProps {
  results: ResultRow[];
  stageNumber: number;
  myTeamId: string | null;
  raceId: string | null;
  profile: StageProfile | null;
  stageRoles?: null | false | { riders?: RoleRider[] };
  nowMs: number;
  children: (why: V6RowWhyApi) => ReactNode;
}

export default function V6RowWhy({ results, stageNumber, myTeamId, raceId, profile, stageRoles = null, nowMs, children }: V6RowWhyProps) {
  const panelBase = useId();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const enabled = useRiderWhyEnabled(true);
  const { timeline, loading: storyLoading, error: storyError } = useStageTimeline(enabled ? raceId : null, stageNumber, { story: true });
  const story = useMemo(() => asStory((timeline as { story?: unknown } | null)?.story), [timeline]);
  const events = (timeline as { events?: Parameters<typeof withTimeLimitFatigue>[1] } | null)?.events;
  const ranAt = (timeline as { created_at?: string | null } | null)?.created_at ?? null;
  const riders = useMemo(() => (stageRoles ? stageRoles.riders ?? [] : []), [stageRoles]);
  const climbs = useMemo(() => sortedClimbs(profile), [profile]);
  const cast = useMemo(() => castFrom(results, riders, stageNumber, myTeamId), [results, riders, stageNumber, myTeamId]);
  const routeFits = useMemo(
    () => v6RouteFits(new Map<string, number | null>(riders.map((r) => [r.rider_id, stageRouteMatch(r, stageNumber)])), ranAt, nowMs),
    [riders, stageNumber, ranAt, nowMs],
  );
  const attackFacts = useAttackFacts8045(enabled ? timeline : null, profile);
  const why = useMemo(
    () => buildV6RowWhy({ enabled, storyError, storyLoading, events, story, climbs, cast, routeFits, attackFacts }),
    [enabled, storyError, storyLoading, events, story, climbs, cast, routeFits, attackFacts],
  );
  return children({
    available: why !== null,
    withReasons: (rows) => withTimeLimitFatigue(rows, events),
    forRow: (row) => {
      const rowWhy = why?.forRow({ ...row, nation: null, gap: null, mine: true }) ?? null;
      if (!rowWhy) return null;
      const panelId = `${panelBase}-${row.key}`;
      const open = openKey === row.key;
      return {
        button: (place) => <RiderWhyButton place={place} open={open} panelId={panelId} name={row.name} onToggle={() => setOpenKey(open ? null : row.key)} />,
        line: open ? <RiderWhyLine inList id={panelId} why={why?.loading ? null : rowWhy} /> : null,
      };
    },
  });
}
