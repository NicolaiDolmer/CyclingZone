// #9181: menuens top læser med på reservationen for at vide, om saldoens form er endelig. Den må aldrig
// ødelægge den genhentning, et bud udløser: så stod hele saldoen der, selv om pengene var bundet.
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { renderUi } from "./support/render.tsx";

const server = vi.hoisted(() => ({ reserved: 300, reads: 0 }));

vi.mock("../../src/lib/supabase.ts", () => {
  const session = { access_token: "t", user: { id: "user-1" } };
  const team = { select: () => team, eq: () => team, abortSignal: () => team, maybeSingle: async () => ({ data: { id: "team-1", balance: 1000 }, error: null }) };
  return { supabase: { from: () => team, auth: { getSession: async () => ({ data: { session }, error: null }), onAuthStateChange: () => ({ data: {} }) } } };
});
vi.mock("../../src/lib/availableBalance.js", async (original) => ({
  ...await original<Record<string, unknown>>(),
  fetchReservedBalance: async () => { server.reads += 1; return server.reserved; },
}));

async function settle() {
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 40)); });
}

beforeEach(() => { vi.resetModules(); Object.assign(server, { reserved: 300, reads: 0 }); });

it("et bud genhenter det bundne beløb, også når kun menuens top lige er tegnet igen", async () => {
  const { refreshMarketBalance, useMarketBalance, useMarketBalanceSettled } = await import("../../src/data/marketBalance.ts");
  const Top = ({ shown }: { shown: ReturnType<typeof useMarketBalance> }) => {
    const [, redraw] = useState(0);
    return <button type="button" onClick={() => redraw((n) => n + 1)}>{useMarketBalanceSettled(shown) ? "endelig" : "venter"}</button>;
  };
  const Menu = () => { const shown = useMarketBalance(); return <><p data-testid="saldo">{shown?.mode} {shown?.value}</p><Top shown={shown} /></>; };
  renderUi(<Menu />);
  await settle();
  expect(screen.getByTestId("saldo").textContent).toBe("available 700");

  fireEvent.click(screen.getByRole("button", { name: "endelig" }));
  server.reserved = 900;
  await act(async () => { refreshMarketBalance(); });
  await settle();
  expect(server.reads).toBe(2);
  expect(screen.getByTestId("saldo").textContent).toBe("available 100");
});
