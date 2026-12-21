import test from "node:test";
import assert from "node:assert/strict";
import {
  publicRoutes,
  inspectPage,
  inspectSite,
  transferKiB,
  reportLab,
} from "./public-audit.mjs";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const url = "https://cyclingzone.org/help";
const sitemap =
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' +
  url +
  "</loc></url></urlset>";
const page =
  '<title>Help</title><link href="/help" rel="canonical"><meta name="description" content="Help">';

test("only reads public sitemap pages, never app templates or third-party URLs", async () => {
  assert.deepEqual(publicRoutes(sitemap), [url]);
  assert.throws(() =>
    publicRoutes(sitemap.replace("cyclingzone.org", "example.com")),
  );
  assert.throws(() => publicRoutes(sitemap.replace("</urlset>", "")));
  const rows = [],
    calls = [];
  await inspectSite(
    (...args) => rows.push(args),
    async (input, options) => {
      calls.push(input);
      assert.equal(options.redirect, "manual");
      return input === url
        ? new Response(page, { headers: { "content-type": "text/html" } })
        : new Response(sitemap);
    },
  );
  assert.deepEqual(calls, ["https://cyclingzone.org/sitemap.xml", url]);
  assert.equal(rows[0][0], "green");
});

test("wrong, duplicate or absent canonical and HTML or HTTP exclusions are visible", () => {
  assert.deepEqual(inspectPage(url, page, new Headers()).errors, []);
  for (const html of [
    page.replace("/help", "/"),
    page + '<link rel="canonical" href="/help">',
    "<title>Help</title>",
  ]) {
    assert.ok(
      inspectPage(url, html, new Headers()).errors.includes("canonical"),
    );
  }
  assert.ok(
    inspectPage(
      url,
      page + '<meta name="robots" content="noindex">',
      new Headers(),
    ).errors.includes("noindex"),
  );
  assert.ok(
    inspectPage(
      url,
      page,
      new Headers({ "X-Robots-Tag": "none" }),
    ).errors.includes("noindex"),
  );
});

test("script bytes are measured by page, missing data stays unknown", () => {
  const sample = {
    finalDisplayedUrl: url,
    audits: {
      "resource-summary": {
        details: {
          items: [
            { resourceType: "script", transferSize: 2048, resourceSize: 40000 },
            { resourceType: "image", transferSize: 99999 },
          ],
        },
      },
    },
  };
  assert.equal(transferKiB(sample), 2);
  assert.equal(transferKiB({}), null);
  const dir = mkdtempSync(join(tmpdir(), "seo-lab-"));
  const files = ["lhr-1.json", "lhr-2.json"].map((f) => join(dir, f));
  try {
    writeFileSync(files[0], JSON.stringify(sample));
    writeFileSync(
      files[1],
      JSON.stringify({ requestedUrl: "https://cyclingzone.org/da" }),
    );
    const rows = [];
    reportLab(dir, (severity, area, note) => rows.push(note), [
      url,
      "https://cyclingzone.org/rules",
    ]);
    assert.equal(rows.length, 3);
    assert.match(rows[2], /rules.*mangler/);
    assert.match(rows[0], /help.*2 KiB/);
    assert.match(rows[1], /da.*ukendt/);
  } finally {
    for (const file of files) unlinkSync(file);
    rmdirSync(dir);
  }
});
