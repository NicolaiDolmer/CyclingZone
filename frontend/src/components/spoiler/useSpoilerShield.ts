// #7859 · Klienten til /api/me/spoiler-shield og hooks til løbssiden og indstillingen.
//
// Serveren er sandheden (kontakten, valgene, de åbnede etaper). Browseren husker kun,
// om skjoldet var tændt sidst, så en kørt etapes resultat ikke glimter frem, mens
// svaret hentes (spoilerShieldModel.initialView). Fejl = slukket = som i dag.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_SETTINGS, OFF_VIEW, initialView, parseSettings, parseShieldResponse, raceShielded, readRememberedShield, rememberShield,
  withOpenedStage, withRaceShield, type OpenFinishedIn, type SpoilerSettings, type SpoilerShieldView,
} from "./spoilerShieldModel.ts";

const BASE = "/api/me/spoiler-shield";

// Klienten hentes dynamisk (samme greb som userUiPrefs.ts): modellen testes i node uden supabase.
async function deps() {
  const [{ apiFetch }, { authHeaders }] = await Promise.all([import("../../lib/apiFetch.ts"), import("../../lib/supabase.ts")]);
  return { apiFetch, authHeaders };
}

async function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ ok: boolean; data: unknown } | null> {
  try {
    const { apiFetch, authHeaders } = await deps();
    const headers = await authHeaders({ json: init.body !== undefined });
    if (!headers) return null;
    const res = await apiFetch(BASE + path, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return { ok: res.ok, data: res.data };
  } catch {
    return null; // catch-ok: intet svar = slukket = som i dag
  }
}

export async function fetchSpoilerShield(raceId: string | null): Promise<SpoilerShieldView> {
  const res = await call(raceId ? `?raceId=${encodeURIComponent(raceId)}` : "");
  return res?.ok ? parseShieldResponse(res.data) : OFF_VIEW;
}

export interface RaceSpoilerShield {
  view: SpoilerShieldView;
  loading: boolean;
  /** Åbn en etape: ét tryk på "Show results" eller filmen i mål. Gælder på alle enheder. */
  openStage: (stage: number) => void;
  /** Kontakten i løbets hoved. */
  setRaceShield: (on: boolean) => void;
  /** Det seneste skift af kontakten kunne ikke gemmes; kontakten er rullet tilbage (Codex #8302). */
  saveFailed: boolean;
}

/** Løbssiden: skjoldet for ét løb. */
export function useRaceSpoilerShield(raceId: string | null): RaceSpoilerShield {
  const [view, setView] = useState<SpoilerShieldView>(() => initialView(readRememberedShield()));
  const [loadedRaceId, setLoadedRaceId] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const viewRef = useRef(view);
  // eslint-disable-next-line react-hooks/refs -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  viewRef.current = view;
  // Hvert skift af kontakten får et nummer; kun det seneste må rulle tilbage eller melde fejl, og kun
  // for det løb, det blev sendt for (review af Codex-rettelsen #8302).
  const seqRef = useRef(0);
  const raceRef = useRef(raceId);
  // eslint-disable-next-line react-hooks/refs -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  raceRef.current = raceId;
  useEffect(() => {
    seqRef.current += 1;
    setSaveFailed(false);
    if (!raceId) { setView(OFF_VIEW); return undefined; }
    let alive = true;
    fetchSpoilerShield(raceId).then((next) => {
      if (!alive) return;
      setView(next);
      setLoadedRaceId(raceId);
      rememberShield(raceShielded(next) || (next.enabled && next.settings.shieldAll));
    });
    return () => { alive = false; };
  }, [raceId]);

  const openStage = useCallback((stage: number) => {
    if (!raceId) return;
    setView((v) => withOpenedStage(v, stage));
    void call(`/races/${encodeURIComponent(raceId)}/opened`, { method: "POST", body: { stage } });
  }, [raceId]);

  // Et gem, der fejler, ruller kontakten tilbage og siger det (Codex #8302): ellers tror spilleren, at
  // løbet er beskyttet, mens notifikationer og andre enheder stadig bruger den gamle indstilling.
  const setRaceShield = useCallback((on: boolean) => {
    if (!raceId) return;
    const seq = ++seqRef.current;
    // Kun kontaktens felt rulles tilbage, ikke hele visningen (en åbnet etape imens bliver stående).
    const prevRace = viewRef.current.race;
    const prev = { shield: prevRace?.shield ?? null, shielded: prevRace?.shielded ?? false };
    setSaveFailed(false);
    setView((v) => withRaceShield(v, on));
    if (on) rememberShield(true);
    void call(`/races/${encodeURIComponent(raceId)}`, { method: "PUT", body: { shield: on } }).then((res) => {
      if (res?.ok || seq !== seqRef.current || raceRef.current !== raceId) return;
      setView((v) => (v.race ? { ...v, race: { ...v.race, shield: prev.shield, shielded: prev.shielded } } : v));
      const now = viewRef.current;
      rememberShield(prev.shielded || (now.enabled && now.settings.shieldAll));
      setSaveFailed(true);
    });
  }, [raceId]);

  return { view, loading: !!raceId && loadedRaceId !== raceId, openStage, setRaceShield, saveFailed };
}

export type SettingsSaveState = "idle" | "saving" | "saved" | "failed";

/** Indstillingen (billede 7): valget for alle løb og hvor en færdig etape åbner. */
export function useSpoilerSettings(): {
  enabled: boolean; loaded: boolean; settings: SpoilerSettings; saveState: SettingsSaveState;
  save: (patch: Partial<{ shieldAll: boolean; openFinishedIn: OpenFinishedIn }>) => void;
} {
  const [state, setState] = useState<{ enabled: boolean; loaded: boolean; settings: SpoilerSettings }>({ enabled: false, loaded: false, settings: DEFAULT_SETTINGS });
  const [saveState, setSaveState] = useState<SettingsSaveState>("idle");
  useEffect(() => {
    let alive = true;
    fetchSpoilerShield(null).then((view) => {
      if (alive) setState({ enabled: view.enabled, loaded: true, settings: view.settings });
    });
    return () => { alive = false; };
  }, []);
  const saveSeq = useRef(0);
  const save = useCallback((patch: Partial<SpoilerSettings>) => {
    const seq = ++saveSeq.current;
    setState((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
    if (patch.shieldAll !== undefined) rememberShield(patch.shieldAll);
    setSaveState("saving");
    void call("/settings", { method: "PUT", body: patch }).then((res) => {
      // Et svar fletter kun de felter, kaldet selv sendte (et tidligere svar kan ellers vise et gammelt valg),
      // og kun det seneste kald bestemmer, hvad "Gemt"/"Kunne ikke gemme" viser.
      if (res?.ok) {
        const saved = parseSettings((res.data as { settings?: unknown } | null)?.settings);
        const mine: Partial<SpoilerSettings> = {};
        if (patch.shieldAll !== undefined) mine.shieldAll = saved.shieldAll;
        if (patch.openFinishedIn !== undefined) mine.openFinishedIn = saved.openFinishedIn;
        setState((s) => ({ ...s, settings: { ...s.settings, ...mine } }));
        if (seq === saveSeq.current) setSaveState("saved");
      } else if (seq === saveSeq.current) setSaveState("failed");
    });
  }, []);
  return { ...state, saveState, save };
}
