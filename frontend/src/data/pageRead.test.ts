// #8389 / #9392: det sidst sete vises straks, men et gem bygger kun på besøgets eget svar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { onlineManager } from "@tanstack/react-query";
import { transformSync } from "rolldown/utils";
import { createDataRuntime } from "./queryRuntime.ts";
import { ensureFresh, isFresh, markPrefetched, patchData, PREFETCH_USABLE_MS, visitStart } from "./pageRead.ts";
import { queryKeys } from "./queryKeys.ts";

// Vite sætter import.meta.env; node gør ikke. Intet kald når et netværk: der er intet login-token.
const ENV = '({ DEV: false, VITE_API_URL: "", VITE_SUPABASE_URL: "http://localhost:54321", VITE_SUPABASE_ANON_KEY: "test" })';
const loader = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
      for (const ext of [".js", ".ts", ".jsx", ".tsx"]) {
        try { return nextResolve(specifier + ext, context); } catch { /* prøv næste endelse */ }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const lang = url.includes("/frontend/src/") ? url.match(/\.(tsx|jsx|ts|js)$/)?.[1] as "ts" | undefined : undefined;
    if (!lang) return nextLoad(url, context);
    const source = readFileSync(new URL(url), "utf8").replaceAll("import.meta.env", ENV);
    return { format: "module", shortCircuit: true, source: transformSync(new URL(url).pathname, source, { lang, jsx: { runtime: "automatic" } }).code };
  },
});
const { createPrefetcher, MAX_PER_MINUTE, readsFor } = await import("./prefetchPages.ts");
const { forgetSelections, readSelection, rememberSelection, rememberedSelection } = await import("./selectionData.ts");
const { keepNewerPlans, trainingWrites } = await import("./trainingData.ts");
loader.deregister();

const signedIn = (viewer = "viewer-a") => { const runtime = createDataRuntime({ gcTime: Infinity }); runtime.setViewer(viewer); return runtime; };

test("et husket svar er ikke friskt ved et nyt besøg, og handlingen venter på det nye", async () => {
  const { client } = signedIn();
  const queryKey = ["x"];
  client.setQueryData(queryKey, "gammel", { updatedAt: Date.now() - 60_000 });
  const start = visitStart(client, queryKey);
  assert.equal(isFresh(client, queryKey, start), false);
  let reads = 0;
  assert.equal(await ensureFresh(client, { queryKey, queryFn: async () => { reads += 1; return "ny"; } }, start), true);
  assert.equal(client.getQueryData(queryKey), "ny");
  assert.equal(reads, 1);
});

test("kan det friske ikke hentes, må handlingen ikke sendes, og det gamle bliver stående", async () => {
  const { client } = signedIn();
  client.setQueryData(["x"], "gammel", { updatedAt: 1 });
  assert.equal(await ensureFresh(client, { queryKey: ["x"], queryFn: async () => { throw new Error("nede"); } }, Date.now()), false);
  assert.equal(client.getQueryData(["x"]), "gammel");
});

test("uden forbindelse fejler ventetiden med det samme i stedet for at stå stille", async () => {
  const { client } = signedIn();
  onlineManager.setOnline(false);
  try {
    assert.equal(await ensureFresh(client, { queryKey: ["x"], queryFn: async () => { throw new Error("offline"); } }, Date.now()), false);
  } finally { onlineManager.setOnline(true); }
  assert.match(readFileSync(new URL("./usePageRead.ts", import.meta.url), "utf8"), /networkMode: "always"/);
});

test("en forudhentning tæller som besøgets svar én gang og kun kort", () => {
  const { client } = signedIn();
  markPrefetched(client, ["x"], 1_000);
  assert.equal(visitStart(client, ["x"], 1_500), 1_000);
  assert.equal(visitStart(client, ["x"], 1_600), 1_600, "næste besøg henter igen");
  markPrefetched(client, ["x"], 1_000);
  assert.equal(visitStart(client, ["x"], 1_001 + PREFETCH_USABLE_MS), 1_001 + PREFETCH_USABLE_MS);
});

test("en fejlet forudhentning tæller ikke, og uden forbindelse fejler den i stedet for at hænge", async () => {
  const runtime = signedIn();
  const key = queryKeys.training.me(runtime.scope());
  runtime.client.setQueryData(key, { plans: {} }, { updatedAt: Date.now() - 60_000 });
  onlineManager.setOnline(false);
  try {
    assert.equal(createPrefetcher(() => runtime)({ page: "training" }), true);
    for (let i = 0; i < 100 && runtime.client.getQueryState(key)?.fetchStatus !== "idle"; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(runtime.client.getQueryState(key)?.fetchStatus, "idle", "ikke sat på pause");
  } finally { onlineManager.setOnline(true); }
  const later = Date.now() + 5;
  assert.equal(visitStart(runtime.client, key, later), later);
});

test("et gem retter det huskede svar uden at gøre det nyere", () => {
  const { client } = signedIn();
  client.setQueryData(["x"], { a: 1 }, { updatedAt: 123 });
  patchData<{ a: number }>(client, ["x"], (d) => ({ a: d.a + 1 }));
  assert.deepEqual(client.getQueryData(["x"]), { a: 2 });
  assert.equal(client.getQueryState(["x"])?.dataUpdatedAt, 123);
  patchData(client, ["findes ikke"], () => 1);
  assert.equal(client.getQueryData(["findes ikke"]), undefined);
});

test("en læsning under et plan-gem lægger ikke den gamle plan tilbage", () => {
  const known = { slots: 1, plans: { r: "ny" }, condition: "gammel" };
  assert.deepEqual(keepNewerPlans({ slots: 2, plans: { r: "gammel" }, condition: "ny" }, known, new Set(["r"])), { slots: 1, plans: { r: "ny" }, condition: "ny" });
  assert.deepEqual(keepNewerPlans({ plans: 2 }, known, new Set()), { plans: 2 });
  // En anden rytter, der er ændret på en anden enhed, får serverens plan. En fjernet plan kommer ikke igen.
  assert.deepEqual(keepNewerPlans({ plans: { r: "gammel", b: "server", c: "gammel" } }, { slots: 1, plans: { r: "ny", b: "husket" } }, new Set(["r", "c"])).plans, { r: "ny", b: "server" });
  const runtime = signedIn();
  assert.equal(trainingWrites(runtime, 1), trainingWrites(runtime, 1), "samme kø på tværs af sider");
  assert.notEqual(trainingWrites(runtime, 1), trainingWrites(runtime, 2), "ny kø for et nyt login");
});

test("et andet login og et andet hold ser aldrig det forriges svar", () => {
  const runtime = signedIn();
  runtime.setTeam("team-a");
  rememberSelection("race", { hemmeligt: true }, runtime.scope().generation, runtime);
  runtime.client.setQueryData(queryKeys.training.me(runtime.scope()), { hemmeligt: true });
  runtime.setTeam("team-b");
  assert.equal(rememberedSelection("race", runtime), null);
  assert.equal(runtime.client.getQueryCache().getAll().length, 0);
  rememberSelection("race", { hemmeligt: true }, runtime.scope().generation, runtime);
  const oldLogin = runtime.scope().generation;
  runtime.setViewer("viewer-b");
  assert.equal(rememberedSelection("race", runtime), null);
  rememberSelection("race", { hemmeligt: true }, oldLogin, runtime);
  assert.equal(rememberedSelection("race", runtime), null, "et sent gem fra det gamle login huskes ikke");
  runtime.setViewer(null);
  assert.equal(rememberedSelection("race", runtime), null);
});

test("en ændret udtagelse et andet sted glemmer alle huskede trupper, men ikke Træning", () => {
  const runtime = signedIn();
  rememberSelection("r1", { a: 1 }, runtime.scope().generation, runtime);
  rememberSelection("r2", { a: 1 }, runtime.scope().generation, runtime);
  runtime.client.setQueryData(queryKeys.training.me(runtime.scope()), { a: 1 });
  forgetSelections(runtime);
  assert.equal(rememberedSelection("r1", runtime), null);
  assert.equal(rememberedSelection("r2", runtime), null);
  assert.equal(runtime.client.getQueryCache().getAll().length, 1);
});

test("forudhentning: kun med login, én gang pr. side og aldrig over loftet", () => {
  const runtime = createDataRuntime({ gcTime: Infinity });
  let now = 0;
  const fetched: string[] = [];
  runtime.client.prefetchQuery = async (options: { queryKey: readonly unknown[] }) => { fetched.push(String(options.queryKey[4])); };
  const prefetch = createPrefetcher(() => runtime, () => now);
  assert.equal(prefetch({ page: "training" }), false, "uden login hentes intet");
  runtime.setViewer("viewer-a");
  assert.equal(prefetch({ page: "training" }), true);
  assert.deepEqual(fetched, ["training:me", "training:roster"]);
  assert.equal(prefetch({ page: "training" }), false);
  for (let i = 0; i < 20; i += 1) prefetch({ page: "selection", raceId: `r${i}` });
  assert.equal(fetched.length, 2 + (MAX_PER_MINUTE - 1));
  now = 61_000;
  assert.equal(prefetch({ page: "training" }), true);
});

test("forudhentning og side bruger samme nøgle", () => {
  const runtime = signedIn();
  const scope = runtime.scope();
  assert.deepEqual(readsFor(runtime, scope, { page: "selection", raceId: "r1" })[0]?.queryKey, queryKeys.race.teamEntry(scope, "r1"));
  assert.deepEqual(readsFor(runtime, scope, { page: "training" })[0]?.queryKey, queryKeys.training.me(scope));
});

test("et besøg efter en frisk forudhentning sender ikke kaldet igen; ellers gør det", async () => {
  const runtime = signedIn();
  const key = queryKeys.race.teamEntry(runtime.scope(), "r1");
  markPrefetched(runtime.client, key);
  runtime.client.setQueryData(key, { fra: "forud" });
  assert.deepEqual(await readSelection("r1", { visit: true }, runtime), { fra: "forud" });
  // Uden en forudhentning går besøget til serveren; her uden login-token, så læsningen fejler.
  await new Promise((resolve) => setTimeout(resolve, 2));
  await assert.rejects(readSelection("r1", { visit: true }, runtime));
});
