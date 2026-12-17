// #9085 · Gemte filtre (components/filters/SavedFilters.tsx, #9116) mod et
// beskrevet netværk: abonnementet slås op i Supabase, listen bor på kontoen
// (GET/POST/DELETE /api/me/saved-filters). Svarene følger backendens
// former (backend/lib/userSavedFilters.js).
//
// Listen er et modul-lager, der deles af alle sider. Hver prøve bruger derfor
// sin egen spiller (userId), så en prøves liste aldrig ses i den næste.
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import SavedFilters from "../../src/components/filters/SavedFilters.tsx";
import type { FilterValues } from "../../src/lib/savedFilters.ts";
import { en } from "./support/i18n.ts";
import { renderUi } from "./support/render.tsx";
import { API, DB, server } from "./support/server.ts";

vi.mock("../../src/lib/supabase.ts", async (original) =>
  (await import("./support/session.ts")).signedIn(await original()));

const t = en.pro.savedFilters;
const LIST = `${API}/api/me/saved-filters`;
const DEFAULTS: FilterValues = { q: "", sort: "value", rider_type: "", u25: false };
// Lageret husker slettede id'er, så længe siden lever (#9139), og id'er er
// UUID'er i appen. Hver prøve får derfor sine egne id'er.
let idSeq = 0;
const uuid = () => `0b6f3c1e-0000-4000-8000-${String(++idSeq).padStart(12, "0")}`;
let CLIMBERS = { id: "", name: "Climbers", filters: { rider_type: "climber" } as FilterValues };
let YOUNG = { id: "", name: "Young", filters: { u25: true } as FilterValues };
beforeEach(() => {
  CLIMBERS = { ...CLIMBERS, id: uuid() };
  YOUNG = { ...YOUNG, id: uuid() };
});
// AGENTS 16: prøverne læser aldrig vægur-tiden. Pro afgøres af abonnementets
// periodeslut mod "nu", så "nu" er fast her, og slutdatoen regnes ud fra det.
// Kun Date fryses; setTimeout m.fl. kører som normalt.
const NOW = new Date("2026-06-01T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const at = (offsetDays: number) => new Date(NOW.getTime() + offsetDays * DAY).toISOString();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});
const PRO = { status: "active", current_period_end: at(30), is_founder: false, last_event_at: null };
/** Periodeslut for 4 dage siden: forbi respitten på 3 dage, så ikke længere Pro. */
const LAPSED = { ...PRO, current_period_end: at(-4) };

let userSeq = 0; // én ny spiller pr. tegnet side

function supabaseRows({ subscription = PRO as object | null, subscriptionFails = false } = {}) {
  server.use(
    http.get(`${DB}/rest/v1/teams`, () => HttpResponse.json([{ id: "team-1" }])),
    http.get(`${DB}/rest/v1/subscriptions`, () =>
      subscriptionFails
        ? HttpResponse.json({ message: "boom", code: "XX000" }, { status: 500 })
        : HttpResponse.json(subscription ? [subscription] : []),
    ),
  );
}

function accountList(initial: object[]) {
  const items = [...initial];
  const requests: { method: string; url: string; body: unknown }[] = [];
  server.use(
    http.get(LIST, () => HttpResponse.json({ available: true, filters: items })),
    http.post(LIST, async ({ request }) => {
      const body = (await request.json()) as { name: string; filters: FilterValues };
      requests.push({ method: "POST", url: request.url, body });
      if (items.some((f) => (f as { name: string }).name.toLowerCase() === body.name.toLowerCase())) {
        return HttpResponse.json({ errorCode: "saved_filter_duplicate" }, { status: 409 });
      }
      const item = { id: uuid(), name: body.name, filters: body.filters };
      items.unshift(item);
      return HttpResponse.json({ ok: true, item }, { status: 201 });
    }),
  );
  return { items, requests };
}

function Page({ start = DEFAULTS, onApply, userId: givenUserId }: { start?: FilterValues; onApply?: (f: FilterValues) => void; userId?: string }) {
  const [filters, setFilters] = useState<FilterValues>(start);
  const [ownUserId] = useState(() => `user-${++userSeq}`);
  const userId = givenUserId ?? ownUserId;
  return (
    <SavedFilters
      filters={filters}
      defaults={DEFAULTS}
      userId={userId}
      teamId="team-1"
      onApply={(next) => { onApply?.(next); setFilters({ ...DEFAULTS, ...next }); }}
    />
  );
}

describe("SavedFilters: gratis spiller", () => {
  it("én låst chip, der åbner et vindue med 'See Pro' og 'Not now'", async () => {
    supabaseRows({ subscription: null });
    const { user } = renderUi(<Page />);

    await user.click(await screen.findByRole("button", { name: t.lockedChip }));
    const dialog = screen.getByRole("dialog", { name: t.title });
    expect(dialog).toHaveTextContent(t.upsellSheet);
    expect(within(dialog).getByRole("link", { name: t.seePro })).toHaveAttribute("href", "/pro?benefit=filters");

    await user.click(within(dialog).getByRole("button", { name: t.notNow }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByTestId("saved-filters")).not.toBeInTheDocument();
  });

  it("udløbet abonnement (periodeslut forbi respitten): låst chip, ingen gemte filtre", async () => {
    supabaseRows({ subscription: LAPSED });
    accountList([CLIMBERS]);
    renderUi(<Page />);

    expect(await screen.findByRole("button", { name: t.lockedChip })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Climbers" })).not.toBeInTheDocument();
  });
});

describe("SavedFilters: Pro", () => {
  it("kontoens filtre som chips; et tryk sætter filtret og markerer chippen", async () => {
    supabaseRows();
    accountList([CLIMBERS, YOUNG]);
    const onApply = vi.fn();
    const { user } = renderUi(<Page onApply={onApply} />);

    const climbers = await screen.findByRole("button", { name: "Climbers" });
    expect(climbers).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText(t.savedOnAccount)).toBeInTheDocument();

    await user.click(climbers);
    expect(onApply).toHaveBeenCalledWith({ rider_type: "climber" });
    expect(screen.getByRole("button", { name: "Climbers" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Young" })).toHaveAttribute("aria-pressed", "false");
  });

  it("gem: kun afvigelser fra standarden sendes, og den nye chip står forrest", async () => {
    supabaseRows();
    const { requests } = accountList([YOUNG]);
    const { user } = renderUi(<Page start={{ ...DEFAULTS, rider_type: "sprinter", q: "" }} />);

    await user.click(await screen.findByRole("button", { name: t.save }));
    await user.type(screen.getByRole("textbox", { name: t.namePlaceholder }), "Sprinters{Enter}");

    const chip = await screen.findByRole("button", { name: "Sprinters" });
    expect(requests).toEqual([{ method: "POST", url: LIST, body: { name: "Sprinters", filters: { rider_type: "sprinter" } } }]);
    expect(chip).toHaveAttribute("aria-pressed", "true");
    const names = screen.getAllByRole("button", { pressed: false }).concat(chip).map((b) => b.textContent);
    expect(names).toContain("Young");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("et navn der findes: fejl vises, Save er slået fra, og intet sendes", async () => {
    supabaseRows();
    const { requests } = accountList([YOUNG]);
    const { user } = renderUi(<Page />);

    await user.click(await screen.findByRole("button", { name: t.save }));
    const input = screen.getByRole("textbox", { name: t.namePlaceholder });
    await user.type(input, "young");

    expect(screen.getByRole("status")).toHaveTextContent(t.duplicate);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: t.saveConfirm })).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(requests).toHaveLength(0);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("slet: chippen forsvinder, og serveren får sletningen", async () => {
    supabaseRows();
    accountList([CLIMBERS, YOUNG]);
    const deleted: string[] = [];
    server.use(http.delete(`${LIST}/:id`, ({ params }) => { deleted.push(String(params.id)); return HttpResponse.json({ ok: true, deleted: true }); }));
    const { user } = renderUi(<Page />);

    await user.click(await screen.findByRole("button", { name: "Remove Climbers" }));
    await waitFor(() => expect(deleted).toEqual([CLIMBERS.id]));
    expect(screen.queryByRole("button", { name: "Climbers" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Young" })).toBeInTheDocument();
  });

  it("slet fejler på serveren: chippen kommer tilbage på sin plads", async () => {
    supabaseRows();
    accountList([CLIMBERS, YOUNG]);
    server.use(http.delete(`${LIST}/:id`, () => HttpResponse.json({ errorCode: "saved_filters_write_failed" }, { status: 500 })));
    const { user } = renderUi(<Page />);

    await user.click(await screen.findByRole("button", { name: "Remove Climbers" }));
    expect(await screen.findByRole("button", { name: "Climbers" })).toBeInTheDocument();
    const chips = screen.getAllByRole("button", { pressed: false }).map((b) => b.textContent);
    expect(chips).toEqual(["Climbers", "Young"]);
  });

  it("slet fejler: filtret er der stadig, når listen hentes igen senere", async () => {
    supabaseRows();
    accountList([CLIMBERS, YOUNG]);
    server.use(http.delete(`${LIST}/:id`, () => HttpResponse.json({ errorCode: "saved_filters_write_failed" }, { status: 500 })));
    const first = `user-${++userSeq}`;
    const other = `user-${++userSeq}`;
    const { user, rerender } = renderUi(<Page userId={first} />);

    await user.click(await screen.findByRole("button", { name: "Remove Climbers" }));
    expect(await screen.findByRole("button", { name: "Climbers" })).toBeInTheDocument();

    // Et skift af bruger og tilbage henter listen forfra fra serveren.
    rerender(<Page userId={other} />);
    rerender(<Page userId={first} />);
    await waitFor(() =>
      expect(screen.getAllByRole("button", { pressed: false }).map((b) => b.textContent)).toEqual(["Climbers", "Young"]));
  });

  it("abonnementet kan ikke slås op: besked og 'Try again', der henter igen", async () => {
    supabaseRows({ subscriptionFails: true });
    accountList([CLIMBERS]);
    const { user } = renderUi(<Page />);

    expect(await screen.findByText(t.statusError)).toBeVisible();
    expect(screen.queryByRole("button", { name: t.lockedChip })).not.toBeInTheDocument();

    supabaseRows();
    await user.click(screen.getByRole("button", { name: t.retry }));
    expect(await screen.findByRole("button", { name: "Climbers" })).toBeInTheDocument();
    expect(screen.queryByText(t.statusError)).not.toBeInTheDocument();
  });
});
