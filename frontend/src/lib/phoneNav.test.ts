// #9465 · Kontakten phone_nav_9465: seedet off, husket på enheden (#9156), og
// den nye navigation hentes og tegnes kun, når den er tændt.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PHONE_NAV_CACHE_KEY,
  PHONE_NAV_FLAG_KEY,
  PHONE_NAV_ROUTES,
  isPhoneNavOn,
  readCachedPhoneNav,
  resolvePhoneNav,
  viewportContent,
  writeCachedPhoneNav,
} from "./phoneNav.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (...p: string[]) => readFileSync(join(repo, ...p), "utf8");

test("stadier: beta og on tænder, alt andet er slukket", () => {
  assert.equal(isPhoneNavOn("on"), true);
  assert.equal(isPhoneNavOn("beta"), true);
  for (const s of ["off", "", "ON", undefined, null]) assert.equal(isPhoneNavOn(s), false);
});

test("kontakten er registreret i backend, seedet off og står i FEATURE_REGISTRY", () => {
  const catalog = read("backend", "lib", "stageFlagCatalog.js");
  assert.equal(catalog.split(`"${PHONE_NAV_FLAG_KEY}"`).length - 1, 3, "i tavlen, i spillerens liste og på listen med trinnet admin");
  const sql = read("database", "2026-12-22-9465-phone-nav-flag.sql");
  assert.match(sql, /'phone_nav_9465',\s*'"off"'::jsonb/);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(read("docs", "FEATURE_REGISTRY.yml"), /flag: phone_nav_9465/);
});

test("det huskede svar bruges, til stadierne er hentet; derefter afgør de", () => {
  assert.equal(resolvePhoneNav({}, true), true);
  assert.equal(resolvePhoneNav(null, false), false);
  assert.equal(resolvePhoneNav({ [PHONE_NAV_FLAG_KEY]: "off" }, true), false);
  assert.equal(resolvePhoneNav({ [PHONE_NAV_FLAG_KEY]: "beta" }, false), true);
  assert.equal(resolvePhoneNav({ other: "on" }, true), false, "nøglen mangler i et rigtigt svar = off");
});

test("et tændt svar huskes, et slukket efterlader intet, og spærret lager vælter ikke", () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  assert.equal(readCachedPhoneNav("a", storage), false);
  writeCachedPhoneNav(true, "a", storage);
  assert.equal(store.get(PHONE_NAV_CACHE_KEY), "a");
  assert.equal(readCachedPhoneNav("a", storage), true);
  assert.equal(readCachedPhoneNav("b", storage), false, "en anden konto arver ikke svaret");
  assert.equal(readCachedPhoneNav(undefined, storage), false, "en gæst arver ikke svaret");
  writeCachedPhoneNav(false, "a", storage);
  assert.equal(store.size, 0);
  const blocked = { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); }, removeItem() { throw new Error("x"); } };
  assert.equal(readCachedPhoneNav("a", blocked), false);
  assert.doesNotThrow(() => writeCachedPhoneNav(true, "a", blocked));
});

test("viewport-fit sættes og fjernes uden at røre resten", () => {
  const base = "width=device-width, initial-scale=1.0";
  assert.equal(viewportContent(base, false), base);
  assert.equal(viewportContent(base, true), `${base}, viewport-fit=cover`);
  assert.equal(viewportContent(viewportContent(base, true), true), `${base}, viewport-fit=cover`);
  assert.equal(viewportContent(viewportContent(base, true), false), base);
});

test("slukket er telefonen som før: skuffe, topbjælke og den gamle bundmenu", () => {
  const layout = read("frontend", "src", "components", "Layout.jsx");
  assert.match(layout, /\{mobileOpen && !phoneNavOn && \(/);
  assert.match(layout, /\{!phoneNavOn && <div className="md:hidden flex items-center justify-between/);
  assert.match(layout, /: <MobileQuickNav unread=\{unread\} \/>\}/);
  assert.match(layout, /sentenceCaseOn \? withoutQuickNavItems\(navGroups\) : navGroups/);
  // Siden selv ændrer ikke viewport for dem, der ikke har kontakten.
  assert.doesNotMatch(read("frontend", "index.html"), /viewport-fit/);
});

test("menuen med React Aria hentes dovent og får computerens grupper urørt", () => {
  const layout = read("frontend", "src", "components", "Layout.jsx");
  assert.match(layout, /<PhoneMenu \{\.\.\.sidebarProps\}/);
  const loader = read("frontend", "src", "components", "navigation", "PhoneMenu.tsx");
  assert.match(loader, /lazyWithRetry\(\(\) => import\("\.\/PhoneMenuSheet\.tsx"\)\)/);
  assert.doesNotMatch(layout + loader, /^import (?!type).*(react-aria-components|ui\/overlay|PhoneMenuSheet)/m);
  const bar = read("frontend", "src", "components", "navigation", "PhoneQuickNav.tsx");
  assert.doesNotMatch(bar, /react-aria-components|ui\/overlay/);
  const routes = [...bar.matchAll(/^\s+\{ to: "([^"]+)"/gm)].map((m) => m[1]);
  assert.deepEqual(routes, [...PHONE_NAV_ROUTES], "prikken på Menu regner ud fra de samme sider");
});

test("flader, der står fast i toppen, går fri af telefonens statuslinje", () => {
  const surfaces = [
    ["components", "CompareDrawer.jsx"],
    ["components", "rider", "RiderMiniProfileModal.jsx"],
    ["components", "rider", "profile", "RiderSwitcherBar.jsx"],
    ["components", "staff", "profile", "StaffSwitcherBar.jsx"],
    ["components", "race", "stagePageV2", "StagePageV2.tsx"],
    ["components", "race", "v6", "RacePageV6.tsx"],
    ["components", "racehub", "RaceHubBoard.jsx"],
    ["pages", "SurveyPage.jsx"],
  ];
  for (const path of surfaces) assert.match(read("frontend", "src", ...path), /env\(safe-area-inset-top\)/, path.join("/"));
});
