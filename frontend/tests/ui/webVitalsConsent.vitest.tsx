// #9020 (kontrol 18/12): den anonyme Web Vitals-afsender følger providerens
// samtykke synkront ved hver afsendelse. Den rigtige ConsentProvider,
// integration og afsender; kun web-vitals, profilen og Supabase er udskiftet.
// - Et måletal, der kommer i samme handler som tilbagetrækningen (før React
//   når at gengive og køre effects), sendes ikke.
// - Står der stadig et ja i localStorage, fordi browseren afviste at gemme
//   tilbagetrækningen, sendes der alligevel intet.
// - En senere profilsynk med et ældre ja genindfører ikke samtykket: den nyere
//   tilbagetrækning i hukommelsen vinder og skubbes til databasen (kontrol 4).
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";

type Profile = { consent_preferences?: Record<string, unknown> } | null;

// Profilen som en lille store, så prøven kan sende en ny synk ind, mens
// providerens effect kører med de rigtige afhængigheder.
const profileStore = vi.hoisted(() => {
  let state: { userId: string | null; profile: Profile } = { userId: null, profile: null };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next: Partial<typeof state>) => {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // Stabil reference som den rigtige provider; cachen opdateres ikke her,
    // så prøven selv bestemmer, hvad næste synk indeholder.
    updateProfile: () => {},
  };
});

vi.mock("../../src/lib/userProfile.jsx", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUserProfile: () => {
      const state = useSyncExternalStore(profileStore.subscribe, profileStore.get);
      return { ...state, updateProfile: profileStore.updateProfile };
    },
  };
});

const dbWrites = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("../../src/lib/supabase", () => ({
  supabase: {
    from: () => ({
      update: (payload: Record<string, unknown>) => ({
        eq: () => {
          dbWrites.push(payload);
          return Promise.resolve({ error: null });
        },
      }),
    }),
  },
}));

type Report = (metric: { name: string; value: number; rating?: string }) => void;
const callbacks: Record<string, Report[]> = {};
const register = (name: string) => (cb: Report) => {
  (callbacks[name] ||= []).push(cb);
};
vi.mock("web-vitals", () => ({
  onLCP: register("LCP"),
  onINP: register("INP"),
  onCLS: register("CLS"),
  onFCP: register("FCP"),
  onTTFB: register("TTFB"),
}));

const fire = (name: string, value: number) => {
  for (const cb of callbacks[name] ?? []) cb({ name, value, rating: "good" });
};

const STORAGE_KEY = "cz_consent_v1";
const OLD_YES = { version: 1, analytics: true, updated_at: "2026-12-01T10:00:00.000Z" };

type ConsentModule = {
  ConsentProvider: ComponentType<{ children: ReactNode }>;
  useConsent: () => { rejectAll: () => Promise<unknown> };
};

// Samtykket læses ved modulindlæsning, så localStorage sættes før importen.
async function loadApp(stored: Record<string, unknown>) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  vi.resetModules();
  vi.stubEnv("PROD", true);
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
  const consent = (await import("../../src/lib/consent.jsx")) as unknown as ConsentModule;
  const WebVitalsIntegration = (await import("../../src/lib/webVitalsIntegration.jsx")).default as ComponentType;
  function WithdrawAndMeasure() {
    const { rejectAll } = consent.useConsent();
    return (
      <button
        type="button"
        onClick={() => {
          void rejectAll();
          // Samme handler: React har endnu ikke gengivet eller kørt effects.
          fire("INP", 90);
        }}
      >
        withdraw
      </button>
    );
  }
  return render(
    <consent.ConsentProvider>
      <WebVitalsIntegration />
      <WithdrawAndMeasure />
    </consent.ConsentProvider>,
  );
}

const rejectStorageWrites = () =>
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });

describe("WebVitalsIntegration: anonymt samtykke pr. afsendelse", () => {
  beforeEach(() => {
    for (const key of Object.keys(callbacks)) delete callbacks[key];
    dbWrites.length = 0;
    profileStore.set({ userId: null, profile: null });
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("sender med samtykke og intet efter tilbagetrækning, heller ikke i samme handler eller med et ja i localStorage", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    await loadApp({ version: 1, analytics: true });

    // Én observatør pr. måling: ingen ekstra lyttere til den anonyme afsender.
    expect(Object.fromEntries(Object.entries(callbacks).map(([k, v]) => [k, v.length]))).toEqual({ CLS: 1, INP: 1, LCP: 1, FCP: 1, TTFB: 1 });

    fire("LCP", 1800);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/ingest/i/v0/e/");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", referrerPolicy: "no-referrer", keepalive: true });

    // Browseren afviser at gemme tilbagetrækningen: localStorage siger stadig ja.
    rejectStorageWrites();
    fireEvent.click(screen.getByRole("button", { name: "withdraw" }));
    fire("CLS", 0.02);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}").analytics).toBe(true);
  });

  it("en profilsynk med et ældre ja genindfører ikke samtykket efter tilbagetrækning", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    profileStore.set({ userId: "u1", profile: { consent_preferences: OLD_YES } });
    await loadApp(OLD_YES);

    fire("LCP", 1800);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    rejectStorageWrites();
    fireEvent.click(screen.getByRole("button", { name: "withdraw" }));
    await act(async () => {});
    expect(dbWrites.at(-1)).toMatchObject({ consent_preferences: { analytics: false } });

    // Næste synk bringer det gamle ja fra profilen (fx en refetch, før
    // tilbagetrækningen nåede cachen). localStorage siger stadig det gamle ja.
    dbWrites.length = 0;
    await act(async () => {
      profileStore.set({ profile: { consent_preferences: { ...OLD_YES } } });
    });
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}").analytics).toBe(true);

    fire("CLS", 0.02);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // Den nyere tilbagetrækning skubbes til databasen i stedet for at blive overskrevet.
    expect(dbWrites).toEqual([{ consent_preferences: expect.objectContaining({ analytics: false }) }]);
  });

  it("afvist fra start: ingen observatører og nul kald", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    await loadApp({ version: 1, analytics: false });
    expect(Object.keys(callbacks)).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
