// #6915 / #9073 · Kontakten keyboard_shortcuts_6915: seedet off, læst af
// Layout, og genvejslaget hentes kun, når den er tændt.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KEYBOARD_SHORTCUTS_FLAG_KEY, isKeyboardShortcutsOn } from "./flag.ts";
import {
  SINGLE_KEYS_STORAGE_KEY,
  readSingleKeysEnabled,
  writeSingleKeysEnabled,
} from "./singleKeysPreference.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..", "..");
const read = (...p: string[]) => readFileSync(join(repo, ...p), "utf8");

test("stadier: beta og on tænder, alt andet er slukket (fail-safe)", () => {
  assert.equal(isKeyboardShortcutsOn("on"), true);
  assert.equal(isKeyboardShortcutsOn("beta"), true);
  for (const s of ["off", "", "ON", undefined, null]) assert.equal(isKeyboardShortcutsOn(s as string | null | undefined), false);
});

test("kontakten er registreret i backend, seedet off og står i FEATURE_REGISTRY", () => {
  assert.equal(KEYBOARD_SHORTCUTS_FLAG_KEY, "keyboard_shortcuts_6915");
  const catalog = read("backend", "lib", "stageFlagCatalog.js");
  assert.equal(catalog.split(`"${KEYBOARD_SHORTCUTS_FLAG_KEY}"`).length - 1, 2, "både i tavlen og i spillerens liste");
  const sql = read("database", "2026-12-17-6915-keyboard-shortcuts-flag.sql");
  assert.match(sql, /'keyboard_shortcuts_6915',\s*'"off"'::jsonb/);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(read("docs", "FEATURE_REGISTRY.yml"), /flag: keyboard_shortcuts_6915/);
});

test("Layout henter genvejslaget lazy og kun bag kontakten, for indloggede", () => {
  const layout = read("frontend", "src", "components", "Layout.jsx");
  assert.match(layout, /lazyWithRetry\(\(\) => import\("\.\/shortcuts\/ShortcutsLayer\.tsx"\)\)/);
  assert.match(layout, /\{shortcutsOn && session && \(/);
  // Hovedpakken må ikke trække biblioteket ind: kun flag.ts importeres statisk.
  assert.doesNotMatch(layout, /from "\.\.\/lib\/hotkeys\/index\.ts"/);
  assert.doesNotMatch(read("frontend", "src", "lib", "hotkeys", "flag.ts"), /^import /m);
});

test("genveje på én tast kan slås fra og huskes (WCAG 2.1.4)", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(readSingleKeysEnabled(storage), true, "slået til som standard");
  writeSingleKeysEnabled(false, storage);
  assert.equal(store.get(SINGLE_KEYS_STORAGE_KEY), "off");
  assert.equal(readSingleKeysEnabled(storage), false);
  writeSingleKeysEnabled(true, storage);
  assert.equal(readSingleKeysEnabled(storage), true);
  const broken = { getItem: () => { throw new Error("blokeret"); } };
  assert.equal(readSingleKeysEnabled(broken), true, "uden lager er de slået til");
  assert.doesNotThrow(() => writeSingleKeysEnabled(false, { setItem: () => { throw new Error("fuld"); } }));
  assert.equal(readSingleKeysEnabled(null), true);
});
