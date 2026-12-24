// #9329 · Den færdige tabel huskes pr. konto, så den også vises, når svaret er langsomt.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { EngineDataTable, useTableEngine } from "../../src/components/ui/dataTable/EngineDataTable.tsx";

let answer: (flags: Record<string, boolean>) => void = () => {};
let account: string | null = "anna";
let session: () => Promise<unknown> = async () => ({ data: { session: account ? { user: { id: account } } : null } });
const normalSession = session;
vi.mock("../../src/lib/playerFeatureFlags.js", () => ({
  fetchPlayerFeatureFlags: () => new Promise<Record<string, boolean>>((resolve) => { answer = resolve; }),
}));
vi.mock("../../src/lib/supabase", () => ({
  getSession: () => session(),
}));
vi.mock("../../src/components/ui/dataTable/StandardDataTable.tsx", () => ({ StandardDataTable: () => <p>new table</p> }));
vi.mock("../../src/components/ui/DataTable.jsx", () => ({ DataTable: () => <p>old table</p> }));

let seen: string[] = [];
function Page({ rows = true, table = "team" }: { rows?: boolean; table?: "team" | "watchlist" }) {
  const engine = useTableEngine(table);
  seen.push(!engine.ready ? "loading" : engine.standard ? "new" : "old");
  if (!engine.ready) return <p>loading</p>;
  return <EngineDataTable engine={engine} rows={rows ? [{ id: 1 }] : []} columns={[]} />;
}
const flush = () => act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); await new Promise((r) => setTimeout(r, 5)); });
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
/** Ét besøg på siden; svaret kommer først, når prøven kalder answer(). */
async function visit(as: string | null, rows = true, table: "team" | "watchlist" = "team") {
  cleanup();
  account = as;
  seen = [];
  render(<Page rows={rows} table={table} />);
  await flush();
}
const ON = { table_team_9329: true };
const OFF = { table_team_9329: false };
async function remember(as: string) {
  await visit(as);
  answer(ON);
  await flush();
}

beforeEach(() => { window.localStorage.clear(); session = normalSession; });
afterEach(() => vi.restoreAllMocks());

describe("den nye tabel huskes pr. konto (#9329)", () => {
  it("næste besøg viser den nye tabel, uden at den gamle ses først, også når svaret er langsomt", async () => {
    await remember("anna");
    await visit("anna");
    expect(screen.getByText("new table")).toBeInTheDocument();
    await wait(900);
    expect(seen).not.toContain("old");
    answer(ON);
    await flush();
    expect(screen.getByText("new table")).toBeInTheDocument();
  });

  it("første besøg: et langsomt svar viser dagens tabel, og den skifter ikke, når svaret kommer", async () => {
    await visit("anna");
    await wait(900);
    expect(screen.getByText("old table")).toBeInTheDocument();
    answer(ON);
    await flush();
    expect(screen.getByText("old table")).toBeInTheDocument();
    await visit("anna");
    expect(screen.getByText("new table")).toBeInTheDocument();
  });

  it("slukket: tabellen skifter ikke midt i brug, men næste indlæsning viser den gamle", async () => {
    await remember("anna");
    await visit("anna");
    answer(OFF);
    await flush();
    expect(screen.getByText("new table")).toBeInTheDocument();
    await visit("anna");
    expect(screen.getByText("old table")).toBeInTheDocument();
    expect(seen).not.toContain("new");
    expect(window.localStorage.length).toBe(0);
  });

  it("slukket, før rækkerne er vist: den gamle tabel vises med det samme", async () => {
    await remember("anna");
    await visit("anna", false);
    answer(OFF);
    await flush();
    expect(screen.getByText("old table")).toBeInTheDocument();
  });

  it("to konti på samme computer: den ene arver aldrig den andens tabel", async () => {
    await remember("anna");
    await visit("bo");
    expect(screen.queryByText("new table")).toBeNull();
    answer(OFF);
    await flush();
    expect(screen.getByText("old table")).toBeInTheDocument();
    expect(seen).not.toContain("new");
    await visit("anna");
    expect(screen.getByText("new table")).toBeInTheDocument();
    expect(seen).not.toContain("old");
  });

  it("mindet gælder kun den ene tabel", async () => {
    await remember("anna");
    await visit("anna", true, "watchlist");
    expect(screen.getByText("old table")).toBeInTheDocument();
    answer({ table_team_9329: true, table_watchlist_9329: false });
    await flush();
    await visit("anna");
    expect(screen.getByText("new table")).toBeInTheDocument();
  });

  it("går spilleren videre før svaret, gælder slukket stadig ved næste besøg", async () => {
    await remember("anna");
    await visit("anna");
    cleanup();
    answer(OFF);
    await flush();
    await visit("anna");
    expect(screen.getByText("old table")).toBeInTheDocument();
    expect(seen).not.toContain("new");
  });

  it.each([
    ["hænger", () => new Promise(() => {})],
    ["afvises", () => Promise.reject(new Error("offline"))],
  ])("læsningen af kontoen %s: svaret afgør tabellen som før", async (_name, broken) => {
    await remember("anna");
    session = broken;
    await visit("anna", false);
    answer(ON);
    await flush();
    expect(screen.getByText("new table")).toBeInTheDocument();
    await visit("anna", false);
    answer(OFF);
    await flush();
    expect(screen.getByText("old table")).toBeInTheDocument();
  });

  it("uden login huskes intet for nogen konto", async () => {
    await visit(null);
    answer(ON);
    await flush();
    await visit("anna");
    expect(screen.queryByText("new table")).toBeNull();
  });

  it("kan kontakterne ikke læses, beholder kontoen sin tabel, og mindet står", async () => {
    await remember("anna");
    await visit("anna", false);
    answer({});
    await flush();
    expect(screen.getByText("new table")).toBeInTheDocument();
    await visit("anna");
    expect(screen.getByText("new table")).toBeInTheDocument();
  });

  it("skifter kontoen, mens svaret er på vej, huskes det ikke for nogen af dem", async () => {
    await visit("anna");
    account = "bo";
    answer(ON);
    await flush();
    for (const who of ["anna", "bo"]) {
      await visit(who);
      expect(screen.queryByText("new table")).toBeNull();
    }
  });

  it("virker lageret ikke, gælder dagens opførsel", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    await visit("anna", false);
    answer(ON);
    await flush();
    expect(screen.getByText("new table")).toBeInTheDocument();
    await visit("anna");
    expect(screen.getByText("old table")).toBeInTheDocument();
  });
});
