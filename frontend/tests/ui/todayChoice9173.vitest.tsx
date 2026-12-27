// #9173 og #8026 · Et tryk på I dag for en rytter med eget program (ejer 16/12: "gælder kun i dag").
// Situationerne ID-…: docs/audits/9173-i-dag-vinder-i-dag-dommer-scenarier.md.
//
// Første del kører sidens rigtige gemme-kæde (useTraining, useTodayChoices, useTodaySaves og prognosen) mod en
// lille server i hukommelsen, der svarer som den rigtige. Anden del trykker på I dags knapper. Tredje del er
// valgpanelet og boksen "Kun denne dag".
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { API, server } from "./support/server.ts";
import { renderUi } from "./support/render.tsx";
import { useTraining } from "../../src/lib/useTraining.js";
import { useFatigueForecast } from "../../src/components/training/FatigueForecastData.ts";
import { useFatigueRules } from "../../src/components/training/useFatigueRules.ts";
import { useTodayChoices } from "../../src/data/useTodayChoices.ts";
import { useTodaySaves } from "../../src/components/training/r5/useTodaySaves.ts";
import { choiceToday, onOwnProgram } from "../../src/components/training/r5/todayChoiceModel.ts";
import { DayOverrideTodayNotes } from "../../src/components/training/r5/DayOverrideV1.tsx";
import FocusPanel from "../../src/components/training/FocusPanel.jsx";
import TodayR5, { type TodayR5Props } from "../../src/components/training/r5/TodayR5.tsx";

vi.mock("../../src/lib/supabase.ts", async (original) =>
  (await import("./support/session.ts")).signedIn(await original()));

const DAY = "2026-12-22";
const NEXT_DAY = "2026-12-23";
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const tempoWeek = Object.fromEntries(WEEKDAYS.map((d) => [d, { session: "tempo", intensity: "normal" }]));
type Choice = { session: string | null; effort?: string };
type Write = { riderIds: string[]; date: string; session?: string; effort?: string | null; levelOnly?: boolean };
type Saves = ReturnType<typeof useTodaySaves>;

/** "a", "b" og alle "p…" har eget program; "x" har ikke. */
const world = {
  date: DAY, enabled: true, choices: {} as Record<string, Choice>, plans: {} as Record<string, unknown>,
  log: [] as string[], refuse: null as null | ((write: Write) => { status: number; error: string } | null), readFails: false,
  /** Holder et gem tilbage, så prøven kan se siden, mens der gemmes. */
  hold: null as null | Promise<void>,
};
const bodies: Write[] = [];

function startServer() {
  const day = `${API}/api/training/programs/day-overrides`;
  const rows = (ids: string[]) => ids.map((riderId) => ({ riderId, date: world.date, ...world.choices[riderId] }));
  server.use(
    http.get(`${API}/api/training/me`, () => {
      world.log.push("GET me");
      const riderWeekPlans = Object.fromEntries(["a", "b"].map((id) => [id, tempoWeek]));
      return HttpResponse.json({ enabled: true, plans: world.plans, riderWeekPlans, smartDefaultFocus: {} });
    }),
    http.get(`${API}/api/training/programs/forecast`, () => {
      world.log.push("GET forecast");
      return HttpResponse.json({ available: true, tickDate: world.date, riders: Object.fromEntries(
        Object.entries(world.choices).map(([id, choice]) => [id, { dateOverride: { ...choice, outcome: "trained", some: false } }])) });
    }),
    http.get(day, () => {
      world.log.push("GET choices");
      if (world.readFails) return HttpResponse.json({ error: "failed" }, { status: 500 });
      return HttpResponse.json(world.enabled
        ? { enabled: true, today: world.date, overrides: rows(Object.keys(world.choices)), recent: [] } : { enabled: false, overrides: [] });
    }),
    http.put(day, async ({ request }) => {
      const body = await request.json() as Write;
      world.log.push(`PUT ${body.riderIds.length > 3 ? body.riderIds.length : body.riderIds.join("+")}`);
      bodies.push(body);
      await world.hold;
      const refused = world.refuse?.(body);
      if (refused) return HttpResponse.json({ error: refused.error }, { status: refused.status });
      for (const id of body.riderIds) {
        const before = world.choices[id];
        const effort = body.effort === undefined ? before?.effort : body.effort ?? undefined;
        world.choices[id] = { session: body.levelOnly ? before?.session ?? null : body.session ?? null, ...(effort ? { effort } : {}) };
      }
      return HttpResponse.json({ ok: true, date: body.date, riderIds: body.riderIds, overrides: rows(body.riderIds) });
    }),
    http.delete(day, async ({ request }) => {
      const body = await request.json() as Write;
      world.log.push(`DELETE ${body.riderIds.join("+")}`);
      bodies.push(body);
      const refused = world.refuse?.(body);
      if (refused) return HttpResponse.json({ error: refused.error }, { status: refused.status });
      for (const id of body.riderIds) delete world.choices[id];
      return HttpResponse.json({ ok: true, date: body.date, riderIds: body.riderIds });
    }),
    http.post(`${API}/api/training/bulk`, async ({ request }) => {
      const body = await request.json() as { riderIds: string[]; session: string | null };
      world.log.push(`POST bulk ${body.riderIds.join("+")}`);
      return HttpResponse.json({ applied: body.riderIds.length, plans: world.plans });
    }),
    http.post(`${API}/api/training/:id`, async ({ params, request }) => {
      const body = await request.json() as { session: string | null };
      world.log.push(`POST plan ${String(params.id)}`);
      const plan = { focus: body.session, intensity: "hard" };
      world.plans = { ...world.plans, [String(params.id)]: plan };
      return HttpResponse.json({ plan });
    }),
    http.delete(`${API}/api/training/:id`, ({ params }) => {
      world.log.push(`DELETE plan ${String(params.id)}`);
      return HttpResponse.json({});
    }),
  );
}

// Sådan sætter siden delene sammen (TrainingPage).
function usePage() {
  const training = useTraining();
  const forecast = useFatigueForecast({ enabled: true });
  const choices = useTodayChoices({ forecastDate: forecast.forecast?.tickDate });
  const entry = (id: string) => forecast.entryFor(id);
  const choiceFor = (id: string) => choiceToday(choices.choices, id, entry(id)?.dateOverride);
  const saves = useTodaySaves({
    choices, plans: training as never,
    onProgram: (id) => onOwnProgram(training.riderWeekPlans[id as never] ?? (id.startsWith("p") ? {} : null), entry(id)),
    hasToday: (id) => choiceFor(id) !== null, reloadForecast: forecast.reload, reloadWeek: async () => {},
  });
  return { training, forecast, choices, saves, choiceFor };
}

async function openPage() {
  startServer();
  const view = renderHook(usePage);
  await waitFor(() => {
    expect(view.result.current.choices.enabled).not.toBeNull();
    // #8389: det huskede svar vises med det samme; siden er først åben, når besøgets eget svar er her.
    expect(view.result.current.training.fresh).toBe(true);
    expect(view.result.current.forecast.forecast).not.toBeNull();
  });
  world.log.length = 0;
  return { ...view, page: () => view.result.current };
}

beforeEach(() => {
  Object.assign(world, { date: DAY, enabled: true, choices: {}, plans: {}, refuse: null, readFails: false, hold: null });
  world.log.length = 0;
  bodies.length = 0;
});

describe("#9173 gemningen", () => {
  it("ID-1 og F4: med eget program er trykket dagens valg for datoen på siden, aldrig det faste valg, og prognosen er hentet, før det er gemt", async () => {
    const { page } = await openPage();
    let result;
    await act(async () => { result = await page().saves.savePlan("a", "training", "sprint", "hard"); });
    expect(result).toEqual({ ok: true });
    expect(bodies).toEqual([{ riderIds: ["a"], date: DAY, session: "sprint", effort: "hard" }]);
    expect(world.log).toEqual(["PUT a", "GET forecast"]);
    expect(page().choiceFor("a")).toEqual({ session: "sprint", effort: "hard" });
    expect(page().forecast.entryFor("a")?.dateOverride?.outcome).toBe("trained");
  });

  it("ID-3: kun indsatsen; træningsvælgeren viser kladden, når en træning gemmes, og står, når kun indsatsen gemmes", async () => {
    const { page } = await openPage();
    const drafts: unknown[] = [];
    for (const write of [{ session: "sprint" }, { levelOnly: true, effort: "easy" }] as const) {
      let release = () => {};
      world.hold = new Promise<void>((resolve) => { release = resolve; });
      let saving: Promise<unknown> = Promise.resolve();
      act(() => { saving = page().saves.saveToday("a", write); });
      await waitFor(() => expect(page().training.savingIds.has("a" as never)).toBe(true));
      drafts.push(page().training.pendingChoices.get("a" as never));
      await act(async () => { release(); await saving; });
      world.hold = null;
    }
    expect(drafts).toEqual([{ choice: "sprint" }, undefined]);
    expect(bodies[1]).toEqual({ riderIds: ["a"], date: DAY, levelOnly: true, effort: "easy" });
    expect(page().choiceFor("a")).toEqual({ session: "sprint", effort: "easy" });
    expect(page().training.pendingChoices.size).toBe(0);
  });

  it("#8389: et gem fra Træning ses som i gang på rytterens side og viser den nye plan, når det er færdigt", async () => {
    const { page, unmount } = await openPage();
    let release = () => {};
    server.use(http.post(`${API}/api/training/x`, async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return HttpResponse.json({ plan: { focus: "sprint", intensity: "hard" } });
    }));
    act(() => { void page().training.setPlan("x", "training", "sprint"); });
    unmount();
    const rider = renderHook(() => useTraining());
    expect(rider.result.current.savingIds.has("x")).toBe(true);
    await waitFor(() => expect(rider.result.current.fresh).toBe(true));
    expect(rider.result.current.savingIds.has("x")).toBe(true);
    await act(async () => { release(); });
    await waitFor(() => expect(rider.result.current.savingIds.has("x")).toBe(false));
    expect(rider.result.current.planFor("x" as never)).toMatchObject({ focus: "sprint" });
  });

  it("ID-8: tilbage til programmet fjerner dagens valg", async () => {
    world.choices = { a: { session: "sprint" }, b: { session: "rest" } };
    const { page } = await openPage();
    await act(async () => { await page().saves.removePlan("a"); });
    expect(bodies).toEqual([{ riderIds: ["a"], date: DAY }]);
    expect(page().choiceFor("a")).toBeNull();
    expect(page().choiceFor("b")).toEqual({ session: "rest" });
  });

  it("ID-15 og ID-17: uden program er trykket det faste valg, og et ældre valg for i dag viger bagefter", async () => {
    const { page } = await openPage();
    await act(async () => { await page().saves.savePlan("x", "training", "sprint", "hard"); });
    expect(world.log).toEqual(["POST plan x"]);

    world.choices = { x: { session: "rest" } };
    await act(async () => { await page().choices.reload(); });
    world.log.length = 0;
    await act(async () => { await page().saves.savePlan("x", "training", "tempo", "normal"); });
    expect(world.log).toEqual(["POST plan x", "DELETE x", "GET forecast"]);
    expect(page().choiceFor("x")).toBeNull();
  });

  it.each(["train_now_locked", "feature_disabled"])("ID-35: kan et ældre valg ikke længere ændre dagen (%s), er det faste valg gemt uden en fejl", async (error) => {
    world.choices = { x: { session: "rest" } };
    const { page } = await openPage();
    world.refuse = () => ({ status: 409, error });
    const results: unknown[] = [];
    await act(async () => { results.push(await page().saves.savePlan("x", "training", "tempo", "normal")); });
    await act(async () => { results.push(await page().saves.removePlan("x")); });
    await act(async () => { results.push(await page().saves.saveTeam([{ ids: ["x"], dayType: "training", session: "tempo", effort: "easy" }], [])); });
    await act(async () => { results.push(await page().saves.dropToday(["x"])); });
    expect(results).toEqual([{ ok: true }, { ok: true }, { applied: 1, failed: [] }, { ok: true }]);
    expect(world.log.filter((line) => /plan|bulk/.test(line))).toEqual(["POST plan x", "DELETE plan x", "POST bulk x"]);
  });

  it.each([
    ["ét tryk gemmer", false, (saves: Saves) => saves.savePlan("x", "training", "tempo", "normal"), { ok: true }],
    ["ét tryk gemmer, og siden selv er skiftet", true, (saves: Saves) => saves.savePlan("x", "training", "tempo", "normal"), { ok: true }],
    ["holdlinjen gemmer", false, (saves: Saves) => saves.saveTeam([{ ids: ["x"], dayType: "training", session: "tempo", effort: "normal" }], []), { applied: 1, failed: [] }],
  ])("ID-38: skifter datoen, mens %s, er det faste valg gemt, og et valg for den nye dag bliver stående", async (_name, pageMoved, press, answer) => {
    world.choices = { x: { session: "rest" } };
    const { page } = await openPage();
    Object.assign(world, { date: NEXT_DAY, choices: { x: { session: "sprint" } }, refuse: (write: Write) => (write.date === DAY ? { status: 400, error: "invalid_date" } : null) });
    const { saves } = page();
    if (pageMoved) await act(async () => { await page().choices.reload(); });
    let result;
    await act(async () => { result = await press(saves); });
    expect(result).toEqual(answer);
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.every((write) => write.date === DAY)).toBe(true);
    expect(world.choices).toEqual({ x: { session: "sprint" } });
  });

  it("ID-44: kan det ældre valg ikke fjernes af en anden grund, kommer der en fejl, og rækken viser det valg, der gælder", async () => {
    world.choices = { x: { session: "rest" } };
    const { page } = await openPage();
    world.refuse = () => ({ status: 500, error: "failed" });
    let result;
    await act(async () => { result = await page().saves.savePlan("x", "training", "tempo", "normal"); });
    expect(result).toEqual({ ok: false, error: "failed" });
    expect(page().choiceFor("x")).toEqual({ session: "rest" });
  });

  it("ID-17: trykkes der, før dagens valg er hentet, ventes der på dem, så et ældre valg viger", async () => {
    world.choices = { x: { session: "rest" } };
    startServer();
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    for (const path of ["day-overrides", "forecast"]) {
      server.use(http.get(`${API}/api/training/programs/${path}`, async () => { await held; }, { once: true }));
    }
    const { result } = renderHook(usePage);
    await waitFor(() => expect(result.current.training.loading).toBe(false));
    expect(result.current.choices.enabled).toBeNull();
    let saving: Promise<unknown> = Promise.resolve();
    act(() => { saving = result.current.saves.savePlan("x", "training", "tempo", "normal"); });
    await waitFor(() => expect(world.log).toContain("POST plan x"));
    await act(async () => { release(); await saving; });
    expect(await saving).toEqual({ ok: true });
    expect(bodies).toEqual([{ riderIds: ["x"], date: DAY }]);
    expect(world.choices).toEqual({});
  });

  it("ID-17 og ID-44: kunne dagens valg ikke hentes, da siden åbnede, prøves der igen, før det faste valg kaldes gemt", async () => {
    world.choices = { x: { session: "rest" } };
    world.readFails = true;
    const { page } = await openPage();
    world.readFails = false;
    // Prognosen kender heller ikke valget: det er taget på en anden enhed, efter siden blev åbnet.
    server.use(http.get(`${API}/api/training/programs/forecast`, () => HttpResponse.json({ available: true, tickDate: DAY, riders: {} })));
    await act(async () => { await page().forecast.reload(); });
    let result;
    await act(async () => { result = await page().saves.savePlan("x", "training", "tempo", "normal"); });
    expect(result).toEqual({ ok: true });
    expect(bodies).toEqual([{ riderIds: ["x"], date: DAY }]);
    expect(world.choices).toEqual({});
  });

  it("ID-19: to hurtige tryk gemmes i rækkefølge, og det sidste gælder", async () => {
    const { page } = await openPage();
    await act(async () => {
      await Promise.all([
        page().saves.saveToday("a", { session: "sprint" }),
        page().saves.saveToday("a", { levelOnly: true, effort: "easy" }),
      ]);
    });
    expect(bodies.map((b) => b.session ?? b.effort)).toEqual(["sprint", "easy"]);
    expect(page().choiceFor("a")).toEqual({ session: "sprint", effort: "easy" });
  });

  it("ID-34 og ID-44: afvises trykket, står det valg, der gælder, og siden hentes igen", async () => {
    world.choices = { a: { session: "tempo" } };
    const { page } = await openPage();
    world.refuse = () => ({ status: 409, error: "train_now_locked" });
    let result;
    await act(async () => { result = await page().saves.saveToday("a", { session: "sprint" }); });
    expect(result).toEqual({ ok: false, error: "train_now_locked" });
    expect(page().choiceFor("a")).toEqual({ session: "tempo" });
    expect([...world.log].sort()).toEqual(["GET choices", "GET forecast", "GET me", "PUT a"]);
  });

  it("svarer serveren med en fejl, efter at valget er gemt, viser rækken det, der er gemt", async () => {
    const { page } = await openPage();
    world.refuse = (write) => {
      world.choices.a = { session: write.session ?? null };
      return { status: 500, error: "app_config" };
    };
    let result;
    await act(async () => { result = await page().saves.saveToday("a", { session: "sprint" }); });
    expect(result).toMatchObject({ ok: false });
    expect(page().choiceFor("a")).toEqual({ session: "sprint" });
  });

  it("en ændret træthedsgrænse henter dagens prognose igen, og en afvist gør ikke", async () => {
    startServer();
    let refuse = false;
    server.use(
      http.get(`${API}/api/training/fatigue-rules`, () => HttpResponse.json({ enabled: true })),
      http.put(`${API}/api/training/fatigue-rules/team`, () =>
        (refuse ? HttpResponse.json({ error: "previous_date_settling" }, { status: 409 }) : HttpResponse.json({ ok: true }))),
    );
    const { result } = renderHook(() => {
      const forecast = useFatigueForecast({ enabled: true });
      return { forecast, rules: useFatigueRules({ onChanged: forecast.reload }) };
    });
    await waitFor(() => { expect(result.current.forecast.forecast).not.toBeNull(); expect(result.current.rules.enabled).toBe(true); });
    world.log.length = 0;
    await act(async () => { await result.current.rules.save("/team", { enabled: false }); });
    await waitFor(() => expect(world.log).toEqual(["GET forecast"]));
    refuse = true;
    world.log.length = 0;
    await act(async () => { await result.current.rules.save("/team", { enabled: true }); });
    expect(world.log).toEqual([]);
  });

  it("ID-43: er dagens valg slukket, gemmes intet for en rytter med program, heller ikke som fast valg", async () => {
    world.enabled = false;
    const { page } = await openPage();
    expect(page().choices.enabled).toBe(false);
    world.refuse = () => ({ status: 409, error: "feature_disabled" });
    let result;
    await act(async () => { result = await page().saves.savePlan("a", "training", "sprint", null); });
    expect(result).toEqual({ ok: false, error: "feature_disabled" });
    expect(world.log.filter((line) => line.startsWith("POST"))).toEqual([]);
  });

  it("kan valgene ikke hentes, virker knapperne, og rækken viser prognosens valg", async () => {
    world.readFails = true;
    world.choices = { a: { session: "sprint" } };
    const { page } = await openPage();
    expect(page().choices.enabled).toBe(true);
    expect(page().choiceFor("a")).toEqual({ session: "sprint" });
    world.readFails = false;
    await act(async () => { await page().saves.saveToday("a", { session: "rest" }); });
    expect(page().choiceFor("a")).toEqual({ session: "rest" });
  });

  it("et svar, der blev bedt om før trykket, lander aldrig oven på det", async () => {
    const { page } = await openPage();
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.get(`${API}/api/training/programs/day-overrides`, async () => {
      await held;
      return HttpResponse.json({ enabled: true, today: DAY, overrides: [], recent: [] });
    }, { once: true }));
    await act(async () => {
      const old = page().choices.reload();
      await page().saves.saveToday("a", { session: "sprint" });
      release();
      await old;
    });
    expect(page().choiceFor("a")).toEqual({ session: "sprint" });
  });

  it("ID-36 til ID-38: er serverens dag skiftet, afvises trykket for den gamle dag, og siden viser den nye", async () => {
    world.choices = { a: { session: "sprint" } };
    const { page } = await openPage();
    Object.assign(world, { date: NEXT_DAY, choices: {} });
    world.refuse = (write) => (write.date === NEXT_DAY ? null : { status: 400, error: "invalid_date" });
    let result;
    await act(async () => { result = await page().saves.saveToday("a", { session: "rest" }); });
    expect(result).toEqual({ ok: false, error: "invalid_date" });
    expect(bodies[0].date).toBe(DAY);
    expect(page().choices.date).toBe(NEXT_DAY);
    expect(page().choiceFor("a")).toBeNull();
    await act(async () => { await page().saves.saveToday("a", { session: "rest" }); });
    expect(bodies[1].date).toBe(NEXT_DAY);
  });

  it("ID-20 og ID-21: holdlinjen gemmer faste valg og dagens valg i ét svar, højst 60 ryttere ad gangen", async () => {
    world.choices = { x: { session: "rest" } };
    const { page } = await openPage();
    const many = Array.from({ length: 70 }, (_, i) => `p${i}`);
    let result;
    await act(async () => {
      result = await page().saves.saveTeam(
        [{ ids: ["x"], dayType: "training", session: "sprint", effort: "easy" }],
        [{ write: { session: "sprint", effort: "easy" }, ids: many.slice(0, 60) }, { write: { session: "sprint", effort: "easy" }, ids: many.slice(60) }],
      );
    });
    expect(result).toEqual({ applied: 71, failed: [] });
    expect(world.log).toEqual(["POST bulk x", "DELETE x", "PUT 60", "PUT 10", "GET forecast"]);
    expect(page().saves.teamBusy).toBe(false);
  });

  it("ID-22: fejler noget af holdlinjen, står de ryttere, intet blev gemt for, i svaret, og resten er gemt", async () => {
    const { page } = await openPage();
    world.refuse = (write) => (write.riderIds.includes("b") ? { status: 500, error: "failed" } : null);
    let result;
    await act(async () => {
      result = await page().saves.saveTeam([], [
        { write: { levelOnly: true, effort: "easy" }, ids: ["a"] }, { write: { session: "rest" }, ids: ["b"] },
      ]);
    });
    expect(result).toEqual({ applied: 1, failed: [{ riderId: "b", error: "failed" }] });
    expect(page().choiceFor("a")).toEqual({ session: null, effort: "easy" });
    expect(page().choiceFor("b")).toBeNull();
  });
});

// --- Knapperne på I dag -------------------------------------------------------------------------

const riders = [
  { id: "a", firstname: "Ada", lastname: "Pedersen", primary_type: "sprinter" },
  { id: "x", firstname: "Pieter", lastname: "Claes", primary_type: "cobbles" },
];
function today(over: Partial<TodayR5Props> = {}) {
  const spies = {
    onPlan: vi.fn(async () => true), onToday: vi.fn(async () => true), onClearPlan: vi.fn(async () => true),
    onTeam: vi.fn(async () => ({ failed: [] as string[] })),
  };
  const props = {
    riders, loading: false, phone: false, seasonYear: 2026, activeSeasonNumber: 6, today: new Date("2026-12-22T10:00:00Z"), todayWeekday: "tue",
    condition: {}, planFor: () => null, settledToday: null, settledGameDays: null, riderWeekPlans: { a: tempoWeek }, racingToday: {}, forecast: null,
    programAssigned: {}, programCatalog: [], groups: [], fatigueDays70: {}, smartDefaultFocus: { x: "endurance" }, trainedToday: false,
    savingIds: new Set<string>(), pendingChoices: new Map(), bulkApplying: false, justSaved: new Set<string>(), planError: null, runError: null,
    decisionRows: null, fatigueRules: null, assistantPanel: null, bulkMessage: null, effortLevels: true,
    todayChoices: { enabled: true, choices: new Map() },
    onPickSession: () => {}, onReset: async () => ({ ok: true }), onOpenPlan: () => {}, onOpenPrograms: () => {}, onEditFatigueRule: () => {},
    onOpenAssistant: () => {}, renderCard: () => null, ...spies, ...over,
  };
  return { ...renderUi(<TodayR5 r5={props as unknown as TodayR5Props} />), ...spies };
}
const row = (name: string) => screen.getAllByTestId("r5-row").find((el) => el.textContent?.includes(name)) as HTMLElement;

describe("#9173 trykkene på I dag", () => {
  it("ID-3: Let på en rytter med program er dagens niveau; det faste valg røres ikke", async () => {
    const { user, onToday, onPlan } = today();
    await user.click(within(row("Pedersen")).getByRole("button", { name: /Easy/ }));
    expect(onToday.mock.calls).toEqual([["a", { levelOnly: true, effort: "easy" }]]);
    expect(onPlan).not.toHaveBeenCalled();
  });

  it("ID-1 og ID-8: en træning fra listen er dagens valg, og Program i listen fører tilbage", async () => {
    const first = today();
    await first.user.selectOptions(within(row("Pedersen")).getByRole("combobox"), "sprint");
    expect(first.onToday.mock.calls).toEqual([["a", { session: "sprint" }]]);
    first.unmount();

    const chosen = today({ todayChoices: { enabled: true, choices: new Map([["a", { session: "sprint" }]]) } as never });
    expect(within(row("Pedersen")).getByRole("combobox")).toHaveValue("sprint");
    await chosen.user.selectOptions(within(row("Pedersen")).getByRole("combobox"), "program");
    expect(chosen.onToday.mock.calls).toEqual([["a", null]]);
  });

  it("ID-15: en rytter uden program gemmer sit faste valg som før", async () => {
    const { user, onToday, onPlan } = today();
    await user.click(within(row("Claes")).getByRole("button", { name: /Easy/ }));
    expect(onPlan).toHaveBeenCalledTimes(1);
    expect(onPlan.mock.calls[0].slice(0, 3)).toEqual(["x", "training", "endurance"]);
    expect(onToday).not.toHaveBeenCalled();
  });

  it("ID-16: uden program huskes træningen hen over Hvile, også når der kun trykkes på en indsats", async () => {
    const { user, onToday, onPlan } = today({ planFor: () => ({ focus: "sprint", intensity: "rest" }) as never });
    await user.click(within(row("Claes")).getByRole("button", { name: /Hard/ }));
    expect(onPlan.mock.calls).toEqual([["x", "training", "sprint", "hard"]]);
    expect(onToday).not.toHaveBeenCalled();
  });

  // Pieter Claes har intet program. Hans faste valg er udholdenhed, og for i dag har han et ældre "Kun denne dag"-valg.
  const onlyThisDay = (choice: Record<string, unknown>, over: Partial<TodayR5Props> = {}) => today({
    planFor: () => ({ focus: "endurance", intensity: "easy" }) as never,
    todayChoices: { enabled: true, choices: new Map([["x", choice]]) } as never, ...over,
  });

  it("ID-16: uden program, men med et valg kun for i dag, ændrer Hvile, Let og Hård netop det valg; træningen og det faste valg står", async () => {
    const sent: unknown[] = [];
    for (const [choice, button] of [
      [{ session: "tempo" }, /Easy/], [{ session: "tempo" }, /Rest/], [{ session: "rest", trainingBeforeRest: "tempo" }, /Hard/],
    ] as const) {
      const { user, onToday, onPlan, unmount } = onlyThisDay(choice);
      await user.click(within(row("Claes")).getByRole("button", { name: button }));
      sent.push(...onToday.mock.calls);
      expect(onPlan).not.toHaveBeenCalled();
      unmount();
    }
    expect(sent).toEqual([["x", { levelOnly: true, effort: "easy" }], ["x", { session: "rest" }], ["x", { levelOnly: true, effort: "hard" }]]);
  });

  it("ID-17 og ID-19: vælges en ny træning, er den hans faste valg, og Let i næste øjeblik gælder den", async () => {
    const { user, onToday, onPlan } = onlyThisDay({ session: "tempo" });
    await user.selectOptions(within(row("Claes")).getByRole("combobox"), "sprint");
    await user.click(within(row("Claes")).getByRole("button", { name: /Easy/ }));
    expect(onPlan.mock.calls).toEqual([["x", "training", "sprint", "normal"], ["x", "training", "sprint", "easy"]]);
    expect(onToday).not.toHaveBeenCalled();
  });

  it("ID-21: holdlinjens Let uden en træning beholder træningen i et valg kun for i dag; en valgt træning bliver det faste valg", async () => {
    const onTeam = vi.fn(async () => ({ failed: [] as string[] }));
    const { user } = onlyThisDay({ session: "tempo" }, { onTeam });
    const line = within(screen.getByTestId("r5-team-line"));
    await user.click(line.getByRole("button", { name: /Easy/ }));
    await user.selectOptions(line.getByRole("combobox"), "sprint");
    await user.click(line.getByRole("button", { name: /Easy/ }));
    expect(onTeam.mock.calls).toEqual([
      [{ plans: [], today: [{ write: { levelOnly: true, effort: "easy" }, ids: ["a", "x"] }] }],
      [{ plans: [{ choice: "sprint", ids: ["x"], effort: "easy" }], today: [{ write: { session: "sprint", effort: "easy" }, ids: ["a"] }] }],
    ]);
  });

  it("ID-20: er en rytter uden program skadet hele dagen, gemmer holdlinjen hans faste valg som før", async () => {
    const onTeam = vi.fn(async () => ({ failed: [] as string[] }));
    const { user } = onlyThisDay({ session: "tempo" }, { onTeam, condition: { x: { injured_until: "2026-12-30" } } as never });
    await user.click(within(screen.getByTestId("r5-team-line")).getByRole("button", { name: /Easy/ }));
    expect(onTeam.mock.calls).toEqual([[{
      plans: [{ choice: "endurance", ids: ["x"], effort: "easy" }], today: [{ write: { levelOnly: true, effort: "easy" }, ids: ["a"] }],
    }]]);
  });

  it("ID-42: kan trykket ikke gemmes, siger rækken det, og der står aldrig Gemt", () => {
    const saved = { justSaved: new Set(["a"]), todayChoices: { enabled: true, choices: new Map([["a", { session: "sprint" }]]) } as never };
    const { unmount } = today(saved);
    expect(within(row("Pedersen")).getByTestId("r5-saved")).toBeInTheDocument();
    unmount();
    today({ ...saved, planError: { riderId: "a", error: "train_now_lock_check_failed" } });
    expect(within(row("Pedersen")).getByRole("alert")).not.toBeEmptyDOMElement();
    expect(within(row("Pedersen")).queryByTestId("r5-saved")).not.toBeInTheDocument();
  });

  it("ID-20 og ID-22: holdlinjen sender begge slags i ét tryk, og kun de ryttere, der ikke blev gemt, står markeret", async () => {
    const onTeam = vi.fn(async () => ({ failed: ["a"] }));
    const { user } = today({ onTeam });
    for (const name of ["Pedersen", "Claes"]) await user.click(within(row(name)).getByRole("checkbox"));
    await user.click(within(screen.getByTestId("r5-team-line")).getByRole("button", { name: /Easy/ }));
    expect(onTeam.mock.calls).toEqual([[{
      plans: [{ choice: "endurance", ids: ["x"], effort: "easy" }], today: [{ write: { levelOnly: true, effort: "easy" }, ids: ["a"] }],
    }]]);
    expect(within(row("Pedersen")).getByRole("checkbox")).toBeChecked();
    expect(within(row("Claes")).getByRole("checkbox")).not.toBeChecked();
  });
});

describe("#9173 valgpanelet og boksen over listen", () => {
  const Panel = FocusPanel as unknown as ComponentType<Record<string, unknown>>; // panelet er endnu .jsx uden typer
  it("ID-45: en rytter med eget program har ingen plan at fjerne i valgpanelet", () => {
    const panel = (onClear: (() => void) | null) => renderUi(
      <Panel open onClose={() => {}} rider={riders[0]} focus="tempo" intensity="normal" onSave={() => {}} onClear={onClear} />);
    const { unmount } = panel(() => {});
    expect(screen.getByRole("button", { name: "Remove plan" })).toBeInTheDocument();
    unmount();
    panel(null);
    expect(screen.queryByRole("button", { name: "Remove plan" })).not.toBeInTheDocument();
  });

  it("boksen samler ens linjer, viser kun det, noget andet tog, og kan vise et valg om kun indsatsen", () => {
    const team = [...riders, { id: "b", firstname: "Marco", lastname: "Bellini" }];
    const raced = { session: null, effort: "easy" as const, outcome: "race" as const, some: true };
    renderUi(<DayOverrideTodayNotes riders={team} sessionLabel={(s) => s} dateLabel={(d) => d}
      todayRiders={{ a: { dateOverride: raced }, b: { dateOverride: raced }, x: { dateOverride: { session: "sprint", outcome: "trained", some: false } }, other: { dateOverride: raced } }}
      recent={[{ date: "2026-12-21", riderId: "x", session: null, effort: "hard", outcome: "injured", some: false }]} />);
    const lines = screen.getAllByTestId("r5-day-override-outcome").map((el) => el.textContent);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Ada Pedersen, Marco BelliniEasy/);
    expect(lines[1]).toMatch(/^Pieter ClaesHard/);
  });
});
