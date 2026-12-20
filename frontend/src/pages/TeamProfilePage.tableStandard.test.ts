// #9329 · Holdprofilens ryttertabel på tabelstandarden (TASTE P25, variant B)
// bag kontakten `tanstack_table_9074`. node --test har ingen DOM, så dette er
// vagter på kildekoden; den tegnede tabel prøves i
// tests/e2e/9329-team-profile-table-standard.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TABLE_PREF_KEYS } from "../lib/tableRegistry.ts";
import { ABILITY_KEYS } from "../lib/abilities.js";
import { mobileColumnsStorageKey, normalizeMobileColumnKeys } from "../components/ui/mobileTableColumns.ts";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "TeamProfilePage.jsx"), "utf8");
// Kommentarer må gerne nævne den gamle tabel; koden må ikke bruge den.
const code = source.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, "").replace(/^\s*\/\/.*$/gm, "");
const localesDir = join(here, "..", "..", "public", "locales");

test("holdprofilen tegner sin ryttertabel gennem EngineDataTable, aldrig den gamle DataTable direkte eller en håndbygget tabel", () => {
  assert.equal((code.match(/<EngineDataTable\b/g) ?? []).length, 1, "siden skal have præcis ét kald til EngineDataTable");
  assert.match(code, /<EngineDataTable\s+engine=\{tableEngine\}/, "motoren skal komme fra useTanstackTableEngine");
  assert.match(code, /const tableEngine = useTanstackTableEngine\(\);/);
  assert.doesNotMatch(code, /<DataTable\b/, "siden må ikke tegne den gamle DataTable uden om motorvalget");
  assert.doesNotMatch(code, /(?<!Engine)\bDataTable\b/, "siden må ikke importere den gamle DataTable");
  assert.doesNotMatch(code, /<(table|thead|tbody|tr|th|td)\b/, "siden må ikke have sin egen tabel ved siden af den fælles");
  assert.doesNotMatch(code, /@tanstack\/react-table/, "TanStack bruges kun gennem den fælles tabel");
});

test("rækkerne tegnes først, når motoren er valgt, så tabellen aldrig skifter motor på skærmen", () => {
  assert.match(code, /rows=\{tableEngine\.ready \? displayRiders : \[\]\}/);
  assert.match(code, /empty=\{tableEngine\.ready \? null : <SkeletonLines lines=\{4\} \/>\}/);
});

test("sortering og kolonnevalg går gennem den fælles tabels model", () => {
  const call = code.match(/<EngineDataTable[\s\S]*?\n {16}\/>/);
  assert.ok(call, "kaldet til EngineDataTable skal findes");
  assert.match(call[0], /hiddenColumns=\{standard \? withoutLocked\(sheetColumns, accountColumns\.hidden\) : null\}/, "kun ulåste kolonner må skjules i TanStack");
  assert.match(call[0], /sort=\{tableSort\.key\}/);
  assert.match(call[0], /sortDir=\{tableSort\.dir\}/);
  assert.match(call[0], /onSort=\{handleSort\}/);
  assert.match(call[0], /titleBar=\{standard \? \{\s+page: "team_profile",\s+columns: columnSheet,/, "«Kolonner N/M» står i den fælles titellinje");
  assert.match(code, /buildColumnSheet\(\{/, "kolonnearket bygges af den fælles buildColumnSheet");
  assert.doesNotMatch(code, /localStorage|cz:table-cols/, "siden må ikke gemme sit eget kolonnevalg ved siden af");
});

test("standardens form gælder kun med tændt kontakt på computeren", () => {
  assert.match(code, /const standard = tableEngine\.on && !isMobile;/);
  assert.match(code, /key: "name",[\s\S]{0,120}?sticky: true/, "navnet står fast i venstre kant");
  assert.match(code, /mobileDefaults=\{\["value", "climbing", "sprint"\]\}/, "telefonens tre datakolonner (D-047) er uændrede");
  assert.match(code, /render: \(r\) => \(standard\s+\? <RiderTypeBadge [^>]*appearance="line" [^>]*\/>\s+: <RiderTypeBadge [^>]*stacked \/>\)/, "rollen er almindelig tekst på standarden (#9447 Fælles 4), som før uden for den");
  assert.match(code, /toolbar=\{!standard && hasTransfers && \(/, "uden for standarden står trupvalget som før over tabellen");
  assert.match(code, /choices: hasTransfers \? \[\{\s+key: "squad_view",/, "på standarden står trupvalget i titellinjen");
});

test("kolonnearket kender hver kolonne i tabellen; kun navnet er låst", () => {
  const tableBlock = code.slice(code.indexOf("const squadColumns = ["), code.indexOf("const sheetLabels = {"));
  const sheetBlock = code.slice(code.indexOf("const SHEET_COLUMNS = ["), code.indexOf("const SHEET_KEYS"));
  const keysIn = (block: string) => [...block.matchAll(/\bkey: "([a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(tableBlock.length > 0 && sheetBlock.length > 0);
  assert.deepEqual(keysIn(sheetBlock), keysIn(tableBlock), "arket og tabellen skal have de samme faste kolonner");
  assert.deepEqual(keysIn(tableBlock), ["nation", "name", "badges", "age", "type", "value"]);
  assert.match(code, /columns=\{squadColumns\}/);
  // Evnerne kommer i begge lister fra den delte STATS.
  assert.match(tableBlock, /\.\.\.STATS\.map\(/);
  assert.match(sheetBlock, /\.\.\.STATS\.map\(\(\{ key \}\) => \(\{ key, group: "abilities" \}\)\)/);
  assert.match(code, /label: sheetLabels\[c\.key\] \?\? tRider\(`racePreview\.derived\.\$\{c\.key\}`\)/, "evnernes navne kommer fra rytterens ordbog");
  const locked = [...sheetBlock.matchAll(/\{ key: "([a-z_]+)"[^}]*locked: true \}/g)].map((m) => m[1]);
  assert.deepEqual(locked, ["name"]);
});

test("telefonens kolonner giver samme lagernøgle som før og bevarer valgets rækkefølge", () => {
  const start = code.indexOf("const squadColumns = [");
  const fixed = code.slice(start, code.indexOf("...STATS.map", start));
  const columns = fixed.split(/(?=\bkey: ")/).slice(1).map(block => ({
    key: block.split('"')[1],
    sticky: block.includes("sticky: true"),
    fold: block.includes("fold: true"),
  }));
  const all = [...columns, ...ABILITY_KEYS.map(key => ({ key }))];
  assert.equal(mobileColumnsStorageKey(all), "cz:table-cols:v2:16ysc9r");
  const saved = ["climbing", "sprint", "tempo"];
  assert.deepEqual(normalizeMobileColumnKeys(saved, all, ["value", "climbing", "sprint"]), saved);
});

test("kun standardens trup får den brede ramme og kan bryde lange navne", () => {
  assert.match(code, /const profileWidth = standard && activeTab === "squad"\s+\? "max-w-\[1600px\] px-4"/);
  assert.match(code, /<RiderLink[^>]*standard \? " whitespace-normal wrap-anywhere" : ""/);
});

test("evnerne står som matrix med den fælles brik på standarden (TASTE P22)", () => {
  assert.match(code, /tight: "matrix"/);
  assert.match(code, /<AbilityValue value=\{r\[key\]\} \/>/);
  assert.match(code, /import AbilityValue from "\.\.\/components\/ui\/AbilityValue\.tsx";/);
});

test("kolonnearkets gruppenavne genbruger tekster, der findes på alle fem sprog", () => {
  assert.match(code, /const columnGroupLabels = \{ rider: t\("profile\.thRider"\), abilities: t\("squad\.mode\.abilities"\) \};/);
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const dict = JSON.parse(readFileSync(join(localesDir, lang, "team.json"), "utf8"));
    assert.equal(typeof dict.profile?.thRider, "string", `${lang}: profile.thRider mangler`);
    assert.equal(typeof dict.squad?.mode?.abilities, "string", `${lang}: squad.mode.abilities mangler`);
  }
});

test("kolonnevalget gemmes på kontoen under table_hidden_columns_team_profile (fælles regel på #9329)", () => {
  assert.match(code, /useAccountColumnChoice\("table_hidden_columns_team_profile", SHEET_KEYS, null, standard\)/, "kun på standarden hentes valget");
  assert.match(code, /hidden: accountColumns\.hidden,\s*setHidden: accountColumns\.setHidden,/);
  // #9466: nøglen kommer fra den fælles tabelliste, som både frontend og backend kender.
  assert.ok((TABLE_PREF_KEYS as readonly string[]).includes("table_hidden_columns_team_profile"), "nøglen skal være kendt i den fælles tabelliste");
  const choice = readFileSync(join(here, "..", "lib", "accountColumnChoice.ts"), "utf8");
  assert.match(choice, /"table_hidden_columns_team_profile"/);
});

test("værdien står uden guld på standarden og i guld som før med slukket kontakt (#9447: ingen guldtal)", () => {
  assert.match(code, /<span className=\{standard \? "text-cz-1 font-semibold" : "text-cz-accent-t font-bold"\}>\s*\{formatCz\(getRiderMarketValue\(r\)\)/);
});
