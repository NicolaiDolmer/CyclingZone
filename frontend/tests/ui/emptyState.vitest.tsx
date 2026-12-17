// #9085 · Tom tilstand (PAGE_TEMPLATES "canonical states", TASTE fork 4):
// en tom flade siger, hvad der mangler, og har altid én vej videre.
//
// Del 1: selve kit-komponenten. Del 2: en rigtig flade (ungdomsstillingen),
// hvor serverens svar afgør, hvilken tom tilstand spilleren ser.
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import YouthStandingsTab from "../../src/components/squad/YouthStandingsTab.tsx";
import { EmptyState } from "./support/kit.ts";
import { en } from "./support/i18n.ts";
import { renderUi } from "./support/render.tsx";
import { API, server } from "./support/server.ts";

vi.mock("../../src/lib/supabase.ts", async (original) =>
  (await import("./support/session.ts")).signedIn(await original()));

const STANDINGS = `${API}/api/rankings/youth/standings`;

describe("EmptyState (kit)", () => {
  it("viser titel, én sætning og én handling, der kan trykkes", async () => {
    const onAction = vi.fn();
    const { user } = renderUi(
      <EmptyState
        title="Find your first rider"
        description="Your squad is empty."
        action={<button type="button" onClick={onAction}>Open the market</button>}
      />,
    );

    expect(screen.getByText("Find your first rider")).toBeVisible();
    expect(screen.getByText("Your squad is empty.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open the market" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("ikonet er pynt: skærmlæsere får kun teksten", () => {
    const { container } = renderUi(<EmptyState title="Nothing here" action={<button type="button">Go</button>} />);
    const icon = container.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute("aria-hidden", "true");
  });

  it("uden handling: melder fejlen i udvikling og tegner stadig teksten", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    renderUi(<EmptyState title="No auctions" />);

    expect(screen.getByText("No auctions")).toBeVisible();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0][0])).toContain('"No auctions"');
  });
});

describe("Ungdomsstillingen: tom tilstand efter serverens svar", () => {
  it("ingen løb kørt endnu: forklaring og et link videre til roadmappen", async () => {
    server.use(http.get(STANDINGS, () => HttpResponse.json({ data: [] })));
    renderUi(<YouthStandingsTab squad="u23" myTeamId="team-1" />);

    expect(await screen.findByText(en.squad.empty.races.title)).toBeVisible();
    expect(screen.getByText(en.squad.empty.races.standings.u23)).toBeVisible();
    expect(screen.getByRole("link", { name: en.squad.empty.races.action })).toHaveAttribute("href", "/roadmap");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("funktionen er slukket på serveren (409): samme tomme tilstand, ingen fejl", async () => {
    server.use(http.get(STANDINGS, () => HttpResponse.json({ error: "disabled" }, { status: 409 })));
    renderUi(<YouthStandingsTab squad="junior" myTeamId="team-1" />);

    expect(await screen.findByText(en.squad.empty.races.standings.junior)).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("løbene er i gang, men holdet er ikke i en gruppe: peger på alle grupper", async () => {
    server.use(
      http.get(STANDINGS, () =>
        HttpResponse.json({
          data: [
            { team_id: "team-9", team_name: "Other", league_division_id: 7, pool_index: 0, pool_label: "A", rank_in_pool: 1, total_points: 40, wins: 1, podiums: 1, races: 2 },
          ],
        }),
      ),
    );
    renderUi(<YouthStandingsTab squad="u23" myTeamId="team-1" />);

    expect(await screen.findByText(en.squad.standings.noGroup.title)).toBeVisible();
    expect(screen.getByText(en.squad.standings.noGroup.description.u23)).toBeVisible();
    expect(screen.getByRole("link", { name: en.squad.standings.allGroups })).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
