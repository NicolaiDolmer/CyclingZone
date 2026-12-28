// #8389 / #9392: loft over, hvor mange opslag en side må sende, og hvor mange der må vente på
// hinanden. Hver ventende tur til databasen koster ~50 ms, så kæden er det, spilleren mærker.
// Bliver prøven rød: hent det nye opslag samtidig med resten (se warm() i pageReads8389.js).
// Hæv kun loftet, hvis opslaget virkelig må vente.
import test, { after, before, mock } from "node:test";
import assert from "node:assert/strict";
import { buildWorld, USER } from "./__fixtures__/pageReads8389World.js";
import { startFakePostgrest } from "./__fixtures__/pageReads8389Server.js";
import { MAX_CONCURRENT_READS } from "./pageReads8389.js";

const BUDGET = {
  "/training/me": { chain: 10, lookups: 80 },
  "/races/:raceId/selection": { chain: 8, lookups: 50 },
};
const KINDS = ["normal", "race_day", "late_night", "train_now", "cutover"];

let server; let router; let clearFlags;
before(async () => {
  server = await startFakePostgrest({ tables: {} });
  process.env.SUPABASE_URL = server.url;
  process.env.SUPABASE_SERVICE_KEY = "test-service-key";
  ({ default: router } = await import("../routes/api.js"));
  ({ clearFlagStageCache: clearFlags } = await import("./featureStage.js"));
});
after(async () => { mock.timers.reset(); await server.close(); });

async function view(path, team, params) {
  const handle = router.stack.find((l) => l.route?.path === path && l.route.methods.get).route.stack.at(-1).handle;
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
  clearFlags();
  // En tidligere visnings opvarmning kan stadig være i gang. Den må ikke tælle med i denne.
  await server.idle();
  server.reset();
  await handle({ team: { ...team }, user: { id: USER }, params, body: {}, query: {}, headers: {} }, res);
  return { code: res.code, body: res.body, chain: server.rounds(), lookups: server.log.length, peak: server.peak(), log: [...server.log] };
}

for (const [i, kind] of KINDS.entries()) {
  test(`${kind}: Træning og udtagelsen holder loftet over opslag`, async () => {
    const now = new Date(kind === "late_night" ? "2026-12-15T00:20:00+01:00" : "2026-12-15T13:10:00+01:00");
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now });
    const world = buildWorld({ seed: 20 + i, now, kind, riders: 24, switches: "on" });
    server.setWorld({ ...world, delayMs: 12 });
    for (const [path, params] of [["/training/me", {}], ["/races/:raceId/selection", { raceId: world.raceIds[0] }]]) {
      await view(path, world.team, params); // første visning efter en opstart lærer kontakternes navne
      let best = null;
      // En travl maskine kan kun få kæden til at se længere ud, aldrig kortere: bedste måling
      // tæller. Er kæden for lang efter tre målinger, måles der op til syv gange mere med
      // langsommere svar. Med 12 ms når et samtidigt opslag på en presset maskine at blive talt
      // som et ekstra trin (28/12: 11 mod loftet 10 i alle ti målinger). Med 60 ms sker det langt sjældnere.
      // En side, der virkelig venter for længe, er for lang i alle ti og bliver stadig rød.
      const { chain: maxChain } = BUDGET[path];
      for (let n = 0; n < 3 || (n < 10 && best.chain > maxChain); n += 1) {
        server.setWorld({ ...world, delayMs: n < 3 ? 12 : 60 });
        const seen = await view(path, world.team, params);
        assert.equal(seen.code, 200);
        assert.ok(seen.peak <= MAX_CONCURRENT_READS, `${path} (${kind}): ${seen.peak} opslag i gang på én gang, loftet er ${MAX_CONCURRENT_READS}`);
        const spent = seen.log.filter((e) => e.name === "rpc/find_spent_race_days").map((e) => e.args);
        assert.equal(new Set(spent).size, spent.length, `${path} (${kind}): brugte løbsdage hentes to gange med samme spørgsmål`);
        if (path !== "/training/me") assert.equal(seen.body.enabled, true, "prøven skal måle den rigtige side, ikke en slukket");
        if (!best || seen.chain < best.chain) best = seen;
      }
      const limit = BUDGET[path];
      assert.ok(best.chain <= limit.chain, `${path} (${kind}): ${best.chain} opslag venter på hinanden, loftet er ${limit.chain}`);
      assert.ok(best.lookups <= limit.lookups, `${path} (${kind}): ${best.lookups} opslag, loftet er ${limit.lookups}`);
    }
  });
}
