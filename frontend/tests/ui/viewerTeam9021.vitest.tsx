// #9021 · Mit hold deler rammens opslag af holdet ved et direkte besøg, og læser ellers friskt.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { DB, server } from "./support/server.ts";
import { appRuntime, readViewerTeam, useDataScope } from "../../src/data/useDataScope.ts";

vi.mock("../../src/lib/supabase.ts", async (original) =>
  (await import("./support/session.ts")).signedIn(await original()));

let reads = 0;
let balance = 100;
let failNext = false;

async function viewer(): Promise<string> {
  const runtime = appRuntime();
  await waitFor(() => expect(runtime.scope().ready).toBe(true));
  return String(runtime.scope().viewerId);
}

beforeEach(() => {
  appRuntime().client.clear();
  reads = 0;
  balance = 100;
  failNext = false;
  server.use(http.get(`${DB}/rest/v1/teams`, () => {
    reads += 1;
    if (failNext) { failNext = false; return HttpResponse.json({ message: "nede" }, { status: 500 }); }
    return HttpResponse.json([{ id: "team-1", name: "Hold", balance }]);
  }));
});

describe("readViewerTeam", () => {
  it("giver fejlen videre, så siden ikke tror, at spilleren intet hold har", async () => {
    const id = await viewer();
    server.use(http.get(`${DB}/rest/v1/teams`, () => HttpResponse.json({ code: "42501", message: "afvist" }, { status: 401 })));
    await expect(readViewerTeam(id, { join: false })).rejects.toMatchObject({ code: "42501" });
  });

  it("deler det opslag, rammen har i gang", async () => {
    const id = await viewer();
    const frame = renderHook(() => useDataScope());
    const team = await readViewerTeam(id, { join: true });
    expect(team).toMatchObject({ id: "team-1", balance: 100 });
    await waitFor(() => expect(frame.result.current.team).toMatchObject({ id: "team-1" }));
    expect(reads).toBe(1);
    frame.unmount();
  });

  it("er holdet kendt i forvejen, læses det friskt, og rammens tal står stille imens", async () => {
    const id = await viewer();
    const frame = renderHook(() => useDataScope());
    await waitFor(() => expect(frame.result.current.team).toMatchObject({ balance: 100 }));
    balance = 40;
    const shared = () => appRuntime().client.getQueryCache().getAll().find((query) => query.state.data !== undefined);
    const fetches: string[] = [];
    const stop = appRuntime().client.getQueryCache().subscribe(() => { fetches.push(shared()?.state.fetchStatus ?? "idle"); });
    expect(await readViewerTeam(id, { join: true })).toMatchObject({ balance: 40 });
    stop();
    expect(fetches).not.toContain("fetching");
    expect(shared()?.state.data).toMatchObject({ balance: 100 });
    frame.unmount();
  });

  it("er rammen ved at hente et kendt hold igen, bruges det ældre opslag ikke", async () => {
    const id = await viewer();
    const frame = renderHook(() => useDataScope());
    await waitFor(() => expect(frame.result.current.team).toMatchObject({ balance: 100 }));
    const before = reads;
    const refetch = appRuntime().client.refetchQueries();
    await readViewerTeam(id, { join: true });
    await refetch;
    expect(reads).toBe(before + 2);
    frame.unmount();
  });

  it("efter en handling deles der ikke, så et ældre svar aldrig bruges", async () => {
    const id = await viewer();
    const first = readViewerTeam(id, { join: true });
    const second = readViewerTeam(id, { join: false });
    await Promise.all([first, second]);
    expect(reads).toBe(2);
  });

  it("fejler det delte opslag, læses holdet direkte", async () => {
    const id = await viewer();
    failNext = true;
    expect(await readViewerTeam(id, { join: true })).toMatchObject({ id: "team-1" });
    expect(reads).toBe(2);
  });

  it("en anden konto får aldrig det delte svar", async () => {
    await viewer();
    await readViewerTeam("en-anden", { join: true });
    expect(appRuntime().client.getQueryCache().getAll()).toHaveLength(0);
  });
});
