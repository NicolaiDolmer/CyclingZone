// Spor 9 (5/12): preview-mocken skal vise den træningsside, spillerne ser. Hver trænings- og
// akademikontakt, som registret melder live, skal være on i mockens /api/feature-flags-svar,
// når ingen URL-parameter slukker den. Ellers tester ejeren en gammel side på preview.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const store = new Map<string, string>();
const fakeWindow = { location: { search: "" } };
const fakeStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
};
Object.assign(globalThis, { window: fakeWindow, localStorage: fakeStorage });

const { betaAccessMockRoute } = await import("./betaAccessMock.js");

function liveRegistryFlags(areas: string[]): string[] {
  const url = new URL("../../../docs/FEATURE_REGISTRY.yml", import.meta.url);
  const lines = fs.readFileSync(fileURLToPath(url), "utf8").split(/\r?\n/);
  const entries: Record<string, string>[] = [];
  for (const line of lines) {
    if (line.startsWith("  - id: ")) entries.push({});
    const m = line.match(/^ {4}(area|state|flag): (\S+)/);
    if (m && entries.length) entries[entries.length - 1][m[1]] = m[2];
  }
  return entries.filter((e) => areas.includes(e.area) && e.state === "live" && e.flag).map((e) => e.flag);
}

async function previewFlags(): Promise<Record<string, boolean>> {
  const res = betaAccessMockRoute("https://preview.example/api/feature-flags", "GET");
  assert.ok(res, "mocken svarede ikke på /api/feature-flags");
  return (await res.json()).flags;
}

test("live trænings- og akademikontakter er on i preview som standard", async () => {
  store.clear();
  const flags = await previewFlags();
  const live = liveRegistryFlags(["training", "academy"]).filter((key) => key in flags);
  assert.ok(live.length >= 20, `for få kontakter fundet (${live.length}), registret er nok ikke læst rigtigt`);
  const off = live.filter((key) => flags[key] !== true);
  assert.deepEqual(off, [], `live i registret, men off på preview: ${off.join(", ")}`);
});

test("en URL-parameter kan stadig slukke den nye træningsside", async () => {
  store.clear();
  fakeWindow.location.search = "?trainingR5=0&trainingW1=0&xp=0";
  const flags = await previewFlags();
  fakeWindow.location.search = "";
  store.clear();
  assert.equal(flags.training_page_r5, false);
  assert.equal(flags.training_w1_v2, false);
  assert.equal(flags.development_xp_model, false);
});
