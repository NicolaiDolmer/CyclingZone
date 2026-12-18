import { test } from "node:test";
import assert from "node:assert/strict";
import { isPreviewPayload } from "./valuationPreviewPayload.js";

test("Sentry CYCLINGZONE-C2: kun et helt svar tegnes", () => {
  assert.equal(isPreviewPayload({}), false, "afbrudt JSON bliver {} i readAdminJson");
  assert.equal(isPreviewPayload(null), false);
  assert.equal(isPreviewPayload({ model: {}, distribution: {}, riders: [] }), false);
  assert.equal(isPreviewPayload({ model: {}, distribution: {}, riders: [], coefficients: [] }), true);
});
