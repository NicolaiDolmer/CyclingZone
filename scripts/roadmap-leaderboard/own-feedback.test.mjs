import assert from "node:assert/strict";
import test from "node:test";
import { localOwnFeedback } from "./own-feedback.mjs";

test("synthetic private score belongs only to the authenticated fixture session", () => {
  function get(token, cookie, suffix = "") {
    const res = { setHeader() {}, end(data) { this.body = JSON.parse(data); } };
    localOwnFeedback(token)({ url: "/api/local-roadmap-own-feedback" + suffix,
      method: "GET", headers: { cookie } }, res, () => assert.fail("wrong route"));
    return res;
  }
  const credential = "cz_draft_viewer=test-only";
  for (const [token, cookie] of [[undefined, credential], ["test-only", ""],
    ["test-only", credential + ";" + credential], ["test-only", "cz_draft_viewer=incorrect"]]) {
    const res = get(token, cookie);
    assert.equal(res.statusCode, 401);
    assert.deepEqual(Object.keys(res.body), ["error"]);
  }
  assert.equal(get("test-only", credential, "?manager=someone").statusCode, 400);
  assert.deepEqual(get("test-only", credential).body, { decision: "declined-after-feedback", ownIdeaScore: 2 });
});
