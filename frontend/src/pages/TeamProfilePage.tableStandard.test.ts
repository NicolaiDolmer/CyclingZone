// #9329 · Holdprofilens ryttertabel på tabelstandarden (TASTE P25, variant B)
// bag kontakten `table_team_profile_9329`. node --test har ingen DOM, så dette er
// vagter på kildekoden; den tegnede tabel prøves i
// tests/e2e/9329-team-profile-table-standard.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inStandardOrder, choiceColumns } from "../components/ui/dataTable/standardColumns.ts";
import { TABLE_PREF_KEYS, tableFlagKey } from "../lib/tableRegistry.ts";
import { ABILITY_KEYS } from "../lib/abilities.js";
import { mobileColumnsStorageKey, normalizeMobileColumnKeys } from "../components/ui/mobileTableColumns.ts";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "TeamProfilePage.jsx"), "utf8");
// Kommentarer må gerne nævne den gamle tabel; koden må ikke bruge den.
const code = source.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, "").replace(/^\s*\/\/.*$/gm, "");
const localesDir = join(here, "..", "..", "public", "locales");

test("holdprofilen tegner sin ryttertabel gennem EngineDataTable, aldrig den gamle DataTable direkte eller en håndbygget tabel", () => {
  assert.equal((code.match(/<EngineDataTable\b/g) ?? []).length, 1, "siden skal have præcis ét kald til EngineDataTable");
  assert.equal(tableFlagKey("team_profile"), "table_team_profile_9329");
  assert.match(code, /const tableEngine = useTableEngine\("team_profile"\);/);
  assert.doesNotMatch(code, /useTanstackTableEngine|tanstack_table_9074|tableEngine\.on/);
  assert.match(code, /engine=\{isMobile \? \{ \.\.\.tableEngine, standard: false, on: false \} : tableEngine\}/);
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
  assert.match(call[0], /standardProps=\{\{\s*tableId: "team_profile",/);
  assert.match(call[0], /sort=\{tableSort\.key\}/);
  assert.match(call[0], /sortDir=\{tableSort\.dir\}/);
  assert.match(call[0], /onSort=\{handleSort\}/);
  assert.match(call[0], /titleBar: \(columns\) =>/);
  assert.match(call[0], /<TableTitleBar page="team_profile" columns=\{columns\}/);
  assert.doesNotMatch(code, /localStorage|cz:table-cols/, "siden må ikke gemme sit eget kolonnevalg ved siden af");
});

test("standardens form gælder kun med tændt kontakt på computeren", () => {
  assert.match(code, /const standard = tableEngine\.standard && !isMobile;/);
  assert.match(code, /key: "name",[\s\S]{0,120}?sticky: true/, "navnet står fast i venstre kant");
  assert.match(code, /mobileDefaults=\{\["value", "climbing", "sprint"\]\}/, "telefonens tre datakolonner (D-047) er uændrede");
  assert.match(code, /render: \(r\) => \(standard\s+\? <RiderTypeBadge [^>]*appearance="line" [^>]*\/>\s+: <RiderTypeBadge [^>]*stacked \/>\)/, "rollen er almindelig tekst på standarden (#9447 Fælles 4), som før uden for den");
  assert.match(code, /const squadPicker = hasTransfers && \(\s*<Segmented/);
  assert.match(code, /toolbar=\{squadPicker\}/);
  assert.match(code, /\{squadPicker\}<\/div>\}\s*<TableTitleBar/);
  assert.doesNotMatch(code, /squad_view|<select\b/);
});

test("alle 23 kolonner vises i dagens rækkefølge, kun navnet er låst", () => {
  const block = code.slice(code.indexOf("const squadColumns = ["), code.indexOf("const squadViewOptions"));
  const fixed = block.split("...STATS.map")[0].split(/(?=\bkey: ")/).slice(1);
  const columns = fixed.map(c => ({
    key: c.split('"')[1],
    slot: c.match(/slot: "(nation|name)"/)?.[1] as "nation" | "name" | undefined,
  }));
  assert.match(block, /slot: "abilities"/);
  const all = [...columns, ...ABILITY_KEYS.map(key => ({ key, slot: "abilities" as const }))];
  assert.equal(all.length, 23);
  assert.deepEqual(inStandardOrder(all).map(c => c.key), ["nation", "name", "badges", "age", "type", "value", ...ABILITY_KEYS]);
  assert.deepEqual(choiceColumns(all).filter(c => c.locked).map(c => c.key), ["name"]);
  assert.doesNotMatch(block, /defaultHidden: true/);
  assert.match(code, /columns=\{squadColumns\}/);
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

test("standardens faner har samme brede ramme, og lange navne kan brydes", () => {
  assert.match(code, /const profileWidth = standard \? "max-w-\[1600px\] px-4" : "max-w-5xl px-4 md:px-8";/);
  assert.match(code, /const tabWidth = standard && activeTab !== "squad" \? "max-w-\[60rem\]" : "";/);
  // Hele navnet på højst to linjer, aldrig brudt inde i et ord (ejer 23/12).
  assert.match(code, /\{standard \? <TwoLines text=/);
  assert.doesNotMatch(code, /wrap-anywhere/);
});

test("evnerne står som matrix med den fælles brik på standarden (TASTE P22)", () => {
  assert.match(code, /tight: "matrix"/);
  assert.match(code, /<AbilityValue value=\{r\[key\]\} \/>/);
  assert.match(code, /import AbilityValue from "\.\.\/components\/ui\/AbilityValue\.tsx";/);
});

test("kolonnearkets gruppenavne genbruger tekster, der findes på alle fem sprog", () => {
  assert.match(code, /group.*"rider"/);
  assert.match(code, /key: "abilities", label: t\("squad\.mode\.abilities"\)/);
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const dict = JSON.parse(readFileSync(join(localesDir, lang, "team.json"), "utf8"));
    assert.equal(typeof dict.profile?.thRider, "string", `${lang}: profile.thRider mangler`);
    assert.equal(typeof dict.squad?.mode?.abilities, "string", `${lang}: squad.mode.abilities mangler`);
  }
});

test("kolonnevalget gemmes på kontoen under table_hidden_columns_team_profile (fælles regel på #9329)", () => {
  assert.doesNotMatch(code, /useAccountColumnChoice|buildColumnSheet/);
  // #9466: nøglen kommer fra den fælles tabelliste, som både frontend og backend kender.
  assert.ok((TABLE_PREF_KEYS as readonly string[]).includes("table_hidden_columns_team_profile"), "nøglen skal være kendt i den fælles tabelliste");
});

test("værdien står uden guld på standarden og i guld som før med slukket kontakt (#9447: ingen guldtal)", () => {
  assert.match(code, /<span className=\{standard \? "text-cz-1 font-semibold" : "text-cz-accent-t font-bold"\}>\s*\{formatCz\(getRiderMarketValue\(r\)\)/);
});
