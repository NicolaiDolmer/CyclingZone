// #8389: a revisit shows the remembered Train now status at once, but yesterday's lock must never
// stand as today's when this visit's own check fails or is slow.
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TrainNowStatus } from "../../src/components/training/TrainNowState.ts";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("../../src/lib/apiFetch.ts", () => ({ apiFetch }));
vi.mock("../../src/lib/supabase", () => ({ authHeaders: async () => ({ Authorization: "test" }) }));

const { useTrainNow, TRAIN_NOW_FIRST_CHECK_WAIT_MS } = await import("../../src/components/training/TrainNowClient.ts");
const { TRAIN_NOW_OFF } = await import("../../src/components/training/TrainNowState.ts");

const yesterday = { ...TRAIN_NOW_OFF, enabled: true, locked: true, reason: "locked", tickDate: "2026-12-26" } as TrainNowStatus;
const today = { enabled: true, available: true, locked: false, tickDate: "2026-12-27", todayRaces: [] };
const remembered = { read: () => yesterday, write: vi.fn() };

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); apiFetch.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

test("the remembered lock shows at once, and this visit's answer replaces it", async () => {
  apiFetch.mockResolvedValue({ ok: true, status: 200, data: today });
  const { result } = renderHook(() => useTrainNow({ remembered }));
  expect(result.current).toMatchObject({ checked: true, confirmed: false, status: { locked: true } });
  await waitFor(() => expect(result.current.confirmed).toBe(true));
  expect(result.current.status).toMatchObject({ available: true, locked: false, tickDate: "2026-12-27" });
});

test("a failed check drops the remembered lock, as on a first visit", async () => {
  apiFetch.mockResolvedValue({ ok: false, status: 503, data: null });
  const { result } = renderHook(() => useTrainNow({ remembered }));
  await waitFor(() => expect(result.current.confirmed).toBe(true));
  expect(result.current.status).toEqual(TRAIN_NOW_OFF);
});

test("a slow check drops the remembered lock at the cap, and the late answer still lands", async () => {
  let answer: (value: unknown) => void = () => {};
  apiFetch.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const { result } = renderHook(() => useTrainNow({ remembered }));
  await act(async () => { await vi.advanceTimersByTimeAsync(TRAIN_NOW_FIRST_CHECK_WAIT_MS); });
  expect(result.current).toMatchObject({ confirmed: true, status: TRAIN_NOW_OFF });
  await act(async () => { answer({ ok: true, status: 200, data: today }); });
  await waitFor(() => expect(result.current.status.available).toBe(true));
});
