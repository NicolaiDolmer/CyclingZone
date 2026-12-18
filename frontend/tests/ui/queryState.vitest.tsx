// #6494 trin 1 + #9082 · QueryState: indlæsning, fejl og tom for én læsning fra datalaget
// efter sideskabelonerne. Altid en vej videre: "Try again" og "Go back".
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { Route, Routes } from "react-router";
import QueryState from "../../src/components/ui/QueryState.tsx";
import { DataError } from "../../src/data/apiQuery.ts";
import { en } from "./support/i18n.ts";
import { renderUi } from "./support/render.tsx";

type Rows = string[];
const show = (rows: Rows) => <ul>{rows.map((row) => <li key={row}>{row}</li>)}</ul>;

describe("QueryState", () => {
  it("viser skelet, mens der intet svar er", () => {
    const { container } = renderUi(<QueryState<Rows> query={{ data: undefined, error: null, refetch: vi.fn() }}>{show}</QueryState>);
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("fejl uden data: siger hvad der er sikkert og har både 'Try again' og 'Go back'", async () => {
    const refetch = vi.fn();
    const { user } = renderUi(
      <Routes>
        <Route path="/" element={<p>Home</p>} />
        <Route path="/inbox" element={<QueryState<Rows> query={{ data: undefined, error: new DataError("http", 500), refetch }} backTo="/">{show}</QueryState>} />
      </Routes>,
      { route: "/inbox" },
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(en.errors.dataState.title);
    expect(alert).toHaveTextContent(en.errors.dataState.description);
    await user.click(screen.getByRole("button", { name: en.errors.dataState.retry }));
    expect(refetch).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: en.errors.dataState.back }));
    expect(screen.getByText("Home")).toBeInTheDocument();
  });

  it("netværksfejl får sin egen forklaring", () => {
    renderUi(<QueryState<Rows> query={{ data: undefined, error: new DataError("network"), refetch: vi.fn() }}>{show}</QueryState>);
    expect(screen.getByRole("alert")).toHaveTextContent(en.errors.dataState.network);
  });

  it("429 uden data venter stille med en manuel 'Try again', ingen fejlboks", async () => {
    const refetch = vi.fn();
    const { user } = renderUi(<QueryState<Rows> query={{ data: undefined, error: new DataError("limited", 429, 1), refetch }}>{show}</QueryState>);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(en.errors.dataState.waiting)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: en.errors.dataState.retry }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("kendte data bliver stående, når en opdatering fejler", () => {
    renderUi(<QueryState<Rows> query={{ data: ["Pogacar"], error: new DataError("network"), refetch: vi.fn() }}>{show}</QueryState>);
    expect(screen.getByText("Pogacar")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tomt svar viser sidens egen tomme tilstand", () => {
    renderUi(
      <QueryState<Rows> query={{ data: [], error: null, refetch: vi.fn() }} isEmpty={(rows) => rows.length === 0} empty={<p>No messages yet</p>}>
        {show}
      </QueryState>,
    );
    expect(screen.getByText("No messages yet")).toBeInTheDocument();
  });
});
