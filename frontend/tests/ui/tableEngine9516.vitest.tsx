// #9516 · Et husket "tændt" på enheden må aldrig låse den færdige tabel.
//
// Codex' fund: en tidligere spiller (eller et tidligere besøg) havde tabellens egen
// kontakt tændt. Hentede modulet færdigt, og nåede rækkerne at stå på skærmen, før
// det friske svar kom, blev den færdige tabel låst resten af besøget, også når
// kontakten nu var slukket for den spiller, der sad ved enheden.
import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { EngineDataTable, useTableEngine } from "../../src/components/ui/dataTable/EngineDataTable.tsx";

let resolveFlags: (flags: Record<string, boolean>) => void = () => {};
vi.mock("../../src/lib/playerFeatureFlags.js", () => ({
  fetchPlayerFeatureFlags: () => new Promise<Record<string, boolean>>((resolve) => { resolveFlags = resolve; }),
}));
vi.mock("../../src/components/ui/dataTable/StandardDataTable.tsx", () => ({
  StandardDataTable: () => <p>standard table</p>,
}));
vi.mock("../../src/components/ui/DataTable.jsx", () => ({
  DataTable: () => <p>current table</p>,
}));

function Page() {
  const engine = useTableEngine("team");
  if (!engine.ready) return <p>loading</p>;
  return <EngineDataTable engine={engine} rows={[{ id: 1 }]} columns={[]} />;
}

const flush = () => act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });

describe("useTableEngine (#9516)", () => {
  it("et husket tændt svar tænder ikke tabellen; et friskt slukket svar vinder", async () => {
    window.localStorage.setItem("cz-table-standard:team", "1");
    render(<Page />);
    // Modulet er hentet, men svaret for denne spiller er ikke kommet endnu.
    await flush();
    expect(screen.queryByText("standard table")).toBeNull();
    resolveFlags({ table_team_9329: false });
    await flush();
    expect(screen.getByText("current table")).toBeInTheDocument();
    expect(screen.queryByText("standard table")).toBeNull();
    expect(window.localStorage.getItem("cz-table-standard:team")).toBeNull();
  });

  it("et friskt tændt svar tænder stadig tabellen", async () => {
    window.localStorage.setItem("cz-table-standard:team", "1");
    render(<Page />);
    await flush();
    resolveFlags({ table_team_9329: true });
    await flush();
    expect(screen.getByText("standard table")).toBeInTheDocument();
  });
});
