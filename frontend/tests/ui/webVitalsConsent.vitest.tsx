// #9020 (kontrol 18/12): den anonyme Web Vitals-afsender følger providerens
// samtykke synkront ved hver afsendelse. Den rigtige ConsentProvider,
// integration og afsender; kun web-vitals, profilen og Supabase er udskiftet.
// - Et måletal, der kommer i samme handler som tilbagetrækningen (før React
//   når at gengive og køre effects), sendes ikke.
// - Står der stadig et ja i localStorage, fordi browseren afviste at gemme
//   tilbagetrækningen, sendes der alligevel intet.
// - En senere profilsynk med et ældre ja genindfører ikke samtykket: den nyere
//   tilbagetrækning i hukommelsen vinder og skubbes til databasen (kontrol 4).
// - Kontrol 5: et ældre nej i profilen erstatter ikke tilbagetrækningen; synken
//   venter på, at profilen er indlæst; GA4-modtageren stopper også; og en
//   tilbagetrækning i en anden fane (BroadcastChannel og storage-event) gælder her.
// - Kontrol 6: et nej fra en anden fane vinder over et ja, også når den fanes ur
//   går bagud, og et ja derfra genindfører aldrig samtykket. Prøverne bruger et
//   fast ur (kun Date er falsk; timere er ægte), aldrig væguret (regel 16).
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";

type Profile = { consent_preferences?: Record<string, unknown> } | null;

// Profilen som en lille store, så prøven kan sende en ny synk ind, mens
// providerens effect kører med de rigtige afhængigheder.
const profileStore = vi.hoisted(() => {
  let state: { userId: string | null; profile: Profile; loading: boolean } = { userId: null, profile: null, loading: false };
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

type ShiftEntry = { value: number; startTime: number };
type Report = (metric: { name: string; value: number; rating?: string; entries?: ShiftEntry[] }) => void;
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

const fire = (name: string, value: number, entries?: ShiftEntry[]) => {
  for (const cb of callbacks[name] ?? []) cb({ name, value, rating: "good", entries });
};

// Hver prøve genindlæser consent.jsx, og hver indlæsning åbner sin egen kanal.
// Kanalerne lukkes efter hver prøve, så tidligere prøvers moduler ikke modtager
// beskeder og skriver i det fælles localStorage (det skjulte et fund i kontrol 10).
const openChannels: BroadcastChannel[] = [];
const RealBroadcastChannel = globalThis.BroadcastChannel;
class TrackedBroadcastChannel extends RealBroadcastChannel {
  constructor(name: string) {
    super(name);
    openChannels.push(this);
  }
}
globalThis.BroadcastChannel = TrackedBroadcastChannel;

const STORAGE_KEY = "cz_consent_v1";
const OLD_YES = { version: 1, analytics: true, updated_at: "2026-12-01T10:00:00.000Z" };
// Fast "nu" for saveConsent (nowIso) og for beskeder fra andre faner.
const FIXED_NOW = "2026-12-18T12:00:00.000Z";

type ConsentModule = {
  ConsentProvider: ComponentType<{ children: ReactNode }>;
  useConsent: () => { rejectAll: () => Promise<unknown>; saveConsent: (partial: Record<string, boolean>) => Promise<unknown> };
};

// Samtykket læses ved modulindlæsning, så localStorage sættes før importen.
// stored = null: brug det, der allerede står (en genindlæsning af fanen).
async function loadApp(stored: Record<string, unknown> | null, initialPath = "/") {
  if (stored) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  vi.resetModules();
  vi.stubEnv("PROD", true);
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
  const consent = (await import("../../src/lib/consent.jsx")) as unknown as ConsentModule;
  const WebVitalsIntegration = (await import("../../src/lib/webVitalsIntegration.jsx")).default as ComponentType;
  const { Link, MemoryRouter, useNavigate } = await import("react-router");
  const { default: WebVitalsRouteTracker } = await import("../../src/components/routing/WebVitalsRouteTracker.tsx");
  function NavigateAndConsent() {
    const navigate = useNavigate();
    const { saveConsent } = consent.useConsent();
    return (
      <>
        <Link to="/planning?view=week#top">planning tab</Link>
        <Link to="/planning/workbench">workbench</Link>
        <button type="button" onClick={() => void navigate(-1)}>back</button>
        <button type="button" onClick={() => void saveConsent({ analytics: true })}>accept</button>
      </>
    );
  }
  function WithdrawAndMeasure() {
    const { rejectAll, saveConsent } = consent.useConsent();
    return (
      <>
      <button type="button" onClick={() => void saveConsent({ marketing: true })}>
        save-preference
      </button>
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
      </>
    );
  }
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <consent.ConsentProvider>
        <WebVitalsRouteTracker />
        <WebVitalsIntegration />
        <WithdrawAndMeasure />
        <NavigateAndConsent />
      </consent.ConsentProvider>
    </MemoryRouter>,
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
    profileStore.set({ userId: null, profile: null, loading: false });
    delete (window as { gtag?: unknown }).gtag;
    vi.restoreAllMocks();
    window.localStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(FIXED_NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const channel of openChannels.splice(0)) channel.close();
  });

  it("husker routerens sideskift før samtykke, også efter tilbage", async () => {
    const fetchSpy = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    const clock = vi.spyOn(performance, "now").mockReturnValue(10);
    await loadApp({ version: 1, analytics: false }, "/planning");

    clock.mockReturnValue(20);
    await act(async () => { fireEvent.click(screen.getByRole("link", { name: "planning tab" })); });
    clock.mockReturnValue(30);
    await act(async () => { fireEvent.click(screen.getByRole("link", { name: "workbench" })); });
    clock.mockReturnValue(50);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "back" })); });
    expect(Object.keys(callbacks)).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();

    clock.mockReturnValue(60);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "accept" })); });
    expect(callbacks.CLS).toHaveLength(1);
    fire("CLS", 0.22, [{ value: 0.2, startTime: 35 }, { value: 0.02, startTime: 55 }]);
    fire("CLS", 0.1, [{ value: 0.1, startTime: 55 }]);
    fire("CLS", 0.1, [{ value: 0.1, startTime: 25 }]);
    expect(fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init.body)).properties.shift_route))
      .toEqual(["/planning/workbench", "/planning", "/planning"]);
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

  it("et ældre nej fra profilen erstatter ikke tilbagetrækningen, så et senere gammelt ja heller ikke vinder", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    profileStore.set({ userId: "u1", profile: { consent_preferences: OLD_YES } });
    await loadApp(OLD_YES);

    rejectStorageWrites();
    fireEvent.click(screen.getByRole("button", { name: "withdraw" }));
    await act(async () => {});

    // Først et ældre nej, så et ja, der er nyere end det nej men ældre end tilbagetrækningen.
    await act(async () => {
      profileStore.set({ profile: { consent_preferences: { version: 1, analytics: false, updated_at: "2026-12-02T10:00:00.000Z" } } });
    });
    await act(async () => {
      profileStore.set({ profile: { consent_preferences: { version: 1, analytics: true, updated_at: "2026-12-03T10:00:00.000Z" } } });
    });

    fire("CLS", 0.02);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(dbWrites.every((write) => (write.consent_preferences as { analytics: boolean }).analytics === false)).toBe(true);
  });

  it("synken skriver intet til databasen, mens profilen indlæses", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    // Logget ind, profilen er ikke hentet endnu. Lokalt står et ældre ja.
    profileStore.set({ userId: "u1", profile: null, loading: true });
    await loadApp(OLD_YES);
    await act(async () => {});
    expect(dbWrites).toEqual([]);

    // Profilen kommer med et nyere nej fra en anden enhed: det gælder, og intet overskrives.
    await act(async () => {
      profileStore.set({ loading: false, profile: { consent_preferences: { version: 1, analytics: false, updated_at: "2026-12-10T10:00:00.000Z" } } });
    });
    expect(dbWrites).toEqual([]);
    fire("CLS", 0.02);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("GA4-modtageren sender heller ikke efter tilbagetrækning i samme fane", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("{}"))));
    const gtag = vi.fn();
    Object.assign(window, { gtag });
    await loadApp({ version: 1, analytics: true });

    fire("FCP", 900);
    expect(gtag).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "withdraw" }));
    fire("FCP", 900);
    fire("LCP", 1800);
    expect(gtag).toHaveBeenCalledTimes(1);
  });

  it("en tilbagetrækning i en anden fane stopper afsendelsen her (BroadcastChannel)", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    const gtag = vi.fn();
    Object.assign(window, { gtag });
    await loadApp({ version: 1, analytics: true });

    fire("LCP", 1800);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const otherTab = new BroadcastChannel("cz_consent_v1");
    otherTab.postMessage({ version: 1, analytics: false, updated_at: FIXED_NOW });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    otherTab.close();

    fire("CLS", 0.02);
    fire("FCP", 900);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(gtag).toHaveBeenCalledTimes(1);
  });

  it("en tilbagetrækning i en anden fane stopper afsendelsen her (storage-event)", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    await loadApp({ version: 1, analytics: true });

    fire("LCP", 1800);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: STORAGE_KEY,
        newValue: JSON.stringify({ version: 1, analytics: false, updated_at: FIXED_NOW }),
      }));
    });
    fire("CLS", 0.02);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("et nej fra en fane med et ur, der går bagud, vinder over et nyere ja, og et ja derfra genindfører det ikke", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    const gtag = vi.fn();
    Object.assign(window, { gtag });
    // Denne fanes ja er stemplet senere end den anden fanes ur viser.
    await loadApp({ version: 1, analytics: true, updated_at: "2026-12-20T09:00:00.000Z" });

    fire("LCP", 1800);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(gtag).toHaveBeenCalledTimes(1);

    const otherTab = new BroadcastChannel("cz_consent_v1");
    const deliver = async (message: Record<string, unknown>) => {
      otherTab.postMessage(message);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    };
    // Tilbagetrækningen i den anden fane: ældre tidsstempel, fordi uret går bagud.
    await deliver({ version: 1, analytics: false, updated_at: FIXED_NOW });
    fire("CLS", 0.02);
    fire("FCP", 900);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(gtag).toHaveBeenCalledTimes(1);

    // Et ja derfra, selv med et nyere tidsstempel, genindfører ikke samtykket her.
    await deliver({ version: 1, analytics: true, updated_at: "2026-12-21T09:00:00.000Z" });
    otherTab.close();
    fire("INP", 90);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(gtag).toHaveBeenCalledTimes(1);
  });

  it("et nej fra en anden fane gemmes også her, så en genindlæsning ikke tænder telemetrien igen", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    const gtag = vi.fn();
    Object.assign(window, { gtag });
    const view = await loadApp({ version: 1, analytics: true, updated_at: OLD_YES.updated_at });

    // Fane A gemmer en anden præference med sit analytics-ja.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "save-preference" }));
    });
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}")).toMatchObject({ analytics: true, marketing: true });

    // Fane B trækker samtykket tilbage.
    const otherTab = new BroadcastChannel("cz_consent_v1");
    otherTab.postMessage({ version: 1, analytics: false, marketing: false, email_marketing: false, updated_at: FIXED_NOW });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    otherTab.close();
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}")).toMatchObject({ analytics: false, marketing: false });

    // Genindlæs fane A: intet observeres, intet sendes.
    view.unmount();
    for (const key of Object.keys(callbacks)) delete callbacks[key];
    await loadApp(null);
    expect(Object.keys(callbacks)).toEqual([]);
    fire("LCP", 1800);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(gtag).not.toHaveBeenCalled();
  });

  it("et nej fra en anden fane gemmes her, også når afsenderens egen skrivning fejlede", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    const gtag = vi.fn();
    Object.assign(window, { gtag });
    const view = await loadApp({ version: 1, analytics: true, updated_at: OLD_YES.updated_at });

    // Fane A trækker tilbage, men browseren afviser at gemme: localStorage siger ja.
    const blocked = rejectStorageWrites();
    fireEvent.click(screen.getByRole("button", { name: "withdraw" }));
    await act(async () => {});
    blocked.mockRestore();
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}").analytics).toBe(true);

    // Fane B sender samme nej; dens egen skrivning fejlede også.
    const otherTab = new BroadcastChannel("cz_consent_v1");
    otherTab.postMessage({ version: 1, analytics: false, marketing: false, email_marketing: false, updated_at: FIXED_NOW });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    otherTab.close();
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}").analytics).toBe(false);

    // Genindlæs fane A: intet observeres, intet sendes.
    view.unmount();
    for (const key of Object.keys(callbacks)) delete callbacks[key];
    await loadApp(null);
    expect(Object.keys(callbacks)).toEqual([]);
    fire("LCP", 1800);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(gtag).not.toHaveBeenCalled();
  });

  it("står samme nej allerede i hukommelsen, gemmes det alligevel, når localStorage siger ja", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    const gtag = vi.fn();
    Object.assign(window, { gtag });
    const view = await loadApp({ version: 1, analytics: true, updated_at: OLD_YES.updated_at });

    // Fane A har nejet i hukommelsen, men localStorage afviste det og siger ja.
    const blocked = rejectStorageWrites();
    fireEvent.click(screen.getByRole("button", { name: "withdraw" }));
    await act(async () => {});
    blocked.mockRestore();
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}").analytics).toBe(true);

    // Fane B sender et ældre nej: fletningen giver intet nyt, men lageret skal rettes.
    const otherTab = new BroadcastChannel("cz_consent_v1");
    otherTab.postMessage({ version: 1, analytics: false, marketing: false, email_marketing: false, updated_at: "2026-12-10T10:00:00.000Z" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    otherTab.close();
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}").analytics).toBe(false);

    view.unmount();
    for (const key of Object.keys(callbacks)) delete callbacks[key];
    await loadApp(null);
    expect(Object.keys(callbacks)).toEqual([]);
    fire("LCP", 1800);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(gtag).not.toHaveBeenCalled();
  });

  it("en fane med et nej ruller ikke en frisk accept i en anden fane tilbage i lageret", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("{}"))));
    await loadApp({ version: 1, analytics: false, updated_at: OLD_YES.updated_at });

    // Fane B accepterer: gemmer ja og sender det.
    const accepted = { version: 1, necessary: true, analytics: true, marketing: false, email_marketing: false, updated_at: FIXED_NOW };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(accepted));
    const otherTab = new BroadcastChannel("cz_consent_v1");
    otherTab.postMessage(accepted);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    otherTab.close();

    // Denne fane bliver ved sit nej i hukommelsen, men overskriver ikke accepten.
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}").analytics).toBe(true);
  });

  it("et nej fra en anden fane slukker kun i lageret og tænder aldrig en anden kategori", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("{}"))));
    // Fanen siger ja til analytics og marketing i hukommelsen.
    await loadApp({ version: 1, analytics: true, marketing: true, updated_at: OLD_YES.updated_at });

    // Lageret siger allerede nej til analytics (gemt af en tredje fane).
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: true, email_marketing: false, updated_at: FIXED_NOW }));

    // En anden fane siger nej til marketing, men stadig ja til analytics.
    const otherTab = new BroadcastChannel("cz_consent_v1");
    otherTab.postMessage({ version: 1, analytics: true, marketing: false, email_marketing: false, updated_at: FIXED_NOW });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    otherTab.close();

    // Marketing er slukket i lageret; analytics er IKKE tændt igen.
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}")).toMatchObject({ analytics: false, marketing: false });
  });

  it("afvist fra start: ingen observatører og nul kald", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    await loadApp({ version: 1, analytics: false });
    expect(Object.keys(callbacks)).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
