// #9088: tests for scripts/check-i18n-keys.mjs (forkerte t()-noegler fanges i CI).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  stripComments,
  readFirstArg,
  parseUseTranslationArgs,
  lookupKey,
  analyzeSource,
  countFindings,
  compareBaseline,
  findingId,
  main,
} from "./check-i18n-keys.mjs";

const resources = new Map([
  ["common", { actions: { loading: "Loading…", save: "Save" }, items_one: "{count} item", items_other: "{count} items", nav: { title: "Nav" } }],
  ["rider", { profile: { title: "Profile", stats: { age: "Age" } }, greeting_male: "Hi" }],
  ["races", { stage: { name: "Stage" } }],
]);

const keysOf = (src) => analyzeSource(src, resources).findings.map((f) => `${f.ns}:${f.key}:${f.reason}`);

test("stripComments blanker kommentarer men bevarer strenge og linjer", () => {
  const src = 'const a = "http://x"; // t("bad")\n/* t("bad2") */ const b = `//${1}`;';
  const out = stripComments(src);
  assert.match(out, /"http:\/\/x"/);
  assert.doesNotMatch(out, /bad/);
  assert.match(out, /`\/\/\$\{1\}`/);
  assert.equal(out.split("\n").length, src.split("\n").length);
});

test("readFirstArg skelner statiske og dynamiske noegler", () => {
  assert.deepEqual(readFirstArg('"a.b")'), { kind: "static", key: "a.b" });
  assert.deepEqual(readFirstArg("'ns:a', { x: 1 })"), { kind: "static", key: "ns:a" });
  assert.deepEqual(readFirstArg("`a.b`)"), { kind: "static", key: "a.b" });
  assert.equal(readFirstArg("`a.${x}`)").kind, "dynamic");
  assert.equal(readFirstArg("key)").kind, "dynamic");
  assert.equal(readFirstArg('"a" + b)').kind, "dynamic");
});

test("parseUseTranslationArgs laeser namespace, liste, default og keyPrefix", () => {
  assert.deepEqual(parseUseTranslationArgs(""), { namespaces: ["common"], keyPrefix: null, prefixUnknown: false });
  assert.deepEqual(parseUseTranslationArgs('"rider"').namespaces, ["rider"]);
  assert.deepEqual(parseUseTranslationArgs('["rider", "races"]').namespaces, ["rider", "races"]);
  assert.equal(parseUseTranslationArgs("nsVar").namespaces, null);
  assert.equal(parseUseTranslationArgs('"rider", { keyPrefix: "profile" }').keyPrefix, "profile");
  assert.equal(parseUseTranslationArgs('"rider", { keyPrefix: kp }').prefixUnknown, true);
});

test("lookupKey finder strenge, objekter, plural- og context-varianter", () => {
  const common = resources.get("common");
  assert.equal(lookupKey(common, "actions.loading"), "string");
  assert.equal(lookupKey(common, "actions"), "object");
  assert.equal(lookupKey(common, "items"), "string"); // items_one/items_other
  assert.equal(lookupKey(resources.get("rider"), "greeting"), "string"); // context
  assert.equal(lookupKey(common, "loading"), "missing");
  assert.equal(lookupKey(common, "actions.loading.extra"), "missing");
});

test("en rigtig noegle giver intet fund; en forkert giver et fund", () => {
  assert.deepEqual(keysOf('const { t } = useTranslation();\nt("actions.loading");'), []);
  assert.deepEqual(keysOf('const { t } = useTranslation();\nt("loading");'), ["common:loading:missing"]);
});

test("eksplicit namespace, alias og flere namespaces", () => {
  assert.deepEqual(keysOf('const { t: tRider } = useTranslation("rider");\ntRider("profile.title"); tRider("races:stage.name");'), []);
  assert.deepEqual(keysOf('const { t } = useTranslation(["rider", "races"]);\nt("stage.name"); t("profile.title");'), []);
  assert.deepEqual(keysOf('const { t } = useTranslation("rider");\nt("nope:x");'), ["nope:x:unknown-namespace"]);
});

test("keyPrefix laegges foran noeglen", () => {
  assert.deepEqual(keysOf('const { t } = useTranslation("rider", { keyPrefix: "profile" });\nt("stats.age");'), []);
  assert.deepEqual(keysOf('const { t } = useTranslation("rider", { keyPrefix: "profile" });\nt("age");'), ["rider:profile.age:missing"]);
});

test("objekt uden returnObjects er et fund; med returnObjects er det ok", () => {
  assert.deepEqual(keysOf('const { t } = useTranslation();\nt("nav");'), ["common:nav:object-without-returnObjects"]);
  assert.deepEqual(keysOf('const { t } = useTranslation();\nt("nav", { returnObjects: true });'), []);
});

test("defaultValue markeres, men er stadig et fund", () => {
  assert.deepEqual(keysOf('const { t } = useTranslation();\nt("nope", "Fallback");'), ["common:nope:missing-with-default"]);
  assert.deepEqual(keysOf('const { t } = useTranslation();\nt("nope", { defaultValue: "x" });'), ["common:nope:missing-with-default"]);
  assert.deepEqual(keysOf('const { t } = useTranslation();\nt("nope", { count: 2 });'), ["common:nope:missing"]);
});

test("dynamiske noegler taelles og vises, de forsvinder ikke", () => {
  const r = analyzeSource('const { t } = useTranslation("rider");\nt(`profile.${k}`); t(key); i18n.t(x);', resources);
  assert.equal(r.findings.length, 0);
  assert.equal(r.dynamic.length, 3);
  assert.equal(r.dynamic[0].line, 2);
});

test("ukendt namespace eller egen t-wrapper giver uafklaret, ikke falsk fund", () => {
  const r1 = analyzeSource('const { t } = useTranslation(nsVar);\nt("whatever");', resources);
  assert.equal(r1.findings.length, 0);
  assert.equal(r1.unresolved.length, 1);
  const wrapper = 'const { t } = useTranslation("rider");\nfunction A() { const { t } = useOwnText(); return t("notInRider"); }';
  const r2 = analyzeSource(wrapper, resources);
  assert.equal(r2.findings.length, 0);
  assert.equal(r2.unresolved.length, 1);
});

test("t som prop: kun eksplicit ns:noegle tjekkes", () => {
  assert.deepEqual(keysOf('function Row({ t }) { return t("rider:profile.nope"); }'), ["rider:profile.nope:missing"]);
  assert.deepEqual(keysOf('function Row({ t }) { return t("anything"); }'), []);
});

test("i18n.t bruger default-namespace, og kommentarer ignoreres", () => {
  assert.deepEqual(keysOf('i18n.t("actions.save"); i18next.t("nope");'), ["common:nope:missing"]);
  assert.deepEqual(keysOf('const { t } = useTranslation();\n// t("nope")\n/* t("nope2") */'), []);
});

test("metoder og ikke-t-funktioner ignoreres", () => {
  assert.deepEqual(keysOf('const { t } = useTranslation();\nobj.t("nope"); trim("x"); toFixed("y"); function t(x) {}'), []);
});

test("<Trans i18nKey> med eksplicit namespace tjekkes", () => {
  assert.deepEqual(keysOf('<Trans i18nKey="rider:profile.title" />'), []);
  assert.deepEqual(keysOf('<Trans i18nKey="rider:profile.nope" />'), ["rider:profile.nope:missing"]);
  assert.equal(analyzeSource("<Trans i18nKey={key} />", resources).dynamic.length, 1);
});

test("#9486-kontrol: const [t] = useTranslation() tjekkes", () => {
  assert.deepEqual(keysOf('const [t] = useTranslation("rider");\nt("profile.title");'), []);
  assert.deepEqual(keysOf('const [t, i18n] = useTranslation("rider");\nt("profile.nope");'), ["rider:profile.nope:missing"]);
});

test("#9486-kontrol: tr.t() og useTranslation(ns).t tjekkes", () => {
  assert.deepEqual(keysOf('const tr = useTranslation("races");\ntr.t("stage.name");'), []);
  assert.deepEqual(keysOf('const tr = useTranslation("races");\ntr.t("stage.nope");'), ["races:stage.nope:missing"]);
  assert.deepEqual(keysOf('const tRider = useTranslation("rider").t;\ntRider("profile.nope");'), ["rider:profile.nope:missing"]);
  const dyn = analyzeSource('const tr = useTranslation("races");\ntr.t(`stage.${x}`);', resources);
  assert.equal(dyn.dynamic.length, 1);
});

test("#9486-kontrol: alias som `const t = translate as X` arver namespacet", () => {
  const src = 'const { t: translate } = useTranslation("rider");\nconst t = translate as unknown as Translate;\nt("profile.nope"); t("profile.title");';
  assert.deepEqual(keysOf(src), ["rider:profile.nope:missing"]);
});

test("#9486-kontrol: noegle uden kendt namespace taelles som uafklaret, forsvinder ikke", () => {
  const r = analyzeSource('function Row({ t }) { return t("v2.subtitle") + t("loading"); }\nprops.t("a.b");', resources);
  assert.equal(r.findings.length, 0);
  assert.deepEqual(r.unresolved.map((u) => u.key), ["v2.subtitle", "loading", "a.b"]);
});

test("baseline-skralde: nye fund fejler, rettede fund er stale", () => {
  const f = { ns: "common", key: "x", reason: "missing", line: 3 };
  const id = findingId("a.js", f);
  assert.equal(id, "a.js::common:x::missing");
  const current = countFindings([{ file: "a.js", finding: f }, { file: "a.js", finding: { ...f, line: 9 } }]);
  assert.deepEqual(current, { [id]: 2 });
  assert.deepEqual(compareBaseline(current, { [id]: 2 }), { added: [], stale: [] });
  assert.deepEqual(compareBaseline(current, { [id]: 1 }), { added: [id], stale: [] });
  assert.deepEqual(compareBaseline({}, { [id]: 1 }), { added: [], stale: [id] });
});

test("main afviser ukendte argumenter", () => {
  const lines = [];
  assert.equal(main(["--bogus"], (l) => lines.push(l)), 2);
  assert.match(lines.join("\n"), /Ukendt argument/);
});

test("repoet er groent mod baseline", () => {
  const lines = [];
  assert.equal(main([], (l) => lines.push(l)), 0, lines.join("\n"));
  assert.match(lines.join("\n"), /dynamiske noegler/);
});
