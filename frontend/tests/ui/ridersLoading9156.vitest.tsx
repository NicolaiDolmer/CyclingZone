import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { http, HttpResponse } from "msw/http";
import riders from "../../public/locales/en/riders.json";
import RidersPage from "../../src/pages/RidersPage.jsx";
import { createTestI18n, en } from "./support/i18n.ts";
import { API, DB, server } from "./support/server.ts";

vi.mock("../../src/lib/supabase.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/lib/supabase.ts")>();
  const channel = { on: () => channel, subscribe: () => channel };
  Object.assign(original.supabase, { channel: () => channel, removeChannel: () => Promise.resolve() });
  return original;
});

const LIST = `${DB}/rest/v1/rider_database_riders`;
const N_RIDERS = 53;
const ROWS = Array.from({ length: N_RIDERS }, (_, index) => ({
  id: `test-rider-${index}`, firstname: "Alex", lastname: `Testesen ${index}`,
  primary_type: "climber", nationality_code: "dk", birthdate: "2000-01-01",
  market_value: 100_000,
}));

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  server.use(
    http.get(`${API}/api/feature-flags`, () => HttpResponse.json({ flags: {} })),
    http.get(`${DB}/rest/v1/seasons`, () => HttpResponse.json([])),
    http.get(`${DB}/rest/v1/rider_nationality_codes`, () => HttpResponse.json([])),
    http.get(`${DB}/rest/v1/auctions`, () => HttpResponse.json([])),
  );
});

function renderRiders(query: string) {
  const i18n = createTestI18n();
  i18n.addResourceBundle("en", "riders", riders);
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[`/riders?${query}`]}>
        <RidersPage />
      </MemoryRouter>
    </I18nextProvider>,
  );
}

it.each([
  { query: "rider_type=climber", count: 3 },
  { query: "q=Unknown", count: 0 },
])("uses the compact placeholder while $query has no known count", async ({ query, count }) => {
  const list = Promise.withResolvers<void>();
  server.use(http.get(LIST, async () => {
    await list.promise;
    return HttpResponse.json(ROWS.slice(0, count), {
      headers: { "content-range": count ? `0-${count - 1}/${count}` : "*/0" },
    });
  }));
  try {
    renderRiders(`${query}&sort=firstname&sort_dir=asc`);
    const table = await screen.findByRole("table", { name: riders.page.title });
    expect(within(table).queryByTestId("riders-table-loading")).not.toBeInTheDocument();
    expect(table.querySelectorAll("tbody .space-y-3 > .cz-skeleton-static")).toHaveLength(6);
  } finally {
    list.resolve();
  }
  if (count === 0) {
    expect(await screen.findByText(en.common.controls.noFilterResults)).toBeVisible();
  } else {
    expect(await screen.findByText("Alex Testesen 0")).toBeVisible();
  }
});

it("reserves a full page for an unknown count when only the sort differs", async () => {
  const list = Promise.withResolvers<void>();
  server.use(http.get(LIST, async () => {
    await list.promise;
    return HttpResponse.json([], { headers: { "content-range": "*/0" } });
  }));
  try {
    renderRiders("sort=firstname&sort_dir=asc");
    expect((await screen.findByTestId("riders-table-loading")).children).toHaveLength(50);
  } finally {
    list.resolve();
  }
  expect(await screen.findByText(en.common.controls.noFilterResults)).toBeVisible();
});

it("keeps the last known page size when retrying the same filtered search", async () => {
  const retry = Promise.withResolvers<void>();
  let pageTwoRequests = 0;
  const loadError = vi.spyOn(console, "error").mockImplementation(() => {});
  server.use(http.get(LIST, async ({ request }) => {
    const offset = Number(new URL(request.url).searchParams.get("offset") ?? 0);
    if (offset > 0) {
      pageTwoRequests += 1;
      if (pageTwoRequests === 1) {
        return HttpResponse.json({ message: "Fixture list error" }, { status: 500 });
      }
      await retry.promise;
    }
    const rows = ROWS.slice(offset, offset + 50);
    return HttpResponse.json(rows, {
      headers: { "content-range": `${offset}-${offset + rows.length - 1}/${N_RIDERS}` },
    });
  }));

  const user = userEvent.setup();
  try {
    renderRiders("rider_type=climber&sort=firstname&sort_dir=asc");
    const next = await screen.findByRole("button", { name: riders.pagination.next });
    expect(await screen.findByText(/1\s*[-–]\s*50.*53/)).toBeVisible();
    await user.click(next);
    expect(await screen.findByText(riders.loadError)).toBeVisible();
    expect(loadError).toHaveBeenCalledWith("loadRiders failed:", "Fixture list error");
    expect(screen.queryByText(/51\s*[-–]\s*53/)).not.toBeInTheDocument();
    expect(next).toBeDisabled();

    await user.click(screen.getByRole("button", { name: riders.retry }));
    expect((await screen.findByTestId("riders-table-loading")).children).toHaveLength(3);
  } finally {
    retry.resolve();
  }
  expect(await screen.findByText(/51\s*[-–]\s*53.*53/)).toBeVisible();
});
