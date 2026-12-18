// #9020 (kontrol 18/12): den anonyme Web Vitals-afsender følger providerens
// samtykke synkront ved hver afsendelse. Den rigtige ConsentProvider,
// integration og afsender; kun web-vitals og profilen er udskiftet.
// - Et måletal, der kommer i samme handler som tilbagetrækningen (før React
//   når at gengive og køre effects), sendes ikke.
// - Står der stadig et ja i localStorage, fordi browseren afviste at gemme
//   tilbagetrækningen, sendes der alligevel intet.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";

vi.mock("../../src/lib/userProfile.jsx", () => ({
  useUserProfile: () => ({ userId: null, profile: null, updateProfile: () => {} }),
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

type ConsentModule = {
  ConsentProvider: ComponentType<{ children: ReactNode }>;
  useConsent: () => { rejectAll: () => Promise<unknown> };
};

// Samtykket læses ved modulindlæsning, så localStorage sættes før importen.
async function loadApp(storedAnalytics: boolean) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, analytics: storedAnalytics }));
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

describe("WebVitalsIntegration: anonymt samtykke pr. afsendelse", () => {
  beforeEach(() => {
    for (const key of Object.keys(callbacks)) delete callbacks[key];
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("sender med samtykke og intet efter tilbagetrækning, heller ikke i samme handler eller med et ja i localStorage", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    await loadApp(true);

    // Én observatør pr. måling: ingen ekstra lyttere til den anonyme afsender.
    expect(Object.fromEntries(Object.entries(callbacks).map(([k, v]) => [k, v.length]))).toEqual({ CLS: 1, INP: 1, LCP: 1, FCP: 1, TTFB: 1 });

    fire("LCP", 1800);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/ingest/i/v0/e/");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", referrerPolicy: "no-referrer", keepalive: true });

    // Browseren afviser at gemme tilbagetrækningen: localStorage siger stadig ja.
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    fireEvent.click(screen.getByRole("button", { name: "withdraw" }));
    fire("CLS", 0.02);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}").analytics).toBe(true);
  });

  it("afvist fra start: ingen observatører og nul kald", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    await loadApp(false);
    expect(Object.keys(callbacks)).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
