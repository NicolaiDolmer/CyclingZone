import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ANON_VITAL_CAPTURE_PATH,
  ANON_VITAL_EVENT,
  buildAnonVitalPayload,
  deviceClass,
  makeAnonVitalReporter,
  roundVital,
  sendAnonVital,
} from "./webVitalsAnon.ts";

const NOW = new Date("2026-12-18T10:00:00.000Z");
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

test("afsendelse: sendBeacon til /ingest, fetch uden cookies som reserve", () => {
  const payload = buildAnonVitalPayload({ name: "LCP", value: 1000 }, base);
  const beacons: string[] = [];
  assert.equal(sendAnonVital(payload, { sendBeacon: (url) => { beacons.push(url); return true; } }), true);
  assert.deepEqual(beacons, [ANON_VITAL_CAPTURE_PATH]);

  const fetches: Array<{ url: string; init: RequestInit }> = [];
  const sent = sendAnonVital(payload, {
    sendBeacon: () => false,
    fetch: (url, init) => { fetches.push({ url, init }); return Promise.resolve(); },
  });
  assert.equal(sent, true);
  assert.equal(fetches[0].url, ANON_VITAL_CAPTURE_PATH);
  assert.equal(fetches[0].init.credentials, "omit");
  assert.equal(fetches[0].init.keepalive, true);
  assert.deepEqual(JSON.parse(String(fetches[0].init.body)), payload);

  assert.equal(sendAnonVital(null, { sendBeacon: () => true }), false);
  assert.equal(sendAnonVital(payload, { sendBeacon: () => { throw new Error("x"); } }), false);
});

test("reporteren låser ruten ved indlæsningen og giver hvert måletal sit eget id", () => {
  const bodies: string[] = [];
  const win = {
    location: { pathname: "/dashboard" },
    matchMedia: () => ({ matches: false }),
    crypto: { randomUUID: (() => { let n = 0; return () => `id-${++n}`; })() } as unknown as Crypto,
  };
  const report = makeAnonVitalReporter({
    apiKey: "phc_test",
    win,
    transport: { sendBeacon: (_url, blob) => { bodies.push(String((blob as Blob).size)); return true; }, fetch: undefined },
  });
  win.location.pathname = "/riders/9"; // et senere sideskift ændrer ikke ruten
  const captured: Array<Record<string, unknown>> = [];
  const capture = makeAnonVitalReporter({
    apiKey: "phc_test",
    win: { ...win, location: { pathname: "/dashboard" } },
    transport: { fetch: (_url, init) => { captured.push(JSON.parse(String(init.body))); return Promise.resolve(); } },
  });
  report({ name: "LCP", value: 1 });
  capture({ name: "LCP", value: 1200 });
  capture({ name: "CLS", value: 0.02 });
  assert.equal(bodies.length, 1);
  assert.equal(captured.length, 2);
  assert.notEqual(captured[0].distinct_id, captured[1].distinct_id);
  for (const event of captured) assert.equal((event.properties as { route: string }).route, "/dashboard");
});
