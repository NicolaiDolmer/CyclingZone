import { test } from "node:test";
import assert from "node:assert/strict";
import { isPreviewPayload } from "./valuationPreviewPayload.js";

const full = { model: {}, distribution: { count: 3, old: {}, new: {} }, riders: [], coefficients: [] };

test("Sentry CYCLINGZONE-C2: kun et helt svar tegnes", () => {
  assert.equal(isPreviewPayload({}), false, "afbrudt JSON bliver {} i readAdminJson");
  assert.equal(isPreviewPayload(null), false);
  assert.equal(isPreviewPayload({ ...full, coefficients: undefined }), false);
  assert.equal(isPreviewPayload({ ...full, distribution: {} }), false, "visningen læser distribution.count");
  assert.equal(isPreviewPayload({ ...full, distribution: { count: 3, old: {} } }), false);
  assert.equal(isPreviewPayload({ ...full, model: null }), false);
  assert.equal(isPreviewPayload(full), true);
});
