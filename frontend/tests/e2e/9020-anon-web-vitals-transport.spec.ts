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
  const sent = await page.evaluate(() =>
    (window as unknown as { __czAnonVitalSend: (metric: { name: string; value: number; rating: string }) => boolean }).__czAnonVitalSend({
      name: "LCP",
      value: 2400,
      rating: "good",
    }),
  );
  expect(sent).toBe(true);
  await expect.poll(() => seen.length).toBe(1);

  const [request] = seen;
  expect(request.method).toBe("POST");
  expect(request.headers.cookie).toBeUndefined();
  expect(request.headers.referer).toBeUndefined();
  const body = JSON.parse(request.body ?? "{}");
  expect(body.event).toBe("web_vital_sample");
  expect(body.properties).toMatchObject({ metric: "LCP", value: 2400, route: "/riders", $process_person_profile: false });
  const raw = request.body ?? "";
  for (const forbidden of ["sort=", "jonas", "#top", "cz_test_session", "$session_id", "$current_url"]) expect(raw).not.toContain(forbidden);
});
