// #9568 · Scouting-fanen opdaterer sig, når et kig er skrevet, og en afvist
// scout-handling vises med rigtig tekst.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { MemoryRouter } from "react-router";
import { http, HttpResponse } from "msw/http";
import type { ReactElement } from "react";
import common from "../../public/locales/en/common.json";
import rider from "../../public/locales/en/rider.json";
import riders from "../../public/locales/en/riders.json";
import riderTypes from "../../public/locales/en/riderTypes.json";
import scoutingCopy from "../../public/locales/en/scouting.json";
import RiderScoutingTab from "../../src/components/rider/profile/RiderScoutingTab.jsx";
import ScoutablePotentiale from "../../src/components/rider/ScoutablePotentiale.jsx";
import { useScouting } from "../../src/lib/useScouting.js";
import { SHARED_KEYS, sharedRequestCache } from "../../src/lib/sharedRequestCache.js";
import { API, server } from "./support/server.ts";

vi.mock("../../src/lib/supabase.ts", async (original) =>
  (await import("./support/session.ts")).signedIn(await original()));

const RIDER = "rider-1";
const resources = { en: { common, rider, riders, riderTypes, scouting: scoutingCopy } };

function renderWithCopy(ui: ReactElement) {
  const i18n = createInstance();
  void i18n.use(ICU).use(initReactI18next).init({
    lng: "en", fallbackLng: "en", ns: Object.keys(resources.en), defaultNS: "common",
    resources, interpolation: { escapeValue: false }, react: { useSuspense: false }, initAsync: false,
  });
  return render(<I18nextProvider i18n={i18n}><MemoryRouter>{ui}</MemoryRouter></I18nextProvider>);
}

const NOW = new Date("2026-06-01T12:00:00Z");

// Kun Date fryses, så ventetider i Testing Library stadig løber.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  sharedRequestCache.invalidate(SHARED_KEYS.scoutingMe);
});
afterEach(() => vi.useRealTimers());

function Tab() {
  const scouting = useScouting();
  // Profilhovedet og fanen deler den samme scout-tilstand, som på rytterprofilen.
  return (
    <>
      <div data-testid="hero">
        <ScoutablePotentiale rider={{ id: RIDER, team_id: "team-9" }} scouting={scouting} estimateSize="hero" showLooks />
      </div>
      <RiderScoutingTab rider={{ id: RIDER }} scouting={scouting} />
    </>
  );
}

describe("Scouting-fanen efter et nyt kig på øverste niveau", () => {
  it("viser nyt kigantal og nyt ord uden genindlæsning", async () => {
    // Serveren skriver kigget, når holdets tilstand hentes efter klar-tidspunktet.
    let written = false;
    let meCalls = 0;
    server.use(
      http.get(`${API}/api/scouting/me`, () => {
        meCalls += 1;
        const first = meCalls === 1;
        if (!first) written = true;
        return HttpResponse.json({
          levels: { [RIDER]: 3 }, looks: { [RIDER]: meCalls > 2 ? 4 : 3 }, maxLevel: 3, teamId: "team-1", scoutSystemEnabled: true,
          jobModel: {
            capacity: 1,
            active: first
              ? [{ kind: "target", rider_id: RIDER, ready_on: "2026-01-01", ready_at: new Date(NOW.getTime() - 1000).toISOString() }]
              : [],
          },
        });
      }),
      http.post(`${API}/api/scouting/estimates`, () => HttpResponse.json({
        maxLevel: 3, teamId: "team-1",
        estimates: { [RIDER]: { level: 3, potentialView: { hidden: false, value: 74, certainty: written ? "sure" : "fair" } } },
      })),
      http.get(`${API}/api/riders/${RIDER}/scouting-report`, () => HttpResponse.json({
        own: false, level: 3, maxLevel: 3, looks: written ? 4 : 3,
        potentialView: { hidden: false, value: 74, certainty: written ? "sure" : "fair" },
        scout: { isDefault: true, overall: 60 },
      })),
    );
    renderWithCopy(<Tab />);

    expect(await screen.findByText("4 looks by your default scout (rating 60)")).toBeVisible();
    expect(await screen.findByText("Scouted 4 times")).toBeVisible();
    expect(screen.getByRole("img", { name: rider.potentialEstimate.certainty.sure })).toBeVisible();
  });
});

// Et kig, der er klar, og en server, der først skriver det, når `release` kaldes. Så ved prøven,
// hvad der stod på siden, FØR kigget var væk. Rapporten fejler, når kigget er skrevet.
function dueLook() {
  let written = false;
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = () => { written = true; resolve(); }; });
  const calls = { me: 0, reportAfter: 0 };
  const view = () => ({ hidden: false, value: written ? 78 : 74, certainty: written ? "sure" : "fair" });
  server.use(
    http.get(`${API}/api/scouting/me`, async () => {
      calls.me += 1;
      const first = calls.me === 1;
      if (!first) await gate;
      return HttpResponse.json({
        levels: { [RIDER]: 3 }, looks: { [RIDER]: first ? 3 : 4 }, maxLevel: 3, teamId: "team-1", scoutSystemEnabled: true,
        jobModel: {
          capacity: 1,
          active: first
            ? [{ kind: "target", rider_id: RIDER, ready_on: "2026-01-01", ready_at: new Date(NOW.getTime() - 1000).toISOString() }]
            : [],
        },
      });
    }),
    http.post(`${API}/api/scouting/estimates`, () => HttpResponse.json({
      maxLevel: 3, teamId: "team-1", estimates: { [RIDER]: { level: 3, potentialView: view() } },
    })),
    http.get(`${API}/api/riders/${RIDER}/scouting-report`, () => {
      if (written) { calls.reportAfter += 1; return HttpResponse.json({ error: "x" }, { status: 500 }); }
      return HttpResponse.json({
        own: false, level: 3, maxLevel: 3, looks: 3, potentialView: view(), scout: { isDefault: true, overall: 60 },
      });
    }),
  );
  return { calls, release };
}

describe("Genhentningen, når et kig er skrevet", () => {
  it("beholder den viste rapport, når den nye hentning fejler", async () => {
    const { calls, release } = dueLook();
    renderWithCopy(<Tab />);
    expect(await screen.findByText("3 looks by your default scout (rating 60)")).toBeVisible();

    release();
    // Hovedet er opdateret, så genhentningen er i gang; så ventes på det fejlede svar.
    expect(await screen.findByText("Scouted 4 times")).toBeVisible();
    await waitFor(() => expect(calls.reportAfter).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(screen.queryByText(rider.profile.scouting.loadFailed)).toBeNull();
    expect(screen.getByText("3 looks by your default scout (rating 60)")).toBeVisible();
  });

  it("henter også skønnet i profilhovedet igen", async () => {
    // Rapporten fejler her, så det nye tal kun kan komme fra skønnet.
    const { release } = dueLook();
    renderWithCopy(<Tab />);
    // Fanen viser også 74, før hovedets skøn er hentet, så prøven læser kun hovedet.
    const hero = within(screen.getByTestId("hero"));
    expect(await hero.findByRole("button", { name: "74" })).toBeVisible();

    release();
    expect(await hero.findByRole("button", { name: "78" })).toBeVisible();
  });

  it("viser stadig fejlen, når der ingen rapport er at beholde", async () => {
    const { release } = dueLook();
    release();
    renderWithCopy(<Tab />);
    expect(await screen.findByText(rider.profile.scouting.loadFailed)).toBeVisible();
  });
});

describe("Afvist scout-handling i tabel og profilhoved", () => {
  it("own_rider viser den generelle fejltekst, ikke en nøgle", async () => {
    const scouting = {
      maxLevel: 3, scoutingId: null, slots: null, scoutSystemEnabled: true, jobCapacity: 1, jobActiveCount: 0,
      jobConfig: null, teamId: "team-1", ownRidersLearnOnly: false,
      requestEstimates: () => {}, estimateFor: () => ({ hidden: true, level: 0 }), pendingFor: () => undefined,
      levelFor: () => 0, looksFor: () => 0,
      scout: vi.fn(async () => ({ ok: false, error: "own_rider" })),
    };
    renderWithCopy(<ScoutablePotentiale rider={{ id: RIDER, team_id: "team-9" }} scouting={scouting} showScout />);

    await userEvent.setup().click(screen.getByRole("button", { name: rider.scouting.scout }));

    expect(await screen.findByRole("alert")).toHaveAttribute("title", rider.profile.scouting.scoutFailed);
  });
});
