import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import i18next from "i18next";
import ICU from "i18next-icu";
import { buildInboxEntries, countInboxMessages, digestOptionsFromFlags, type DigestEntry, type InboxRow } from "./inboxDigests.ts";
import { groupNotifications } from "./groupNotifications.js";

const ON = { academy: true };
const START = Date.parse("2026-12-16T18:00:00Z");
const time = (minutes: number) => new Date(START + minutes * 60_000).toISOString();

type Extra = Partial<InboxRow>;
function signed(rider: string, minutes: number, { name = rider, season = 6 as number | null, ...extra }: Extra & { name?: string | null; season?: number | null } = {}): InboxRow {
  return {
    id: `signed-${rider}-${minutes}`, type: "academy_signed", related_id: rider, is_read: false, created_at: time(minutes),
    metadata: { messageCode: "notif.academySigned.message", ...(name ? { riderName: name } : {}), ...(season === null ? {} : { contractEndSeason: season }) },
    ...extra,
  };
}
function contract(rider: string, minutes: number, season = 6, extra: Extra = {}): InboxRow {
  return {
    id: `contract-${rider}-${minutes}`, type: "contract_expiring", related_id: rider, is_read: false, created_at: time(minutes),
    metadata: { messageParams: { rider, season } }, ...extra,
  };
}
const digestsOf = (rows: InboxRow[]) => buildInboxEntries(rows, ON).filter((entry) => "digest" in entry && entry.digest) as DigestEntry[];

const four = ["Ada", "Bo", "Cy", "Di"].flatMap((name, index) => [contract(name, index * 3), signed(name, index * 3 + 0.01)]);

test("fire underskrifter og fire kontraktvarsler bliver til én linje med alle navne", () => {
  const entries = buildInboxEntries(four, ON);
  assert.equal(entries.length, 1);
  const [entry] = digestsOf(four);
  assert.deepEqual(entry.digest.riders.map((rider) => [rider.name, rider.endSeason]), [["Ada", 6], ["Bo", 6], ["Cy", 6], ["Di", 6]]);
  // "Markér læst" og "slet" bruger items: alle otte rækker skal være med.
  assert.deepEqual(new Set(entry.items.map((item) => item.id)), new Set(four.map((row) => row.id)));
  assert.deepEqual(countInboxMessages(four, ON), { total: 1, unread: 1 });
});

test("slukket kontakt: præcis de samme linjer og tal som før", () => {
  assert.deepEqual(buildInboxEntries(four, {}), groupNotifications(four));
  assert.deepEqual(countInboxMessages(four, {}), { total: 8, unread: 8 });
  assert.deepEqual(digestOptionsFromFlags({}), { academy: false });
  assert.deepEqual(digestOptionsFromFlags({ calm_inbox_9514: true }), { academy: true });
});

test("over en time mellem to underskrifter giver to linjer", () => {
  const rows = [signed("Ada", 0), signed("Bo", 60), signed("Cy", 121), signed("Di", 130)];
  assert.deepEqual(digestsOf(rows).map((entry) => entry.digest.riders.map((rider) => rider.name)), [["Cy", "Di"], ["Ada", "Bo"]]);
});

test("én underskrift uden kontraktvarsel er en almindelig besked", () => {
  assert.deepEqual(buildInboxEntries([signed("Ada", 0)], ON).map((entry) => entry.kind), ["single"]);
});

test("andre kontraktvarsler bliver stående: anden rytter, anden tid og samlet oversigt", () => {
  const other = contract("Fremmed", 1);
  const later = contract("Ada", 600);
  const roster: InboxRow = { id: "roster", type: "contract_expiring", related_id: null, is_read: false, created_at: time(1), metadata: { messageParams: { season: 6, contractRiders: [] } } };
  const entries = buildInboxEntries([...four, other, later, roster], ON);
  const singles = entries.flatMap((entry) => (entry.kind === "single" ? [entry.notification.id] : []));
  assert.deepEqual(new Set(singles), new Set([other.id, later.id, roster.id]));
});

test("et nyere varsel om samme rytter (fx oprykning) bliver ikke slugt af underskriften", () => {
  // Kontrol 7: oprykningens varsel kom få minutter senere med en anden udløbssæson.
  const promotion = contract("Ada", 5, 8);
  const rows = [...four, promotion];
  const singles = buildInboxEntries(rows, ON).flatMap((entry) => (entry.kind === "single" ? [entry.notification.id] : []));
  assert.deepEqual(singles, [promotion.id]);
  const [entry] = digestsOf(rows);
  assert.ok(!entry.items.some((item) => item.id === promotion.id), "Slet alle må ikke ramme oprykningens varsel");
});

test("underskrift uden udløbssæson og to mulige varsler: intet parres, intet slettes med linjen", () => {
  const own = contract("Ada", 0.02, 6, { id: "own" });
  const promotion = contract("Ada", 0.03, 8, { id: "promotion" });
  const rows = [signed("Ada", 0.01, { season: null }), own, promotion, signed("Bo", 3.01), contract("Bo", 3)];
  const ids = digestsOf(rows).flatMap((digest) => digest.items.map((item) => item.id));
  assert.ok(!ids.includes("promotion"));
  assert.ok(!ids.includes("own"));
});

test("samme sæson, to varsler: kun det nærmeste parres med underskriften", () => {
  const near = contract("Bo", 3.02, 6, { id: "near" });
  const far = contract("Bo", 9, 6, { id: "far" });
  const rows = [signed("Ada", 0), contract("Ada", 0), signed("Bo", 3.01), far, near];
  const ids = digestsOf(rows).flatMap((digest) => digest.items.map((item) => item.id));
  assert.ok(ids.includes("near"));
  assert.ok(!ids.includes("far"));
});

test("ældre rækker: navnet læses fra kontraktvarslet, og uden navn samles der ikke", () => {
  const withContract = [contract("Ada", 0), signed("Ada", 0, { name: null, season: null })];
  assert.deepEqual(digestsOf(withContract)[0].digest.riders[0].name, "Ada");
  assert.equal(digestsOf(withContract)[0].digest.riders[0].endSeason, 6);
  const nameless = [signed("Ada", 0, { name: null }), signed("Bo", 1, { name: null })];
  assert.deepEqual(buildInboxEntries(nameless, ON).map((entry) => entry.kind), ["single", "single"]);
});

test("senior- og udskudte underskrifter har deres egen tekst og samles ikke", () => {
  const senior = signed("Ada", 0, { metadata: { messageCode: "notif.academySignedSenior.message", riderName: "Ada" } });
  const deferred = signed("Bo", 1, { metadata: { messageCode: "notif.academySigningDeferred.message", riderName: "Bo" } });
  assert.equal(digestsOf([senior, deferred]).length, 0);
});

test("ulæst tæller én gang, og en ny underskrift holder linjens nøgle fast", () => {
  const read = four.map((row) => ({ ...row, is_read: true }));
  assert.deepEqual(countInboxMessages(read, ON), { total: 1, unread: 0 });
  const grown = [...read, signed("Ea", 12)];
  assert.deepEqual(countInboxMessages(grown, ON), { total: 1, unread: 1 });
  assert.equal(digestsOf(grown)[0].key, digestsOf(read)[0].key);
});

test("et filter viser hele linjen eller slet ikke", () => {
  const visible = (row: InboxRow) => row.type === "contract_expiring";
  const entries = buildInboxEntries(four, ON, visible) as DigestEntry[];
  assert.equal(entries.length, 1);
  assert.equal(entries[0].digest.riders.length, 4);
  assert.equal(buildInboxEntries(four, ON, (row) => row.type === "board_update").length, 0);
});

test("rækkefølgen er nyeste først, også på tværs af samlede og enkelte beskeder", () => {
  const before: InboxRow = { id: "before", type: "board_update", created_at: time(-5) };
  const after: InboxRow = { id: "after", type: "board_update", created_at: time(50) };
  const order = buildInboxEntries([before, ...four, after], ON).map((entry) => (entry.kind === "single" ? entry.notification.id : entry.key.split("|")[0]));
  assert.deepEqual(order, ["after", "academy_signed", "before"]);
});

test("de godkendte tekster på dansk, og alle fem sprog har ental og flertal", async () => {
  const load = (lang: string) => JSON.parse(readFileSync(new URL(`../../public/locales/${lang}/notifications.json`, import.meta.url), "utf8"));
  const i18n = i18next.createInstance();
  await i18n.use(ICU).init({ lng: "da", resources: Object.fromEntries(["en", "da", "fr", "es", "nl"].map((lang) => [lang, { notifications: load(lang) }])), defaultNS: "notifications" });
  const da = i18n.getFixedT("da");
  assert.equal(da("digest.academy.title", { count: 4 }), "4 ryttere skrev under med akademiet");
  assert.equal(
    da("digest.academy.sameEnd", { count: 4, names: "Søren Lindegreen, Émile Vauclarin, Mads Tornager og Rhys Penhallow", season: "6" }),
    "Søren Lindegreen, Émile Vauclarin, Mads Tornager og Rhys Penhallow. Deres kontrakter løber til og med sæson 6.",
  );
  for (const lang of ["en", "da", "fr", "es", "nl"]) {
    const t = i18n.getFixedT(lang);
    assert.notEqual(t("digest.academy.title", { count: 1 }).replace("1", "4"), t("digest.academy.title", { count: 4 }));
    assert.notEqual(t("digest.academy.sameEnd", { count: 1, names: "A", season: "6" }), t("digest.academy.sameEnd", { count: 4, names: "A", season: "6" }));
    assert.match(t("digest.academy.mixedEnd", { count: 2, names: "A", season: "6" }), /6/);
  }
});
