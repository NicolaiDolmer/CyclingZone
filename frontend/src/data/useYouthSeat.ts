// #8931 "Deltag": holdets plads i truppens gruppe (GET/POST/DELETE /api/youth-seat).
//
// Slukket kontakt, en server uden endpointet og en fejl uden kendt svar giver alle seat = null:
// siden er som i dag. En fejl ved genindlæsning beholder den plads, der allerede vises.
import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../lib/apiFetch.ts";
import type { YouthSquad } from "../lib/youthSquadPages.ts";
import { parseYouthSeat, tookEffect, type YouthSeat } from "../components/squad/youthJoinModel.ts";
import { queryKeys } from "./queryKeys.ts";
import { queryOptions } from "./queryPolicy.ts";
import { apiRead, scopedHeaders, useDataScope } from "./useDataScope.ts";

export type SeatAction = "join" | "withdraw";

export function useYouthSeat(squad: YouthSquad, onChanged?: () => void) {
  const { runtime, scope, ready, team } = useDataScope();
  const { client } = runtime;
  const query = useQuery({
    ...queryOptions("live"),
    queryKey: queryKeys.squad.youthSeat(scope, squad),
    enabled: ready && team !== null,
    // Truppen kan være ændret på en anden side: hent igen, hver gang siden åbnes. Det gemte svar vises imens.
    refetchOnMount: "always",
    queryFn: apiRead(runtime, scope, `/api/youth-seat?squad=${squad}`, parseYouthSeat, { source: "youth-seat" }),
  }, client);
  const [withdrawn, setWithdrawn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<SeatAction | null>(null);

  const reload = useCallback(
    () => client.invalidateQueries({ queryKey: queryKeys.squad.youthSeat(scope, squad) }),
    [client, scope, squad],
  );

  const act = useCallback(async (action: SeatAction) => {
    setSaving(true);
    setFailed(null);
    let refetch = false;
    let unanswered = false;
    let finish: (() => void) | undefined;
    try {
      finish = runtime.beginWrite(scope);
      const res = await apiFetch(`/api/youth-seat/${squad}`,
        { method: action === "join" ? "POST" : "DELETE", headers: await scopedHeaders(runtime, scope) },
        { source: action === "join" ? "youth-seat-join" : "youth-seat-withdraw" });
      runtime.assertCurrent(scope);
      if (res.ok) {
        const data = (res.data ?? {}) as { outcome?: { status?: string }; seat?: object | null };
        const next: YouthSeat | null = data.seat ? parseYouthSeat({ available: true, ...data.seat }) : null;
        setWithdrawn(data.outcome?.status === "withdrawn");
        if (next) client.setQueryData(queryKeys.squad.youthSeat(scope, squad), next);
        else refetch = true;
        onChanged?.();
      } else if (res.status === 409) {
        // Pladsen har ændret sig siden sidst: vis det, der gælder nu.
        refetch = true;
      } else {
        unanswered = true;
      }
    } catch {
      unanswered = true;
    } finally {
      // Læsninger venter på skrivningen, så den slutter før genindlæsningen.
      finish?.();
      if (refetch || unanswered) await reload();
      if (unanswered) {
        setFailed(action);
        onChanged?.();
      }
      setSaving(false);
    }
  }, [client, runtime, scope, squad, reload, onChanged]);

  const seat = query.data ?? null;
  // Var trykket lykkedes alligevel, viser pladsen det, og så er der ingen fejl at melde.
  return { seat, withdrawn, saving, failed: failed && !tookEffect(failed, seat) ? failed : null, act, reload };
}
