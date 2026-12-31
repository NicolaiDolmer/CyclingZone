import { beforeEach, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { Route, Routes } from "react-router";
import { useRealtimeRefetch } from "../../src/hooks/useRealtimeRefetch.js";
import BoardPage from "../../src/pages/BoardPage.jsx";
import AnnualMeetingRoute from "../../src/pages/annualMeeting/AnnualMeetingRoute.jsx";
import BoardroomRoute from "../../src/pages/boardroom/BoardroomRoute.jsx";
import { renderUi } from "./support/render.tsx";
import { API, server } from "./support/server.ts";

vi.mock("../../src/lib/supabase.ts", async (original) =>
  (await import("./support/session.ts")).signedIn(await original()));
vi.mock("../../src/hooks/useRealtimeRefetch.js", () => ({ useRealtimeRefetch: vi.fn() }));

const paused = () => HttpResponse.json({ errorCode: "team_paused" }, { status: 403 });

beforeEach(() => {
  server.use(http.get(`${API}/api/feature-flags`, () => HttpResponse.json({ flags: {} })));
});

function renderBoard(route = "/board") {
  return renderUi(
    <Routes>
      <Route path="/board" element={<BoardroomRoute LegacyBoardPage={BoardPage} />} />
      <Route path="/board/meeting" element={<AnnualMeetingRoute />} />
    </Routes>,
    { route },
  );
}

async function expectPausedView() {
  expect(await screen.findByText("Your team is paused.")).toBeVisible();
  expect(screen.getByText("The board is closed while I review the team's transfers.")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
}

it.each([
  { route: "/board", expectedCalls: ["room"] },
  { route: "/board/meeting", expectedCalls: ["meeting", "room"] },
])("shows the pause on $route after the first 403", async ({ route, expectedCalls }) => {
  const calls: string[] = [];
  server.use(...["room", "status", "meeting"].map((path) =>
    http.get(`${API}/api/board/${path}`, () => {
      calls.push(path);
      return paused();
    }),
  ));

  renderBoard(route);

  await expectPausedView();
  expect(calls.sort()).toEqual(expectedCalls);
});

it("reads the meeting and the board room at the same time", async () => {
  let roomRequested: (() => void) | undefined;
  const room = new Promise<void>((resolve) => { roomRequested = resolve; });
  server.use(
    // The meeting only answers once the room has been requested, so a serial read would hang here.
    http.get(`${API}/api/board/meeting`, async () => {
      await room;
      return paused();
    }),
    http.get(`${API}/api/board/room`, () => {
      roomRequested?.();
      return paused();
    }),
  );

  renderBoard("/board/meeting");

  await expectPausedView();
});

it("shows the pause when only the legacy status read reports it", async () => {
  let statusCalls = 0;
  server.use(
    http.get(`${API}/api/board/room`, () => HttpResponse.json({ enabled: false })),
    http.get(`${API}/api/board/status`, () => {
      statusCalls += 1;
      return paused();
    }),
  );

  renderBoard();

  await expectPausedView();
  const refetch = vi.mocked(useRealtimeRefetch).mock.lastCall?.[2];
  if (!refetch) throw new Error("Missing board realtime refetch callback");
  await act(async () => refetch());
  expect(statusCalls).toBe(1);
});

it.each([
  { failure: "500", response: () => HttpResponse.json({}, { status: 500 }) },
  { failure: "network failure", response: () => HttpResponse.error() },
  { failure: "a 403 without the pause code", response: () => HttpResponse.json({}, { status: 403 }) },
])("still shows the existing error and retries after $failure", async ({ response }) => {
  let statusCalls = 0;
  server.use(
    http.get(`${API}/api/board/room`, () => HttpResponse.json({}, { status: 500 })),
    http.get(`${API}/api/board/status`, () => {
      statusCalls += 1;
      return response();
    }),
  );

  const { user } = renderBoard();

  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load the board. Please try again.");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(statusCalls).toBe(2);
});
