// #9785 · KUN preview og prøver (aldrig prod): svarene bag siden "Sæsonskiftet" med opdigtede tal.
//
// Kontakten er slukket på preview som i prod. ?seasonChange=on tænder siden og linjen for et hold, der skal nå noget,
// ?seasonChange=ready for et hold, der har styr på det hele, og ?seasonChange=off slukker igen. Huskes i localStorage.
const STORAGE_KEY = "cz_mock_season_change";
const DAY_MS = 86_400_000;

export function previewSeasonChangeMode(): "on" | "ready" | null {
  try {
    const param = new URLSearchParams(window.location.search).get("seasonChange");
    if (param === "on" || param === "ready") localStorage.setItem(STORAGE_KEY, param);
    if (param === "off") localStorage.removeItem(STORAGE_KEY);
    const mode = localStorage.getItem(STORAGE_KEY);
    return mode === "on" || mode === "ready" ? mode : null;
  } catch {
    return null; // storage kan være blokeret; preview uden override
  }
}
// Læses ved indlæsning, så parameteren virker, før en side omskriver URL'en.
previewSeasonChangeMode();

/** Et skifte førstkommende lørdag kl. 16 UTC (kl. 17 dansk vintertid) efter reglerne i december 2026, med kalenderen lagt. */
export function seasonChangeSample(now: Date) {
  const saturday = new Date(now);
  saturday.setUTCHours(16, 0, 0, 0);
  while (saturday.getUTCDay() !== 6 || saturday <= now) saturday.setTime(saturday.getTime() + DAY_MS);
  const after = (days: number, clock: string) => `${new Date(saturday.getTime() + days * DAY_MS).toISOString().slice(0, 10)}${clock}`;
  return {
    visible: true, started: false, change_at: saturday.toISOString(), from_season: 6, to_season: 7,
    todo: [
      { key: "contracts", count: 4 },
      { key: "youth_riders", squad: "junior", riders: 3, needed: 6 },
      { key: "wages", missing: 291_000, emergency_loan: true, with_bids: false },
    ] as Record<string, unknown>[] | null,
    todo_complete: true,
    timeline: {
      train_now: true, divisions: true, form_target: 50, fatigue_reset: true, injuries_cleared: true, wages_paid: true,
      auctions_continue: false, midnight_training: true, race_free_day: after(1, "") as string | null, youth_groups_ready: true,
      first_race_at: after(2, "T10:00:00+00:00") as string | null, first_junior_race_at: after(2, "T14:20:00+00:00") as string | null,
    },
  };
}
export type SeasonChangeSample = ReturnType<typeof seasonChangeSample>;
export const seasonChangeSampleStatus = ({ visible, started, change_at, from_season, to_season }: SeasonChangeSample) =>
  ({ visible, started, change_at, from_season, to_season });

/** Svar for GET /api/season-change og /status; null = ikke vores rute. */
export function seasonChangePreviewRoute(url: string, method: string, now = new Date()): Response | null {
  const route = method === "GET" ? url.match(/\/api\/season-change(\/status)?(?:\?|$)/) : null;
  if (!route) return null;
  const mode = previewSeasonChangeMode();
  const sample = seasonChangeSample(now);
  if (mode === "ready") sample.todo = [];
  const body = !mode ? { visible: false } : route[1] ? seasonChangeSampleStatus(sample) : sample;
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}
