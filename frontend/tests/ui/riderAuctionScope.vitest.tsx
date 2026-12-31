import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { notifyManager, onlineManager } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { Link, Route, Routes } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import RiderStatsPage from "../../src/pages/RiderStatsPage.jsx";
import { useAuctionData, useAuctionEvents } from "../../src/data/auctionData.ts";
import { refreshMarketBalance, useMarketBalance } from "../../src/data/marketBalance.ts";
import { appRuntime } from "../../src/data/useDataScope.ts";
import { subscribeAuthedChannel } from "../../src/lib/realtimeChannel.js";
import { renderUi } from "./support/render.tsx";
import { API, DB, server } from "./support/server.ts";

// Keep the socket silent while the real REST loaders run.
vi.mock("../../src/lib/realtimeChannel.js", async original => ({
  ...await original<typeof import("../../src/lib/realtimeChannel.js")>(),
  subscribeAuthedChannel: vi.fn(() => () => {}),
}));

vi.mock("../../src/lib/supabase.ts", async original => {
  const client = (await import("./support/session.ts")).signedIn(
    await original<typeof import("../../src/lib/supabase.ts")>(),
  );
  vi.spyOn(client.supabase.auth, "getUser").mockResolvedValue({
    data: { user: { id: "user-1", aud: "authenticated", created_at: "2026-11-12", app_metadata: {}, user_metadata: {} } },
    error: null,
  });
  return client;
});

beforeEach(() => {
  appRuntime().client.clear();
  vi.mocked(subscribeAuthedChannel).mockReset().mockReturnValue(() => {});
  vi.setSystemTime(new Date("2026-11-12T12:00:00Z"));
});

// Only the page's own waits run on the fake clock. jsdom draws its frames with setTimeout, so a frame
// requested on the fake clock never came once the real clock was back. The data layer kept waiting
// for that frame, and every later update in this file was lost. Frames therefore stay on the real clock.
async function advance(action: () => void, delay: number) {
  const realTimeout = globalThis.setTimeout;
  const frames = vi.spyOn(globalThis, "requestAnimationFrame")
    .mockImplementation(run => Number(realTimeout(() => run(performance.now()), 0)));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => { action(); await vi.advanceTimersByTimeAsync(delay); });
  } finally {
    vi.useRealTimers();
    frames.mockRestore();
  }
}

it("an update that lands on the fake clock is still delivered when the real clock is back", async () => {
  const delivered = vi.fn();
  await advance(() => notifyManager.schedule(delivered), 0);
  await waitFor(() => expect(delivered).toHaveBeenCalledOnce());
});

it("all balance surfaces keep the last balance until the reservation is fresh after a missed purchase", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const release = Promise.withResolvers<void>();
  const reservationStarted = Promise.withResolvers<void>();
  let purchased = false;
  server.use(http.get(`${DB}/rest/v1/:table`, async ({ params, request }) => {
    const filters = new URL(request.url).searchParams;
    if (params.table === "teams") return HttpResponse.json({ id: "mine", balance: purchased ? 750 : 1000 });
    if (params.table === "auctions" && filters.has("current_bidder_id")) {
      if (purchased) { reservationStarted.resolve(); await release.promise; }
      return HttpResponse.json(purchased ? [{ id: "other", current_price: 50 }] : [{ id: "won", current_price: 250 }, { id: "other", current_price: 50 }]);
    }
    if (params.table === "auctions") return HttpResponse.json(purchased ? [] : [{ id: "won", status: "active", current_price: 250 }]);
    return HttpResponse.json([]);
  }));
  const { result } = renderHook(() => {
    const data = useAuctionData();
    useAuctionEvents(data.realtime, () => {}, () => {});
    return { data, sidebar: useMarketBalance(1000), dashboard: useMarketBalance(), list: useMarketBalance() };
  });
  try {
    await waitFor(() => {
      expect(result.current.list).toEqual({ mode: "available", value: 700, locked: 300 });
      expect(result.current.data.auctions).toHaveLength(1);
    });
    const channel = vi.mocked(subscribeAuthedChannel).mock.calls.find(([name]) => name === "auctions-live");
    purchased = true;
    await advance(() => { channel?.[3]?.("CHANNEL_ERROR"); channel?.[2]?.(); }, 500);
    await waitFor(() => {
      expect(result.current.data.auctions).toHaveLength(0);
      for (const balance of [result.current.list, result.current.sidebar, result.current.dashboard]) {
        expect(balance).toEqual({ mode: "available", value: 700, locked: 300 });
      }
    });
    await reservationStarted.promise;
    await act(async () => { release.resolve(); });
    await waitFor(() => {
      for (const balance of [result.current.list, result.current.sidebar, result.current.dashboard]) {
        expect(balance).toEqual({ mode: "available", value: 700, locked: 50 });
      }
    });
  } finally {
    release.resolve();
  }
});

it("a failing recovery keeps the balance visible, and the player's own bid updates it", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const failed = Promise.withResolvers<void>();
  let broken = false;
  let reserved = 250;
  server.use(http.get(`${DB}/rest/v1/:table`, ({ params, request }) => {
    const filters = new URL(request.url).searchParams;
    if (params.table === "teams") return HttpResponse.json({ id: "mine", balance: 1000 });
    if (params.table === "auctions" && filters.has("current_bidder_id")) {
      if (broken) { failed.resolve(); return HttpResponse.json({ message: "down" }, { status: 500 }); }
      return HttpResponse.json([{ id: "lead", current_price: reserved }]);
    }
    if (params.table === "auctions") return HttpResponse.json([{ id: "lead", status: "active", current_price: 250 }]);
    return HttpResponse.json([]);
  }));
  const { result } = renderHook(() => {
    const data = useAuctionData();
    useAuctionEvents(data.realtime, () => {}, () => {});
    return { data, balance: useMarketBalance() };
  });
  const before = { mode: "available", value: 750, locked: 250 };
  await waitFor(() => {
    expect(result.current.balance).toEqual(before);
    expect(result.current.data.auctions).toHaveLength(1);
  });
  const channel = vi.mocked(subscribeAuthedChannel).mock.calls.findLast(([name]) => name === "auctions-live");
  broken = true;
  await act(async () => { channel?.[3]?.("CHANNEL_ERROR"); });
  await waitFor(() => expect(result.current.data.recovering).toBe(true));
  expect(result.current.balance).toEqual(before);
  await act(async () => { channel?.[2]?.(); });
  await failed.promise;
  await act(async () => {});
  expect(result.current.data.recovering).toBe(true);
  expect(result.current.balance).toEqual(before);

  broken = false;
  reserved = 400;
  await act(async () => { refreshMarketBalance(); });
  await waitFor(() => expect(result.current.balance).toEqual({ mode: "available", value: 600, locked: 400 }));
});

function renderRiderAuction({
  row, timeline,
}: {
  row: (request: Request) => Response | Promise<Response>;
  timeline: () => Response | Promise<Response>;
}) {
  server.use(
    http.get(`${DB}/rest/v1/:table`, ({ params, request }) => {
      const filters = new URL(request.url).searchParams;
      if (params.table === "teams") return HttpResponse.json({ id: "mine", balance: 1000 });
      if (params.table === "riders" && filters.get("id") === "eq.rider-live") {
        return HttpResponse.json({ id: "rider-live", firstname: "Ada", lastname: "Rider", birthdate: "2002-01-01" });
      }
      if (params.table === "auctions" && filters.has("rider_id")) return row(request);
      return HttpResponse.json([]);
    }),
    http.get(`${API}/api/riders/rider-live/bid-timeline`, timeline),
    http.all(`${API}/*`, () => HttpResponse.json(null)),
  );
  const channel = new Map<string, (payload: object) => void>();
  const detach = vi.fn();
  vi.mocked(subscribeAuthedChannel).mockImplementation((name, configure) => {
    if (name === "rider-bids-auction-live") {
      const socket = { on: (_kind: string, { event }: { event: string }, callback: (payload: object) => void) => {
        channel.set(event, callback);
        return socket;
      } };
      configure(socket);
      return detach;
    }
    return () => {};
  });
  renderUi(<Routes><Route path="/riders/:id" element={<RiderStatsPage />} /></Routes>, { route: "/riders/rider-live?tab=history" });
  const callbacks = () => vi.mocked(subscribeAuthedChannel).mock.calls.find(([name]) => name === "rider-bids-auction-live");
  return { channel, callbacks, detach };
}

const activeRow = { id: "auction-live", status: "active", current_price: 100,
  min_increment: 10, calculated_end: "2026-11-12T13:00:00Z", current_bidder_id: "rival", seller_team_id: "rival" };
const timelineResponse = (status = "active", amount = 100) => HttpResponse.json({
  auction_id: activeRow.id, status,
  bid_timeline: [{ amount, bid_time: "2026-11-12T12:00:00Z", team_id: "rival", team_name: "Rival" }],
});

it("opens from the active row and retries a failed first timeline without a channel reply", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  let reads = 0;
  const { callbacks } = renderRiderAuction({
    row: () => HttpResponse.json([activeRow]),
    timeline: () => ++reads === 1 ? new HttpResponse(null, { status: 503 }) : timelineResponse("active", 135),
  });
  await waitFor(() => expect(callbacks()).toBeDefined());
  expect(reads).toBe(1);
  await advance(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  }, 5000);
  await waitFor(() => expect(screen.getAllByText("135 CZ$", { exact: true }).length).toBeGreaterThan(0));
  expect(reads).toBe(2);
});

it("a completed timeline closes the channel without cancelling the row that removes the panel", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<AbortSignal>();
  let completed = false;
  const { callbacks, detach } = renderRiderAuction({
    row: async request => {
      if (!completed) return HttpResponse.json([activeRow]);
      started.resolve(request.signal);
      await release.promise;
      return HttpResponse.json([]);
    },
    timeline: async () => {
      if (!completed) return timelineResponse();
      await started.promise;
      return timelineResponse("completed", 135);
    },
  });
  try {
    await waitFor(() => {
      expect(callbacks()).toBeDefined();
      expect(screen.getByRole("textbox", { name: /your bid/i })).toBeVisible();
    });
    completed = true;
    await advance(() => callbacks()?.[2]?.(), 500);
    await waitFor(() => expect(detach).toHaveBeenCalled());
    expect((await started.promise).aborted).toBe(false);
    await act(async () => { release.resolve(); });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: /your bid/i })).not.toBeInTheDocument());
  } finally {
    release.resolve();
  }
});

it("a live UPDATE shares the auction row already being read by the recovery timer", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let recovering = false;
  let reads = 0;
  const updated = { ...activeRow, current_price: 135 };
  const { channel, callbacks } = renderRiderAuction({
    row: async () => {
      if (!recovering) return HttpResponse.json([activeRow]);
      reads += 1;
      started.resolve();
      await release.promise;
      return HttpResponse.json([updated]);
    },
    timeline: () => timelineResponse(),
  });
  try {
    await waitFor(() => expect(callbacks()).toBeDefined());
    recovering = true;
    await advance(() => callbacks()?.[2]?.(), 500);
    await started.promise;
    await act(async () => { channel.get("UPDATE")?.({ new: updated }); });
    await act(async () => { release.resolve(); });
    await waitFor(() => expect(screen.getAllByText("135 CZ$", { exact: true }).length).toBeGreaterThan(0));
    expect(reads).toBe(1);
  } finally {
    release.resolve();
  }
});

it("switching riders aborts the old auction row before it can load private bids", async () => {
  const requested = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  const privateReads: string[] = [];
  server.use(
    http.get(`${DB}/rest/v1/auctions`, async ({ request }) => {
      if (new URL(request.url).searchParams.get("rider_id") !== "eq.rider-a") return HttpResponse.json(null);
      requested.resolve(request.signal);
      await release.promise;
      return HttpResponse.json([{ id: "auction-a", status: "active", current_price: 100 }]);
    }),
    http.get(`${DB}/rest/v1/:table`, ({ params, request }) => {
      const url = new URL(request.url);
      if (url.searchParams.get("auction_id") === "eq.auction-a") privateReads.push(String(params.table));
      if (params.table === "teams") return HttpResponse.json({ id: "mine", balance: 1000 });
      if (params.table === "riders" && url.searchParams.get("id") === "eq.rider-a") {
        return HttpResponse.json({ id: "rider-a", firstname: "Ada", lastname: "Rider" });
      }
      return HttpResponse.json(null);
    }),
    http.all(`${API}/*`, () => HttpResponse.json(null)),
  );
  const { user } = renderUi(<>
    <Link to="/riders/rider-b">Switch rider</Link>
    <Routes><Route path="/riders/:id" element={<RiderStatsPage />} /></Routes>
  </>, { route: "/riders/rider-a" });
  const signal = await requested.promise;
  await user.click(screen.getByRole("link", { name: "Switch rider" }));
  await act(async () => { release.resolve(); });
  expect(signal.aborted).toBe(true);
  expect(privateReads).toEqual([]);
});

it("browser reconnect refreshes a still-fresh auction query without pending catch-up", async () => {
  vi.setSystemTime(new Date("2026-11-12T12:00:00Z"));
  let price = 100;
  server.use(http.get(`${DB}/rest/v1/:table`, ({ params }) => {
    if (params.table === "teams") return HttpResponse.json({ id: "mine", balance: 1000 });
    if (params.table === "auctions") return HttpResponse.json([{ id: "auction", status: "active", current_price: price }]);
    return HttpResponse.json([]);
  }));
  const { result, unmount } = renderHook(() => useAuctionData());
  try {
    await waitFor(() => expect(result.current.auctions[0]?.current_price).toBe(100));
    price = 135;
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await waitFor(() => expect(result.current.auctions[0]?.current_price).toBe(135));
  } finally {
    unmount();
    onlineManager.setOnline(true);
    vi.useRealTimers();
  }
});

it("the rider's price and timeline refresh on online even when the channel stays silent", async () => {
  vi.setSystemTime(new Date("2026-11-12T12:00:00Z"));
  let price = 100;
  let timelinePrice = 0;
  server.use(
    http.get(`${DB}/rest/v1/:table`, ({ params, request }) => {
      const filters = new URL(request.url).searchParams;
      if (params.table === "teams") return HttpResponse.json({ id: "mine", balance: 1000 });
      if (params.table === "riders" && filters.get("id") === "eq.rider-c") {
        return HttpResponse.json({ id: "rider-c", firstname: "Ada", lastname: "Rider", birthdate: "2002-01-01" });
      }
      if (params.table === "auctions" && filters.has("rider_id")) {
        return HttpResponse.json([{ id: "auction-c", status: "active", current_price: price,
          min_increment: 10, calculated_end: "2026-11-12T13:00:00Z", current_bidder_id: "rival", seller_team_id: "rival" }]);
      }
      return HttpResponse.json([]);
    }),
    http.get(`${API}/api/riders/rider-c/bid-timeline`, () => {
      timelinePrice = price;
      return HttpResponse.json({ auction_id: "auction-c", status: "active", bid_timeline: [
        { amount: price, bid_time: "2026-11-12T12:00:00Z", team_id: "rival", team_name: "Rival" },
      ] });
    }),
    http.all(`${API}/*`, () => HttpResponse.json(null)),
  );
  const { unmount } = renderUi(<Routes><Route path="/riders/:id" element={<RiderStatsPage />} /></Routes>,
    { route: "/riders/rider-c?tab=history" });
  try {
    await waitFor(() => {
      expect(timelinePrice).toBe(100);
      expect(vi.mocked(subscribeAuthedChannel).mock.calls.some(([name]) => name === "rider-bids-auction-c")).toBe(true);
    });
    price = 135;
    await advance(() => window.dispatchEvent(new Event("online")), 8000);
    await waitFor(() => expect(timelinePrice).toBe(135));
    await waitFor(() => expect(screen.getAllByText("135 CZ$", { exact: true }).length).toBeGreaterThan(0));
  } finally {
    unmount();
    vi.useRealTimers();
  }
});
