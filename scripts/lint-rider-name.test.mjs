import { test } from "node:test";
import assert from "node:assert/strict";
import { countPatterns, isScannedFile, compare, scan } from "./lint-rider-name.mjs";

test("tæller direkte RiderLink, RiderHoverCard og egne profil-links", () => {
  const src = [
    'import RiderHoverCard from "../ui/RiderHoverCard.tsx";',
    "<RiderLink id={r.id}>{name}</RiderLink>",
    "<RiderLinkish />",
    "<Link to={`/riders/${r.id}`}>x</Link>",
    '<a href="/riders/1">y</a>',
  ].join("\n");
  assert.deepEqual(countPatterns(src), { riderlink: 1, hovercard: 1, link: 2 });
});

test("et profil-link bag en betingelse tælles også (Opus-review #9105)", () => {
  assert.deepEqual(countPatterns('<Link to={id ? `/riders/${id}` : "#"}>x</Link>'), { link: 1 });
  assert.deepEqual(countPatterns('<Link to={`/teams/${id}`}>x</Link>'), {});
});

test("et profil-link brudt over flere linjer tælles også (Codex-review #9105)", () => {
  const src = ["<Link", "  to={", "    `/riders/${r.id}`", "  }", ">{name}</Link>", "<a href={", "  \"/riders/\" + id}>x</a>"].join("\n");
  assert.deepEqual(countPatterns(src), { link: 2 });
  assert.deepEqual(countPatterns("<Link to={`/teams/${t.id}`}>{t.name}</Link>\n<span>/riders/</span>"), {});
});

test("rækkeklik via navigate og RiderNameCell tælles ikke", () => {
  const src = "onClick={() => navigate(`/riders/${r.id}`)}\n<RiderNameCell id={r.id} />";
  assert.deepEqual(countPatterns(src), {});
});

test("komponentens egne filer og tests springes over", () => {
  assert.equal(isScannedFile("frontend/src/components/rider/RiderNameCell.jsx"), false);
  assert.equal(isScannedFile("frontend/src/components/RiderLink.jsx"), false);
  assert.equal(isScannedFile("frontend/src/pages/X.test.jsx"), false);
  assert.equal(isScannedFile("frontend/src/lib/x.js"), false);
  assert.equal(isScannedFile("frontend/src/pages/RidersPage.jsx"), true);
});

test("ny fil og flere steder end baseline er overtrædelser; færre skal låses i baselinen", () => {
  const baseline = { "a.jsx": { riderlink: 2 } };
  const { violations, shrunk } = compare(baseline, { "a.jsx": { riderlink: 3 }, "b.jsx": { link: 1 } });
  assert.deepEqual(violations.map((v) => `${v.file}:${v.key}`), ["a.jsx:riderlink", "b.jsx:link"]);
  assert.equal(shrunk.length, 0);
  const res = compare(baseline, { "a.jsx": { riderlink: 1 } });
  assert.equal(res.violations.length, 0);
  assert.equal(res.shrunk.length, 1);
});

test("repoet består mod den committede baseline", async () => {
  const { readFileSync } = await import("node:fs");
  const baseline = JSON.parse(readFileSync(new URL("./rider-name-baseline.json", import.meta.url), "utf8"));
  assert.deepEqual(compare(baseline, scan()).violations, []);
});
