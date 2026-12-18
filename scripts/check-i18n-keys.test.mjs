// #9088: tests for scripts/check-i18n-keys.mjs (forkerte t()-noegler fanges i CI).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  maskSource,
  readFirstArg,
  parseUseTranslationArgs,
  lookupKey,
  analyzeSource,
  countFindings,
  compareBaseline,
  findingId,
  escapeRegExp,
  main,
} from "./check-i18n-keys.mjs";

const resources = new Map([
  ["common", { actions: { loading: "Loading…", save: "Save" }, items_one: "{count} item", items_other: "{count} items", nav: { title: "Nav" } }],
  ["rider", { profile: { title: "Profile", stats: { age: "Age" } }, greeting_male: "Hi" }],
  ["races", { stage: { name: "Stage" } }],
]);

const keysOf = (src) => analyzeSource(src, resources).findings.map((f) => `${f.ns}:${f.key}:${f.reason}`);

test("maskSource blanker kommentarer men bevarer strenge og linjer", () => {
  const src = 'const a = "http://x"; // t("bad")\n/* t("bad2") */ const b = `//${1}`;';
  const out = maskSource(src).src;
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
  // react-i18next slaar kun op i det FOERSTE namespace; de oevrige skal have praefiks.
  assert.deepEqual(keysOf('const { t } = useTranslation(["rider", "races"]);\nt("races:stage.name"); t("profile.title");'), []);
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

test("Codex-review: t(...) i template-tekst er ikke et kald, men ${t(...)} er", () => {
  assert.deepEqual(keysOf('const { t } = useTranslation();\nconst s = `Eksempel: t("not.a.key")`;'), []);
  assert.deepEqual(keysOf('const { t } = useTranslation();\nconst s = `${t("nope")} ok`;'), ["common:nope:missing"]);
  // binding-lignende template-tekst aendrer ikke bindingerne
  assert.deepEqual(keysOf('const { t } = useTranslation("rider");\nconst doc = `const { t } = useTranslation("races")`;\nt("profile.title");'), []);
  // en JSX-attribut over flere linjer maa ikke skjule et rigtigt kald
  assert.deepEqual(keysOf('const { t } = useTranslation();\n<span className="a\n  b" title={t("nope")} />'), ["common:nope:missing"]);
});

test("Codex-review: { ns } i selve kaldet vinder over hookens namespace", () => {
  assert.deepEqual(keysOf('const { t } = useTranslation("rider");\nt("actions.loading", { ns: "common" });'), []);
  assert.deepEqual(keysOf('const { t } = useTranslation("common");\nt("actions.loading", { ns: "rider" });'), ["rider:actions.loading:missing"]);
  assert.deepEqual(keysOf('i18n.t("stage.name", { ns: "races" }); i18n.t("stage.name");'), ["common:stage.name:missing"]);
  assert.deepEqual(keysOf('const { t } = useTranslation();\nt("x.y", { ns: "nope" });'), ["nope:x.y:unknown-namespace"]);
  const dyn = analyzeSource('const { t } = useTranslation();\nt("stage.name", { ns: nsVar }); t("stage.name", { ns });', resources);
  assert.equal(dyn.findings.length, 0);
  assert.equal(dyn.unresolved.length, 2);
});

test("kontrol: to komponenter i een fil med hvert sit namespace blandes ikke", () => {
  const src = 'function A() { const { t } = useTranslation("rider"); return t("profile.title"); }\n'
    + 'function B() { const { t } = useTranslation("races"); return t("stage.name") + t("profile.title"); }';
  assert.deepEqual(keysOf(src), ["races:profile.title:missing"]);
});

const unresolvedKeys = (src) => analyzeSource(src, resources).unresolved.map((u) => u.key);
const TWO = {
  a: 'function A() { const { t } = useTranslation("rider"); return t("profile.title"); }\n',
  b: 'function B() { const { t } = useTranslation("races"); return t("stage.name"); }\n',
};

test("#9513 fund 1: hjaelper med t som prop mellem to komponenter er uafklaret, aldrig et fund", () => {
  for (const helper of [
    'function Row({ t }) { return t("stage.name"); }\n',
    'const Row = ({ t }) => t("stage.name");\n',
    'const row = t => t("stage.name");\n',
    'function row(t: TFunction): string { return t("stage.name"); }\n',
  ]) {
    for (const src of [TWO.a + helper + TWO.b, helper + TWO.a + TWO.b, TWO.a + TWO.b + helper]) {
      assert.deepEqual(keysOf(src), [], src);
      assert.deepEqual(unresolvedKeys(src), ["stage.name"], src);
    }
  }
  // en parameter INDE i en komponent skygger ogsaa for komponentens egen t
  const inner = 'function A() { const { t } = useTranslation("rider"); const f = ({ t }) => t("stage.name"); return f; }\n' + TWO.b;
  assert.deepEqual(keysOf(inner), []);
  assert.deepEqual(unresolvedKeys(inner), ["stage.name"]);
});

test("#9513 fund 1: kode efter en indlejret komponent bruger den ydre komponents namespace", () => {
  const nested = (key) => 'function A() {\n  const { t } = useTranslation("rider");\n'
    + '  function B() { const { t } = useTranslation("races"); return t("stage.name"); }\n  return t("' + key + '");\n}';
  assert.deepEqual(keysOf(nested("profile.title")), []);
  assert.deepEqual(keysOf(nested("stage.name")), ["rider:stage.name:missing"]);
});

test("#9513 fund 1: en anden t (egen wrapper eller funktion) goer kun sit eget scope uafklaret", () => {
  const src = 'function A() { const { t } = useTranslation("rider"); return t("profile.nope"); }\n'
    + 'function B() { const t = makeT("races"); return t("stage.name"); }\n'
    + 'function C() { function t(k) { return k; } return t("x.y"); }';
  assert.deepEqual(keysOf(src), ["rider:profile.nope:missing"]);
  assert.deepEqual(unresolvedKeys(src), ["stage.name", "x.y"]);
});

test("#9513 fund 1: en eksporteret hjaelper kan faa t fra en anden fil og giver aldrig et fund", () => {
  for (const head of ["export function Row({ t }) {", "export default function Row({ t }) {", "export const Row = ({ t }) => {", "export const Row = memo(function Row({ t }) {"]) {
    const src = TWO.a + head + ' return t("stage.name"); }';
    assert.deepEqual(keysOf(src), [], src);
    assert.deepEqual(unresolvedKeys(src), ["stage.name"], src);
  }
  // filens egen hjaelper og en eksporteret komponent med egen t tjekkes stadig
  assert.deepEqual(keysOf(TWO.a + 'function Row({ t }) { return t("nope"); }'), ["rider:nope:missing"]);
  assert.deepEqual(keysOf('export default function A({ x }) { const { t } = useTranslation("rider"); return t("nope"); }'), ["rider:nope:missing"]);
});

test("#9513 fund 2: kun ns paa yderste niveau af kaldets egne options gaelder", () => {
  const hook = 'const { t } = useTranslation("rider");\n';
  assert.deepEqual(keysOf(hook + 't("profile.title", { x: t("stage.name", { ns: "races" }) });'), []);
  assert.deepEqual(keysOf(hook + 't("profile.title", { x: { ns: "races" }, y: [{ ns }] });'), []);
  assert.deepEqual(unresolvedKeys(hook + 't("profile.title", { x: { ns: "races" }, y: [{ ns }] });'), []);
  assert.deepEqual(keysOf(hook + 't("stage.name", { x: t("stage.name", { ns: "races" }) });'), ["rider:stage.name:missing"]);
  // ydre ns efter en indlejret vaerdi, som tredje argument og med anfoerselstegn
  assert.deepEqual(keysOf(hook + 't("stage.name", { x: f({ ns: "common" }), ns: "races" });'), []);
  assert.deepEqual(keysOf(hook + 't("stage.name", "Fallback", { ns: "races" });'), []);
  assert.deepEqual(keysOf(hook + 't("stage.name", { "ns": "races" });'), []);
  // betinget ns kan ikke afgoeres
  assert.deepEqual(unresolvedKeys(hook + 't("stage.name", a ? { ns: "races" } : {}); t("stage.name", { ns: "races" + x });'), ["stage.name", "stage.name"]);
});

test("#9513 fund 3: en enlig backtick i JSX-tekst eller regex skjuler ikke kald", () => {
  const hook = 'const { t } = useTranslation();\n';
  assert.deepEqual(keysOf(hook + 'const a = <p>en ` her</p>;\nconst b = t("nope");\nconst c = `x`;'), ["common:nope:missing"]);
  assert.deepEqual(keysOf(hook + 'const a = s.replace(/`/g, "");\nconst b = t("nope");\nconst c = `x`;'), ["common:nope:missing"]);
  assert.deepEqual(keysOf(hook + 'const a = /[/`]\\/"/.test(s);\nconst b = t("nope");'), ["common:nope:missing"]);
  // samme for apostrof, // og klammer i JSX-tekst
  assert.deepEqual(keysOf(hook + '<a href="x">don\'t // http://x ) {t("nope")}</a>;\nt("nope2");'), ["common:nope:missing", "common:nope2:missing"]);
  // og tekst, der ligner et kald, er ikke et kald
  assert.deepEqual(keysOf(hook + '<p>skriv t("nope") her</p>; const s = "t(\'nope\')"; /t("nope")/.test(s);'), []);
});

test("maskSource skelner JSX, generics, sammenligning og division", () => {
  const ok = [
    'const f = <T,>(x: T) => x; t("a");',
    'const f = <T extends string>(x: T) => x; t("a");',
    'type F = { v: <T>(x: T) => T; w: <T extends K>(x: T) => T }; t("a");',
    'const j = <b>(x)</b>; t("a");',
    'const y = a / b / c; t("a");',
    'if (a < b && c > d) t("a");',
    'const m = new Map<string, Array<number>>(); t("a");',
    'const j = <><B.C a="x > y" {...p} b={<i/>} /> {x ? <b>1</b> : null} {/* ` */}</>; t("a");',
    'const s = `a ${b ? `c ${d}` : "}"} e`; t("a");',
  ];
  for (const s of ok) {
    const r = maskSource(s);
    assert.equal(r.balanced, true, s);
    assert.match(r.code, /t\(" "\);$/, s);
    assert.equal(r.code.length, s.length);
  }
  assert.equal(maskSource("const a = `uafsluttet").balanced, false);
  // .ts uden JSX: type-assertion er ikke et tag
  assert.match(maskSource('const a = <Foo>b; t("a");', { jsx: false }).code, /t\(" "\);$/);
});

test("kontrol 57b2d4da: en fil, lexeren ikke kan laese, faar tjekket til at fejle", () => {
  const dir = mkdtempSync(join(tmpdir(), "i18n-keys-"));
  const ok = join(dir, "ok.js");
  const broken = join(dir, "broken.js");
  try {
    writeFileSync(ok, "export const a = 1;\n");
    const lines = [];
    assert.equal(main([], (l) => lines.push(l), { srcDir: dir }), 0, lines.join("\n"));
    writeFileSync(broken, "const a = `uafsluttet;\n");
    assert.equal(main([], (l) => lines.push(l), { srcDir: dir }), 1);
    assert.match(lines.join("\n"), /broken\.js/);
    const json = [];
    assert.equal(main(["--json"], (l) => json.push(l), { srcDir: dir }), 1);
    assert.match(JSON.parse(json.join("\n")).unreadable.join(), /broken\.js$/);
  } finally {
    for (const f of [ok, broken]) if (existsSync(f)) unlinkSync(f);
    rmdirSync(dir);
  }
});

test("kontrol 57b2d4da: division efter i++ og x! er ikke en regex", () => {
  const hook = "const { t } = useTranslation();\n";
  for (const expr of ["i++ / 2", "i-- / 2", "x! / 2", "f()! / 2", "a[0]! / 2"]) {
    assert.deepEqual(keysOf(hook + "const y = " + expr + ' + t("nope") / 3;'), ["common:nope:missing"], expr);
  }
  // praefiks og != aendrer ikke, at en vaerdi foelger
  for (const expr of ['!/t("x")/.test(s)', 'a != /t("x")/', 'a !== /t("x")/']) assert.deepEqual(keysOf(hook + "const y = " + expr + ";"), [], expr);
});

test("kontrol 57b2d4da: t udefra i eksporterede former er uafklaret, aldrig et fund", () => {
  const row = 'return t("stage.name"); }';
  for (const helper of [
    "export const Row = forwardRef<HTMLDivElement, { t: TFn; a: () => void }>(({ t }, ref) => { " + row + ");",
    "export const Row: FC<{ t: (k: string) => string; b: number }> = ({ t }) => { " + row + ";",
    "export const cells = { row({ t }) { " + row + ", b: 1 };",
    "export const cells = { row: ({ t }) => { " + row + " };",
    "const Row = forwardRef(function Row({ t }, ref) { " + row + ");\nexport default Row;",
    "function Row({ t }) { " + row + "\nexport { Row as R };",
  ]) {
    for (const src of [TWO.a + helper, helper + "\n" + TWO.a]) {
      assert.deepEqual(keysOf(src), [], src);
      assert.deepEqual(unresolvedKeys(src), ["stage.name"], src);
    }
  }
});

test("kontrol 57b2d4da: lokal hjaelper, der faar en anden t (t={tRaces}), er uafklaret", () => {
  const page = (pass) => 'function Row({ t }) { return t("stage.name"); }\n'
    + 'export default function A() { const { t } = useTranslation("rider"); const { t: tRaces } = useTranslation("races");\n'
    + '  return <div title={t("profile.title")}>{tRaces("stage.name")}<Row t={' + pass + "} /></div>; }";
  assert.deepEqual(keysOf(page("tRaces")), []);
  assert.deepEqual(unresolvedKeys(page("tRaces")), ["stage.name"]);
  // komponentens egne kald og hjaelpere, der faar filens egen t, tjekkes stadig
  assert.deepEqual(keysOf(page("tRaces").replace("profile.title", "nope")), ["rider:nope:missing"]);
  assert.deepEqual(keysOf(page("t")), ["rider:stage.name:missing"]);
  assert.deepEqual(keysOf(page("t} tRaces={tRaces")), ["rider:stage.name:missing"]);
  assert.deepEqual(keysOf(page("t} x={f({ tRaces, a })")), ["rider:stage.name:missing"]);
  // som argument eller under et andet navn kan den vaere hjaelperens t
  assert.deepEqual(keysOf(page("f(tRaces)")), []);
  assert.deepEqual(keysOf(page("t} x={f({ t: tRaces })")), ["rider:stage.name:missing"]); // kun f faar den
});

test("deltakontrol e7596706: kun hjaelperen, der faar den anden t, bliver uafklaret", () => {
  const file = (use, extra = "") => 'function Row({ t }) { return t("stage.name"); }\nfunction label(t) { return t("nope"); }\n' + extra
    + 'export default function A() { const { t } = useTranslation("rider"); const { t: tRaces } = useTranslation("races");\n'
    + "  return <div title={label(t)}><Row t={t} />{" + use + "}</div>; }";
  const other = ["rider:nope:missing"];
  for (const use of ["<Row t={tRaces} />", "<Row x={1} t={a ? tRaces : t} />", "Row({ t: tRaces })", "Row(tRaces)"]) {
    assert.deepEqual(keysOf(file(use)), other, use);
    assert.deepEqual(unresolvedKeys(file(use)), ["stage.name"], use);
  }
  // en importeret funktion, der faar den anden t, paavirker ingen hjaelpere
  for (const use of ["renderBackendMessage(x, tRaces)", "renderBackendMessage({ code: x }, tRaces, f(y))"]) {
    assert.deepEqual(keysOf(file(use)), ["rider:stage.name:missing", ...other], use);
  }
  // gennem en anden hjaelper, og med wrapper
  assert.deepEqual(keysOf(file("<Outer t={tRaces} />", "function Outer({ t }) { return <Row t={t} />; }\n")), other);
  assert.deepEqual(keysOf(file("<Memo t={tRaces} />", 'const Memo = memo(function Inner({ t }) { return t("stage.name"); });\n')), ["rider:stage.name:missing", ...other]);
  // kan modtageren ikke ses, er alle hjaelpere uafklarede
  assert.deepEqual(keysOf(file("<Row t={pick()} />", "").replace("return <div", "const pick = () => { return tRaces; }; return <div")), []);
});

test("deltakontrol e7596706: stavefejl i rigtige hjaelpere fanges", () => {
  const en = new URL("../frontend/public/locales/en/", import.meta.url);
  const real = new Map(readdirSync(en).filter((f) => f.endsWith(".json")).map((f) => [f.slice(0, -5), JSON.parse(readFileSync(new URL(f, en), "utf8"))]));
  for (const [file, ns, key] of [
    ["BoardPage", "board", "tour.plans.title"],
    ["BoardPage", "board", "consequence.layer2.describe"],
    ["FinancePage", "finance", "loans.active.startRepay"],
    ["NotificationsPage", "notifications", "relativeTime.justNow"],
  ]) {
    const src = readFileSync(new URL("../frontend/src/pages/" + file + ".jsx", import.meta.url), "utf8");
    if (!src.includes('t("' + key + '"')) continue; // siden er skrevet om; proeven ovenfor daekker reglen
    const found = analyzeSource(src.replace('t("' + key + '"', 't("' + key + 'ZZ"'), real).findings.map((f) => f.ns + ":" + f.key);
    assert.deepEqual(found, [ns + ":" + key + "ZZ"]);
  }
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

test("escapeRegExp: alle metategn escapes (CodeQL #405-#407, Refs #9079)", () => {
  const nasty = "a.b$c^d*e+f?g(h)i[j]k{l}m|n\\o";
  const re = new RegExp(`^${escapeRegExp(nasty)}$`);
  assert.ok(re.test(nasty), "navnet matcher sig selv bogstaveligt");
  assert.ok(!re.test("aXb$c^d*e+f?g(h)i[j]k{l}m|n\\o"), ". er ikke et joker-tegn");
  // Den gamle, delvise escaping (kun $ og .) lod metategn igennem: "t+" matchede "tt".
  // Skrevet som faste moenstre, saa proeven ikke selv indeholder en delvis escaping (CodeQL #408).
  assert.ok(new RegExp("^t+$").test("tt"), "gammel escaping: + virker som kvantor");
  assert.ok(!new RegExp(`^${escapeRegExp("t+")}$`).test("tt"), "ny escaping: + er bogstaveligt");
  assert.throws(() => new RegExp("t("), "gammel escaping: ( giver ugyldigt RegExp");
  assert.doesNotThrow(() => new RegExp(escapeRegExp("t(")));
  assert.equal(escapeRegExp("tRaces.t"), "tRaces\\.t", "almindelige navne er uaendrede bortset fra punktum");
});
