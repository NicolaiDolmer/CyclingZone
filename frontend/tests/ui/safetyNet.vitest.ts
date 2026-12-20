// #9085 · Prøvernes eget sikkerhedsnet. Hvis en af disse fejler, kan de andre
// prøver ikke stoles på: så kan et kald nå en rigtig server, eller en prøve
// arve en anden prøves svar.
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw/http";
import { API, DB, server } from "./support/server.ts";

/**
 * Kaldet skal afvises af MSW selv. En rigtig netværksfejl (fx at adressen ikke
 * findes) tæller ikke: så var kaldet sendt ud af prøven.
 */
async function rejectedByMsw(url: string) {
  const err = await fetch(url).then(
    () => null,
    (e: unknown) => e as Error & { cause?: Error },
  );
  expect(err, "kaldet blev ikke afvist").not.toBeNull();
  expect(String(err?.cause?.message ?? err?.message)).toMatch(/\[MSW\]/);
}

describe("Netværket i prøverne", () => {
  it("adresserne er prøvernes egne, aldrig en rigtig server", () => {
    expect(import.meta.env.VITE_API_URL).toBe(API);
    expect(import.meta.env.VITE_SUPABASE_URL).toBe(DB);
    expect(new URL(API).hostname.endsWith(".test")).toBe(true);
    expect(new URL(DB).hostname.endsWith(".test")).toBe(true);
  });

  it("et kald uden et beskrevet svar afvises i stedet for at blive sendt", async () => {
    await rejectedByMsw(`${API}/api/not-described`);
  });

  it("et beskrevet svar gælder kun i den prøve, der beskrev det (del 1: beskriv)", async () => {
    server.use(http.get(`${API}/api/once`, () => HttpResponse.json({ ok: true })));
    const res = await fetch(`${API}/api/once`);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("et beskrevet svar gælder kun i den prøve, der beskrev det (del 2: væk igen)", async () => {
    await rejectedByMsw(`${API}/api/once`);
  });
});
