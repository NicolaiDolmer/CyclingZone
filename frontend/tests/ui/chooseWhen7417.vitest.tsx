import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { createTestI18n } from "./support/i18n.ts";
import { PHONE, setViewport } from "./support/viewport.ts";
import tactics from "../../public/locales/en/tactics.json";
import da from "../../public/locales/da/tactics.json";
import es from "../../public/locales/es/tactics.json";
import fr from "../../public/locales/fr/tactics.json";
import nl from "../../public/locales/nl/tactics.json";
import races from "../../public/locales/en/races.json";
import RaceTacticsTab from "../../src/components/race/RaceTacticsTab.jsx";
import { TacticsLayoutContext, TacticsRouteContext } from "../../src/components/tactics/tacticsLayout.ts";
import { apiFetch } from "../../src/lib/apiFetch.ts";
import { fetchPlayerFeatureFlags } from "../../src/lib/playerFeatureFlags.js";

vi.mock("../../src/lib/consent.jsx", () => ({ useConsent: () => ({ hasConsent: () => false }) }));
vi.mock("../../src/components/rider/ChampionJersey.tsx", () => ({ default: () => null }));
vi.mock("../../src/components/rider/TalentMark.tsx", () => ({ default: () => null }));
vi.mock("../../src/lib/apiFetch.ts", () => ({ apiFetch: vi.fn() }));
vi.mock("../../src/lib/playerFeatureFlags.js", () => ({ fetchPlayerFeatureFlags: vi.fn() }));
vi.mock("../../src/lib/supabase.ts", () => ({
  authHeaders: async () => ({}),
  supabase: { auth: { onAuthStateChange: vi.fn() }, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { engine_rules_revision: "s5_profiles_v3", stages_completed: 0 } }) }) }) }) },
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-24T09:00:00Z"));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { vi.useRealTimers(); });

const profile = {
  profile_type: "high_mountain", distance_km: 150,
  climbs: [
    { name: "Mont A", crest_km: 35, category: "1" },
    { name: "Col B", crest_km: 80.11, category: "3" },
    { name: "Col B", crest_km: 80.12, category: "3" },
    { name: null, crest_km: 110, category: "HC" },
  ],
};
const riders = [
  { rider_id: "r1", name: "Ada Pedersen", race_role: "captain" },
  { rider_id: "r2", name: "Mikkel Hansen", race_role: "helper" },
  { rider_id: "r3", name: "Pavel Novak", race_role: "hunter" },
];
const node = (selector: string) => {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(selector);
  return found;
};
const orders = (id = "r1") => within(node(`[data-tactics-orders="${id}"]`));
const toggle = (id = "r1") => orders(id).getAllByRole("button", { name: /^Choose when:/ })[0];
const save = () => screen.getAllByRole("button", { name: "Save stage 1" })[0];
const place = (i: number) => node(`[data-when-place="kom:${i}"]`);

async function open(on = true, language = "en", places?: Record<string, unknown>) {
  const i18n = createTestI18n();
  const words = { en: tactics, da, es, fr, nl }[language]!;
  i18n.addResourceBundle(language, "tactics", words);
  i18n.addResourceBundle("en", "races", races);
  await i18n.changeLanguage(language);
  const user = userEvent.setup();
  const writes: unknown[] = [];
  const dirty = vi.fn();
  vi.mocked(fetchPlayerFeatureFlags).mockResolvedValue({ tactics_ready_7864: true, choose_when_7417: on });
  const stages = [1, 2, 3].map(stage_number => ({ stage_number, locked: false }));
  const common = { riders, stage_count: 3, stages_completed: 0 };
  const team = { ...common, stages, stage_plan_enabled: true, atomic_stage_save: true, ...(places ? { choose_when_7417: places } : {}), orders: [{
    stage_number: 1, breakaway_stance: "let_go", riders: [
      { rider_id: "r1", plan: [{ task: "stay_sheltered" }] },
      { rider_id: "r2", plan: [{ task: "stay_sheltered" }, { task: "tempo", from: { at: "kom", kom_index: 0 } }, { task: "ride_in", from: { at: "final_km" } }] },
      { rider_id: "r3", plan: [{ task: "breakaway" }, { task: "stay_sheltered", from: { at: "kom", kom_index: 3 } }] },
    ],
  }] };
  vi.mocked(apiFetch).mockImplementation(async (url, opts) => {
    if (opts?.method === "PUT") writes.push(JSON.parse(String(opts.body)));
    return { ok: true, data: String(url).endsWith("stage-roles") ? { ...common, enabled: true, intention_enabled: true, overrides: [] } : team } as Awaited<ReturnType<typeof apiFetch>>;
  });
  render(<I18nextProvider i18n={i18n}><MemoryRouter>
    <TacticsLayoutContext.Provider value="v6c"><TacticsRouteContext.Provider value={null}>
      <RaceTacticsTab raceId="race" showOrders profileByStage={{ 1: profile, 2: profile, 3: profile }} onDirtyChange={dirty} />
    </TacticsRouteContext.Provider></TacticsLayoutContext.Provider>
  </MemoryRouter></I18nextProvider>);
  await user.click(await screen.findByRole("button", { name: words.panel.allOrders }, { timeout: 5000 }));
  return { user, writes, dirty };
}

it("off keeps shared headings, the old copy controls and a clean draft", async () => {
  const { dirty, user } = await open(false);
  expect(document.querySelector("[data-when-toggle]")).toBeNull();
  expect(screen.queryByText(tactics.when7417.local)).toBeNull();
  expect(orders().getByText("To Mont A")).toBeVisible();
  expect(orders("r3").getByText("To Mont A")).toBeVisible();
  expect(within(node("[data-tactics-phone]")).getAllByText("To Mont A")).toHaveLength(1);
  expect(screen.getByText("Copy to stage 2")).toBeVisible();
  expect(save()).toBeDisabled();
  expect(dirty).toHaveBeenLastCalledWith(false);
  await user.click(screen.getByTestId("team-plan-save"));
  expect(screen.getByTestId("team-plan-same-type")).toHaveAccessibleName("Copy to stages 2, 3");
  expect(document.querySelector("[data-when-toggle]")).toBeNull();
});

it.each([
  ["da", da],
  ["es", es],
  ["fr", fr],
  ["nl", nl],
] as const)("uses local distances and category names in %s", async (language, words) => {
  const { user } = await open(true, language);
  await user.click(node("[data-tactics-orders=r1] [data-when-toggle]"));
  expect(place(1)).toHaveTextContent(/km 80,11 · .*69,89\s+km/);
  expect(place(1)).toHaveAccessibleName(/69,89\s+km/);
  expect(place(3)).toHaveTextContent(words.when7417.highest);
  const list = node("[data-when-place]").closest("ul");
  expect(list).not.toHaveTextContent(/\bHC\b|[–—]/);
  expect(list).toHaveTextContent(words.orders.lastTen);
});

it("opens outside the orders row, keeps blocked reasons and returns keyboard focus", async () => {
  const { user } = await open();
  const button = toggle("r2");
  button.focus();
  await user.keyboard("{Enter}");
  const dialog = await screen.findByRole("dialog", { name: /Where does he switch task/ });
  expect(node("[data-tactics-orders=r2]")).not.toContainElement(dialog);
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(place(0)).toHaveAttribute("aria-pressed", "true");
  const blocked = node("[data-when-place=final_km]");
  expect(blocked).toHaveAttribute("aria-disabled", "true");
  expect(blocked).toHaveTextContent(tactics.when7417.noRoom);
  await user.click(blocked);
  expect(dialog).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(button).toHaveFocus());
  expect(dialog).not.toBeInTheDocument();
});

it("on the phone Escape closes only the place sheet and the rider keeps focus", async () => {
  setViewport(PHONE);
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: "Open orders for Ada Pedersen" }));
  const rider = screen.getByTestId("tactics-phone-rider-sheet");
  const button = within(rider).getAllByRole("button", { name: /^Choose when:/ })[0];
  await user.click(button);
  const dialog = await screen.findByRole("dialog", { name: /Where does he switch task/ });
  expect(rider).not.toContainElement(dialog);
  expect(within(dialog).getByRole("button", { name: "Close" })).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(button).toHaveFocus());
  expect(rider).toBeVisible();
  expect(dialog).not.toBeInTheDocument();
});

it("shows shared phone headings once and keeps each rider's exception", async () => {
  await open();
  const phone = within(node("[data-tactics-phone]"));
  const visible = { selector: "span:not(.sr-only)" };
  expect(phone.getAllByText(tactics.orders.toLastTen, visible)).toHaveLength(1);
  expect(phone.getAllByText("To Mont A", visible)).toHaveLength(1);
  expect(node("[data-tactics-phone-orders=r1] .sr-only")).toHaveTextContent("To Mont A");
  expect(node("[data-tactics-phone-orders=r3]")).toHaveTextContent(/highest category, 40 km to go/i);
});

it("keeps the small category numbers above 4.5:1 in both themes", async () => {
  const { user } = await open();
  await user.click(toggle());
  const css = readFileSync("src/index.css", "utf8");
  function luminance(channels: number[]) {
    const [r, g, b] = channels.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const themes = [...css.matchAll(/--on-accent:\s*#([\da-f]{6})/gi)];
  expect(themes.length).toBeGreaterThanOrEqual(2);
  for (const [i, grade] of [[0, 4], [1, 3]]) {
    const badge = within(place(i)).getByText(i === 0 ? "1" : "3");
    expect(badge.getAttribute("style")).toContain(`--climb-grad-${grade}`);
    const rgb = css.split(`--climb-grad-${grade}:`)[1].split(";")[0].trim().split(/\s+/).map(Number);
    for (const [, hex] of themes) {
      const ink = badge.classList.contains("text-white") ? "ffffff" : hex;
      if (ink === hex) expect(badge).toHaveClass("text-cz-on-accent");
      const a = luminance(rgb), b = luminance(ink.match(/../g)!.map(x => parseInt(x, 16)));
      expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  }
});

it("keeps precise accessible names both in the list and after the choice", async () => {
  const { user } = await open();
  await user.click(toggle());
  expect(place(1)).toHaveAccessibleName(/Col B.*km 80\.11 · 69\.89 km to go/);
  expect(place(2)).toHaveAccessibleName(/Col B.*km 80\.12 · 69\.88 km to go/);
  expect(place(3)).toHaveAccessibleName(/highest category.*km 110 · 40 km to go/i);
  expect(place(3)).not.toHaveTextContent(/\bHC\b/);
  await user.click(place(2));
  await waitFor(() => expect(toggle()).toHaveFocus());
  expect(toggle()).toHaveAccessibleName(/Col B, 69\.88 km to go/);
});

async function changeTaskAfterPlace(user: ReturnType<typeof userEvent.setup>) {
  await user.click(orders().getByRole("button", { name: "To the last 10 km: Ada Pedersen" }));
  await user.click(screen.getByRole("menuitemradio", { name: /^Follow the moves/ }));
}

it("keeps an equal-task place local and saves it when the task changes", async () => {
  const { user, dirty, writes } = await open();
  expect(save()).toBeDisabled();
  await user.click(toggle());
  await user.click(place(1));
  expect(toggle()).toHaveAccessibleName(/69\.89 km to go/);
  expect(save()).toBeDisabled();
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(orders().getByText(tactics.when7417.local)).toBeVisible();
  expect(orders("r2").queryByText(tactics.when7417.local)).toBeNull();
  expect(screen.queryByRole("button", { name: "Discard tactics" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(writes).toEqual([]);

  await changeTaskAfterPlace(user);
  expect(save()).toBeEnabled();
  expect(dirty).toHaveBeenLastCalledWith(true);
  expect(orders().queryByText(tactics.when7417.local)).toBeNull();
  await user.click(save());
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ riders: expect.arrayContaining([
    expect.objectContaining({ rider_id: "r1", plan: expect.arrayContaining([
      { task: "follow_moves", from: { at: "kom", kom_index: 1 } },
    ]) }),
  ]) });
  expect(save()).toBeDisabled();
});

it("discards the task and its chosen place together", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  const { user, dirty, writes } = await open();
  await user.click(toggle());
  await user.click(place(1));
  await changeTaskAfterPlace(user);
  await user.click(screen.getByRole("button", { name: "Discard tactics" }));
  expect(toggle()).toHaveAccessibleName(/Mont A/);
  expect(save()).toBeDisabled();
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(orders().queryByText(tactics.when7417.local)).toBeNull();
  expect(writes).toEqual([]);
  clock.mockReturnValue(2000);
  await user.click(within(screen.getByTestId("tactics-discard")).getByRole("button", { name: "Undo" }));
  expect(toggle()).toHaveAccessibleName(/69\.89 km to go/);
  expect(save()).toBeEnabled();
});

it("distinguishes copying without switches from rebuilding the team plan per stage", async () => {
  const { user } = await open();
  expect(screen.getByRole("button", { name: "Copy to stage 2 without rider plans" })).toBeVisible();
  await user.click(screen.getByTestId("team-plan-save"));
  expect(screen.getByTestId("team-plan-same-type")).toHaveAccessibleName("Build a team plan for each stage (2, 3)");
});

it("copies the stance but no route plan and names even a single rebuild separately", async () => {
  const { user, writes } = await open();
  await user.click(screen.getByRole("button", { name: "Copy to stage 2 without rider plans" }));
  await user.click(save());
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ breakaway_stance: "let_go" });
  expect(JSON.stringify(writes[0])).not.toContain('"plan"');
  await user.click(screen.getByTestId("team-plan-save"));
  expect(screen.getByTestId("team-plan-same-type")).toHaveAccessibleName("Build a team plan for stage 3");
});

it("returning to the original place clears the note", async () => {
  const { user, dirty } = await open();
  await user.click(toggle());
  await user.click(place(2));
  expect(save()).toBeDisabled();
  expect(orders().getByText(tactics.when7417.local)).toBeVisible();
  await user.click(toggle());
  await user.click(place(0));
  expect(save()).toBeDisabled();
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(orders().queryByText(tactics.when7417.local)).toBeNull();
  expect(screen.queryByRole("button", { name: "Discard tactics" })).toBeNull();
});

it("sends a real switch at the selected summit, leaving other riders alone", async () => {
  const { user, writes } = await open();
  await user.click(toggle("r2"));
  await user.click(place(2));
  await user.click(save());
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ riders: expect.arrayContaining([
    expect.objectContaining({ rider_id: "r1", plan: [{ task: "stay_sheltered" }] }),
    expect.objectContaining({ rider_id: "r2", plan: [
      { task: "stay_sheltered" }, { task: "tempo", from: { at: "kom", kom_index: 2 } }, { task: "ride_in", from: { at: "final_km" } },
    ] }),
  ]) });
  expect(save()).toBeDisabled();
});

// Ejerens krav: en rytter uden egne valg får samme plan, om kontakten er slukket eller tændt.
it("the same edit saves the same plans off and on when nobody chose a place", async () => {
  const places = { 1: [{ at: "kom", kom_index: 0, km: 35 }, { at: "kom", kom_index: 1, km: 80.11 }, { at: "kom", kom_index: 2, km: 80.12 }, { at: "kom", kom_index: 3, km: 110 }, { at: "final_km", km: 140 }] };
  const saved: unknown[] = [];
  for (const on of [false, true]) {
    const { user, writes } = await open(on, "en", places);
    expect(save()).toBeDisabled();
    await user.click(orders("r2").getAllByRole("button", { name: /: Mikkel Hansen$/ }).find((b) => !b.hasAttribute("data-when-toggle"))!);
    await user.click(screen.getByRole("menuitemradio", { name: /^Keep the leader up front/ }));
    await user.click(save());
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ riders: expect.arrayContaining([
      expect.objectContaining({ rider_id: "r1", plan: [{ task: "stay_sheltered" }] }),
      expect.objectContaining({ rider_id: "r3", plan: [{ task: "breakaway" }, { task: "stay_sheltered", from: { at: "kom", kom_index: 3 } }] }),
    ]) });
    saved.push(writes[0]);
    cleanup();
  }
  expect(saved[1]).toEqual(saved[0]);
});
