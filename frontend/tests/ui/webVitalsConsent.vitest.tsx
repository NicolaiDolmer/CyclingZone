// #9020 (kontrol 18/12): den anonyme Web Vitals-afsender følger providerens
// aktuelle samtykke ved hver afsendelse. Står der stadig et ja i localStorage,
// fordi browseren afviste at gemme tilbagetrækningen, sendes der alligevel
// intet. web-vitals og samtykke-hooken er udskiftet; selve integrationen og
// afsenderen er de rigtige.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import type { ComponentType } from "react";

const consent = { analytics: true };
vi.mock("../../src/lib/consent.jsx", () => ({
  useConsent: () => ({ hasConsent: (category: string) => category === "analytics" && consent.analytics }),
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

async function loadIntegration() {
  vi.resetModules();
  vi.stubEnv("PROD", true);
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
  return (await import("../../src/lib/webVitalsIntegration.jsx")).default as ComponentType;
}

describe("WebVitalsIntegration: anonymt samtykke pr. afsendelse", () => {
  beforeEach(() => {
    for (const key of Object.keys(callbacks)) delete callbacks[key];
    consent.analytics = true;
  });

  it("sender med samtykke, og intet efter tilbagetrækning, selv når localStorage stadig siger ja", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    window.localStorage.setItem("cz_consent_v1", JSON.stringify({ analytics: true }));
    const WebVitalsIntegration = await loadIntegration();
    const view = render(<WebVitalsIntegration />);

    // Én observatør pr. måling: ingen ekstra lyttere til den anonyme afsender.
    expect(Object.fromEntries(Object.entries(callbacks).map(([k, v]) => [k, v.length]))).toEqual({ CLS: 1, INP: 1, LCP: 1, FCP: 1, TTFB: 1 });

    fire("LCP", 1800);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/ingest/i/v0/e/");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", referrerPolicy: "no-referrer", keepalive: true });

    // Tilbagetrækning: browseren afviser at gemme den, så localStorage siger stadig ja.
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    consent.analytics = false;
    view.rerender(<WebVitalsIntegration />);
    fire("INP", 90);
    fire("CLS", 0.02);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem("cz_consent_v1") ?? "{}").analytics).toBe(true);
  });

  it("afvist fra start: ingen observatører og nul kald", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    consent.analytics = false;
    const WebVitalsIntegration = await loadIntegration();
    render(<WebVitalsIntegration />);
    expect(Object.keys(callbacks)).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
