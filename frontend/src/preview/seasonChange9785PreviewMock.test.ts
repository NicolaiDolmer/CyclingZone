import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSeasonChangePage, parseSeasonChangeStatus } from "../data/seasonChange.ts";
import { seasonChangePreviewRoute, seasonChangeSample } from "./seasonChange9785PreviewMock.ts";

const store = new Map<string, string>();
const fakeWindow = { location: { search: "" } };
Object.assign(globalThis, {
  window: fakeWindow,
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
});
const NOW = new Date("2026-12-23T12:00:00Z");
const answer = async (path: string) => (await seasonChangePreviewRoute(`https://preview.example${path}`, "GET", NOW)!).json();

test("eksemplet er førstkommende lørdag, og dagene efter følger med", () => {
  const sample = seasonChangeSample(NOW);
  assert.equal(sample.change_at, "2026-12-26T16:00:00.000Z");
  assert.equal(sample.timeline.race_free_day, "2026-12-27");
  assert.equal(sample.timeline.first_race_at, "2026-12-28T10:00:00+00:00");
  assert.equal(seasonChangeSample(new Date("2026-12-26T16:00:00Z")).change_at, "2027-01-02T16:00:00.000Z");
});

test("siden er slukket på preview, til ?seasonChange=on eller ready tænder den, og den huskes", async () => {
  assert.deepEqual(await answer("/api/season-change"), { visible: false });
  fakeWindow.location.search = "?seasonChange=on";
  assert.equal(parseSeasonChangePage(await answer("/api/season-change"))?.todo?.length, 3);
  fakeWindow.location.search = "";
  assert.equal(parseSeasonChangeStatus(await answer("/api/season-change/status"))?.toSeason, 7);
  fakeWindow.location.search = "?seasonChange=ready";
  assert.deepEqual(parseSeasonChangePage(await answer("/api/season-change"))?.todo, []);
  fakeWindow.location.search = "?seasonChange=off";
  assert.deepEqual(await answer("/api/season-change/status"), { visible: false });
});

test("andre ruter røres ikke", () => {
  assert.equal(seasonChangePreviewRoute("https://preview.example/api/season-change", "POST", NOW), null);
  assert.equal(seasonChangePreviewRoute("https://preview.example/api/seasons", "GET", NOW), null);
});
