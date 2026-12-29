// Tests for carry-forward-assets.mjs (#5162, K2).
//
// Lageret er en lokal mappe (samme interface som Supabase-bucketen), så
// testene kører hele kæden: release A og B uploades, release C bygges og skal
// bagefter kunne servere A's og B's filer.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";

import { CARRIED_SIDECAR, FLOOR_RELEASES, MAX_RELEASES, createSupabaseStore } from "./lib/releaseAssetsStore.mjs";
import { IntegrityError, carryForwardAssets, main, planCarry, selectReleases, timeFloorReleaseIds, timeFloorWindowHours } from "./carry-forward-assets.mjs";
import { uploadReleaseAssets } from "./upload-release-assets.mjs";

const quiet = () => {};

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `cz-${prefix}-`));
}

function write(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function makeDist(frontend, assets) {
  const dist = tmp(`dist-${frontend}`);
  write(dist, "version.json", JSON.stringify({ release: `sha-${frontend}`, frontend }));
  for (const [name, content] of Object.entries(assets)) write(dist, name, content);
  return dist;
}

/** Uploader en release til lageret og sætter manifestets mtime (= oprettelsestid). */
async function publish(storeDir, frontend, assets, ageMinutes) {
  const dist = makeDist(frontend, assets);
  await uploadReleaseAssets({ distDir: dist, env: { CZ_RELEASE_ASSETS_LOCAL_DIR: storeDir }, log: quiet });
  const when = new Date(Date.now() - ageMinutes * 60_000);
  fs.utimesSync(path.join(storeDir, "manifests", `${frontend}.json`), when, when);
  return dist;
}

const env = (storeDir, extra = {}) => ({ CZ_RELEASE_ASSETS_LOCAL_DIR: storeDir, ...extra });
const readSidecar = (dist) => JSON.parse(fs.readFileSync(path.join(dist, CARRIED_SIDECAR), "utf8"));

test("filer fra 2 releases baeres videre; delt navn springes over; sidecar navngiver kun de baarne", async () => {
  const store = tmp("store");
  await publish(store, "relA", { "assets/index-AAA1.js": "A entry\n", "assets/Auctions-AUC1.js": "A auctions\n", "assets/shared-SHR1.js": "delt\n" }, 30);
  await publish(store, "relB", { "assets/index-BBB1.js": "B entry\n", "assets/shared-SHR1.js": "delt\n" }, 20);

  const distC = makeDist("relC", { "assets/index-CCC1.js": "C entry\n", "assets/shared-SHR1.js": "delt\n" });
  const lines = [];
  const result = await carryForwardAssets({ distDir: distC, env: env(store), log: (m) => lines.push(m), warn: quiet });

  assert.equal(result.status, "carried");
  assert.deepEqual(result.carried, ["assets/Auctions-AUC1.js", "assets/index-AAA1.js", "assets/index-BBB1.js"]);
  assert.equal(fs.readFileSync(path.join(distC, "assets/index-AAA1.js"), "utf8"), "A entry\n");
  assert.equal(fs.readFileSync(path.join(distC, "assets/shared-SHR1.js"), "utf8"), "delt\n", "buildets egen fil vinder");
  assert.deepEqual(readSidecar(distC).carried, result.carried);
  assert.match(lines.join("\n"), /3 filer fra 2 releases båret videre/);
  assert.match(lines.join("\n"), /retention\.json findes ikke endnu/);

  // Upload af C bagefter registrerer KUN C's egne filer.
  await uploadReleaseAssets({ distDir: distC, env: env(store), log: quiet });
  const manifestC = JSON.parse(fs.readFileSync(path.join(store, "manifests", "relC.json"), "utf8"));
  assert.deepEqual(manifestC.files.map((f) => f.name), ["assets/index-CCC1.js", "assets/shared-SHR1.js"]);
});

const CLOCK = Date.parse("2026-12-29T07:00:00Z");
const PUBLISHED = "2026-12-29T06:30:00.000Z";

/** Supabase-lageret, hvor `objects` er bucketens indhold: sti -> de bytes, der ligger dér. */
function supabaseWith(objects) {
  const fetchImpl = async (url, init) => {
    if (init.method === "POST") {
      const { prefix } = JSON.parse(init.body);
      const rows = Object.keys(objects).filter((p) => p.startsWith("manifests/") && prefix.startsWith("manifests"))
        .map((p) => ({ id: p, name: path.basename(p), created_at: PUBLISHED }));
      return { ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) };
    }
    const found = objects[decodeURIComponent(String(url).split("/frontend-release-assets/")[1])];
    if (!found) return { ok: false, status: 404, text: async () => "not found" };
    return { ok: true, status: 200, arrayBuffer: async () => found };
  };
  return createSupabaseStore({ url: "https://p.supabase.co", key: "sb_secret_x", fetchImpl });
}

function manifestFor(frontend, files) {
  return Buffer.from(JSON.stringify({
    schema: 1, frontend, release: `sha-${frontend}`, uploadedAt: PUBLISHED,
    files: Object.entries(files).map(([name, content]) => ({
      name, sha256: crypto.createHash("sha256").update(content).digest("hex"), bytes: content.length,
    })),
  }));
}

test("pakkede og almindelige filer i lageret baeres begge uaendret videre (#5162)", async () => {
  const files = { "assets/packed-AAA1.js": Buffer.from("export const a = 'æøå';\n"), "assets/plain-BBB1.js": Buffer.from("export const b = 2;\n") };
  const store = supabaseWith({
    "manifests/relA.json": manifestFor("relA", files),
    "assets/packed-AAA1.js": gzipSync(files["assets/packed-AAA1.js"]),
    "assets/plain-BBB1.js": files["assets/plain-BBB1.js"],
  });
  const dist = makeDist("relB", { "assets/index-CCC1.js": "ny\n" });
  const result = await carryForwardAssets({ distDir: dist, env: {}, store, now: () => CLOCK, log: quiet, warn: quiet });
  assert.deepEqual(result.carried, Object.keys(files));
  for (const [name, content] of Object.entries(files)) assert.deepEqual(fs.readFileSync(path.join(dist, name)), content);
});

test("en pakket fil med forkert eller oedelagt indhold stopper byggeriet (#5162)", async () => {
  const good = Buffer.from("export const a = 1;\n");
  for (const stored of [gzipSync(Buffer.from("export const a = 2;\n")), gzipSync(good).subarray(0, 15)]) {
    const store = supabaseWith({ "manifests/relA.json": manifestFor("relA", { "assets/a-AAA1.js": good }), "assets/a-AAA1.js": stored });
    const dist = makeDist("relB", { "assets/index-CCC1.js": "ny\n" });
    await assert.rejects(carryForwardAssets({ distDir: dist, env: {}, store, now: () => CLOCK, log: quiet, warn: quiet }), IntegrityError);
    assert.equal(fs.existsSync(path.join(dist, "assets/a-AAA1.js")), false);
  }
});

test("retention.json styrer hvilke releases der baeres (forenet med gulvet)", async () => {
  const store = tmp("store");
  await publish(store, "relOld", { "assets/old-OLD1.js": "gammel\n" }, 500);
  for (const [i, id] of ["rel1", "rel2", "rel3", "rel4"].entries()) {
    await publish(store, id, { [`assets/p-${id.toUpperCase()}x.js`]: `${id}\n` }, 100 - i * 10);
  }
  write(store, "retention.json", JSON.stringify({ schema: 1, releases: ["rel4", "relOld"] }));

  const dist = makeDist("relNew", { "assets/index-NEW1.js": "ny\n" });
  const result = await carryForwardAssets({ distDir: dist, env: env(store), log: quiet, warn: quiet });
  // gulv (3 nyeste + 1 for den aktuelle) foerst: rel4, rel3, rel2, rel1; saa retention: relOld.
  assert.deepEqual(result.releases, ["rel4", "rel3", "rel2", "rel1", "relOld"]);
  assert.ok(fs.existsSync(path.join(dist, "assets/old-OLD1.js")), "retention holder en gammel release i live");
});

test("sha256-mismatch KASTER altid, ogsaa lokalt (en forkert fil bag immutable selvheler aldrig)", async () => {
  const store = tmp("store");
  await publish(store, "relA", { "assets/index-AAA1.js": "A entry\n" }, 10);
  fs.writeFileSync(path.join(store, "assets", "index-AAA1.js"), "MANIPULERET\n");
  const dist = makeDist("relB", { "assets/index-BBB1.js": "B\n" });
  await assert.rejects(carryForwardAssets({ distDir: dist, env: env(store), log: quiet, warn: quiet }), IntegrityError);
  assert.ok(!fs.existsSync(path.join(dist, "assets/index-AAA1.js")), "den forkerte fil skrives ikke");
  assert.deepEqual(readSidecar(dist).carried, []);
});

test("samme navn med to forskellige sha256 i to manifester = korruption", () => {
  const sha = (c) => c.repeat(64);
  assert.throws(
    () =>
      planCarry({
        manifests: [
          { frontend: "a", files: [{ name: "assets/x-X1.js", sha256: sha("a"), bytes: 1 }] },
          { frontend: "b", files: [{ name: "assets/x-X1.js", sha256: sha("b"), bytes: 1 }] },
        ],
        presentNames: [],
      }),
    IntegrityError,
  );
});

test("uden noegle: springer over med tydelig linje og exit 0 (lokalt build skal virke)", async () => {
  const dist = makeDist("relA", { "assets/index-AAA1.js": "A\n" });
  const lines = [];
  const result = await carryForwardAssets({ distDir: dist, env: {}, log: (m) => lines.push(m) });
  assert.equal(result.status, "skipped");
  assert.match(lines[0], /springer over: .*mangler i miljøet/);
  assert.deepEqual(readSidecar(dist), { frontend: "relA", carried: [] });

  const origLog = console.log;
  console.log = quiet;
  try {
    assert.equal(await main(["--dist", dist], {}), 0);
  } finally {
    console.log = origLog;
  }
});

test("lagerfejl: preview/lokal fortsaetter uden carry-forward; Vercel production fejler; noedventil virker", async () => {
  const store = tmp("store");
  write(store, "retention.json", "{ ikke json");
  const dist = () => makeDist("relA", { "assets/index-AAA1.js": "A\n" });

  const soft = await carryForwardAssets({ distDir: dist(), env: env(store, { VERCEL: "1", VERCEL_ENV: "preview" }), log: quiet, warn: quiet });
  assert.equal(soft.status, "failed-soft");

  await assert.rejects(
    carryForwardAssets({ distDir: dist(), env: env(store, { VERCEL: "1", VERCEL_ENV: "production" }), log: quiet, warn: quiet }),
    SyntaxError,
  );

  const valve = await carryForwardAssets({
    distDir: dist(),
    env: env(store, { VERCEL: "1", VERCEL_ENV: "production", CZ_CARRY_FORWARD_ALLOW_FAILURE: "1" }),
    log: quiet,
    warn: quiet,
  });
  assert.equal(valve.status, "failed-soft");
});

test("retention naevner en release uden manifest: advarsel, ikke fejl", async () => {
  const store = tmp("store");
  await publish(store, "relA", { "assets/index-AAA1.js": "A\n" }, 10);
  write(store, "retention.json", JSON.stringify({ schema: 1, releases: ["relGhost", "relA"] }));
  const warnings = [];
  const result = await carryForwardAssets({
    distDir: makeDist("relB", { "assets/index-BBB1.js": "B\n" }),
    env: env(store),
    log: quiet,
    warn: (m) => warnings.push(m),
  });
  assert.deepEqual(result.releases, ["relA"]);
  assert.match(warnings.join("\n"), /relGhost/);
});

test("den aktuelle release baeres aldrig ind i sig selv, og listen er dublet-fri", () => {
  assert.deepEqual(selectReleases({ retentionIds: ["b", "a", "cur"], floorIds: ["cur", "b", "c"], currentId: "cur" }), {
    ids: ["b", "c", "a"],
    dropped: [],
  });
});

test("loftet skaerer aldrig gulv/tidsgulv vaek til fordel for aeldre retention-releases", () => {
  const cap = MAX_RELEASES + FLOOR_RELEASES;
  const floorIds = ["cur", "f1", "f2", "f3"];
  const timeFloorIds = Array.from({ length: MAX_RELEASES }, (_, i) => `t${i}`);
  const retentionIds = Array.from({ length: cap }, (_, i) => `old${i}`);
  const { ids, dropped } = selectReleases({ retentionIds, floorIds, timeFloorIds, currentId: "cur" });
  assert.equal(ids.length, cap);
  for (const id of ["f1", "f2", "f3", ...timeFloorIds]) assert.ok(ids.includes(id), `${id} skal baeres`);
  assert.ok(dropped.length > 0 && dropped.every((id) => id.startsWith("old")));
});

test("over loftet: build-loggen advarer om de droppede retention-releases", async () => {
  const store = tmp("store");
  await publish(store, "relA", { "assets/index-AAA1.js": "A\n" }, 10);
  const many = Array.from({ length: MAX_RELEASES + FLOOR_RELEASES + 2 }, (_, i) => `relOld${i}`);
  write(store, "retention.json", JSON.stringify({ schema: 1, generated_at: new Date().toISOString(), releases: ["relA", ...many] }));
  const warnings = [];
  await carryForwardAssets({
    distDir: makeDist("relB", { "assets/index-BBB1.js": "B\n" }),
    env: env(store),
    log: quiet,
    warn: (m) => warnings.push(m),
  });
  assert.match(warnings.join("\n"), /over loftet/);
});

// ── Tidsgulvet (#5162, 11/10) ────────────────────────────────────────────────
//
// Prod-fund 11/10: retention.json var aldrig skrevet, så kun "3 nyeste" blev
// båret. En auktionsfane fra en release afløst ca. 21 t før var nr. 5 bagud og
// fik 404. Tidsgulvet bærer alt afløst inden for 72 t, uanset telemetri.

const HOUR = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();

test("tidsgulv: alt afløst inden for 72 t er med, ældre er ude, den aktuelle udelades", () => {
  const now = Date.parse("2026-10-11T08:47:00Z");
  // nyeste først; hver release afløses af den foregående rækkes oprettelse
  const rows = [
    { id: "r8", createdAt: iso(now - 1 * HOUR) }, // lever (afløses først af dette build)
    { id: "r7", createdAt: iso(now - 13 * HOUR) }, // afløst for 1 t siden
    { id: "r6", createdAt: iso(now - 15 * HOUR) },
    { id: "r5", createdAt: iso(now - 17 * HOUR) },
    { id: "r4", createdAt: iso(now - 19 * HOUR) },
    { id: "auction", createdAt: iso(now - 21 * HOUR) }, // afløst for 19 t siden: nr. 6 bagud
    { id: "r2", createdAt: iso(now - 80 * HOUR) }, // afløst for 21 t siden (r3 = auction): med
    { id: "r1", createdAt: iso(now - 100 * HOUR) }, // afløst for 80 t siden: ude
    { id: "noDate", createdAt: null },
  ];
  const { ids, capped } = timeFloorReleaseIds({ rows, currentId: "r7", now });
  assert.deepEqual(ids, ["r8", "r6", "r5", "r4", "auction", "r2"]);
  assert.deepEqual(capped, []);
});

test("tidsgulv: loftet på MAX_RELEASES holdes, resten returneres som capped", () => {
  const now = Date.parse("2026-10-11T00:00:00Z");
  const rows = Array.from({ length: MAX_RELEASES + 5 }, (_, i) => ({ id: `r${i}`, createdAt: iso(now - i * HOUR) }));
  const { ids, capped } = timeFloorReleaseIds({ rows, currentId: "none", now });
  assert.equal(ids.length, MAX_RELEASES);
  assert.equal(capped.length, 5);
  assert.equal(ids[0], "r0");
});

test("uden retention.json baeres en release der er 5 bagud men afloest for under 72 t (10/10-scenariet)", async () => {
  const store = tmp("store");
  // 'auction' oprettet for 22 t siden, afløst for 21 t siden; derefter 5 nyere releases.
  await publish(store, "relAncient", { "assets/ancient-ANC1.js": "for gammel\n" }, 100 * 60);
  await publish(store, "auction", { "assets/AuctionsPage-AUC9.js": "auktion\n" }, 22 * 60);
  for (const [i, id] of ["n1", "n2", "n3", "n4", "n5"].entries()) {
    await publish(store, id, { [`assets/p-${id.toUpperCase()}x.js`]: `${id}\n` }, (21 - i * 4) * 60);
  }

  const dist = makeDist("relLive", { "assets/index-LIVE1.js": "live\n" });
  const lines = [];
  const result = await carryForwardAssets({ distDir: dist, env: env(store), log: (m) => lines.push(m), warn: quiet });

  assert.ok(fs.existsSync(path.join(dist, "assets/AuctionsPage-AUC9.js")), "auktionsfanens chunk skal findes på det nye deploy");
  assert.ok(result.releases.includes("auction"));
  // relAncient blev afløst af 'auction' for 22 t siden → stadig inden for 72 t.
  assert.ok(result.releases.includes("relAncient"));
  // Uden måling er vinduet hele målevinduet (7 døgn), ikke 72 t.
  assert.match(lines.join("\n"), /tidsgulvet \(afløst inden for 168 t: 7 releases\)/);
});

test("tidsgulv med frisk maaling: en release afloest for over 72 t siden baeres ikke", async () => {
  const store = tmp("store");
  await publish(store, "relGone", { "assets/gone-GON1.js": "væk\n" }, 200 * 60);
  // relGone afløst af relB for 100 t siden; relB..relE er nyere.
  for (const [i, id] of ["relB", "relC", "relD", "relE"].entries()) {
    await publish(store, id, { [`assets/p-${id.toUpperCase()}x.js`]: `${id}\n` }, (100 - i * 10) * 60);
  }
  write(store, "retention.json", JSON.stringify({ schema: 1, generated_at: new Date().toISOString(), releases: ["relE"] }));
  const dist = makeDist("relLive", { "assets/index-LIVE1.js": "live\n" });
  const result = await carryForwardAssets({ distDir: dist, env: env(store), log: quiet, warn: quiet });
  assert.ok(!result.releases.includes("relGone"));
  assert.ok(!fs.existsSync(path.join(dist, "assets/gone-GON1.js")));
});

test("tidsgulvets vindue: 72 t med frisk maaling; 7 doegn uden, ved tom liste eller forældet maaling", () => {
  const now = Date.parse("2026-10-11T12:00:00Z");
  const measured = (hoursAgo, releases = ["a"]) => ({ schema: 1, generated_at: iso(now - hoursAgo * HOUR), releases });
  assert.equal(timeFloorWindowHours(measured(2), now), 72);
  assert.equal(timeFloorWindowHours(null, now), 168);
  assert.equal(timeFloorWindowHours(measured(2, []), now), 168);
  assert.equal(timeFloorWindowHours(measured(73), now), 168);
  assert.equal(timeFloorWindowHours({ schema: 1, releases: ["a"] }, now), 168, "uden generated_at regnes målingen ikke som frisk");
});

test("et manifest kan ikke skrive uden for dist/assets", async () => {
  const store = tmp("store");
  write(store, "manifests/relEvil.json", JSON.stringify({
    schema: 1,
    frontend: "relEvil",
    files: [{ name: "assets/../../evil.js", sha256: crypto.createHash("sha256").update("x").digest("hex"), bytes: 1 }],
  }));
  await assert.rejects(
    carryForwardAssets({ distDir: makeDist("relB", { "assets/index-BBB1.js": "B\n" }), env: env(store), log: quiet, warn: quiet }),
    /ugyldig fil-post/,
  );
});
