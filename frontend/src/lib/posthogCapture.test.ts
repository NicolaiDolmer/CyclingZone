import test from "node:test";
import assert from "node:assert/strict";
import {
  POSTHOG_CAPTURE_READY_EVENT, __resetPosthogCaptureForTests, capturePosthogEventWhenReady, registerPosthogCapture, setPosthogCaptureDenied,
} from "./posthogCapture.ts";

function fakeSink(capturing: { value: boolean }) {
  const sent: Array<{ name: string; properties?: Record<string, unknown> }> = [];
  return {
    sent,
    runtime: {
      isCapturing: () => capturing.value,
      capture: (name: string, properties?: Record<string, unknown>) => { sent.push({ name, properties }); },
    },
  };
}

test("capturePosthogEventWhenReady: sender straks, naar PostHog allerede sender", () => {
  __resetPosthogCaptureForTests();
  const { sent, runtime } = fakeSink({ value: true });
  registerPosthogCapture(runtime);
  capturePosthogEventWhenReady("route_not_found", { path_pattern: "/x" });
  assert.deepEqual(sent, [{ name: "route_not_found", properties: { path_pattern: "/x" } }]);
});

test("capturePosthogEventWhenReady: holdes, til runtime'n registreres og sender", () => {
  __resetPosthogCaptureForTests();
  capturePosthogEventWhenReady("route_not_found", { path_pattern: "/y" });
  const { sent, runtime } = fakeSink({ value: true });
  registerPosthogCapture(runtime);
  assert.deepEqual(sent.map((e) => e.name), ["route_not_found"]);
});

test("capturePosthogEventWhenReady: afvist samtykke sender aldrig, ogsaa efter ready", () => {
  __resetPosthogCaptureForTests();
  const capturing = { value: false };
  const { sent, runtime } = fakeSink(capturing);
  registerPosthogCapture(runtime);
  capturePosthogEventWhenReady("route_not_found", {});
  globalThis.dispatchEvent?.(new Event(POSTHOG_CAPTURE_READY_EVENT));
  assert.deepEqual(sent, []);
});

test("capturePosthogEventWhenReady: koen er loftet til 20", () => {
  __resetPosthogCaptureForTests();
  for (let i = 0; i < 30; i += 1) capturePosthogEventWhenReady("route_not_found", { i });
  const { sent, runtime } = fakeSink({ value: true });
  registerPosthogCapture(runtime);
  assert.equal(sent.length, 20);
});

test("afvist samtykke: koeen toemmes, og events fra den afviste periode sendes aldrig ved senere accept (#9081)", () => {
  __resetPosthogCaptureForTests();
  capturePosthogEventWhenReady("route_not_found", { path_pattern: "/foer-afvisning" });
  setPosthogCaptureDenied(true); // optOutPosthog
  capturePosthogEventWhenReady("route_not_found", { path_pattern: "/under-afvisning" }); // Codex-fund
  setPosthogCaptureDenied(false); // startPosthog efter nyt samtykke
  const { sent, runtime } = fakeSink({ value: true });
  registerPosthogCapture(runtime); // brugeren accepterer igen i samme page load
  globalThis.dispatchEvent?.(new Event(POSTHOG_CAPTURE_READY_EVENT));
  assert.deepEqual(sent, []);
});
