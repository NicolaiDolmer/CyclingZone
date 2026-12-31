import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ANON_VITAL_CAPTURE_PATH,
  ANON_VITAL_EVENT,
  buildAnonVitalPayload,
  deviceClass,
  landingPathOf,
  makeAnonVitalReporter,
  roundVital,
  sendAnonVital,
  type Fetcher,
} from "./webVitalsAnon.ts";
import { createVitalRouteHistory } from "./webVitalsRouteHistory.ts";

const NOW = new Date("2026-12-18T10:00:00.000Z");
const NOW_FIXED = () => new Date("2026-12-18T10:00:00.000Z");
const base = { apiKey: "phc_test", landingPath: "/riders/123", device: "mobile" as const, uuid: "u-1", now: NOW };

test("payload bærer kun de tilladte felter og ingen identitet", () => {
  const payload = buildAnonVitalPayload({ name: "LCP", value: 2512.6, rating: "needs-improvement" }, base);
  assert.deepEqual(payload, {
    api_key: "phc_test",
    event: ANON_VITAL_EVENT,
    distinct_id: "u-1",
    timestamp: "2026-12-18T10:00:00.000Z",
    properties: {
      metric: "LCP",
      value: 2513,
      rating: "needs-improvement",
      route: "/riders/:id",
      device: "mobile",
      load: "first_load",
      $process_person_profile: false,
      $geoip_disable: true,
    },
  });
  const json = JSON.stringify(payload);
  // Ejer-gate 17/12: hverken id, session eller fuld URL med parametre.
  for (const forbidden of ["$session_id", "$current_url", "$pathname", "$referrer", "$device_id", "$user_id", "user_id", "team_id", "$ip", "attribution", "target", "?", "#", "123"]) {
    assert.ok(!json.includes(forbidden), `${forbidden} må ikke sendes`);
  }
  assert.deepEqual(Object.keys(payload!.properties).sort(), ["$geoip_disable", "$process_person_profile", "device", "load", "metric", "rating", "route", "value"]);
});

test("ruten er en skabelon: ingen navne, query eller hash", () => {
  const payload = buildAnonVitalPayload({ name: "CLS", value: 0.05 }, { ...base, landingPath: "/teams/jonas-hold?tab=x#y" });
  assert.equal(payload?.properties.route, "/teams/:text");
});

test("CLS bruger siden ved det største hop, og route beholder startsiden", () => {
  const routeHistory = createVitalRouteHistory();
  routeHistory.record("/dashboard", 10);
  routeHistory.record("/riders/3f2a1b4c-1111-2222-3333-444455556666", 20);
  routeHistory.record("/teams/ukendt-hold", 30);
  const options = { ...base, landingPath: "/dashboard", routeHistory };
  const payload = buildAnonVitalPayload({
    name: "CLS",
    value: 0.26,
    entries: [
      { value: 0.04, startTime: 19 },
      { value: 0.2, startTime: 20 },
      { value: 0.02, startTime: 32 },
    ],
  }, options);
  assert.deepEqual(payload?.properties, {
    metric: "CLS",
    value: 0.26,
    rating: null,
    route: "/dashboard",
    shift_route: "/riders/:id",
    device: "mobile",
    load: "first_load",
    $process_person_profile: false,
    $geoip_disable: true,
  });

  for (const [startTime, expected] of [[19, "/dashboard"], [32, "/teams/:text"]] as const) {
    const sample = buildAnonVitalPayload({ name: "CLS", value: 0.04, entries: [{ value: 0.04, startTime }] }, options);
    assert.equal(sample?.properties.shift_route, expected);
  }
});

test("shift_route udelades uden et positivt CLS med kendt rute ved det største hop", () => {
  const routeHistory = createVitalRouteHistory();
  routeHistory.record("/dashboard", 10);
  for (let i = 0; i < 32; i++) {
    routeHistory.record(i % 2 ? "/planning" : "/planning/workbench", 20 + i);
  }
  const options = { ...base, routeHistory };
  const knownShift = [{ value: 0.01, startTime: 20 }];
  const sample = buildAnonVitalPayload({ name: "CLS", value: 0.01, entries: knownShift }, options);
  assert.equal(sample?.properties.shift_route, "/planning/workbench");

  for (const metric of [
    { name: "CLS", value: 0.11, entries: [{ value: 0.1, startTime: 10 }, ...knownShift] },
    { name: "CLS", value: 0.01, entries: [{ value: 0.01, startTime: Number.NaN }] },
    { name: "CLS", value: 0.01, entries: [] },
    { name: "CLS", value: 0.01 },
    { name: "CLS", value: 0, entries: knownShift },
    { name: "LCP", value: 900, entries: knownShift },
    { name: "INP", value: 80, entries: knownShift },
  ]) {
    assert.equal(Object.hasOwn(buildAnonVitalPayload(metric, options)!.properties, "shift_route"), false);
  }
});

test("kun LCP, INP og CLS sendes, og ikke uden projektnøgle", () => {
  for (const name of ["FCP", "TTFB", "FID", ""]) assert.equal(buildAnonVitalPayload({ name, value: 1 }, base), null);
  assert.equal(buildAnonVitalPayload({ name: "LCP", value: 1 }, { ...base, apiKey: "" }), null);
  assert.ok(buildAnonVitalPayload({ name: "INP", value: 1 }, base));
});

test("enheder: ms som heltal, CLS med 3 decimaler, ukendt rating bliver null", () => {
  assert.equal(roundVital("INP", 199.5), 200);
  assert.equal(roundVital("CLS", 0.12345), 0.123);
  assert.equal(roundVital("LCP", Number.NaN), 0);
  assert.equal(roundVital("LCP", -5), 0);
  assert.equal(buildAnonVitalPayload({ name: "INP", value: 40, rating: "great" }, base)?.properties.rating, null);
});

test("enhedsfelt: berøring eller smal skærm er mobil, ellers computer", () => {
  const media = (matching: string[]) => ({ matchMedia: (q: string) => ({ matches: matching.includes(q) }) });
  assert.equal(deviceClass(media(["(pointer: coarse)"])), "mobile");
  assert.equal(deviceClass(media(["(max-width: 767px)"])), "mobile");
  assert.equal(deviceClass(media([])), "desktop");
  assert.equal(deviceClass(undefined), "desktop");
  assert.equal(deviceClass({ matchMedia: () => { throw new Error("nope"); } }), "desktop");
});

test("afsendelse: kun fetch, med keepalive, uden cookies og uden Referer", () => {
  const payload = buildAnonVitalPayload({ name: "LCP", value: 1000 }, base);
  const fetches: Array<{ url: string; init: RequestInit }> = [];
  const fetcher: Fetcher = (url, init) => {
    fetches.push({ url, init });
    return Promise.resolve();
  };
  assert.equal(sendAnonVital(payload, fetcher), true);
  assert.equal(fetches.length, 1);
  const { url, init } = fetches[0];
  assert.equal(url, ANON_VITAL_CAPTURE_PATH);
  assert.equal(init.method, "POST");
  assert.equal(init.keepalive, true);
  assert.equal(init.credentials, "omit");
  assert.equal(init.referrerPolicy, "no-referrer");
  assert.deepEqual(JSON.parse(String(init.body)), payload);

  assert.equal(sendAnonVital(null, fetcher), false);
  assert.equal(sendAnonVital(payload, null), false);
  assert.equal(sendAnonVital(payload, () => { throw new Error("x"); }), false);
  assert.equal(fetches.length, 1);
});

test("ruten er den, appen startede på, også efter et sideskift", () => {
  const nav = (name: string, pathname: string) => ({
    location: { pathname },
    performance: { getEntriesByType: (type: string) => (type === "navigation" ? [{ name }] : []) },
  });
  assert.equal(landingPathOf(nav("https://cyclingzone.org/riders/77?tab=x#y", "/team")), "/riders/77");
  assert.equal(landingPathOf({ location: { pathname: "/team" } }), null);
  assert.equal(landingPathOf(undefined), null);
});

test("uden Navigation Timing: aktuel rute og intet first_load", () => {
  const payload = buildAnonVitalPayload({ name: "LCP", value: 900 }, { ...base, landingPath: null, currentPath: "/team" });
  assert.equal(payload?.properties.route, "/team");
  assert.equal("load" in (payload?.properties ?? {}), false);

  const sent: Array<{ properties: Record<string, unknown> }> = [];
  const report = makeAnonVitalReporter({
    apiKey: "phc_test",
    isAllowed: () => true,
    win: { location: { pathname: "/riders/5" }, crypto: { randomUUID: () => "id-x" } as unknown as Crypto },
    now: NOW_FIXED,
    fetcher: (_url, init) => {
      sent.push(JSON.parse(String(init.body)));
      return Promise.resolve();
    },
  });
  report({ name: "LCP", value: 900 });
  assert.equal(sent[0].properties.route, "/riders/:id");
  assert.equal("load" in sent[0].properties, false);
});

test("uden crypto.randomUUID sendes intet (ingen ur- eller Math.random-id)", () => {
  assert.equal(buildAnonVitalPayload({ name: "LCP", value: 900 }, { ...base, uuid: null }), null);
  let calls = 0;
  const report = makeAnonVitalReporter({
    apiKey: "phc_test",
    isAllowed: () => true,
    win: { location: { pathname: "/team" } },
    now: NOW_FIXED,
    fetcher: () => {
      calls += 1;
      return Promise.resolve();
    },
  });
  assert.equal(report({ name: "LCP", value: 900 }), false);
  assert.equal(calls, 0);
});


function reporterWorld(allowed: { value: boolean }) {
  const sent: Array<Record<string, unknown>> = [];
  let n = 0;
  const win = {
    location: { pathname: "/dashboard" },
    performance: { getEntriesByType: () => [{ name: "https://cyclingzone.org/dashboard" }] },
    matchMedia: () => ({ matches: false }),
    crypto: { randomUUID: () => `id-${++n}` } as unknown as Crypto,
  };
  const report = makeAnonVitalReporter({
    apiKey: "phc_test",
    isAllowed: () => allowed.value,
    win,
    now: NOW_FIXED,
    fetcher: (_url, init) => {
      sent.push(JSON.parse(String(init.body)));
      return Promise.resolve();
    },
  });
  return { report, sent, win };
}

test("reporteren: ruten låst ved start, fast ur, eget id pr. måletal", () => {
  const allowed = { value: true };
  const { report, sent, win } = reporterWorld(allowed);
  win.location.pathname = "/riders/9"; // sideskift i appen efter start
  report({ name: "LCP", value: 1200 });
  report({ name: "CLS", value: 0.02 });
  assert.equal(sent.length, 2);
  assert.notEqual(sent[0].distinct_id, sent[1].distinct_id);
  for (const event of sent) {
    assert.equal((event.properties as { route: string }).route, "/dashboard");
    assert.equal(event.timestamp, "2026-12-18T10:00:00.000Z");
  }
});

test("reporteren: samtykke tjekkes ved hver afsendelse (afvisning og tilbagetrækning i samme fane)", () => {
  const denied = reporterWorld({ value: false });
  denied.report({ name: "LCP", value: 1200 });
  assert.equal(denied.sent.length, 0, "afvist samtykke: nul kald");

  const allowed = { value: true };
  const world = reporterWorld(allowed);
  world.report({ name: "LCP", value: 1200 });
  allowed.value = false; // spilleren trækker samtykket tilbage i samme fane
  world.report({ name: "INP", value: 80 });
  world.report({ name: "CLS", value: 0.01 });
  assert.equal(world.sent.length, 1);

  const throwing = makeAnonVitalReporter({
    apiKey: "phc_test",
    isAllowed: () => { throw new Error("storage"); },
    win: undefined,
    fetcher: () => { throw new Error("må ikke kaldes"); },
  });
  assert.equal(throwing({ name: "LCP", value: 1 }), false);
});
