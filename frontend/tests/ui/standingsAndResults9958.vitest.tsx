import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { en } from "./support/i18n.ts";
import { renderUi } from "./support/render.tsx";
import { API, DB, server } from "./support/server.ts";
import { TEST_USER_ID } from "./support/session.ts";
import { PHONE, setViewport } from "./support/viewport.ts";

const flags = vi.hoisted(() => ({ table_standings_9329: false }));

vi.mock("../../src/lib/supabase.ts", async (original) =>
  (await import("./support/session.ts")).signedIn(await original<typeof import("../../src/lib/supabase.ts")>()),
);
vi.mock("../../src/hooks/useRealtimeRefetch.js", () => ({ useRealtimeRefetch: () => {} }));
vi.mock("../../src/lib/playerFeatureFlags.js", () => ({ fetchPlayerFeatureFlags: async () => flags }));
vi.mock("../../src/lib/raceLibraryV2Flag.ts", () => ({ useRaceLibraryV2: () => false }));

const season = { id: "season-fixture", number: 1, status: "active" };
const groupA = { id: "group-a", tier: 2, pool_index: 0, label: "Division 2 A" };
const groupB = { id: "group-b", tier: 2, pool_index: 1, label: "Division 2 B" };

function restRows(table: string, rows: object[]) {
  return http.get(`${DB}/rest/v1/${table}`, () => HttpResponse.json(rows));
}

beforeEach(async () => {
  flags.table_standings_9329 = false;
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23), toFake: ["Date"] });
  const { supabase } = await import("../../src/lib/supabase.ts");
  vi.spyOn(supabase.auth, "getUser").mockResolvedValue({
    data: { user: { id: TEST_USER_ID, aud: "authenticated", created_at: "2026-01-01", app_metadata: {}, user_metadata: {} } },
    error: null,
  });
  server.use(restRows("league_divisions", [groupA, groupB]));
});
afterEach(() => vi.useRealTimers());

it.each([
  { table: "slukket", standard: false },
  { table: "tændt", standard: true },
])("Stilling viser kun mærker og zonefarver i pointvisningen (kontakt $table)", async ({ standard }) => {
  flags.table_standings_9329 = standard;
  if (standard) window.localStorage.setItem("cz-table-standard:standings", "1");

  const teams = Array.from({ length: 7 }, (_, index) => ({
    id: `team-${index}`, name: `Prøvehold ${index}`, division: groupA.tier,
    league_division_id: groupA.id,
  }));
  server.use(
    http.get(`${DB}/rest/v1/teams`, ({ request }) =>
      HttpResponse.json(new URL(request.url).searchParams.has("user_id") ? [teams[0]] : teams)),
    http.get(`${DB}/rest/v1/seasons`, () => HttpResponse.json(season)),
    restRows("season_standings", teams.map((team, index) => ({
      id: team.id, team_id: team.id, total_points: teams.length - index, team,
    }))),
    restRows("races", []),
    restRows("riders", [{ id: "rider-fixture", team_id: teams[6].id, market_value: 1 }]),
    http.get(`${API}/api/rankings/standings`, () => HttpResponse.json({ data: [] })),
    http.get(`${API}/api/rankings/race-points`, () => HttpResponse.json({ data: [] })),
    http.get(`${API}/api/rankings/freshness`, () => HttpResponse.json({})),
    http.get(`${API}/api/me/ui-prefs`, () => HttpResponse.json({ prefs: {} })),
    http.post(`${DB}/rest/v1/rpc/founder_public_list`, () => HttpResponse.json([])),
    http.get(`${API}/api/billing/founder-seats`, () => HttpResponse.json({})),
  );
  const { default: StandingsPage } = await import("../../src/pages/StandingsPage.jsx");
  const badges = ["promotionBadge", "relegationBadge", en.common.leaderBadge];
  const markings = () => {
    const table = within(screen.getByRole("table"));
    const rows = table.getAllByRole("row");
    return {
      badges: badges.map((badge) => table.queryAllByText(badge).length),
      zones: ["success", "danger"].map((tone) => rows.filter((row) => row.querySelector(`td.bg-cz-${tone}-bg`)).length),
    };
  };
  const pointsMarkings = { badges: [2, 4, 1], zones: [2, 4] };
  const strengthMarkings = { badges: [0, 0, 0], zones: [0, 0] };
  const standardTable = () => screen.getByRole("table").closest('[data-table-engine="standard"]') !== null;

  renderUi(<StandingsPage />, { route: "/standings?division=2" });
  await screen.findByRole("link", { name: teams[0].name });
  expect(standardTable()).toBe(standard);
  expect(markings()).toEqual(pointsMarkings);

  fireEvent.change(screen.getByRole("combobox", { name: "lensSelectLabel" }), { target: { value: "strength" } });
  await waitFor(() => {
    const table = within(screen.getByRole("table"));
    expect(table.getAllByRole("link")[0]).toHaveTextContent(teams[6].name);
  });
  const desktop = markings();

  act(() => setViewport(PHONE));
  expect(screen.getByTestId("standings-search")).toBeInTheDocument();
  expect(standardTable()).toBe(false);
  const phone = markings();
  fireEvent.change(screen.getByRole("combobox", { name: "lensSelectLabel" }), { target: { value: "standings" } });
  expect(markings()).toEqual(pointsMarkings);
  expect({ desktop, phone }).toEqual({ desktop: strengthMarkings, phone: strengthMarkings });
});

const teamRows = [
  { team: { id: "team-ungrouped", name: "Prøvehold uden gruppe", league_division_id: null } },
  { team: { id: "team-group-a", name: "Prøvehold A", league_division_id: groupA.id } },
  { team: { id: "team-group-b", name: "Prøvehold B", league_division_id: groupB.id } },
];
const raceRows = [
  { id: "race-common", name: "Fælles prøveløb", league_division_id: null },
  { id: "race-group-a", name: "Prøveløb A", league_division_id: groupA.id },
  { id: "race-group-b", name: "Prøveløb B", league_division_id: groupB.id },
].map((race) => ({ ...race, status: "completed", race_type: "one_day" }));

async function renderResults(poolId: string, division = "2") {
  server.use(
    restRows("seasons", [season]),
    restRows("teams", [{ league_division_id: groupA.id }]),
    restRows("season_standings", teamRows),
    restRows("races", raceRows),
    restRows("race_results", []),
    restRows("race_stage_schedule", []),
    restRows("riders", [{ id: "rider-fixture", firstname: "", lastname: "" }]),
    http.get(`${API}/api/rankings/riders`, () => HttpResponse.json({ data: [{ rider_id: "rider-fixture" }] })),
  );
  const { default: ResultaterPage } = await import("../../src/pages/ResultaterPage.jsx");
  const { container } = renderUi(<ResultaterPage />, { route: `/resultater?division=${division}&pool=${poolId}` });
  await screen.findByRole("heading", { name: "topTeams" });
  return container;
}

it("Tophold viser kun hold fra den valgte gruppe", async () => {
  await renderResults(groupA.id);
  expect(screen.getByText(teamRows[1].team.name)).toBeInTheDocument();
  expect(screen.queryByText(teamRows[2].team.name)).not.toBeInTheDocument();
  expect(screen.queryByText(teamRows[0].team.name)).not.toBeInTheDocument();
});

it("Seneste løb beholder fælles løb, og Topscorere beholder den sæsonbrede liste", async () => {
  const container = await renderResults(groupA.id);
  expect(screen.getByRole("link", { name: raceRows[0].name })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: raceRows[1].name })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: raceRows[2].name })).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "topScorers" })).toBeInTheDocument();
  expect(container.querySelector('a[href="/riders/rider-fixture"]')).toBeInTheDocument();
});

it.each([
  { division: "2", hasUngroupedTeam: false },
  { division: "all", hasUngroupedTeam: true },
])("Tophold med alle grupper, division $division", async ({ division, hasUngroupedTeam }) => {
  await renderResults("all", division);
  expect(screen.getByText(teamRows[1].team.name)).toBeInTheDocument();
  expect(screen.getByText(teamRows[2].team.name)).toBeInTheDocument();
  expect(screen.queryAllByText(teamRows[0].team.name)).toHaveLength(hasUngroupedTeam ? 1 : 0);
});
