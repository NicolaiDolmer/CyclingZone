import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, Navigate } from "react-router";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SeasonEndPage from "../../src/pages/SeasonEndPage.jsx";
import seasonEnd from "../../public/locales/en/seasonEnd.json";
import seasonEndDa from "../../public/locales/da/seasonEnd.json";
import seasonEndEs from "../../public/locales/es/seasonEnd.json";
import standingsLocale from "../../public/locales/en/standings.json";
import { createTestI18n, en } from "./support/i18n.ts";

const secondGroup = { label: "Division 2 — B", pool_index: 1 };
const firstGroup = { label: "Division 2 — A", pool_index: 0 };
const finishedSeason = { id: "finished-season", status: "completed", number: 2 };
const nextSeason = { id: "next-season", status: "active", number: 3 };
const laterSeason = { id: "later-season", status: "upcoming", number: 4 };
const calendarRace = { id: "race", name: "Calendar fixture", status: "scheduled", pool_race: { date_text: "1/1" } };

function standing(id: string, rank: number | null, group: number | null, isAi = false) {
  return {
    id,
    team_id: id,
    season_id: finishedSeason.id,
    division: 2,
    league_division_id: group,
    pool: group === 11 ? firstGroup : group === 12 ? secondGroup : null,
    rank_in_division: rank,
    total_points: 0,
    team: { id, name: id, is_ai: isAi },
  };
}

type Standing = ReturnType<typeof standing>;
type Season = typeof finishedSeason;
type Query = { seasonId: string; columns: string; order: string[]; after: string | null };

const data = vi.hoisted(() => ({
  standings: [] as Standing[],
  nextStandings: [] as Standing[],
  seasons: [] as Season[],
  movementReads: [] as Query[],
  standingError: false,
  nextError: false,
}));

vi.mock("../../src/lib/supabase.ts", () => {
  function from(table: string) {
    let columns = "";
    let seasonId = "";
    let teamId = "";
    let after: string | null = null;
    const order: string[] = [];

    function response(count = 1_000) {
      if (table === "season_standings") {
        const rows = seasonId === nextSeason.id ? data.nextStandings : data.standings;
        const isMovementRead = columns === "team_id, division";
        if (isMovementRead) {
          data.movementReads.push({ seasonId, columns, order, after });
        }
        if (isMovementRead ? data.nextError : data.standingError) {
          return { data: null, error: new Error("Synthetic standings read failure") };
        }
        const key = isMovementRead ? "team_id" : "id";
        const page = rows.filter(row => after === null || row[key].localeCompare(after) > 0)
          .sort((a, b) => a[key].localeCompare(b[key])).slice(0, count);
        return {
          data: isMovementRead ? page.map(({ team_id, division }) => ({ team_id, division })) : page,
          error: null,
        };
      }
      if (table === "seasons") return { data: data.seasons, error: null };
      if (table === "races") return { data: [calendarRace], error: null };
      return { data: [], error: null };
    }

    return {
      select(value: string) { columns = value; return this; },
      eq(field: string, value: string) {
        if (field === "season_id") seasonId = value;
        if (field === "team_id") teamId = value;
        return this;
      },
      gt(field: string, value: string) {
        if (field === "id" || field === "team_id") after = value;
        return this;
      },
      in() { return this; },
      order(field: string) { order.push(field); return this; },
      limit(count: number) { return Promise.resolve(response(count)); },
      range() { return Promise.resolve(response()); },
      maybeSingle() {
        if (table === "season_standings" && columns === "division" && seasonId === nextSeason.id) {
          const row = data.nextStandings.find((row) => row.team_id === teamId);
          return Promise.resolve({ data: row ? { division: row.division } : null, error: null });
        }
        return Promise.resolve({ data: table === "teams" ? { id: "own", division: 2, name: "own" } : null, error: null });
      },
      then(resolve: (result: ReturnType<typeof response>) => void) { resolve(response()); },
    };
  }

  return {
    supabase: {
      auth: { getUser: async () => ({ data: { user: { id: "viewer" } } }) },
      from,
      rpc: async () => ({ data: null, error: null }),
    },
    authHeaders: async () => ({}),
  };
});

vi.mock("../../src/lib/rankingsApi.ts", () => ({
  getSeasonHonours: async () => ({
    data: { points: [{ rider_id: "rider", firstname: "Rider fixture" }], wins: [] },
    error: null,
  }),
}));

vi.mock("../../src/lib/apiFetch.ts", () => ({
  apiFetch: async () => ({ ok: true, data: { enabled: true, goalsMet: 1, goalsTotal: 1 } }),
}));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-27T12:00:00Z"), toFake: ["Date"] });
  document.documentElement.setAttribute("data-sentence-case", "");
});

afterEach(() => {
  document.documentElement.removeAttribute("data-sentence-case");
  vi.useRealTimers();
});

async function loadPage(rows: Standing[], options: {
  nextStandings?: Standing[];
  nextError?: boolean;
  standingError?: boolean;
  language?: "en" | "es" | "da";
  season?: Season;
} = {}) {
  const { nextStandings, nextError = false, standingError = false, language = "en", season = finishedSeason } = options;
  Object.assign(data, {
    standings: rows,
    nextStandings: nextStandings ?? [],
    nextError,
    standingError,
    movementReads: [],
    seasons: nextStandings ? [laterSeason, nextSeason, season] : [season],
  });
  const i18n = createTestI18n();
  const messages = { en: seasonEnd, es: seasonEndEs, da: seasonEndDa }[language];
  i18n.addResourceBundle(language, "seasonEnd", messages);
  i18n.addResourceBundle("en", "standings", standingsLocale);
  if (language !== "en") await i18n.changeLanguage(language);
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[nextStandings ? `/seasons/${finishedSeason.id}` : "/season-end"]}>
        <Routes>
          <Route path="/season-end" element={<Navigate to="/seasons" replace />} />
          <Route path="/seasons/:seasonId?" element={<SeasonEndPage />} />
          <Route path="/teams/:teamId" element={<p>Team route</p>} />
        </Routes>
      </MemoryRouter>
    </I18nextProvider>,
  );
  if (!standingError) await screen.findAllByRole("columnheader", { name: messages.table.rank });
}

function standingsTables() {
  return screen.getAllByRole("table").filter((table) =>
    within(table).queryByRole("columnheader", { name: seasonEnd.table.rank }) !== null,
  );
}

function teamRow(id: string, table: HTMLElement) {
  const row = within(table).getByText(id).closest("tr");
  if (!row) throw new Error("Missing standings row");
  return row;
}

it("shows the player's historical group first with the same labels as Rankings", async () => {
  await loadPage([standing("other", 1, 11), standing("own", 2, 12)]);
  const tables = standingsTables();
  expect(tables).toHaveLength(2);
  expect(tables[0]).toHaveAccessibleName("Division 2 B");
  expect(tables[1]).toHaveAccessibleName("Division 2 A");
  expect(teamRow("own", tables[0])).toBeInTheDocument();
  expect(teamRow("other", tables[1])).toBeInTheDocument();
  expect(await screen.findByTestId("board-verdict")).toBeInTheDocument();
  fireEvent.click(teamRow("other", tables[1]));
  expect(screen.getByText("Team route")).toBeInTheDocument();
});

it("keeps all historical divisions visible when teams now belong to another division", async () => {
  const rows = [1, 2, 3, 4, 5].map(division => {
    const row = standing(`division-${division}`, 1, null);
    return { ...row, division, team: { ...row.team, division: 1 } };
  });
  await loadPage(rows);
  const tables = standingsTables();
  expect(tables).toHaveLength(5);
  for (const [index, table] of tables.entries()) {
    expect(table).toHaveAccessibleName(`Division ${index + 1}`);
    expect(teamRow(`division-${index + 1}`, table)).toBeInTheDocument();
  }
});

it("uses the stored rank and its order with the computer team hidden", async () => {
  await loadPage([standing("own", 3, 12), standing("computer", 1, 12, true), standing("other", 2, 12)]);
  const table = standingsTables()[0];
  const [, firstVisible, secondVisible] = within(table).getAllByRole("row").filter(row => !row.hasAttribute("aria-hidden"));
  expect(within(teamRow("other", table)).getAllByRole("cell")[0]).toHaveTextContent(/^#2$/);
  expect(within(teamRow("own", table)).getAllByRole("cell")[0]).toHaveTextContent(/^#3$/);
  expect(firstVisible).toBe(teamRow("other", table));
  expect(secondVisible).toBe(teamRow("own", table));
  expect(within(table).queryByText("computer")).toBeNull();
});

it("keeps a team without a group apart from the named group", async () => {
  await loadPage([standing("own", 1, 12), { ...standing("no group", 2, null), total_points: 5 }]);
  const tables = standingsTables();
  expect(tables).toHaveLength(2);
  expect(tables[0]).toHaveAccessibleName("Division 2 B");
  expect(tables[1]).toHaveAccessibleName("Division 2");
  const row = teamRow("no group", tables[1]);
  expect(within(row).getAllByRole("cell")[0]).toHaveTextContent(/^#2$/);
});

it("leaves out teams that had no group and no points once the season is over", async () => {
  await loadPage([standing("own", 1, 12), standing("idle", 1, null)]);
  expect(standingsTables()).toHaveLength(1);
  expect(screen.queryByText("idle")).toBeNull();
});

it("keeps the player's own team even when it had no group", async () => {
  await loadPage([standing("other", 1, 12), standing("own", 1, null), standing("idle", 2, null)]);
  expect(teamRow("own", screen.getByRole("table", { name: "Division 2" }))).toBeInTheDocument();
  expect(screen.queryByText("idle")).toBeNull();
});

it("keeps teams without a group while the season is running", async () => {
  await loadPage([standing("own", 1, 12), standing("waiting", 1, null)], { season: { ...finishedSeason, status: "active" } });
  expect(teamRow("waiting", screen.getByRole("table", { name: "Division 2" }))).toBeInTheDocument();
});

it("marks the leader of a group, never of the teams that had no group", async () => {
  await loadPage([standing("own", 1, 12), { ...standing("no group", 1, null), total_points: 5 }]);
  const leader = within(teamRow("own", screen.getByRole("table", { name: "Division 2 B" })));
  expect(leader.getByTitle(en.common.leaderBadge)).toBeInTheDocument();
  const row = teamRow("no group", screen.getByRole("table", { name: "Division 2" }));
  expect(within(row).queryByTitle(en.common.leaderBadge)).toBeNull();
  expect(row).not.toHaveClass("bg-cz-accent/8");
});

it("numbers an unranked group by points and keeps unknown ranks blank in ranked groups", async () => {
  await loadPage([
    { ...standing("follower", null, 12), total_points: 10 },
    { ...standing("own", null, 12), total_points: 20 },
    standing("unranked", null, 11),
    standing("ranked", 2, 11),
    standing("hidden leader", 1, null, true),
    standing("ungrouped", null, null),
  ], { season: { ...finishedSeason, status: "active" } });
  const group = screen.getByRole("table", { name: "Division 2 B" });
  const own = within(teamRow("own", group));
  expect(own.getAllByRole("cell")[0]).toHaveTextContent(/^#1$/);
  expect(own.getByTitle(en.common.leaderBadge)).toBeInTheDocument();
  expect(within(teamRow("follower", group)).getAllByRole("cell")[0]).toHaveTextContent(/^#2$/);
  const rankedGroup = screen.getByRole("table", { name: "Division 2 A" });
  expect(within(teamRow("ranked", rankedGroup)).getAllByRole("cell")[0]).toHaveTextContent(/^#2$/);
  expect(within(teamRow("unranked", rankedGroup)).getAllByRole("cell")[0]).toBeEmptyDOMElement();
  expect(within(teamRow("ungrouped", screen.getByRole("table", { name: "Division 2" }))).getAllByRole("cell")[0]).toBeEmptyDOMElement();
});

it("keeps the calendar and honours visible when standings fail and restores standings on retry", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  await loadPage([standing("own", 1, 12)], { standingError: true });
  expect(await screen.findByText(standingsLocale.loadError)).toBeInTheDocument();
  expect(screen.getByText(calendarRace.name)).toBeInTheDocument();
  expect(screen.getByText(/Rider fixture/)).toBeInTheDocument();
  expect(await screen.findByText(seasonEnd.winners.stageKing.title)).toBeInTheDocument();
  expect(screen.queryByText(seasonEnd.winners.prize.title)).toBeNull();
  expect(screen.queryByText(seasonEnd.empty.title)).toBeNull();
  expect(screen.queryByTestId("board-verdict")).toBeNull();
  expect(screen.queryByRole("table", { name: "Division 2 B" })).toBeNull();

  data.standingError = false;
  fireEvent.click(screen.getByRole("button", { name: standingsLocale.retry }));
  expect(screen.getByText(calendarRace.name)).toBeInTheDocument();
  expect(await screen.findByRole("table", { name: "Division 2 B" })).toBeInTheDocument();
  expect(await screen.findByTestId("board-verdict")).toBeInTheDocument();
  consoleError.mockRestore();
});

it("translates the division heading and keeps the group letter in Spanish", async () => {
  await loadPage([standing("own", 1, 12)], { language: "es" });
  expect(screen.getByRole("table", { name: "Divisi\u00f3n 2 B" })).toBeInTheDocument();
});

it("omits movement marks and notes where the seasonal rules cannot be confirmed", async () => {
  await loadPage([standing("own", 1, 12), standing("other", 2, 12), standing("last", 3, 12)]);
  const table = standingsTables()[0];
  expect(within(table).queryAllByText(seasonEnd.promotion)).toHaveLength(0);
  expect(within(table).queryAllByText(seasonEnd.relegation)).toHaveLength(0);
  expect(screen.queryByText(seasonEnd.promotionNote)).toBeNull();
  expect(screen.queryByText(seasonEnd.relegationNote)).toBeNull();
  expect(data.movementReads).toHaveLength(0);
});

it("loads standings beyond the PostgREST row cap", async () => {
  const hiddenRows = Array.from({ length: 1_000 }, (_, i) => standing(`cpu-${i}`, i + 1, 12, true));
  await loadPage([standing("first page", 1, 11), ...hiddenRows, standing("own", 1001, 12)]);
  const table = standingsTables()[0];
  expect(within(table).queryByText("own")).toBeInTheDocument();
  expect(within(teamRow("own", table)).getAllByRole("cell")[0]).toHaveTextContent(/^#1001$/);
});

function inNextSeason(id: string, division: number) {
  return { ...standing(id, 1, null), season_id: nextSeason.id, division };
}

function expectNoMovement(row: HTMLElement) {
  expect(within(row).queryByText(seasonEnd.promotion)).toBeNull();
  expect(within(row).queryByText(seasonEnd.relegation)).toBeNull();
  expect(row).not.toHaveClass("cz-zone-up");
  expect(row).not.toHaveClass("cz-zone-down");
}

it("shows movement up from the next season even when its row is past the first page", async () => {
  const firstPage = Array.from({ length: 1_000 }, (_, i) => inNextSeason(`cpu-${i}`, 4));
  const old = { ...standing("moved up", 1, null), division: 4 };
  await loadPage([old], { nextStandings: [...firstPage, inNextSeason("moved up", 3)] });
  const table = standingsTables()[0];
  const row = teamRow("moved up", table);
  expect(table).toHaveAccessibleName("Division 4");
  expect(await within(row).findByText(seasonEnd.promotion)).toHaveClass("bg-cz-success-bg");
  expect(row).toHaveClass("cz-zone-up");
  expect(within(row).queryByText(seasonEnd.relegation)).toBeNull();
  expect(screen.queryByText(seasonEnd.promotionNote)).toBeNull();
  expect(screen.queryByText(seasonEnd.relegationNote)).toBeNull();
  expect(data.movementReads).toEqual([null, "cpu-999"].map(after => ({
    seasonId: nextSeason.id, columns: "team_id, division", order: ["team_id"], after,
  })));
});

it("shows movement down from the top division with the existing danger badge", async () => {
  await loadPage([{ ...standing("moved down", 1, null), division: 1 }], {
    nextStandings: [inNextSeason("moved down", 2)],
  });
  const row = teamRow("moved down", standingsTables()[0]);
  expect(await within(row).findByText(seasonEnd.relegation)).toHaveClass("bg-cz-danger-bg");
  expect(row).toHaveClass("cz-zone-down");
  expect(within(row).queryByText(seasonEnd.promotion)).toBeNull();
  expect(screen.queryByText(seasonEnd.promotionNote)).toBeNull();
  expect(screen.queryByText(seasonEnd.relegationNote)).toBeNull();
});

it.each([
  ["the team stayed in its division", [inNextSeason("own", 2)]],
  ["the team has no next-season row", [inNextSeason("unrelated", 1)]],
])("omits movement when %s", async (_scenario, nextStandings) => {
  await loadPage([standing("own", 1, 12)], { nextStandings });
  expectNoMovement(teamRow("own", standingsTables()[0]));
  await waitFor(() => expect(data.movementReads.map(query => query.seasonId)).toEqual([nextSeason.id]));
});

it("clears movement when switching to an ongoing season that also has a successor", async () => {
  await loadPage([standing("own", 1, 12)], { nextStandings: [inNextSeason("own", 1)] });
  expect(await screen.findByText(seasonEnd.promotion)).toBeInTheDocument();

  fireEvent.change(screen.getByRole("combobox"), { target: { value: nextSeason.id } });
  const table = await screen.findByRole("table", { name: "Division 1" });
  expectNoMovement(teamRow("own", table));
  expect(data.movementReads.map(query => query.seasonId)).toEqual([nextSeason.id]);
});

it("keeps the standings and recap usable when the optional movement lookup fails", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await loadPage([standing("own", 1, 12)], {
    nextStandings: [inNextSeason("other", 1)],
    nextError: true,
  });
  expectNoMovement(teamRow("own", standingsTables()[0]));
  expect(await screen.findByTestId("board-verdict")).toBeInTheDocument();
  expect(data.movementReads.map(query => query.seasonId)).toEqual([nextSeason.id]);
  warn.mockRestore();
});

it("shows the same promotion in the recap and standings from the confirmed single-team lookup", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await loadPage([standing("own", 1, 12), standing("other", 2, 12)], {
    language: "da",
    nextStandings: [inNextSeason("own", 1), inNextSeason("other", 1)],
    nextError: true,
  });
  expect(await screen.findByText(seasonEndDa.recap.movement.promoted)).toBeInTheDocument();
  const table = screen.getByRole("table", { name: "Division 2 B" });
  expect(within(teamRow("own", table)).getByText(seasonEndDa.promotion)).toBeInTheDocument();
  expect(within(teamRow("other", table)).queryByText(seasonEndDa.promotion)).toBeNull();
  warn.mockRestore();
});
