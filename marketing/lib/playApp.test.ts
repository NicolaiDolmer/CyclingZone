// #6584: marketing-undersiderne sender Play-appen videre til spillets forside; nettet er uændret.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PLAY_APP_LEAVE_SCRIPT, leaveMarketingForPlayApp } from "./playApp.ts";
// Paritet: samme mærke og samme nøgle som spillets genkendelse.
import { PLAY_APP_PACKAGE, PLAY_APP_PARAM, PLAY_APP_STORAGE_KEY, PLAY_APP_VALUE } from "../../frontend/src/pwa/playApp.ts";

function fakeStore(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}
function fakeLoc(pathname: string, search = "") {
  const calls: string[] = [];
  return { pathname, search, replace: (url: string) => void calls.push(url), calls };
}

test("nettet: uden mærke sker intet", () => {
  const loc = fakeLoc("/how-it-works");
  const root = { style: { visibility: "" } };
  assert.equal(leaveMarketingForPlayApp(loc, "https://www.google.com/", fakeStore(), root), null);
  assert.deepEqual(loc.calls, []);
  assert.equal(root.style.visibility, "");
});

test("link udefra åbnet i appen (referrer): videre til spillets forside, mærket gemmes", () => {
  const loc = fakeLoc("/pro-cycling-manager-alternative");
  const store = fakeStore();
  assert.equal(leaveMarketingForPlayApp(loc, `android-app://${PLAY_APP_PACKAGE}/`, store, null), "/?app=play");
  assert.deepEqual(loc.calls, ["/?app=play"]);
  assert.equal(store.m.get(PLAY_APP_STORAGE_KEY), "1");
});

test("dansk underside med gemt mærke: videre til den danske forside", () => {
  const loc = fakeLoc("/da/saadan-fungerer-det");
  const root = { style: { visibility: "" } };
  assert.equal(leaveMarketingForPlayApp(loc, "", fakeStore({ [PLAY_APP_STORAGE_KEY]: "1" }), root), "/da?app=play");
  assert.equal(root.style.visibility, "hidden");
});

test("?app=play på adressen og blokeret lager: videre alligevel", () => {
  const loc = fakeLoc("/how-it-works", `?${PLAY_APP_PARAM}=${PLAY_APP_VALUE}`);
  const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal(leaveMarketingForPlayApp(loc, "", blocked, null), "/?app=play");
});

test("inline-scriptet er selve funktionen og kan køres", () => {
  assert.match(PLAY_APP_LEAVE_SCRIPT, /^\(function leaveMarketingForPlayApp/);
  assert.doesNotThrow(() => new Function(PLAY_APP_LEAVE_SCRIPT));
});

test("blokeret lager: fanens navn holder mærket ved næste side (kontrol 18/12)", () => {
  const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  const tab = { name: "" };
  assert.equal(leaveMarketingForPlayApp(fakeLoc("/how-it-works", "?app=play"), "", blocked, null, tab), "/?app=play");
  assert.equal(tab.name, "cz_play_app=1");
  assert.equal(leaveMarketingForPlayApp(fakeLoc("/da/saadan-fungerer-det"), "", blocked, null, tab), "/da?app=play");
  assert.equal(leaveMarketingForPlayApp(fakeLoc("/how-it-works"), "", blocked, null, { name: "" }), null);
});
