// #9785: linjen om sæsonskiftet og siden selv skal kun kende spilleren. Læser de holdets række, viser sidemenuen
// hele saldoen i stedet for "til rådighed", til svaret er kommet, også når kontakten er slukket.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import { seasonChangeSample } from "../../src/preview/seasonChange9785PreviewMock.ts";
import { renderUi } from "./support/render.tsx";

const NOW = new Date("2026-12-23T12:00:00Z");

const server = vi.hoisted(() => ({ on: false, teamReads: 0, calls: [] as string[], holdTeam: false }));

vi.mock("../../src/lib/supabase.ts", () => {
  const session = { access_token: "t", user: { id: "user-1" } };
  const team = {
    select: () => team, eq: () => team, abortSignal: () => team,
    maybeSingle: () => {
      server.teamReads += 1;
      return server.holdTeam ? new Promise(() => {}) : Promise.resolve({ data: { id: "team-1", balance: 1000 }, error: null });
    },
  };
  return {
    supabase: {
      from: () => team,
      auth: { getSession: async () => ({ data: { session }, error: null }), onAuthStateChange: () => ({ data: {} }) },
    },
  };
});
vi.mock("../../src/lib/playerFeatureFlags.js", () => ({ fetchPlayerFeatureFlags: async () => ({ season_change_page_9785: server.on }) }));
vi.mock("../../src/lib/apiFetch.ts", () => ({
  apiFetch: async (path: string) => {
    server.calls.push(path);
    return { ok: true, status: 200, data: seasonChangeSample(NOW) };
  },
}));
vi.mock("../../src/lib/availableBalance.js", async (original) => ({
  ...await original<Record<string, unknown>>(), fetchReservedBalance: async () => 300,
}));

/** Lad alle ventende svar lande. Datalaget samler svarene pr. billede, så der ventes på rigtige billeder. */
async function settle() {
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 40)); });
}

async function load() {
  const { useMarketBalance } = await import("../../src/data/marketBalance.ts");
  const { appRuntime } = await import("../../src/data/useDataScope.ts");
  const { useSeasonChangeStatus, useSeasonChangePage } = await import("../../src/data/useSeasonChange.ts");
  const Menu = () => <p data-testid="menu">{useMarketBalance()?.mode ?? "tom"}</p>;
  const Line = () => <p data-testid="linje">{useSeasonChangeStatus().status ? "vist" : "skjult"}</p>;
  const Page = () => <p data-testid="side">{useSeasonChangePage().page ? "vist" : "skjult"}</p>;
  const Screen = ({ line = false, page = false }) => <><Menu />{line ? <Line /> : null}{page ? <Page /> : null}</>;
  return { Screen, ageTeam: () => appRuntime().client.invalidateQueries({ refetchType: "none" }) };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.resetModules();
  Object.assign(server, { on: false, teamReads: 0, calls: [], holdTeam: false });
});

afterEach(() => { vi.useRealTimers(); });

describe("saldoen i sidemenuen, når linjen eller siden om sæsonskiftet åbnes", () => {
  it.each([
    ["linjen, når kontakten er slukket", { line: true }, false, "linje", "skjult", []],
    ["linjen, når kontakten er tændt", { line: true }, true, "linje", "vist", ["/api/season-change/status"]],
    ["siden", { page: true }, true, "side", "vist", ["/api/season-change"]],
  ])("%s: beløbet til rådighed bliver stående", async (_navn, open, on, id, shown, calls) => {
    server.on = on;
    const { Screen, ageTeam } = await load();
    const { rerender } = renderUi(<Screen />);
    await settle();
    expect(screen.getByTestId("menu").textContent).toBe("available");
    expect(server.teamReads).toBe(1);

    // Holdets række er blevet gammel, og et nyt svar er længe undervejs.
    await ageTeam();
    server.holdTeam = true;
    rerender(<Screen {...open} />);
    await settle();
    expect(screen.getByTestId(id).textContent).toBe(shown);
    expect(server.calls).toEqual(calls);
    expect(screen.getByTestId("menu").textContent).toBe("available");
    expect(server.teamReads).toBe(1);
  });
});
