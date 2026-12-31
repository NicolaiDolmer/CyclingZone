// useFatigueRules — klienten bag traethedsgraensen (#4854 + #5620, beta).
//
// #5932 (ejer-godkendt omstrukturering 1/10): data hentes nu EET sted (siden),
// fordi to flader viser den samme regel: under-fanen "Fatigue limit" paa
// Program-fanen og en linje i Today-fanens overblik. Serveren afgoer om
// funktionen findes for viewereren (stadie-flaget `training_fatigue_rules`);
// `enabled` false = begge flader renderer intet.
//
// `onChanged`: graensen tager andre pas efter et gem, saa siden henter prognosen igen (#9173).
// Der ventes ikke paa den, saa panelet svarer lige saa hurtigt som foer.
import { useCallback, useEffect, useState } from "react";
import { authHeaders } from "../../lib/supabase";
import { apiFetch } from "../../lib/apiFetch.ts";
import { saveResultOf } from "../../lib/previousDateSettling.ts"; // #9435
import type { FatigueRulesResponse } from "./FatigueRuleModel.ts";

const BASE = "/api/training/fatigue-rules";

export type FatigueRulesClient = ReturnType<typeof useFatigueRules>;

export function useFatigueRules({ onChanged }: { onChanged?: () => Promise<unknown> | void } = {}) {
  const [data, setData] = useState<FatigueRulesResponse | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const headers = await authHeaders();
    if (!headers) return;
    const res = await apiFetch(BASE, { headers }, { source: "training-fatigue-rules" });
    if (!res.ok) return;
    setData((res.data ?? {}) as FatigueRulesResponse);
  }, []);

  useEffect(() => { load(); }, [load]);

  // path: "/team" eller "/riders/:id". ok = gemt (og genindlaest); error = kaldets egen kode (#9435).
  const save = useCallback(async (path: string, body: unknown): Promise<{ ok: boolean; error?: string }> => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setBusy(true);
    try {
      const res = await apiFetch(`${BASE}${path}`, { method: "PUT", headers, body: JSON.stringify(body) }, { source: "training-fatigue-rules" });
      if (!res.ok) return saveResultOf(res);
      void onChanged?.();
      await load();
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setBusy(false);
    }
  }, [load, onChanged]);

  return { data, enabled: data?.enabled === true, busy, save, reload: load };
}
