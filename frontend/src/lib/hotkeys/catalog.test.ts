// #6915 / #9073 · Den centrale genvejsliste: grupper, stier, browser-genveje,
// platformkorrekt Mod, tekster på fem sprog og ét import-sted for biblioteket.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { formatForDisplay } from "@tanstack/react-hotkeys";
import {
  appHotkeys,
  GO_TO_IDS,
  GO_TO_ROUTES,
  SHORTCUT_GROUPS,
  groupedShortcuts,
  type ShortcutId,
} from "./catalog.ts";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "..");
const localesDir = join(srcDir, "..", "public", "locales");
const LANGS = ["en", "da", "es", "fr", "nl"] as const;

const ids = Object.keys(appHotkeys) as ShortcutId[];

/** Alle taster for en genvej (primær + alternativer), som ét trin pr. streng. */
function allBindings(id: ShortcutId): Array<string | readonly string[]> {
  const h = appHotkeys[id].hotkey as unknown;
  if (typeof h === "string" || Array.isArray(h)) return [h as string | readonly string[]];
  const obj = h as { default: string | readonly string[]; alternates?: Array<string | readonly string[]> };
  return [obj.default, ...(obj.alternates ?? [])];
}

function key(binding: string | readonly string[]): string {
  return typeof binding === "string" ? binding : binding.join(" ");
}

test("hver genvej har en gruppe fra oversigtens liste og en tekstnøgle", () => {
  for (const id of ids) {
    const meta = appHotkeys[id].meta;
    assert.ok(meta?.name?.startsWith("shortcuts.items."), `${id} mangler tekstnøgle`);
    assert.ok((SHORTCUT_GROUPS as readonly string[]).includes(String(meta?.group)), `${id} har ukendt gruppe`);
  }
  const grouped = groupedShortcuts();
  assert.deepEqual(grouped.map((g) => g.group), [...SHORTCUT_GROUPS]);
  assert.equal(grouped.reduce((n, g) => n + g.ids.length, 0), ids.length, "alle genveje står i oversigten");
});

test("trin 1 har ? til oversigten, / til søgning og G + bogstav (specs §3)", () => {
  assert.equal(allBindings("help.shortcuts")[0], "?");
  assert.ok(allBindings("help.shortcuts").includes("Mod+/"), "oversigten kan åbnes, selv når enkelttaster er slået fra");
  assert.equal(allBindings("search.focus")[0], "/");
  const goLetters = Object.fromEntries(GO_TO_IDS.map((id) => [id, (allBindings(id)[0] as readonly string[]).join(" ")]));
  assert.deepEqual(goLetters, {
    "go.dashboard": "G D",
    "go.team": "G H",
    "go.training": "G T",
    "go.planning": "G P",
    "go.riders": "G M",
    "go.results": "G R",
  });
});

test("ingen to genveje deler taster", () => {
  const seen = new Map<string, ShortcutId>();
  for (const id of ids) {
    for (const b of allBindings(id)) {
      const k = key(b).toLowerCase();
      assert.ok(!seen.has(k), `${id} og ${seen.get(k)} deler ${k}`);
      seen.set(k, id);
    }
  }
});

test("ingen genvej tager en browser-genvej (Ctrl/Cmd+T, W, N, L, R, Q, Tab, F5 ...)", () => {
  const reserved = /^(Mod|Control|Meta)\+(T|W|N|L|R|Q|P|S|F|D|H|J|O|Tab|Shift\+T|Shift\+N)$/i;
  for (const id of ids) {
    for (const b of allBindings(id)) {
      const steps = typeof b === "string" ? [b] : [...b];
      for (const step of steps) {
        assert.doesNotMatch(step, reserved, `${id} bruger ${step}`);
        assert.doesNotMatch(step, /^F\d+$/, `${id} bruger en funktionstast`);
      }
    }
  }
});

test("Mod vises platformkorrekt: Cmd-tegnet på Mac, Ctrl ellers", () => {
  assert.deepEqual(formatForDisplay("Mod+/", { platform: "mac", parts: true }), ["⌘", "/"]);
  assert.deepEqual(formatForDisplay("Mod+/", { platform: "windows", parts: true }), ["Ctrl", "/"]);
  assert.deepEqual(formatForDisplay("Mod+/", { platform: "linux", parts: true }), ["Ctrl", "/"]);
  assert.equal(formatForDisplay(["G", "D"], { platform: "windows" }), "G D");
});

test("G + bogstav fører samme sted hen som menuen", () => {
  const layout = readFileSync(join(srcDir, "components", "Layout.jsx"), "utf8");
  for (const id of GO_TO_IDS) {
    const path = GO_TO_ROUTES[id];
    assert.ok(layout.includes(`to: "${path}"`), `${path} findes ikke i menuen`);
  }
  assert.deepEqual([...GO_TO_IDS].sort(), ids.filter((id) => id.startsWith("go.")).sort());
});

function readLocale(lang: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(localesDir, lang, "common.json"), "utf8"));
}

function lookup(obj: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

test("alle genvejstekster findes på en, da, es, fr og nl uden em-dash og forkortelser", () => {
  const keys = [
    ...ids.map((id) => String(appHotkeys[id].meta?.name)),
    "shortcuts.title",
    "shortcuts.description",
    "shortcuts.then",
    ...SHORTCUT_GROUPS.map((g) => `shortcuts.groups.${g}`),
    "shortcuts.singleKeys.label",
    "shortcuts.singleKeys.hint",
    "a11y.scrollableContent", // Dialog-kroppen, når den ruller
  ];
  for (const lang of LANGS) {
    const json = readLocale(lang);
    for (const k of keys) {
      const value = lookup(json, k);
      assert.equal(typeof value, "string", `${lang}: ${k} mangler`);
      assert.ok((value as string).trim().length > 0, `${lang}: ${k} er tom`);
      assert.doesNotMatch(value as string, /—/, `${lang}: ${k} har em-dash`);
      assert.doesNotMatch(value as string, /\b(e\.g|f\.eks|fx|etc|osv)\b/i, `${lang}: ${k} har en forkortelse`);
    }
  }
});

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (/\.(jsx?|tsx?)$/.test(name)) yield full;
  }
}

test("kun lib/hotkeys importerer TanStack Hotkeys (specs §4: ét sted at skifte)", () => {
  const offenders: string[] = [];
  for (const file of walk(srcDir)) {
    const rel = relative(srcDir, file).split(sep).join("/");
    if (rel.startsWith("lib/hotkeys/")) continue;
    if (/from\s+["']@tanstack\/(react-)?hotkeys/.test(readFileSync(file, "utf8"))) offenders.push(rel);
  }
  assert.deepEqual(offenders, []);
});

test("G-genvejens tekst er menuens ord for siden på alle fem sprog (valg 19)", () => {
  const layout = readFileSync(join(srcDir, "components", "Layout.jsx"), "utf8");
  for (const id of GO_TO_IDS) {
    const path = GO_TO_ROUTES[id];
    const m = layout.match(new RegExp(`to: "${path.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}",\\s*label: t\\("([^"]+)"\\)`));
    assert.ok(m, `${path}: fandt ikke menupunktets tekstnøgle i Layout.jsx`);
    for (const lang of LANGS) {
      const json = readLocale(lang);
      assert.equal(
        lookup(json, String(appHotkeys[id].meta?.name)),
        lookup(json, m[1]),
        `${lang}: ${id} skal hedde det samme som menuen (${m[1]})`,
      );
    }
  }
});
