// #9020 (kontrol 18/12): de headers, browseren faktisk sender med den anonyme
// Web Vitals-måling. Appen har en sessionscookie og står på en adresse med
// query; ingen af delene må følge med til /ingest.
//
// Afsenderen eksponeres kun i e2e-bygget (VITE_E2E), så prøven sender præcis
// den fetch, appen bruger, uden at skulle have en PostHog-nøgle i bygget.
import { test, expect } from "@playwright/test";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";

test("anonym måling: POST uden cookie og uden Referer", async ({ page, context, baseURL }) => {
  await page.clock.setFixedTime(new Date("2026-12-18T12:00:00Z"));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await login(page);
  await context.addCookies([{ name: "cz_test_session", value: "hemmelig", url: baseURL! }]);

  const seen: Array<{ method: string; headers: Record<string, string>; body: string | null }> = [];
  await page.route("**/ingest/i/v0/e/**", async (route) => {
    const request = route.request();
    seen.push({ method: request.method(), headers: await request.allHeaders(), body: request.postData() });
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });

  await page.goto("/riders?sort=age&team=jonas#top");
  await page.waitForFunction(() => typeof (window as unknown as { __czAnonVitalSend?: unknown }).__czAnonVitalSend === "function");
  const sent = await page.evaluate(() => {
    type Metric = { name: string; value: number; rating: string; entries?: { value: number; startTime: number }[] };
    const { __czAnonVitalSend: send } = window as unknown as { __czAnonVitalSend: (metric: Metric) => boolean };
    return [
      send({ name: "LCP", value: 2400, rating: "good" }),
      send({ name: "CLS", value: 0.05, rating: "good", entries: [{ value: 0.05, startTime: performance.now() }] }),
    ];
  });
  expect(sent).toEqual([true, true]);
  await expect.poll(() => seen.length).toBe(2);

  const payloads = seen.map((request) => {
    expect(request.method).toBe("POST");
    expect(request.headers.cookie).toBeUndefined();
    expect(request.headers.referer).toBeUndefined();
    const raw = request.body ?? "";
    for (const forbidden of ["sort=", "jonas", "#top", "cz_test_session", "$session_id", "$current_url"]) expect(raw).not.toContain(forbidden);
    const body = JSON.parse(raw);
    expect(body.event).toBe("web_vital_sample");
    expect(body.properties).toMatchObject({ route: "/riders", $process_person_profile: false });
    return body.properties;
  });
  expect(payloads).toEqual(expect.arrayContaining([
    expect.objectContaining({ metric: "LCP", value: 2400 }),
    expect.objectContaining({ metric: "CLS", value: 0.05, shift_route: "/riders" }),
  ]));
  expect(payloads.find(({ metric }) => metric === "LCP")).not.toHaveProperty("shift_route");
});
