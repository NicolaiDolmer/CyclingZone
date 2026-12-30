import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useNextSeasonDivisions } from "../../src/data/useNextSeasonDivisions.ts";

type StandingsResponse = {
  data: { team_id: string; division: number }[] | null;
  error: Error | null;
};

const readStandings = vi.hoisted(() => vi.fn<(seasonId: string) => Promise<StandingsResponse>>());

vi.mock("../../src/lib/supabase.ts", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: (_column: string, seasonId: string) => ({
          order: () => ({ limit: () => readStandings(seasonId) }),
        }),
      }),
    }),
  },
}));

const first = { id: "first", number: 1, status: "completed" };
const second = { id: "second", number: 2, status: "completed" };
const third = { id: "third", number: 3, status: "active" };
const seasons = [third, first, second];
const successfulRead = (division: number): StandingsResponse => ({
  data: [{ team_id: "team", division }],
  error: null,
});
const failedRead: StandingsResponse = { data: null, error: new Error("Read failed") };

beforeEach(() => {
  readStandings.mockReset();
});

it.each([
  { ...second, status: "active" },
  { ...third, status: "completed" },
])("skips a season without an eligible successor ($id, $status)", (season) => {
  const { result } = renderHook(() => useNextSeasonDivisions(season, seasons));
  expect(result.current).toBeNull();
  expect(readStandings).not.toHaveBeenCalled();
});

it("hides the previous season's divisions while the new lookup is pending and after it fails", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const pending = Promise.withResolvers<StandingsResponse>();
  readStandings.mockResolvedValueOnce(successfulRead(1)).mockReturnValueOnce(pending.promise);
  const { result, rerender } = renderHook(
    ({ season }) => useNextSeasonDivisions(season, seasons),
    { initialProps: { season: first } },
  );
  await waitFor(() => expect(result.current?.get("team")).toBe(1));

  rerender({ season: second });
  expect(result.current).toBeNull();
  await act(async () => { pending.resolve(failedRead); });
  expect(warn).toHaveBeenCalledWith(expect.any(String), failedRead.error);
  expect(result.current).toBeNull();
  expect(readStandings.mock.calls).toEqual([[second.id], [third.id]]);
});

it.each([
  ["success", successfulRead(1)],
  ["failure", failedRead],
] as const)("ignores late %s after a newer season's lookup succeeds", async (_outcome, response) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const previous = Promise.withResolvers<StandingsResponse>();
  readStandings.mockReturnValueOnce(previous.promise).mockResolvedValueOnce(successfulRead(3));
  const { result, rerender } = renderHook(
    ({ season }) => useNextSeasonDivisions(season, seasons),
    { initialProps: { season: first } },
  );

  rerender({ season: second });
  await waitFor(() => expect(result.current?.get("team")).toBe(3));
  await act(async () => { previous.resolve(response); });
  expect(result.current?.get("team")).toBe(3);
  expect(warn).not.toHaveBeenCalled();
});
