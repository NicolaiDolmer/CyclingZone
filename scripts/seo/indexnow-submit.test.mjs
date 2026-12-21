import { fingerprint, planDelta } from "./indexnow-delta.mjs";
import { restore } from "./indexnow-restore.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { extractSitemapUrls, buildPayload, keyFileIsLive, main, stripXmlComments } from "./indexnow-submit.mjs";

const SITEMAP = `<?xml version="1.0"?>
<urlset>
  <url><loc>https://cyclingzone.org/</loc></url>
  <!-- <loc>https://cyclingzone.org/kommenteret</loc> -->
  <url><loc>
    https://cyclingzone.org/help
  </loc></url>
  <url><loc>https://cyclingzone.org/help</loc></url>
  <url><loc>https://other.example/page</loc></url>
  <url><loc>http://cyclingzone.org/insecure</loc></url>
  <url><loc>not a url</loc></url>
  <url><loc>https://cyclingzone.org/a?x=1&amp;y=2</loc></url>
</urlset>`;

const KEY = "test-indexnow-key-placeholder";

test("extractSitemapUrls: kun https paa host, dedupet, uden kommentarer", () => {
  assert.deepEqual(extractSitemapUrls(SITEMAP), [
    "https://cyclingzone.org/",
    "https://cyclingzone.org/help",
    "https://cyclingzone.org/a?x=1&y=2",
  ]);
});

test("extractSitemapUrls: tom/ugyldig input giver tom liste", () => {
  assert.deepEqual(extractSitemapUrls(""), []);
  assert.deepEqual(extractSitemapUrls(undefined), []);
});

test("buildPayload: IndexNow-felter", () => {
  assert.deepEqual(buildPayload({ host: "cyclingzone.org", key: KEY, urls: ["https://cyclingzone.org/"] }), {
    host: "cyclingzone.org",
    key: KEY,
    keyLocation: `https://cyclingzone.org/${KEY}.txt`,
    urlList: ["https://cyclingzone.org/"],
  });
});

test("keyFileIsLive: SPA-fallback (200 html) afvises, rigtig body godtages", async () => {
  const html = async () => ({ ok: true, text: async () => "<!doctype html><html></html>" });
  const real = async () => ({ ok: true, text: async () => `${KEY}\n` });
  assert.equal(await keyFileIsLive({ host: "cyclingzone.org", key: KEY, fetchImpl: html }), false);
  assert.equal(await keyFileIsLive({ host: "cyclingzone.org", key: KEY, fetchImpl: real }), true);
});

test("main: uden noegle springes over uden netvaerkskald", async () => {
  const calls = [];
  const result = await main({ env: {}, fetchImpl: async (u) => calls.push(u), log: () => {} });
  assert.equal(result.status, "skipped");
  assert.equal(calls.length, 0);
});

test("main: ugyldig noegle kaster uden at ekkoe vaerdien", async () => {
  await assert.rejects(
    main({ env: { INDEXNOW_KEY: "kort" }, fetchImpl: async () => ({}), log: () => {} }),
    (err) => !err.message.includes("kort") && /formatet/.test(err.message),
  );
});

const previous = { version: 1, pages: { "https://cyclingzone.org/": "0".repeat(64) } };

function fakeFetch({ keyBody = KEY, post = 200 } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith(`/${KEY}.txt`)) return { ok: true, status: 200, text: async () => keyBody };
    if (url.endsWith("/sitemap.xml")) return { ok: true, status: 200, text: async () => "<urlset><url><loc>https://cyclingzone.org/</loc></url><url><loc>https://cyclingzone.org/help</loc></url></urlset>" };
    if (url === "https://api.indexnow.org/indexnow") return { ok: post < 300, status: post };
    if (url.startsWith("https://cyclingzone.org/")) return new Response(
      '<title>Public</title><link rel="canonical" href="' + url + '"><h1>Page</h1>',
      { headers: { "content-type": "text/html" } });
    throw new Error(`uventet url ${url}`);
  };
  return { impl, calls };
}

test("main: indsender URL'erne som JSON POST", async () => {
  const { impl, calls } = fakeFetch();
  const result = await main({ previous, env: { INDEXNOW_KEY: KEY }, fetchImpl: impl, log: () => {} });
  assert.deepEqual(result, { status: "submitted", count: 2 });
  const post = calls.find((c) => c.init?.method === "POST");
  const body = JSON.parse(post.init.body);
  assert.equal(body.key, KEY);
  assert.equal(body.urlList.length, 2);
});

test("main: 202 godtages, 403 kaster", async () => {
  const ok = fakeFetch({ post: 202 });
  assert.equal((await main({ previous, env: { INDEXNOW_KEY: KEY }, fetchImpl: ok.impl, log: () => {} })).status, "submitted");
  const bad = fakeFetch({ post: 403 });
  await assert.rejects(main({ previous, env: { INDEXNOW_KEY: KEY }, fetchImpl: bad.impl, log: () => {} }), /403/);
});

test("main: forkert noeglefil-body stopper foer POST", async () => {
  const { impl, calls } = fakeFetch({ keyBody: "<html>spa</html>" });
  await assert.rejects(main({ previous, env: { INDEXNOW_KEY: KEY }, fetchImpl: impl, log: () => {} }), /noeglefilen/);
  assert.equal(calls.some((c) => c.init?.method === "POST"), false);
});

test("stripXmlComments: lineaer, overlappende og uafsluttede kommentarer (#374)", () => {
  assert.equal(stripXmlComments("a<!-- x -->b"), "a b");
  assert.ok(!stripXmlComments("<!<!-- -->-- x -->").includes("<!--"));
  assert.ok(!stripXmlComments("a<!-- open <loc>https://cyclingzone.org/x</loc>").includes("<loc>"));
  const big = "<!--".repeat(20000) + "-->".repeat(20000);
  const t0 = Date.now(); stripXmlComments(big); assert.ok(Date.now() - t0 < 200);
});

test("initial and unchanged scans do not POST, rejected changes are retried", async () => {
  let state = null;
  const run = async (post = 200) => {
    const { impl, calls } = fakeFetch({ post });
    const result = await main({ previous: state, save: next => { state = next; },
      env: { INDEXNOW_KEY: KEY }, fetchImpl: impl, log: () => {} });
    return [result.status, calls.filter(call => call.init.method === "POST").length];
  };
  assert.deepEqual(await run(), ["baseline", 0]);
  assert.deepEqual(await run(), ["unchanged", 0]);
  const home = "https://cyclingzone.org/";
  state.pages[home] = "1".repeat(64);
  await assert.rejects(run(429), /429/);
  assert.equal(state.pages[home], "1".repeat(64));
  assert.deepEqual(await run(), ["submitted", 1]);
  assert.deepEqual(await run(), ["unchanged", 0]);
});

test("only content changes, new pages and confirmed removals are submitted", async () => {
  const home = "https://cyclingzone.org/";
  const read = (content, script, missing = 404) => async url => url === home + "old"
    ? new Response(null, { status: missing })
    : new Response('<title>Public</title><link rel="canonical" href="' + url +
      '"><body>' + content + '<script>' + script + '</script></body>',
      { headers: { "content-type": "text/html" } });
  const { checkpoint } = await planDelta([home], null, read("One", "a"));
  checkpoint.pages[home + "old"] = "2".repeat(64);
  const next = await planDelta([home, home + "new"], checkpoint, read("One", "b", 503));
  assert.deepEqual(next.changed, [home + "new"]);
  assert.ok(next.checkpoint.pages[home + "old"]);
  for (const status of [301, 308, 404, 410]) {
    const gone = await planDelta([home], checkpoint, read("Two", "a", status));
    assert.deepEqual(gone.changed, [home, home + "old"]);
    assert.equal(gone.checkpoint.pages[home + "old"], undefined);
  }
  await assert.rejects(planDelta([home], {}, read("x")), /checkpoint/);
  await assert.rejects(planDelta([home], null, async () => new Response(null, { status: 500 })), /Unexpected/);
  await assert.rejects(planDelta(["https://elsewhere.org/"], null, read("x")), /Invalid/);
});

test("illustrations and structured data count, bundle URLs do not", () => {
  const page = (image, name, bundle) => fingerprint(
    '<title>Guide</title><link rel="canonical" href="/"><script src="' + bundle + '"></script>' +
    '<script type="application/ld+json">' + JSON.stringify({ name }) + '</script>' +
    '<img src="' + image + '" alt="Route">', "https://cyclingzone.org/");
  const initial = page("a.jpg", "Guide", "1.js");
  assert.equal(page("a.jpg", "Guide", "2.js"), initial);
  assert.notEqual(page("b.jpg", "Guide", "1.js"), initial);
  assert.notEqual(page("a.jpg", "Rules", "1.js"), initial);
});

test("restore skips expired and deleted artifacts, downloads the latest retained one", () => {
  const calls = [];
  const run = (...args) => {
    calls.push(args);
    if (args[1] === "list") return JSON.stringify([3,2,1].map(databaseId => ({databaseId})));
    if (args[0] === "api") return JSON.stringify({artifacts: args[1].includes("/3/") ? [] :
      [{name:"indexnow-state",expired:args[1].includes("/2/")}]});
  };
  assert.match(restore({ run, directory: "tmp", notice: () => {} }), /indexnow-state.json$/);
  assert.deepEqual(calls.at(-1), ["run","download","1","--name","indexnow-state","--dir","tmp"]);
});

test("only explicit missing-state recovery or first launch permits a fresh baseline", () => {
  const opts = { notice: () => {}, run: (...args) => args[1] === "list" ? '[{"databaseId":1}]' : '{"artifacts":[]}' };
  assert.throws(() => restore(opts), /rebuild_baseline/);
  assert.equal(restore({...opts,allowBaseline:true}), null);
  assert.equal(restore({...opts,run:()=>"[]"}), null);
  for (const failAt of ["api","download"]) {
    const run = (...args) => {
      if (args.includes(failAt)) throw new Error("offline");
      return args[0] === "api" ? '{"artifacts":[{"name":"indexnow-state","expired":false}]}' : opts.run(...args);
    };
    assert.throws(() => restore({...opts,run,allowBaseline:true}), /offline/);
  }
});
