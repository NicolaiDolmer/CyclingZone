import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import i18next from "i18next";
import ICU from "i18next-icu";
import { buildInboxEntries, countInboxMessages, digestOptionsFromFlags, type AcademyDigest, type DigestEntry, type InboxRow, type SeasonDigest } from "./inboxDigests.ts";
import { groupNotifications } from "./groupNotifications.js";
import { resolveAggregateLink } from "../components/notifications/aggregateLink.ts";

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
type AcademyEntry = DigestEntry & { digest: AcademyDigest };
const digestsOf = (rows: InboxRow[]) => buildInboxEntries(rows, ON).filter((entry) => "digest" in entry && entry.digest) as AcademyEntry[];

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
  assert.deepEqual(digestOptionsFromFlags({}), { academy: false, season: false });
  assert.deepEqual(digestOptionsFromFlags({ calm_inbox_9514: true }), { academy: true, season: false });
  assert.deepEqual(digestOptionsFromFlags({ season_digest_9514: true }), { academy: false, season: true });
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
  const entries = buildInboxEntries(four, ON, visible) as AcademyEntry[];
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

// ── Sæsonskiftet ─────────────────────────────────────────────────────────────

const SEASON = { season: true };
const note = (id: string, type: string, minutes: number, metadata: Record<string, unknown> = {}, extra: Extra = {}): InboxRow =>
  ({ id, type, is_read: false, created_at: time(minutes), metadata, ...extra });
const riders = (...names: string[]) => names.map((rider) => ({ rider, squad: "senior", value: 1000 }));
const started = note("started", "season_started", 0, {
  titleParams: { number: 7 }, messageCode: "notif.seasonStarted.messageWithSponsor", messageParams: { number: 7, amount: 486864 },
});
const ended = note("ended", "season_ended", -1, {
  titleParams: { number: 6 },
  messageParams: { rank: 1, rankOrdinal: "1st", poolSize: 24, division: 4, points: 900, prize: 1000, nextSeason: 7, nextDivision: 3 },
});
const released = note("released", "contract_expired_release", -2, { messageParams: { season: 6, contractRiders: riders("Ada", "Bo", "Cy", "Di") } });
const expiring = note("expiring", "contract_expiring", -2, { messageParams: { season: 7, contractRiders: riders("Ea", "Fi") } });
const retired = note("retired", "rider_retired", -3, { titleParams: { name: "Gro" }, messageParams: { name: "Gro", age: 38 } });
const promoted = note("promoted", "board_update", -4, { messageCode: "notif.divisionPromoted.message", messageParams: { division: 3 } });
const meeting = note("meeting", "board_update", 0, { messageCode: "notif.boardMandateOpened.messageNoChairman", messageParams: { season: 7, days: 5 } });
const missing = (squad: string, count: number, minutes = 0, seasonNumber = 7) =>
  note(`missing-${squad}-${minutes}`, "squad_below_minimum", minutes, { squad, seasonNumber, messageParams: { count, min: 6 } });
const change = [started, ended, released, expiring, retired, promoted, meeting, missing("junior", 4), missing("u23", 5)];
const entryIds = (rows: InboxRow[]) => buildInboxEntries(rows, SEASON).map((entry) =>
  entry.kind === "single" ? entry.notification.id : entry.digest?.kind ?? "aggregate");
const seasonOf = (rows: InboxRow[]) => {
  const entry = buildInboxEntries(rows, SEASON).find((item) => item.kind === "aggregate" && item.digest?.kind === "season_change");
  return entry as (DigestEntry & { digest: SeasonDigest }) | undefined;
};

test("sæsonskiftet er højst tre beskeder, og hver række findes i netop én af dem", () => {
  const entries = buildInboxEntries(change, SEASON) as DigestEntry[];
  assert.deepEqual(entries.map((entry) => entry.digest.kind).sort(), ["board_meeting", "season_change", "squad_missing"]);
  assert.deepEqual(entries.flatMap((entry) => entry.items.map((item) => item.id)).sort(), change.map((row) => row.id).sort());
  assert.deepEqual(countInboxMessages(change, SEASON), { total: 3, unread: 3 });
});

test("skiftets tal kommer fra beskederne", () => {
  const { squadPromotions, ...facts } = seasonOf(change)!.digest;
  assert.equal(squadPromotions, undefined);
  assert.deepEqual(facts, {
    kind: "season_change", link: "/seasons", ended: 6, started: 7, rank: 1, poolSize: 24, division: 4, nextDivision: 3, moved: "up",
    sponsorAmount: 486864, ridersLeft: 5, contractsExpiring: 2,
  });
});

test("nedrykningen kendes også, når placeringen mangler", () => {
  const relegated = note("relegated", "board_update", -4, { messageCode: "notif.divisionRelegated.message", messageParams: { division: 4 } });
  const { rank, nextDivision, moved } = seasonOf([started, relegated])!.digest;
  assert.deepEqual({ rank, nextDivision, moved }, { rank: null, nextDivision: 4, moved: "down" });
});

test("en rytter, der både udløb og gik på pension, tælles én gang", () => {
  const both = note("both", "rider_retired", -3, { titleParams: { name: "Ada" } });
  assert.equal(seasonOf([started, released, both])!.digest.ridersLeft, 4);
});

test("bestyrelsen og de manglende hold vises kun, når de er relevante", () => {
  assert.deepEqual(entryIds([started, ended]), ["season_change"]);
  assert.deepEqual(entryIds([started]), ["started"], "alene bliver beskeden stående");
  assert.deepEqual(entryIds([meeting]), ["board_meeting"], "en indkaldelse uden for skiftet får samme tekst");
});

test("beskeder fra andre sæsoner og tidspunkter holdes ude", () => {
  const reminder = note("reminder", "contract_expiring", -60, { messageParams: { season: 6, contractRiders: riders("Ada") } });
  const later = note("later", "board_update", 7 * 60, { messageCode: "notif.boardMidReview.message" });
  const own = note("own", "contract_expiring", 5, { messageParams: { rider: "Ny", season: 7 } });
  const sponsor = note("sponsor", "board_critical", -1, { messageCode: "notif.boardSponsorPullout.message" });
  const ids = entryIds([started, ended, reminder, later, own, sponsor]);
  assert.ok(ids.includes("season_change"));
  for (const id of ["reminder", "later", "own", "sponsor"]) assert.ok(ids.includes(id), id);
});

test("en udløbet plan foldes kun ind, når årsmødet også er indkaldt", () => {
  const expired = note("expired", "board_update", -1, { messageCode: "notif.boardPlanExpired.message" });
  assert.deepEqual(entryIds([started, ended, expired]).sort(), ["expired", "season_change"]);
  assert.deepEqual(entryIds([started, ended, expired, meeting]).sort(), ["board_meeting", "season_change"]);
  const oldMeeting = { ...meeting, id: "old", created_at: time(-30 * 24 * 60) };
  assert.ok(entryIds([started, ended, expired, oldMeeting]).includes("expired"), "et gammelt årsmøde tæller ikke");
});

test("sæsonens afslutning ligger kun i én linje, også når starten er skrevet to gange", () => {
  const again = note("started-2", "season_started", 5, { titleParams: { number: 7 } });
  const entries = buildInboxEntries([started, again, ended, expiring], SEASON);
  const ids = entries.flatMap((entry) => (entry.kind === "single" ? [entry.notification.id] : entry.items.map((item) => item.id)));
  assert.deepEqual(ids.sort(), ["ended", "expiring", "started", "started-2"]);
});

test("knapperne går samme sted hen som de oprindelige beskeder", () => {
  const link = (rows: InboxRow[], kind: string) => {
    const entry = (buildInboxEntries(rows, SEASON) as DigestEntry[]).find((item) => item.digest?.kind === kind)!;
    return resolveAggregateLink(entry, "/dashboard");
  };
  const called = { ...meeting, metadata: { ...meeting.metadata, titleCode: "notif.boardMandateOpened.title" } };
  assert.equal(link([called], "board_meeting"), "/board/meeting");
  assert.equal(link([started, { ...ended, related_id: "season-6" }], "season_change"), "/seasons/season-6");
  assert.equal(link([started, expiring], "season_change"), "/seasons", "uden afslutningen findes sæsonens id ikke");
});

test("to sæsonskift i samme indbakke blandes ikke", () => {
  const day = 24 * 60;
  const older = [
    note("started6", "season_started", -30 * day, { titleParams: { number: 6 } }),
    note("ended5", "season_ended", -30 * day, { titleParams: { number: 5 } }),
    missing("junior", 3, -30 * day, 6),
  ];
  assert.deepEqual(entryIds([...change, ...older]).sort(), ["board_meeting", "season_change", "season_change", "squad_missing", "squad_missing"]);
});

test("en ny optælling af samme hold erstatter den gamle, og et opfyldt krav vises ikke som mangel", () => {
  const [entry] = buildInboxEntries([missing("junior", 4), missing("junior", 5, 10)], SEASON) as DigestEntry[];
  assert.deepEqual(entry.digest, { kind: "squad_missing", link: "/team?tab=contracts", squads: [{ squad: "junior", count: 5, min: 6 }] });
  assert.equal(entry.items.length, 2);
  assert.deepEqual(entryIds([missing("junior", 6)]), ["missing-junior-0"]);
});

test("slukket kontakt rører ikke sæsonskiftets beskeder", () => {
  assert.deepEqual(buildInboxEntries(change, { academy: true }), groupNotifications(change));
});

test("hver nøgle til sæsonskiftet findes og kan vises på alle fem sprog", async () => {
  const load = (lang: string, ns: string) => JSON.parse(readFileSync(new URL(`../../public/locales/${lang}/${ns}.json`, import.meta.url), "utf8"));
  const langs = ["en", "da", "fr", "es", "nl"];
  const i18n = i18next.createInstance();
  await i18n.use(ICU).init({ lng: "da", defaultNS: "notifications", resources: Object.fromEntries(langs.map((lang) => [lang, { notifications: load(lang, "notifications"), backendMessages: load(lang, "backendMessages") }])) });
  const params = { ended: "6", started: "7", rank: 1, poolSize: 24, division: "3", amount: "486.864", left: 5, expiring: 6, season: "7", days: 5, missing: 2, count: 4, min: 6, squads: "A" };
  const keys = (value: unknown, path: string): string[] => typeof value === "string" ? [path] : Object.entries(value as object).flatMap(([key, child]) => keys(child, `${path}.${key}`));
  for (const lang of langs) {
    for (const [ns, root, prefix] of [["notifications", load(lang, "notifications").digest, "digest"], ["backendMessages", load(lang, "backendMessages").notif.digest, "notif.digest"]]) {
      for (const key of keys(root, prefix).filter((name) => !name.startsWith("digest.academy"))) {
        const value = i18n.getFixedT(lang, ns)(key, params);
        assert.notEqual(value, key, `${lang} ${key}`);
        assert.doesNotMatch(value, /[{}#\u2014]/, `${lang} ${key}: ${value}`);
      }
    }
  }
  const da = i18n.getFixedT("da");
  assert.equal(da("digest.season.title", params), "Sæson 6 er slut, sæson 7 er i gang");
  assert.equal(
    [da("digest.season.result.up", params), da("digest.season.sponsor", params), da("digest.season.leftAndExpiring", params)].join(" "),
    "Du blev nummer 1 af 24 og rykker op i Division 3. Din sponsor har betalt 486.864 CZ$. 5 ryttere forlod holdet, og 6 kontrakter udløber efter sæson 7.",
  );
});
