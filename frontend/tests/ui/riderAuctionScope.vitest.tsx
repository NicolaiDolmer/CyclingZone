import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { Link, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import RiderStatsPage from "../../src/pages/RiderStatsPage.jsx";
import { useAuctionData } from "../../src/data/auctionData.ts";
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
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(8000);
    });
    vi.useRealTimers();
    await waitFor(() => expect(timelinePrice).toBe(135));
    await waitFor(() => expect(screen.getAllByText("135 CZ$", { exact: true }).length).toBeGreaterThan(0));
  } finally {
    unmount();
    vi.useRealTimers();
  }
});
