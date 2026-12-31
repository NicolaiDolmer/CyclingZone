import { act, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RiderStatsPage from "../../src/pages/RiderStatsPage.jsx";
import { en } from "./support/i18n.ts";
import { renderUi } from "./support/render.tsx";
import { API, DB, server } from "./support/server.ts";

vi.mock("../../src/lib/supabase.ts", async original =>
  (await import("./support/session.ts")).signedIn(
    await original<typeof import("../../src/lib/supabase.ts")>(),
  ),
);
vi.mock("../../src/lib/realtimeChannel.js", async original => ({
  ...await original<typeof import("../../src/lib/realtimeChannel.js")>(),
  subscribeAuthedChannel: vi.fn(() => () => {}),
}));

beforeEach(() => {
  vi.setSystemTime(new Date("2026-12-31T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

const rider = {
  id: "rider-1",
  firstname: "Ada",
  lastname: "Rider",
  birthdate: "2002-01-01",
  height: 178,
  weight: 72,
  team_id: "rival",
  team: { id: "rival", name: "Rival", division: 2 },
};

it.each(["", "?tab=physiology"])("shows the overview without physiology (%s)", async query => {
  const loadProfile = vi.fn(() => HttpResponse.json([{ rider_id: rider.id, ftp_watts: 301 }]));
  const loadBenchmark = vi.fn(() => HttpResponse.json({ division: rider.team.division }));
  server.use(
    http.get(`${DB}/rest/v1/rider_physiology_profiles`, loadProfile),
    http.get(`${DB}/rest/v1/:table`, ({ params, request }) => {
      const filters = new URL(request.url).searchParams;
      if (params.table === "riders" && filters.get("id") === `eq.${rider.id}`) return HttpResponse.json(rider);
      if (params.table === "rider_derived_abilities") {
        return HttpResponse.json([{ rider_id: rider.id, climbing: 78 }]);
      }
      return HttpResponse.json([]);
    }),
    http.get(`${API}/api/physiology/division-benchmark`, loadBenchmark),
    http.all(`${API}/*`, () => HttpResponse.json(null)),
  );

  renderUi(<Routes><Route path="/riders/:id" element={<RiderStatsPage />} /></Routes>, {
    route: `/riders/${rider.id}${query}`,
  });

  const overview = await screen.findByRole("tab", { name: en.rider.profile.tabs.overview });
  await act(async () => {});

  expect.soft(overview).toHaveAttribute("aria-selected", "true");
  expect.soft(screen.queryByRole("heading", { name: en.rider.profile.overview.radar.title })).toBeVisible();
  expect.soft(screen.queryAllByText("72 kg")).toHaveLength(1);
  expect.soft(screen.getByText("178 cm")).toBeVisible();
  expect.soft(screen.queryByRole("tab", { name: en.rider.profile.tabs.physiology })).not.toBeInTheDocument();
  expect.soft(screen.queryByRole("heading", { name: en.rider.profile.overview.physio.title })).not.toBeInTheDocument();
  expect.soft(loadProfile).not.toHaveBeenCalled();
  expect.soft(loadBenchmark).not.toHaveBeenCalled();
});
