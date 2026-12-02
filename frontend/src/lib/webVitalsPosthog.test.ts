import test from "node:test";
import assert from "node:assert/strict";
import { buildWebVitalProperties, type WebVitalSample } from "./webVitalsPosthog.ts";

const sample: WebVitalSample = {
  name: "LCP",
  value: 1234.56,
  id: "v6-test-1",
  navigationType: "navigate",
  navigationURL: "https://cyclingzone.org/riders/8e617955-0000-4000-8000-d00000000000?tab=training&source=private#detail",
};

test("uses the metric's own navigation URL and sends only the route template", () => {
  assert.deepEqual(buildWebVitalProperties(sample), {
    metric_name: "LCP",
    metric_value: 1234.56,
    metric_id: "v6-test-1",
    route_template: "/riders/:id",
    navigation_scope: "document",
    navigation_type: "navigate",
    $current_url: "https://cyclingzone.org/riders/:id",
    $pathname: "/riders/:id",
    $referrer: "",
  });
});

test("keeps soft navigations and document loads separate, preserving the CLS fraction", () => {
  const result = buildWebVitalProperties({
    ...sample, name: "CLS", value: 0.0375, navigationType: "soft-navigation",
    navigationURL: "https://cyclingzone.org/races/a-public-race-id/?stage=4",
  });
  assert.equal(result?.route_template, "/races/:raceId");
  assert.equal(result?.navigation_scope, "spa");
  assert.equal(result?.metric_value, 0.0375);
});

test("allows measured zero and omits unsupported metrics, corrupt readings and out-of-scope paths", () => {
  assert.equal(buildWebVitalProperties({ ...sample, name: "CLS", value: 0 })?.metric_value, 0);
  for (const changes of [
    { name: "TTFB" }, { value: -1 }, { value: NaN }, { value: Infinity }, { id: "" },
    { navigationURL: undefined }, { navigationURL: "invalid" },
    { navigationURL: "https://preview.vercel.app/dashboard" },
    { navigationURL: "https://cyclingzone.org/admin/users" },
    { navigationURL: "https://cyclingzone.org/reset-password?token=private" },
    { navigationURL: "https://cyclingzone.org/races/strategy" },
    { navigationURL: "https://cyclingzone.org/unknown-user-segment" },
  ]) {
    assert.equal(buildWebVitalProperties({ ...sample, ...changes }), null);
  }
});

test("sends selected LCP timings without exposing a URL, target or entry", () => {
  const attribution = {
    timeToFirstByte: 100,
    resourceLoadDelay: 0,
    resourceLoadDuration: 140,
    elementRenderDelay: 20,
    url: "https://cyclingzone.org/private-image",
    target: "#private-rider",
    lcpEntry: { element: "private" },
  };
  assert.deepEqual(buildWebVitalProperties({ ...sample, attribution }, "mobile"), {
    ...buildWebVitalProperties(sample),
    device_profile: "mobile",
    lcp_ttfb_ms: 100,
    lcp_resource_delay_ms: 0,
    lcp_resource_duration_ms: 140,
    lcp_render_delay_ms: 20,
  });
});

test("keeps unavailable attribution absent and omits invalid timing values", () => {
  const attribution = {
    inputDelay: 12,
    processingDuration: NaN,
    presentationDelay: -1,
    interactionTarget: "#private-rider",
    largestShiftValue: 0.015,
  };
  const inp = { ...sample, name: "INP", attribution };
  const cls = { ...sample, name: "CLS", value: 0.03, attribution };
  assert.deepEqual(buildWebVitalProperties(inp, "tablet"), {
    ...buildWebVitalProperties({ ...sample, name: "INP" }),
    device_profile: "tablet",
    inp_input_delay_ms: 12,
  });
  assert.deepEqual(buildWebVitalProperties(cls, "desktop"), {
    ...buildWebVitalProperties({ ...sample, name: "CLS", value: 0.03 }),
    device_profile: "desktop",
    cls_largest_shift: 0.015,
  });
});
