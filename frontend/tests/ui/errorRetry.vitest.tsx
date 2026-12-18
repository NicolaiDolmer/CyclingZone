// #9085 · Fejltilstand med "Try again" (PAGE_TEMPLATES canonical states, #9073
// valg 11: "altid en vej videre"). Kit-komponenten og en rigtig flade
// (ungdomsstillingen), hvor en fejlet hentning skal kunne prøves igen.
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import YouthStandingsTab from "../../src/components/squad/YouthStandingsTab.tsx";
import { ErrorState } from "./support/kit.ts";
import { en } from "./support/i18n.ts";
import { renderUi } from "./support/render.tsx";
import { API, server } from "./support/server.ts";

vi.mock("../../src/lib/supabase.ts", async (original) =>
  (await import("./support/session.ts")).signedIn(await original()));

const STANDINGS = `${API}/api/rankings/youth/standings`;
const OWN_GROUP = {
  data: [
    { team_id: "team-1", team_name: "Mine", league_division_id: 7, pool_index: 0, pool_label: "A", rank_in_pool: 1, total_points: 40, wins: 1, podiums: 2, races: 3 },
    { team_id: "team-2", team_name: "Rival", league_division_id: 7, pool_index: 0, pool_label: "A", rank_in_pool: 2, total_points: 25, wins: 0, podiums: 1, races: 3 },
  ],
};

describe("ErrorState (kit)", () => {
  it("annonceres som en fejl og har én vej videre", async () => {
    const onRetry = vi.fn();
    const { user } = renderUi(
      <ErrorState
        title="Could not load"
        description="Nothing was lost."
        action={<button type="button" onClick={onRetry}>Try again</button>}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Could not load");
    expect(alert).toHaveTextContent("Nothing was lost.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("har en standardtitel, når siden ikke giver en", () => {
    renderUi(<ErrorState />);
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong");
  });
});

describe("Ungdomsstillingen: fejl og nyt forsøg", () => {
  it("serverfejl (500): fejl med forklaring, og 'Try again' henter igen og viser tabellen", async () => {
    let calls = 0;
    server.use(
      http.get(STANDINGS, () => {
        calls += 1;
        return calls === 1 ? HttpResponse.json({ error: "boom" }, { status: 500 }) : HttpResponse.json(OWN_GROUP);
      }),
    );
    const { user } = renderUi(<YouthStandingsTab squad="u23" myTeamId="team-1" />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(en.squad.standings.error.title);
    expect(alert).toHaveTextContent(en.squad.standings.error.description);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: en.squad.error.retry }));

    const table = await screen.findByRole("table");
    expect(calls).toBe(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(table).toHaveTextContent("Mine U23");
    expect(table).toHaveTextContent("Rival U23");
  });

  it("netværket svigter (intet svar): samme fejl, ikke en tom tilstand", async () => {
    server.use(http.get(STANDINGS, () => HttpResponse.error()));
    renderUi(<YouthStandingsTab squad="junior" myTeamId="team-1" />);

    expect(await screen.findByRole("alert")).toHaveTextContent(en.squad.standings.error.title);
    expect(screen.queryByText(en.squad.empty.races.title)).not.toBeInTheDocument();
  });

  it("svar i forkert form: fejl i stedet for en tom eller halv tabel", async () => {
    server.use(http.get(STANDINGS, () => HttpResponse.json({ unexpected: true })));
    renderUi(<YouthStandingsTab squad="u23" myTeamId="team-1" />);

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
